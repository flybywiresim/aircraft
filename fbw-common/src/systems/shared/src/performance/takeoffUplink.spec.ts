// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { describe, expect, it } from 'vitest';
import {
  computeHeadwindComponent,
  computeTakeoffDataOptions,
  formatTakeoffDataUplinkSlip,
  formatThsTrim,
  isTakeoffUplinkWeightStale,
  normalizeRunwayIdent,
  TakeoffDataRequestMessage,
  TakeoffDataRunwayRequest,
  TakeoffDataUplinkOption,
  TakeoffUplinkValidationError,
  validateTakeoffDataOption,
} from './takeoffUplink';
import {
  RunwayCondition,
  TakeoffAntiIceSetting,
  TakeoffPerfomanceError,
  TakeoffPerformanceCalculator,
  TakeoffPerformanceResult,
} from './takeoff';

function makeRunwayRequest(overrides: Partial<TakeoffDataRunwayRequest> = {}): TakeoffDataRunwayRequest {
  return {
    runwayIdent: '27R',
    runwayLengthMeters: 3660,
    runwayBearing: 270,
    runwaySlopePercent: 0,
    runwayElevationFt: 83,
    toShiftMeters: 0,
    flapsConfig: null,
    packsOn: true,
    antiIce: TakeoffAntiIceSetting.Off,
    runwayCondition: RunwayCondition.Dry,
    ...overrides,
  };
}

function makeRequest(overrides: Partial<TakeoffDataRequestMessage> = {}): TakeoffDataRequestMessage {
  return {
    airportIcao: 'EGLL',
    runways: [makeRunwayRequest()],
    towKg: 68400,
    cgPercent: 26.5,
    forwardCg: true,
    windDirection: 270,
    windSpeedKts: 10,
    oatC: 15,
    qnhHpa: 1013,
    ...overrides,
  };
}

function makeSampleOption(overrides: Partial<TakeoffDataUplinkOption> = {}): TakeoffDataUplinkOption {
  return {
    thrustType: 'FLEX',
    conditionLabel: 'CONF 1+F FLEX',
    airportIcao: 'EGLL',
    runwayIdent: '27R',
    toShiftMeters: 0,
    towKg: 68400,
    mtowKg: 79000,
    cgPercent: 26.5,
    v1: 142,
    vr: 145,
    v2: 149,
    flapsConfig: 1,
    thsTrim: 0.4,
    flexTempC: 58,
    packsOn: true,
    antiIce: TakeoffAntiIceSetting.Off,
    runwayCondition: RunwayCondition.Dry,
    oatC: 15,
    qnhHpa: 1013,
    headwindKts: 10,
    ...overrides,
  };
}

function makeFakeCalculator(failAll = false): TakeoffPerformanceCalculator {
  return {
    structuralMtow: 79000,
    maxPressureAlt: 9200,
    oew: 42500,
    maxHeadwind: 45,
    maxTailwind: 15,
    getCrosswindLimit: () => 38,
    calculateTakeoffPerformanceOptConf: () =>
      ({ error: TakeoffPerfomanceError.InvalidData }) as TakeoffPerformanceResult,
    calculateTakeoffPerformance: (
      tow,
      forwardCg,
      conf,
      tora,
      slope,
      lineupAngle,
      wind,
      elevation,
      qnh,
      oat,
      antiIce,
      packs,
      forceToga,
      runwayCondition,
      cg,
    ) => {
      if (failAll) {
        return {
          error: TakeoffPerfomanceError.TooHeavy,
        } as TakeoffPerformanceResult;
      }
      const flexByConf: Record<number, number> = { 1: 58, 2: 61, 3: 55 };
      const bonusPacks = packs ? 0 : 2;
      return {
        error: TakeoffPerfomanceError.None,
        v1: 138 + conf,
        vR: 141 + conf,
        v2: 145 + conf,
        mtow: 79000,
        stabTrim: 0.4,
        flex: forceToga ? undefined : flexByConf[conf] + bonusPacks,
        inputs: {
          tow,
          forwardCg,
          cg,
          conf,
          tora,
          slope,
          lineupAngle,
          wind,
          elevation,
          qnh,
          oat,
          antiIce,
          packs,
          forceToga,
          runwayCondition,
        },
        params: {
          adjustedTora: tora,
          pressureAlt: elevation,
          isaTemp: 15,
          tRef: 30,
          tMax: 70,
          tFlexMax: 65,
          headwind: wind,
        },
      };
    },
  };
}

describe('takeoffUplink', () => {
  describe('normalizeRunwayIdent', () => {
    it('normalizes FBW ICAO-prefixed, RW/RWY-prefixed, and bare runway idents', () => {
      expect(normalizeRunwayIdent('EGLL27R')).toBe('27R');
      expect(normalizeRunwayIdent('KJFK04L')).toBe('04L');
      expect(normalizeRunwayIdent('RW27R')).toBe('27R');
      expect(normalizeRunwayIdent('RWY 09L ')).toBe('09L');
      expect(normalizeRunwayIdent('9l')).toBe('09L');
      expect(normalizeRunwayIdent(null)).toBe('');
    });
  });

  describe('formatThsTrim', () => {
    it('formats positive, negative, and signed-zero THS values', () => {
      expect(formatThsTrim(0.4)).toBe('UP0.4');
      expect(formatThsTrim(-1.24)).toBe('DN1.2');
      expect(formatThsTrim(0)).toBe('UP0.0');
      expect(formatThsTrim(-0)).toBe('DN0.0');
      expect(formatThsTrim(null)).toBeNull();
    });
  });

  describe('computeHeadwindComponent', () => {
    it('computes headwind, tailwind, crosswind, and direct components', () => {
      expect(computeHeadwindComponent(270, 270, 10)).toBeCloseTo(10, 4);
      expect(computeHeadwindComponent(270, 90, 10)).toBeCloseTo(-10, 4);
      expect(computeHeadwindComponent(270, 360, 10)).toBeCloseTo(0, 4);
      expect(computeHeadwindComponent(270, undefined, -8)).toBe(-8);
    });
  });

  describe('computeTakeoffDataOptions', () => {
    it('returns full length first plus intersection departures (up to 4 entries), each with MAX and FLX', () => {
      const msg = computeTakeoffDataOptions(makeFakeCalculator(), makeRequest(), 'id-1', 1000);
      expect(msg.error).toBeUndefined();
      expect(msg.runwayIdents).toEqual(['27R']);
      expect(msg.entries).toHaveLength(4);
      expect(msg.entries[0].toShiftMeters).toBe(0);
      expect(msg.entries[1].toShiftMeters).toBeGreaterThan(0);
      expect(msg.entries[2].toShiftMeters).toBeGreaterThan(msg.entries[1].toShiftMeters);
      expect(msg.entries[3].toShiftMeters).toBeGreaterThan(msg.entries[2].toShiftMeters);

      for (const entry of msg.entries) {
        expect(entry.max?.thrustType).toBe('MAX');
        expect(entry.max?.flexTempC).toBeNull();
        expect(entry.flex?.thrustType).toBe('FLEX');
        expect(entry.flex?.flapsConfig).toBe(2);
        expect(entry.flex?.flexTempC).toBe(61);
      }
    });

    it('keeps full length first and includes pilot requested shift for a specific flap request', () => {
      const msg = computeTakeoffDataOptions(
        makeFakeCalculator(),
        makeRequest({ runways: [makeRunwayRequest({ flapsConfig: 1, packsOn: true, toShiftMeters: 400 })] }),
        'id-2',
      );
      expect(msg.entries).toHaveLength(4);
      expect(msg.entries[0].toShiftMeters).toBe(0);
      expect(msg.entries[1].toShiftMeters).toBe(400);
      expect(msg.entries[0].max?.conditionLabel).toBe('CONF 1+F MAX');
      expect(msg.entries[0].flex?.conditionLabel).toBe('CONF 1+F FLX');
      expect(msg.entries[0].flex?.flexTempC).toBe(58);
    });

    it('returns full length and intersection for each of 2 requested runways (4 entries total)', () => {
      const msg = computeTakeoffDataOptions(
        makeFakeCalculator(),
        makeRequest({
          runways: [
            makeRunwayRequest({ runwayIdent: '27R', flapsConfig: null }),
            makeRunwayRequest({ runwayIdent: '27L', runwayLengthMeters: 3200, toShiftMeters: 300, flapsConfig: 1 }),
          ],
        }),
        'id-dual',
      );
      expect(msg.runwayIdents).toEqual(['27R', '27L']);
      expect(msg.entries).toHaveLength(4);
      expect(msg.entries[0].runwayIdent).toBe('27R');
      expect(msg.entries[0].toShiftMeters).toBe(0);
      expect(msg.entries[1].runwayIdent).toBe('27R');
      expect(msg.entries[1].toShiftMeters).toBeGreaterThan(0);
      expect(msg.entries[2].runwayIdent).toBe('27L');
      expect(msg.entries[2].toShiftMeters).toBe(0);
      expect(msg.entries[3].runwayIdent).toBe('27L');
      expect(msg.entries[3].toShiftMeters).toBe(300);
      expect(msg.entries.every((e) => e.max !== null && e.flex !== null)).toBe(true);
    });

    it('omits FLX variant when no valid FLEX temperature exists and omits intersections on short runways', () => {
      const noFlexCalc = makeFakeCalculator();
      const origCalc = noFlexCalc.calculateTakeoffPerformance;
      noFlexCalc.calculateTakeoffPerformance = (...args) => ({
        ...origCalc(...args),
        flex: undefined,
      });

      const msg = computeTakeoffDataOptions(
        noFlexCalc,
        makeRequest({ runways: [makeRunwayRequest({ runwayLengthMeters: 1100 })] }),
        'id-toga-only',
      );
      expect(msg.entries).toHaveLength(1);
      expect(msg.entries[0].toShiftMeters).toBe(0);
      expect(msg.entries[0].max?.thrustType).toBe('MAX');
      expect(msg.entries[0].flex).toBeNull();
    });

    it('returns empty entries with calculator error when no solution exists', () => {
      const msg = computeTakeoffDataOptions(makeFakeCalculator(true), makeRequest(), 'id-err');
      expect(msg.entries).toHaveLength(0);
      expect(msg.error).toBe(TakeoffPerfomanceError.TooHeavy);
    });
  });

  describe('validateTakeoffDataOption', () => {
    it('accepts matching FBW runway ident and rejects mismatches or non-preflight phase', () => {
      expect(
        validateTakeoffDataOption(makeSampleOption(), {
          isPreflightPhase: true,
          originAirportIcao: 'EGLL',
          originRunwayIdent: 'EGLL27R',
        }),
      ).toEqual({ valid: true });

      expect(
        validateTakeoffDataOption(makeSampleOption(), {
          isPreflightPhase: true,
          originAirportIcao: 'EGLL',
          originRunwayIdent: 'EGLL27L',
        }),
      ).toEqual({ valid: false, reason: TakeoffUplinkValidationError.RunwayMismatch });

      expect(
        validateTakeoffDataOption(makeSampleOption(), {
          isPreflightPhase: false,
          originAirportIcao: 'EGLL',
          originRunwayIdent: 'EGLL27R',
        }),
      ).toEqual({ valid: false, reason: TakeoffUplinkValidationError.NotAllowedInFlightPhase });
    });

    it('validates speed ordering and bounds', () => {
      const ctx = { isPreflightPhase: true, originAirportIcao: 'EGLL', originRunwayIdent: 'EGLL27R' };
      expect(validateTakeoffDataOption(makeSampleOption({ v1: 150, vr: 145 }), ctx).reason).toBe(
        TakeoffUplinkValidationError.InvalidSpeeds,
      );
      expect(validateTakeoffDataOption(makeSampleOption({ thsTrim: 9 }), ctx).reason).toBe(
        TakeoffUplinkValidationError.InvalidThs,
      );
    });
  });

  describe('isTakeoffUplinkWeightStale', () => {
    it('flags weight drift strictly exceeding threshold', () => {
      expect(isTakeoffUplinkWeightStale(68400, 69400)).toBe(false);
      expect(isTakeoffUplinkWeightStale(68400, 69401)).toBe(true);
      expect(isTakeoffUplinkWeightStale(68400, null)).toBe(false);
    });
  });

  describe('formatTakeoffDataUplinkSlip', () => {
    it('formats multi-runway company takeoff slip cleanly', () => {
      const msg = computeTakeoffDataOptions(
        makeFakeCalculator(),
        makeRequest({
          runways: [
            makeRunwayRequest({ runwayIdent: '27R' }),
            makeRunwayRequest({ runwayIdent: '27L', toShiftMeters: 300 }),
          ],
        }),
        'id-slip',
      );
      const slip = formatTakeoffDataUplinkSlip(msg);
      expect(slip).toContain('TO PERF UPLINK');
      expect(slip).toContain('EGLL RWY 27R/27L');
      expect(slip).toContain('27R FULL');
      expect(slip).toContain('27L S300M');
      expect(slip).toContain('MAX C1 TOGA 139/142/146');
      expect(slip).toContain('FLX C2 F61 140/143/147');
    });
  });
});
