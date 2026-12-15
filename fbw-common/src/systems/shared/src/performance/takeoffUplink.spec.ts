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

function makeRequest(overrides: Partial<TakeoffDataRequestMessage> = {}): TakeoffDataRequestMessage {
  return {
    airportIcao: 'EGLL',
    runwayIdent: '27R',
    runwayLengthMeters: 3660,
    runwayBearing: 270,
    runwaySlopePercent: 0,
    runwayElevationFt: 83,
    toShiftMeters: 0,
    towKg: 68400,
    cgPercent: 26.5,
    forwardCg: true,
    windDirection: 270,
    windSpeedKts: 10,
    oatC: 15,
    qnhHpa: 1013,
    flapsConfig: null,
    packsOn: true,
    antiIce: TakeoffAntiIceSetting.Off,
    runwayCondition: RunwayCondition.Dry,
    ...overrides,
  };
}

function makeSampleOption(overrides: Partial<TakeoffDataUplinkOption> = {}): TakeoffDataUplinkOption {
  return {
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
    it('returns up to 4 sorted options for OPT requests (best FLEX first, plus TOGA)', () => {
      const msg = computeTakeoffDataOptions(makeFakeCalculator(), makeRequest({ flapsConfig: null }), 'id-1', 1000);
      expect(msg.error).toBeUndefined();
      expect(msg.options).toHaveLength(4);
      // Highest flex first (CONF 2 = 61, CONF 1 = 58, CONF 3 = 55), then CONF 2 TOGA
      expect(msg.options[0].flapsConfig).toBe(2);
      expect(msg.options[0].flexTempC).toBe(61);
      expect(msg.options[1].flapsConfig).toBe(1);
      expect(msg.options[2].flapsConfig).toBe(3);
      expect(msg.options[3].flapsConfig).toBe(2);
      expect(msg.options[3].flexTempC).toBeNull();
    });

    it('returns FLEX, TOGA, PACKS OFF, and alternate CONF for specific flap requests', () => {
      const msg = computeTakeoffDataOptions(
        makeFakeCalculator(),
        makeRequest({ flapsConfig: 1, packsOn: true }),
        'id-2',
      );
      expect(msg.options).toHaveLength(4);
      expect(msg.options[0].conditionLabel).toBe('CONF 1+F FLEX');
      expect(msg.options[1].conditionLabel).toBe('CONF 1+F TOGA');
      expect(msg.options[2].conditionLabel).toBe('CONF 1+F FLEX PK OFF');
      expect(msg.options[3].conditionLabel).toBe('CONF 2 FLEX');
    });

    it('returns empty options with calculator error when no solution exists', () => {
      const msg = computeTakeoffDataOptions(makeFakeCalculator(true), makeRequest(), 'id-err');
      expect(msg.options).toHaveLength(0);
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
    it('formats multi-option company takeoff slip cleanly', () => {
      const msg = computeTakeoffDataOptions(makeFakeCalculator(), makeRequest({ flapsConfig: null }), 'id-slip');
      const slip = formatTakeoffDataUplinkSlip(msg);
      expect(slip).toContain('TO PERF UPLINK');
      expect(slip).toContain('EGLL RWY 27R');
      expect(slip).toContain('OPT1 C2 FLX61 PKON UP0.4');
      expect(slip).toContain('OPT4 C2 TOGA PKON UP0.4');
    });
  });
});
