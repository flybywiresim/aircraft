// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { describe, expect, it } from 'vitest';
import {
  buildTakeoffPerformanceUplink,
  formatTakeoffUplinkAocSlip,
  formatThsTrim,
  isTakeoffUplinkWeightStale,
  normalizeRunwayIdent,
  TakeoffPerformanceUplink,
  TakeoffUplinkValidationError,
  validateTakeoffPerformanceUplink,
} from './takeoffUplink';
import { RunwayCondition, TakeoffAntiIceSetting, TakeoffPerfomanceError, TakeoffPerformanceResult } from './takeoff';

function makeSampleUplink(overrides: Partial<TakeoffPerformanceUplink> = {}): TakeoffPerformanceUplink {
  return {
    id: 'uplink-1',
    timestampUtc: 1700000000000,
    airportIcao: 'EGLL',
    runwayIdent: '27R',
    toShiftMeters: 250,
    towKg: 68400,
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
    ...overrides,
  };
}

function makeSampleCalcResult(overrides: Partial<TakeoffPerformanceResult> = {}): TakeoffPerformanceResult {
  return {
    error: TakeoffPerfomanceError.None,
    v1: 141.6,
    vR: 144.8,
    v2: 148.9,
    flex: 57.6,
    stabTrim: 0.44,
    inputs: {
      tow: 68420.3,
      forwardCg: false,
      cg: 26.48,
      conf: 1,
      tora: 3650,
      slope: 0,
      lineupAngle: 90,
      wind: 5,
      elevation: 83,
      qnh: 1013,
      oat: 15,
      antiIce: TakeoffAntiIceSetting.Off,
      packs: true,
      forceToga: false,
      runwayCondition: RunwayCondition.Dry,
    },
    params: {
      adjustedTora: 3600,
      pressureAlt: 83,
      isaTemp: 15,
      tRef: 30,
      tMax: 70,
      tFlexMax: 65,
      headwind: 5,
    },
    ...overrides,
  };
}

describe('takeoffUplink', () => {
  describe('normalizeRunwayIdent', () => {
    it('normalizes FBW ICAO-prefixed, RW/RWY-prefixed, and bare runway idents', () => {
      expect(normalizeRunwayIdent('EGLL27R')).toBe('27R');
      expect(normalizeRunwayIdent('KJFK04L')).toBe('04L');
      expect(normalizeRunwayIdent('KLAX06')).toBe('06');
      expect(normalizeRunwayIdent('RW27R')).toBe('27R');
      expect(normalizeRunwayIdent('RWY 09L ')).toBe('09L');
      expect(normalizeRunwayIdent('9l')).toBe('09L');
      expect(normalizeRunwayIdent('27r')).toBe('27R');
      expect(normalizeRunwayIdent(null)).toBe('');
      expect(normalizeRunwayIdent(undefined)).toBe('');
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

  describe('buildTakeoffPerformanceUplink', () => {
    it('builds a rounded FLEX takeoff uplink from a valid calculation result', () => {
      const uplink = buildTakeoffPerformanceUplink({
        id: 'test-1',
        timestampUtc: 123456,
        airportIcao: 'egll',
        runwayIdent: 'RW27R',
        toShiftMeters: 249.6,
        result: makeSampleCalcResult(),
      });

      expect(uplink).toEqual({
        id: 'test-1',
        timestampUtc: 123456,
        airportIcao: 'EGLL',
        runwayIdent: '27R',
        toShiftMeters: 250,
        towKg: 68420,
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
      });
    });

    it('sets flexTempC to null when forceToga is true and toShiftMeters to null when zero', () => {
      const result = makeSampleCalcResult();
      result.inputs.forceToga = true;

      const uplink = buildTakeoffPerformanceUplink({
        id: 'test-toga',
        airportIcao: 'KJFK',
        runwayIdent: '31L',
        toShiftMeters: 0,
        result,
      });

      expect(uplink?.flexTempC).toBeNull();
      expect(uplink?.toShiftMeters).toBeNull();
    });

    it('returns null when V-speeds are missing or config is invalid', () => {
      expect(
        buildTakeoffPerformanceUplink({
          id: 'bad',
          airportIcao: 'EGLL',
          runwayIdent: '27R',
          result: makeSampleCalcResult({ v1: undefined }),
        }),
      ).toBeNull();
    });
  });

  describe('validateTakeoffPerformanceUplink', () => {
    it('accepts a valid uplink matching origin airport and FBW or RW-prefixed runway', () => {
      expect(
        validateTakeoffPerformanceUplink(makeSampleUplink(), {
          isPreflightPhase: true,
          originAirportIcao: 'EGLL',
          originRunwayIdent: 'EGLL27R',
        }),
      ).toEqual({ valid: true });

      expect(
        validateTakeoffPerformanceUplink(makeSampleUplink(), {
          isPreflightPhase: true,
          originAirportIcao: 'EGLL',
          originRunwayIdent: 'RW27R',
        }),
      ).toEqual({ valid: true });
    });

    it('accepts a valid uplink when origin runway is not yet selected', () => {
      const res = validateTakeoffPerformanceUplink(makeSampleUplink(), {
        isPreflightPhase: true,
        originAirportIcao: 'EGLL',
        originRunwayIdent: null,
      });
      expect(res).toEqual({ valid: true });
    });

    it('rejects insertion outside preflight phase', () => {
      const res = validateTakeoffPerformanceUplink(makeSampleUplink(), {
        isPreflightPhase: false,
        originAirportIcao: 'EGLL',
        originRunwayIdent: 'RW27R',
      });
      expect(res).toEqual({ valid: false, reason: TakeoffUplinkValidationError.NotAllowedInFlightPhase });
    });

    it('rejects airport and runway mismatches', () => {
      expect(
        validateTakeoffPerformanceUplink(makeSampleUplink(), {
          isPreflightPhase: true,
          originAirportIcao: 'EDDF',
          originRunwayIdent: 'RW27R',
        }),
      ).toEqual({ valid: false, reason: TakeoffUplinkValidationError.AirportMismatch });

      expect(
        validateTakeoffPerformanceUplink(makeSampleUplink(), {
          isPreflightPhase: true,
          originAirportIcao: 'EGLL',
          originRunwayIdent: 'RW27L',
        }),
      ).toEqual({ valid: false, reason: TakeoffUplinkValidationError.RunwayMismatch });
    });

    it('rejects out-of-order or out-of-range V-speeds, THS, FLEX, and shift', () => {
      const ctx = { isPreflightPhase: true, originAirportIcao: 'EGLL', originRunwayIdent: 'RW27R' };

      expect(validateTakeoffPerformanceUplink(makeSampleUplink({ v1: 150, vr: 145 }), ctx).reason).toBe(
        TakeoffUplinkValidationError.InvalidSpeeds,
      );
      expect(validateTakeoffPerformanceUplink(makeSampleUplink({ v1: 80 }), ctx).reason).toBe(
        TakeoffUplinkValidationError.InvalidSpeeds,
      );
      expect(validateTakeoffPerformanceUplink(makeSampleUplink({ thsTrim: 8.5 }), ctx).reason).toBe(
        TakeoffUplinkValidationError.InvalidThs,
      );
      expect(validateTakeoffPerformanceUplink(makeSampleUplink({ flexTempC: 120 }), ctx).reason).toBe(
        TakeoffUplinkValidationError.InvalidFlexTemp,
      );
      expect(validateTakeoffPerformanceUplink(makeSampleUplink({ toShiftMeters: -10 }), ctx).reason).toBe(
        TakeoffUplinkValidationError.InvalidToShift,
      );
    });
  });

  describe('isTakeoffUplinkWeightStale', () => {
    it('flags weight drift strictly exceeding the threshold', () => {
      expect(isTakeoffUplinkWeightStale(68400, 69400)).toBe(false);
      expect(isTakeoffUplinkWeightStale(68400, 69401)).toBe(true);
      expect(isTakeoffUplinkWeightStale(68400, 67399)).toBe(true);
      expect(isTakeoffUplinkWeightStale(68400, null)).toBe(false);
    });
  });

  describe('formatTakeoffUplinkAocSlip', () => {
    it('formats FLEX and TOGA AOC slips cleanly for MCDU and printer', () => {
      const flexSlip = formatTakeoffUplinkAocSlip(makeSampleUplink());
      expect(flexSlip).toContain('TO PERF UPLINK');
      expect(flexSlip).toContain('EGLL RWY 27R SHIFT 250M');
      expect(flexSlip).toContain('TOW 68.4T CG 26.5');
      expect(flexSlip).toContain('CONF 1 THS UP0.4');
      expect(flexSlip).toContain('FLX 58C PACKS ON');
      expect(flexSlip).toContain('V1 142 VR 145 V2 149');

      const togaSlip = formatTakeoffUplinkAocSlip(
        makeSampleUplink({
          flexTempC: null,
          toShiftMeters: null,
          packsOn: false,
          antiIce: TakeoffAntiIceSetting.EngineWing,
        }),
      );
      expect(togaSlip).toContain('EGLL RWY 27R FULL RWY');
      expect(togaSlip).toContain('THR TOGA PACKS OFF');
      expect(togaSlip).toContain('AICE ENG-WNG');
    });
  });
});
