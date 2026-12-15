// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import {
  RunwayCondition,
  TakeoffAntiIceSetting,
  TakeoffPerfomanceError,
  TakeoffPerformanceCalculator,
  TakeoffPerformanceResult,
} from './takeoff';

export interface TakeoffDataRequestMessage {
  airportIcao: string;
  /** Runway identifier without "RW" or ICAO prefix (e.g. "27R"). */
  runwayIdent: string;
  /** Full published runway length in metres. */
  runwayLengthMeters: number;
  /** Runway magnetic bearing in degrees. */
  runwayBearing: number;
  /** Runway slope in percent (+ uphill, - downhill). */
  runwaySlopePercent: number;
  /** Runway threshold elevation in feet AMSL. */
  runwayElevationFt: number;
  /** Intersection takeoff shift in metres (0 when using full runway). */
  toShiftMeters: number;
  /** Takeoff weight in kilograms. */
  towKg: number;
  /** Optional takeoff CG in % MAC. */
  cgPercent?: number;
  /** Whether aircraft has forward CG (< 27% MAC). */
  forwardCg: boolean;
  /** Magnetic wind direction in degrees (undefined => windSpeedKts is direct headwind/tailwind component). */
  windDirection?: number;
  /** Wind speed in knots (or signed headwind/tailwind component when windDirection is undefined). */
  windSpeedKts: number;
  /** Outside air temperature in °C. */
  oatC: number;
  /** Barometric pressure QNH in hPa. */
  qnhHpa: number;
  /** Requested flap configuration (1, 2, or 3), or null for OPT (multi-config response). */
  flapsConfig: 1 | 2 | 3 | null;
  /** Whether air conditioning packs are ON. */
  packsOn: boolean;
  /** Anti-ice setting. */
  antiIce: TakeoffAntiIceSetting;
  /** Runway surface condition. */
  runwayCondition: RunwayCondition;
}

export interface TakeoffDataUplinkOption {
  /** Short condition header displayed on UPLINK TO DATA (e.g. "CONF 1+F FLEX"). */
  conditionLabel: string;
  airportIcao: string;
  runwayIdent: string;
  toShiftMeters: number | null;
  towKg: number;
  mtowKg: number | null;
  cgPercent: number | null;
  v1: number;
  vr: number;
  v2: number;
  flapsConfig: 1 | 2 | 3;
  thsTrim: number | null;
  /** Flex takeoff temperature in °C, or null for TOGA takeoff. */
  flexTempC: number | null;
  packsOn: boolean;
  antiIce: TakeoffAntiIceSetting;
  runwayCondition: RunwayCondition;
  oatC: number;
  qnhHpa: number;
  headwindKts: number;
}

export interface TakeoffDataUplinkMessage {
  id: string;
  timestampUtc: number;
  airportIcao: string;
  runwayIdent: string;
  /** Up to 4 valid takeoff performance options computed by the ground station. */
  options: TakeoffDataUplinkOption[];
  /** Primary calculator error if no valid option could be computed. */
  error?: TakeoffPerfomanceError;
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
  isPreflightPhase: boolean;
  originAirportIcao?: string | null;
  originRunwayIdent?: string | null;
}

export interface TakeoffUplinkValidationResult {
  valid: boolean;
  reason?: TakeoffUplinkValidationError;
}

export const DEFAULT_TAKEOFF_UPLINK_WEIGHT_DRIFT_KG = 1000;
export const MAX_TAKEOFF_UPLINK_OPTIONS = 4;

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

  const rwStripped = trimmed.replace(/^RWY?\s*/, '');
  const bareMatch = /^(\d{1,2})([LCRTABW])?$/.exec(rwStripped);
  if (bareMatch) {
    return `${bareMatch[1].padStart(2, '0')}${bareMatch[2] ?? ''}`;
  }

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
 * Computes signed headwind component in knots (+ headwind, - tailwind).
 */
export function computeHeadwindComponent(
  runwayBearingDeg: number,
  windDirectionDeg: number | undefined,
  windSpeedKts: number,
): number {
  if (windDirectionDeg === undefined || !Number.isFinite(windDirectionDeg)) {
    return windSpeedKts;
  }
  let diff = ((windDirectionDeg - runwayBearingDeg + 540) % 360) - 180;
  diff = Math.abs(diff);
  return windSpeedKts * Math.cos((diff * Math.PI) / 180);
}

function buildOptionFromResult(
  request: TakeoffDataRequestMessage,
  result: TakeoffPerformanceResult,
  headwindKts: number,
  conf: 1 | 2 | 3,
  packsOn: boolean,
  forceToga: boolean,
): TakeoffDataUplinkOption | null {
  if (
    result.error !== TakeoffPerfomanceError.None ||
    result.v1 === undefined ||
    result.vR === undefined ||
    result.v2 === undefined
  ) {
    return null;
  }

  const flexTempC =
    !forceToga && result.flex !== undefined && Number.isFinite(result.flex) ? Math.round(result.flex) : null;
  const confLabel = conf === 1 ? 'CONF 1+F' : `CONF ${conf}`;
  const thrustLabel = flexTempC !== null ? 'FLEX' : 'TOGA';
  const packsSuffix = packsOn === request.packsOn ? '' : packsOn ? ' PK ON' : ' PK OFF';

  return {
    conditionLabel: `${confLabel} ${thrustLabel}${packsSuffix}`,
    airportIcao: request.airportIcao.trim().toUpperCase(),
    runwayIdent: normalizeRunwayIdent(request.runwayIdent),
    toShiftMeters: request.toShiftMeters > 0 ? Math.round(request.toShiftMeters) : null,
    towKg: Math.round(request.towKg),
    mtowKg: result.mtow !== undefined && Number.isFinite(result.mtow) ? Math.floor(result.mtow) : null,
    cgPercent:
      request.cgPercent !== undefined && Number.isFinite(request.cgPercent)
        ? Number(request.cgPercent.toFixed(1))
        : null,
    v1: Math.round(result.v1),
    vr: Math.round(result.vR),
    v2: Math.round(result.v2),
    flapsConfig: conf,
    thsTrim:
      result.stabTrim !== undefined && Number.isFinite(result.stabTrim) ? Math.round(result.stabTrim * 10) / 10 : null,
    flexTempC,
    packsOn,
    antiIce: request.antiIce,
    runwayCondition: request.runwayCondition,
    oatC: Math.round(request.oatC),
    qnhHpa: Math.round(request.qnhHpa),
    headwindKts: Math.round(headwindKts),
  };
}

/**
 * Ground-station takeoff performance solver used by the ATSU/AOC Router.
 * Computes up to 4 distinct takeoff performance options (mirroring real Airbus AOC multi-option uplinks).
 */
export function computeTakeoffDataOptions(
  calculator: TakeoffPerformanceCalculator,
  request: TakeoffDataRequestMessage,
  id: string,
  timestampUtc = Date.now(),
): TakeoffDataUplinkMessage {
  const airportIcao = request.airportIcao.trim().toUpperCase();
  const runwayIdent = normalizeRunwayIdent(request.runwayIdent);
  const tora = Math.max(0, request.runwayLengthMeters - Math.max(0, request.toShiftMeters));
  const headwindKts = computeHeadwindComponent(request.runwayBearing, request.windDirection, request.windSpeedKts);
  const clampedSlope = Math.max(-2, Math.min(2, request.runwaySlopePercent));

  interface CandidateSpec {
    conf: 1 | 2 | 3;
    packs: boolean;
    forceToga: boolean;
  }

  const candidates: CandidateSpec[] = [];
  if (request.flapsConfig === null) {
    // OPT requested: evaluate CONF 1+F, CONF 2, CONF 3 (FLEX) plus an optimal TOGA option
    candidates.push(
      { conf: 1, packs: request.packsOn, forceToga: false },
      { conf: 2, packs: request.packsOn, forceToga: false },
      { conf: 3, packs: request.packsOn, forceToga: false },
    );
  } else {
    // Specific CONF requested: FLEX, TOGA, PACKS OFF (if packs ON), plus best alternate CONF
    candidates.push(
      { conf: request.flapsConfig, packs: request.packsOn, forceToga: false },
      { conf: request.flapsConfig, packs: request.packsOn, forceToga: true },
    );
    if (request.packsOn) {
      candidates.push({ conf: request.flapsConfig, packs: false, forceToga: false });
    }
    const altConf: 1 | 2 | 3 = request.flapsConfig === 1 ? 2 : 1;
    candidates.push({ conf: altConf, packs: request.packsOn, forceToga: false });
  }

  const options: TakeoffDataUplinkOption[] = [];
  const seenKeys = new Set<string>();
  let firstError: TakeoffPerfomanceError | undefined;

  const tryEvaluate = (spec: CandidateSpec): TakeoffDataUplinkOption | null => {
    const res = calculator.calculateTakeoffPerformance(
      request.towKg,
      request.forwardCg,
      spec.conf,
      tora,
      clampedSlope,
      90,
      headwindKts,
      request.runwayElevationFt,
      request.qnhHpa,
      request.oatC,
      request.antiIce,
      spec.packs,
      spec.forceToga,
      request.runwayCondition,
      request.cgPercent,
      {},
    );

    if (res.error !== TakeoffPerfomanceError.None) {
      if (firstError === undefined) {
        firstError = res.error;
      }
      return null;
    }

    const opt = buildOptionFromResult(request, res, headwindKts, spec.conf, spec.packs, spec.forceToga);
    if (!opt) {
      return null;
    }

    const dedupeKey = `${opt.flapsConfig}:${opt.flexTempC ?? 'TOGA'}:${opt.packsOn ? '1' : '0'}`;
    if (seenKeys.has(dedupeKey)) {
      return null;
    }
    seenKeys.add(dedupeKey);
    return opt;
  };

  for (const spec of candidates) {
    if (options.length >= MAX_TAKEOFF_UPLINK_OPTIONS) {
      break;
    }
    const opt = tryEvaluate(spec);
    if (opt) {
      options.push(opt);
    }
  }

  // For OPT mode, sort FLEX options by highest flex temperature first, then append a TOGA option if space remains
  if (request.flapsConfig === null && options.length > 0) {
    options.sort((a, b) => {
      if (a.flexTempC !== null && b.flexTempC !== null) {
        return b.flexTempC - a.flexTempC;
      }
      if (a.flexTempC !== null) {
        return -1;
      }
      if (b.flexTempC !== null) {
        return 1;
      }
      return (b.mtowKg ?? 0) - (a.mtowKg ?? 0);
    });

    if (options.length < MAX_TAKEOFF_UPLINK_OPTIONS) {
      const bestConf = options[0].flapsConfig;
      const togaOpt = tryEvaluate({ conf: bestConf, packs: request.packsOn, forceToga: true });
      if (togaOpt) {
        options.push(togaOpt);
      }
    }
  }

  return {
    id,
    timestampUtc,
    airportIcao,
    runwayIdent,
    options: options.slice(0, MAX_TAKEOFF_UPLINK_OPTIONS),
    error: options.length === 0 ? firstError ?? TakeoffPerfomanceError.InvalidData : undefined,
  };
}

/**
 * Validates a single uplinked takeoff performance option against the active flight plan and Airbus FMS entry bounds.
 */
export function validateTakeoffDataOption(
  option: TakeoffDataUplinkOption,
  context: TakeoffUplinkValidationContext,
): TakeoffUplinkValidationResult {
  if (!context.isPreflightPhase) {
    return { valid: false, reason: TakeoffUplinkValidationError.NotAllowedInFlightPhase };
  }

  const expectedAirport = context.originAirportIcao?.trim().toUpperCase();
  const uplinkAirport = option.airportIcao?.trim().toUpperCase();
  if (expectedAirport && uplinkAirport && expectedAirport !== uplinkAirport) {
    return { valid: false, reason: TakeoffUplinkValidationError.AirportMismatch };
  }

  const expectedRunway = normalizeRunwayIdent(context.originRunwayIdent);
  const uplinkRunway = normalizeRunwayIdent(option.runwayIdent);
  if (expectedRunway && uplinkRunway && expectedRunway !== uplinkRunway) {
    return { valid: false, reason: TakeoffUplinkValidationError.RunwayMismatch };
  }

  const speedsValid =
    Number.isFinite(option.v1) &&
    Number.isFinite(option.vr) &&
    Number.isFinite(option.v2) &&
    option.v1 >= 90 &&
    option.v1 <= 350 &&
    option.vr >= 90 &&
    option.vr <= 350 &&
    option.v2 >= 90 &&
    option.v2 <= 350 &&
    option.v1 <= option.vr &&
    option.vr <= option.v2;
  if (!speedsValid) {
    return { valid: false, reason: TakeoffUplinkValidationError.InvalidSpeeds };
  }

  if (option.flapsConfig !== 1 && option.flapsConfig !== 2 && option.flapsConfig !== 3) {
    return { valid: false, reason: TakeoffUplinkValidationError.InvalidFlaps };
  }

  if (option.thsTrim !== null && (!Number.isFinite(option.thsTrim) || option.thsTrim < -5 || option.thsTrim > 7)) {
    return { valid: false, reason: TakeoffUplinkValidationError.InvalidThs };
  }

  if (
    option.flexTempC !== null &&
    (!Number.isFinite(option.flexTempC) || option.flexTempC < -99 || option.flexTempC > 99)
  ) {
    return { valid: false, reason: TakeoffUplinkValidationError.InvalidFlexTemp };
  }

  if (
    option.toShiftMeters !== null &&
    (!Number.isFinite(option.toShiftMeters) || option.toShiftMeters < 0 || option.toShiftMeters > 9999)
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
 * Formats a multi-option AOC takeoff performance slip for AOC RCVD MSGS and the cockpit thermal printer.
 */
export function formatTakeoffDataUplinkSlip(uplink: TakeoffDataUplinkMessage): string {
  const lines: string[] = ['TO PERF UPLINK', `${uplink.airportIcao} RWY ${uplink.runwayIdent}`];

  if (uplink.options.length === 0) {
    lines.push(`NO SOLUTION: ${uplink.error ?? 'INVALID'}`);
    return lines.join('\n');
  }

  const first = uplink.options[0];
  const shiftText =
    first.toShiftMeters !== null && first.toShiftMeters > 0 ? `SHIFT ${first.toShiftMeters}M` : 'FULL RWY';
  lines.push(`TOW ${(first.towKg / 1000).toFixed(1)}T ${shiftText}`);
  lines.push(`OAT ${first.oatC}C QNH ${first.qnhHpa} HW ${first.headwindKts}KT`);

  uplink.options.forEach((opt, idx) => {
    const thrust = opt.flexTempC !== null ? `FLX${opt.flexTempC}` : 'TOGA';
    const ths = formatThsTrim(opt.thsTrim) ?? '---';
    const pk = opt.packsOn ? 'PKON' : 'PKOFF';
    lines.push(`OPT${idx + 1} C${opt.flapsConfig} ${thrust} ${pk} ${ths}`);
    lines.push(` V1 ${opt.v1} VR ${opt.vr} V2 ${opt.v2}`);
  });

  return lines.join('\n');
}
