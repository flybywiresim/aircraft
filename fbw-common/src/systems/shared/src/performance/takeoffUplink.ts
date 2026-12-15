// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { RunwayCondition, TakeoffAntiIceSetting, TakeoffPerformanceResult } from './takeoff';

export type TakeoffPerformanceUplinkStatus = 'IDLE' | 'PENDING' | 'READY' | 'INSERTED' | 'STALE';

export interface TakeoffPerformanceUplink {
  /** Unique identifier for correlating status updates between EFB and FMGC. */
  id: string;
  /** UTC epoch milliseconds when the uplink was created. */
  timestampUtc: number;
  /** Origin airport ICAO identifier (e.g. "EGLL"). */
  airportIcao: string;
  /** Runway identifier without "RW" prefix (e.g. "27R"). */
  runwayIdent: string;
  /** Takeoff shift in metres (null or 0 when using full runway length). */
  toShiftMeters: number | null;
  /** Takeoff weight in kilograms used for the performance computation. */
  towKg: number;
  /** Takeoff CG in % MAC, if available. */
  cgPercent: number | null;
  /** Decision speed V1 in knots. */
  v1: number;
  /** Rotation speed VR in knots. */
  vr: number;
  /** Takeoff safety speed V2 in knots. */
  v2: number;
  /** Takeoff flap configuration (1, 2, or 3). */
  flapsConfig: 1 | 2 | 3;
  /** Trimmable horizontal stabilizer setting in degrees (+ = UP, - = DN), or null if unavailable. */
  thsTrim: number | null;
  /** Flex takeoff temperature in °C, or null for TOGA takeoff. */
  flexTempC: number | null;
  /** Whether air conditioning packs were assumed ON. */
  packsOn: boolean;
  /** Anti-ice configuration assumed for the calculation. */
  antiIce: TakeoffAntiIceSetting;
  /** Runway surface condition assumed for the calculation. */
  runwayCondition: RunwayCondition;
}

export interface TakeoffPerformanceUplinkState {
  status: TakeoffPerformanceUplinkStatus;
  uplinkId?: string;
  reason?: TakeoffUplinkValidationError;
}

export interface TakeoffPerformanceUplinkEvents {
  /** Published by the EFB to transmit a computed takeoff performance package to the FMGC/ATSU. */
  a32nx_to_perf_uplink_send: TakeoffPerformanceUplink;
  /** Published by the FMGC to inform the EFB of the current uplink lifecycle state. */
  a32nx_to_perf_uplink_state: TakeoffPerformanceUplinkState;
}

export enum TakeoffUplinkValidationError {
  NotAllowedInFlightPhase = 'NOT_ALLOWED_IN_FLIGHT_PHASE',
  AirportMismatch = 'AIRPORT_MISMATCH',
  RunwayMismatch = 'RUNWAY_MISMATCH',
  InvalidSpeeds = 'INVALID_SPEEDS',
  InvalidFlaps = 'INVALID_FLAPS',
  InvalidThs = 'INVALID_THS',
  InvalidFlexTemp = 'INVALID_FLEX_TEMP',
  InvalidToShift = 'INVALID_TO_SHIFT',
}

export interface TakeoffUplinkValidationContext {
  /** True when the aircraft is in a flight phase where takeoff data may be modified (e.g. Preflight / Done). */
  isPreflightPhase: boolean;
  /** Active flight plan origin airport ICAO, if any. */
  originAirportIcao?: string | null;
  /** Active flight plan origin runway ident (with or without "RW" prefix), if any. */
  originRunwayIdent?: string | null;
}

export interface TakeoffUplinkValidationResult {
  valid: boolean;
  reason?: TakeoffUplinkValidationError;
}

/** Default TOW drift threshold (in kg) above which inserted takeoff data is flagged stale. */
export const DEFAULT_TAKEOFF_UPLINK_WEIGHT_DRIFT_KG = 1000;

/**
 * Normalizes a runway identifier from FBW flight plan format ("EGLL27R"),
 * RW/RWY-prefixed format ("RW27R", "RWY 09L"), or bare format ("27R", "9L")
 * into a canonical runway string (e.g. "27R", "09L").
 */
export function normalizeRunwayIdent(ident: string | null | undefined): string {
  if (!ident) {
    return '';
  }
  const trimmed = ident.trim().toUpperCase();

  // Handle "RW27R", "RWY 09L", or bare "27R" / "9L"
  const rwStripped = trimmed.replace(/^RWY?\s*/, '');
  const bareMatch = /^(\d{1,2})([LCRTABW])?$/.exec(rwStripped);
  if (bareMatch) {
    return `${bareMatch[1].padStart(2, '0')}${bareMatch[2] ?? ''}`;
  }

  // Handle FBW flight plan runway ident format: "<4-char ICAO><NN><DESIG?>" (e.g. "EGLL27R")
  const fbwMatch = /^[A-Z0-9]{4}(\d{2})([LCRTABW])?$/.exec(trimmed);
  if (fbwMatch) {
    return `${fbwMatch[1]}${fbwMatch[2] ?? ''}`;
  }

  return rwStripped;
}

/**
 * Formats a THS value in Airbus MCDU notation (e.g. "UP0.4", "DN1.2"),
 * respecting signed zero (-0 -> "DN0.0", +0 -> "UP0.0").
 */
export function formatThsTrim(ths: number | null | undefined): string | null {
  if (ths === null || ths === undefined || !Number.isFinite(ths)) {
    return null;
  }
  const rounded = Math.round(ths * 10) / 10;
  const isUp = rounded >= 0 && !Object.is(rounded, -0);
  return `${isUp ? 'UP' : 'DN'}${Math.abs(rounded).toFixed(1)}`;
}

/**
 * Validates a received takeoff performance uplink against the current flight plan and Airbus FMS entry bounds.
 */
export function validateTakeoffPerformanceUplink(
  uplink: TakeoffPerformanceUplink,
  context: TakeoffUplinkValidationContext,
): TakeoffUplinkValidationResult {
  if (!context.isPreflightPhase) {
    return { valid: false, reason: TakeoffUplinkValidationError.NotAllowedInFlightPhase };
  }

  const expectedAirport = context.originAirportIcao?.trim().toUpperCase();
  const uplinkAirport = uplink.airportIcao?.trim().toUpperCase();
  if (expectedAirport && uplinkAirport && expectedAirport !== uplinkAirport) {
    return { valid: false, reason: TakeoffUplinkValidationError.AirportMismatch };
  }

  const expectedRunway = normalizeRunwayIdent(context.originRunwayIdent);
  const uplinkRunway = normalizeRunwayIdent(uplink.runwayIdent);
  if (expectedRunway && uplinkRunway && expectedRunway !== uplinkRunway) {
    return { valid: false, reason: TakeoffUplinkValidationError.RunwayMismatch };
  }

  const speedsValid =
    Number.isFinite(uplink.v1) &&
    Number.isFinite(uplink.vr) &&
    Number.isFinite(uplink.v2) &&
    uplink.v1 >= 90 &&
    uplink.v1 <= 350 &&
    uplink.vr >= 90 &&
    uplink.vr <= 350 &&
    uplink.v2 >= 90 &&
    uplink.v2 <= 350 &&
    uplink.v1 <= uplink.vr &&
    uplink.vr <= uplink.v2;
  if (!speedsValid) {
    return { valid: false, reason: TakeoffUplinkValidationError.InvalidSpeeds };
  }

  if (uplink.flapsConfig !== 1 && uplink.flapsConfig !== 2 && uplink.flapsConfig !== 3) {
    return { valid: false, reason: TakeoffUplinkValidationError.InvalidFlaps };
  }

  if (uplink.thsTrim !== null && (!Number.isFinite(uplink.thsTrim) || uplink.thsTrim < -5 || uplink.thsTrim > 7)) {
    return { valid: false, reason: TakeoffUplinkValidationError.InvalidThs };
  }

  if (
    uplink.flexTempC !== null &&
    (!Number.isFinite(uplink.flexTempC) || uplink.flexTempC < -99 || uplink.flexTempC > 99)
  ) {
    return { valid: false, reason: TakeoffUplinkValidationError.InvalidFlexTemp };
  }

  if (
    uplink.toShiftMeters !== null &&
    (!Number.isFinite(uplink.toShiftMeters) || uplink.toShiftMeters < 0 || uplink.toShiftMeters > 9999)
  ) {
    return { valid: false, reason: TakeoffUplinkValidationError.InvalidToShift };
  }

  return { valid: true };
}

/**
 * Returns true if the current aircraft takeoff weight has drifted far enough from
 * the uplinked calculation weight to require crew verification ("CHECK TAKE OFF DATA").
 */
export function isTakeoffUplinkWeightStale(
  uplinkTowKg: number,
  currentTowKg: number | null | undefined,
  thresholdKg = DEFAULT_TAKEOFF_UPLINK_WEIGHT_DRIFT_KG,
): boolean {
  if (currentTowKg === null || currentTowKg === undefined || !Number.isFinite(currentTowKg)) {
    return false;
  }
  return Math.abs(currentTowKg - uplinkTowKg) > thresholdKg;
}

/**
 * Builds a TakeoffPerformanceUplink payload from an EFB takeoff calculation result and runway metadata.
 */
export function buildTakeoffPerformanceUplink(params: {
  id: string;
  timestampUtc?: number;
  airportIcao: string;
  runwayIdent: string;
  toShiftMeters?: number;
  result: TakeoffPerformanceResult;
}): TakeoffPerformanceUplink | null {
  const { id, airportIcao, runwayIdent, toShiftMeters, result } = params;

  if (
    result.v1 === undefined ||
    result.vR === undefined ||
    result.v2 === undefined ||
    (result.inputs.conf !== 1 && result.inputs.conf !== 2 && result.inputs.conf !== 3)
  ) {
    return null;
  }

  const normalizedShift =
    toShiftMeters !== undefined && Number.isFinite(toShiftMeters) && toShiftMeters > 0
      ? Math.round(toShiftMeters)
      : null;

  return {
    id,
    timestampUtc: params.timestampUtc ?? Date.now(),
    airportIcao: airportIcao.trim().toUpperCase(),
    runwayIdent: normalizeRunwayIdent(runwayIdent),
    toShiftMeters: normalizedShift,
    towKg: Math.round(result.inputs.tow),
    cgPercent:
      result.inputs.cg !== undefined && Number.isFinite(result.inputs.cg) ? Number(result.inputs.cg.toFixed(1)) : null,
    v1: Math.round(result.v1),
    vr: Math.round(result.vR),
    v2: Math.round(result.v2),
    flapsConfig: result.inputs.conf,
    thsTrim:
      result.stabTrim !== undefined && Number.isFinite(result.stabTrim) ? Math.round(result.stabTrim * 10) / 10 : null,
    flexTempC:
      result.flex !== undefined && Number.isFinite(result.flex) && !result.inputs.forceToga
        ? Math.round(result.flex)
        : null,
    packsOn: result.inputs.packs,
    antiIce: result.inputs.antiIce,
    runwayCondition: result.inputs.runwayCondition,
  };
}

/**
 * Formats an AOC freetext slip for display in AOC RCVD MSGS and printing on the cockpit thermal printer.
 * Uses characters preserved by ATSU wordWrap (alphanumeric, '-', '.', ':').
 */
export function formatTakeoffUplinkAocSlip(uplink: TakeoffPerformanceUplink): string {
  const towTonnes = (uplink.towKg / 1000).toFixed(1);
  const cgText = uplink.cgPercent !== null ? `CG ${uplink.cgPercent.toFixed(1)}` : 'CG ---';
  const thsText = formatThsTrim(uplink.thsTrim) ?? '---';
  const thrustText = uplink.flexTempC !== null ? `FLX ${uplink.flexTempC}C` : 'THR TOGA';
  const shiftText =
    uplink.toShiftMeters !== null && uplink.toShiftMeters > 0 ? `SHIFT ${uplink.toShiftMeters}M` : 'FULL RWY';
  const packsText = uplink.packsOn ? 'PACKS ON' : 'PACKS OFF';
  const antiIceText =
    uplink.antiIce === TakeoffAntiIceSetting.EngineWing
      ? 'AICE ENG-WNG'
      : uplink.antiIce === TakeoffAntiIceSetting.Engine
        ? 'AICE ENG'
        : 'AICE OFF';

  return [
    'TO PERF UPLINK',
    `${uplink.airportIcao} RWY ${uplink.runwayIdent} ${shiftText}`,
    `TOW ${towTonnes}T ${cgText}`,
    `CONF ${uplink.flapsConfig} THS ${thsText}`,
    `${thrustText} ${packsText}`,
    `${antiIceText} RWY ${uplink.runwayCondition.toUpperCase()}`,
    `V1 ${uplink.v1} VR ${uplink.vr} V2 ${uplink.v2}`,
  ].join('\n');
}
