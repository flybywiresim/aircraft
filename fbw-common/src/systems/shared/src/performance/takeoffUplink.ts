// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import {
  RunwayCondition,
  TakeoffAntiIceSetting,
  TakeoffPerfomanceError,
  TakeoffPerformanceCalculator,
  TakeoffPerformanceResult,
} from './takeoff';

export interface TakeoffDataRunwayRequest {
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
  /** Requested flap configuration (1, 2, or 3), or null for OPT (multi-config response). */
  flapsConfig: 1 | 2 | 3 | null;
  /** Whether air conditioning packs are ON. */
  packsOn: boolean;
  /** Anti-ice setting. */
  antiIce: TakeoffAntiIceSetting;
  /** Runway surface condition. */
  runwayCondition: RunwayCondition;
}

export interface TakeoffDataRequestMessage {
  airportIcao: string;
  /** 1 or 2 runways requested by the flight crew (UPLINK TO DATA REQ 1/2 and 2/2). */
  runways: TakeoffDataRunwayRequest[];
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
  /** Canonical runway idents included in the request (1 or 2). */
  runwayIdents: string[];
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
export const MAX_TAKEOFF_REQUEST_RUNWAYS = 2;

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
  airportIcao: string,
  request: TakeoffDataRequestMessage,
  rwy: TakeoffDataRunwayRequest,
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
  const packsSuffix = packsOn === rwy.packsOn ? '' : packsOn ? ' PK ON' : ' PK OFF';

  return {
    conditionLabel: `${confLabel} ${thrustLabel}${packsSuffix}`,
    airportIcao,
    runwayIdent: normalizeRunwayIdent(rwy.runwayIdent),
    toShiftMeters: rwy.toShiftMeters > 0 ? Math.round(rwy.toShiftMeters) : null,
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
    antiIce: rwy.antiIce,
    runwayCondition: rwy.runwayCondition,
    oatC: Math.round(request.oatC),
    qnhHpa: Math.round(request.qnhHpa),
    headwindKts: Math.round(headwindKts),
  };
}

function computeOptionsForRunway(
  calculator: TakeoffPerformanceCalculator,
  airportIcao: string,
  request: TakeoffDataRequestMessage,
  rwy: TakeoffDataRunwayRequest,
  maxOptions: number,
  seenKeys: Set<string>,
): { options: TakeoffDataUplinkOption[]; firstError?: TakeoffPerfomanceError } {
  const tora = Math.max(0, rwy.runwayLengthMeters - Math.max(0, rwy.toShiftMeters));
  const headwindKts = computeHeadwindComponent(rwy.runwayBearing, request.windDirection, request.windSpeedKts);
  const clampedSlope = Math.max(-2, Math.min(2, rwy.runwaySlopePercent));
  const canonicalRwy = normalizeRunwayIdent(rwy.runwayIdent);

  interface CandidateSpec {
    conf: 1 | 2 | 3;
    packs: boolean;
    forceToga: boolean;
  }

  const candidates: CandidateSpec[] = [];
  if (rwy.flapsConfig === null) {
    candidates.push(
      { conf: 1, packs: rwy.packsOn, forceToga: false },
      { conf: 2, packs: rwy.packsOn, forceToga: false },
      { conf: 3, packs: rwy.packsOn, forceToga: false },
    );
  } else {
    candidates.push(
      { conf: rwy.flapsConfig, packs: rwy.packsOn, forceToga: false },
      { conf: rwy.flapsConfig, packs: rwy.packsOn, forceToga: true },
    );
    if (rwy.packsOn) {
      candidates.push({ conf: rwy.flapsConfig, packs: false, forceToga: false });
    }
    const altConf: 1 | 2 | 3 = rwy.flapsConfig === 1 ? 2 : 1;
    candidates.push({ conf: altConf, packs: rwy.packsOn, forceToga: false });
  }

  const options: TakeoffDataUplinkOption[] = [];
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
      rwy.runwayElevationFt,
      request.qnhHpa,
      request.oatC,
      rwy.antiIce,
      spec.packs,
      spec.forceToga,
      rwy.runwayCondition,
      request.cgPercent,
      {},
    );

    if (res.error !== TakeoffPerfomanceError.None) {
      if (firstError === undefined) {
        firstError = res.error;
      }
      return null;
    }

    const opt = buildOptionFromResult(
      airportIcao,
      request,
      rwy,
      res,
      headwindKts,
      spec.conf,
      spec.packs,
      spec.forceToga,
    );
    if (!opt) {
      return null;
    }

    const dedupeKey = `${canonicalRwy}:${opt.toShiftMeters ?? 0}:${opt.flapsConfig}:${opt.flexTempC ?? 'TOGA'}:${opt.packsOn ? '1' : '0'}`;
    if (seenKeys.has(dedupeKey)) {
      return null;
    }
    seenKeys.add(dedupeKey);
    return opt;
  };

  for (const spec of candidates) {
    if (options.length >= maxOptions && rwy.flapsConfig !== null) {
      break;
    }
    const opt = tryEvaluate(spec);
    if (opt) {
      options.push(opt);
    }
  }

  if (rwy.flapsConfig === null && options.length > 0) {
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

    if (maxOptions >= 2 && options.length > maxOptions - 1) {
      // Keep top (maxOptions - 1) FLEX options and reserve last slot for TOGA if available
      const topFlex = options.slice(0, maxOptions - 1);
      const togaOpt = tryEvaluate({ conf: topFlex[0].flapsConfig, packs: rwy.packsOn, forceToga: true });
      if (togaOpt) {
        return { options: [...topFlex, togaOpt], firstError };
      }
    }

    if (options.length < maxOptions) {
      const togaOpt = tryEvaluate({ conf: options[0].flapsConfig, packs: rwy.packsOn, forceToga: true });
      if (togaOpt) {
        options.push(togaOpt);
      }
    }
  }

  return { options: options.slice(0, maxOptions), firstError };
}

/**
 * Ground-station takeoff performance solver used by the ATSU/AOC Router.
 * Supports 1 or 2 requested runways and returns up to 4 total takeoff performance options.
 */
export function computeTakeoffDataOptions(
  calculator: TakeoffPerformanceCalculator,
  request: TakeoffDataRequestMessage,
  id: string,
  timestampUtc = Date.now(),
): TakeoffDataUplinkMessage {
  const airportIcao = request.airportIcao.trim().toUpperCase();
  const requestedRunways = request.runways.slice(0, MAX_TAKEOFF_REQUEST_RUNWAYS);
  const runwayIdents = requestedRunways.map((r) => normalizeRunwayIdent(r.runwayIdent));

  if (requestedRunways.length === 0) {
    return {
      id,
      timestampUtc,
      airportIcao,
      runwayIdents: [],
      options: [],
      error: TakeoffPerfomanceError.InvalidData,
    };
  }

  const seenKeys = new Set<string>();
  const allOptions: TakeoffDataUplinkOption[] = [];
  let firstError: TakeoffPerfomanceError | undefined;

  if (requestedRunways.length === 1) {
    const res = computeOptionsForRunway(
      calculator,
      airportIcao,
      request,
      requestedRunways[0],
      MAX_TAKEOFF_UPLINK_OPTIONS,
      seenKeys,
    );
    allOptions.push(...res.options);
    firstError = res.firstError;
  } else {
    // Two runways requested: compute up to 2 options per runway (4 total)
    const perRunwayLimit = Math.floor(MAX_TAKEOFF_UPLINK_OPTIONS / requestedRunways.length);
    for (const rwy of requestedRunways) {
      const res = computeOptionsForRunway(calculator, airportIcao, request, rwy, perRunwayLimit, seenKeys);
      allOptions.push(...res.options);
      if (firstError === undefined && res.firstError !== undefined) {
        firstError = res.firstError;
      }
    }
  }

  return {
    id,
    timestampUtc,
    airportIcao,
    runwayIdents,
    options: allOptions.slice(0, MAX_TAKEOFF_UPLINK_OPTIONS),
    error: allOptions.length === 0 ? firstError ?? TakeoffPerfomanceError.InvalidData : undefined,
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
  const rwyHeader = uplink.runwayIdents.length > 0 ? uplink.runwayIdents.join('/') : '---';
  const lines: string[] = ['TO PERF UPLINK', `${uplink.airportIcao} RWY ${rwyHeader}`];

  if (uplink.options.length === 0) {
    lines.push(`NO SOLUTION: ${uplink.error ?? 'INVALID'}`);
    return lines.join('\n');
  }

  const first = uplink.options[0];
  lines.push(`TOW ${(first.towKg / 1000).toFixed(1)}T OAT ${first.oatC}C QNH ${first.qnhHpa}`);

  uplink.options.forEach((opt, idx) => {
    const thrust = opt.flexTempC !== null ? `FLX${opt.flexTempC}` : 'TOGA';
    const ths = formatThsTrim(opt.thsTrim) ?? '---';
    const shift = opt.toShiftMeters !== null && opt.toShiftMeters > 0 ? ` S${opt.toShiftMeters}M` : '';
    lines.push(`OPT${idx + 1} ${opt.runwayIdent}${shift} C${opt.flapsConfig} ${thrust} ${ths}`);
    lines.push(` V1 ${opt.v1} VR ${opt.vr} V2 ${opt.v2}`);
  });

  return lines.join('\n');
}
