// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { Units } from '@flybywiresim/fbw-sdk';

export interface TakeoffShiftParseResult {
  ok: boolean;
  valueMeters?: number;
  error?: 'FORMAT_ERROR' | 'OUT_OF_RANGE';
}

const FALLBACK_MAX_SHIFT_METERS = 9999;

/**
 * Parses a pilot-entered TO SHIFT string (in user units: metres when metric, feet when imperial)
 * and validates it against the selected runway length (must be >= 1 and strictly less than runway length).
 */
export function parseTakeoffShiftInput(
  input: string,
  runwayLengthMeters: number | null | undefined,
  usingMetric: boolean,
): TakeoffShiftParseResult {
  const maxDigits = usingMetric ? 4 : 5;
  const digitRegex = new RegExp(`^\\d{1,${maxDigits}}$`);
  if (!digitRegex.test(input)) {
    return { ok: false, error: 'FORMAT_ERROR' };
  }

  const numericUser = parseInt(input, 10);
  if (!Number.isFinite(numericUser)) {
    return { ok: false, error: 'FORMAT_ERROR' };
  }

  const maxMeters =
    runwayLengthMeters !== null && runwayLengthMeters !== undefined && Number.isFinite(runwayLengthMeters)
      ? runwayLengthMeters
      : FALLBACK_MAX_SHIFT_METERS;
  const maxUser = Math.floor(usingMetric ? maxMeters : Units.metreToFoot(maxMeters));

  if (numericUser < 1 || numericUser >= maxUser) {
    return { ok: false, error: 'OUT_OF_RANGE' };
  }

  const valueMeters = usingMetric ? numericUser : Units.footToMetre(numericUser);
  return { ok: true, valueMeters };
}

/**
 * Formats the TO SHIFT cell on PERF TAKE OFF according to the active metric/imperial pin-program.
 */
export function formatTakeoffShiftCell(shiftMeters: number | null, usingMetric: boolean, valueColor: string): string {
  const unitTag = usingMetric ? '[M]' : '[FT]';
  if (shiftMeters !== null && Number.isFinite(shiftMeters)) {
    const displayed = Math.round(usingMetric ? shiftMeters : Units.metreToFoot(shiftMeters));
    return `{small}${unitTag}{end}${displayed.toFixed(0)}[color]${valueColor}`;
  }
  return `{small}${unitTag}{end}[\xa0\xa0]*[color]cyan`;
}
