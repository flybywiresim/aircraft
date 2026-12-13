// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { describe, expect, it } from 'vitest';
import { Units } from '@flybywiresim/fbw-sdk';
import { formatTakeoffShiftCell, parseTakeoffShiftInput } from './TakeoffShiftUtils';

describe('TakeoffShiftUtils', () => {
  describe('parseTakeoffShiftInput', () => {
    it('parses valid metric shift within runway length', () => {
      const res = parseTakeoffShiftInput('450', 3600, true);
      expect(res).toEqual({ ok: true, valueMeters: 450 });
    });

    it('parses valid imperial shift in feet and converts to metres', () => {
      const res = parseTakeoffShiftInput('1500', 3600, false);
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.valueMeters).toBeCloseTo(Units.footToMetre(1500), 4);
      }
    });

    it('rejects non-numeric and over-length inputs with FORMAT_ERROR', () => {
      expect(parseTakeoffShiftInput('12.5', 3600, true)).toEqual({ ok: false, error: 'FORMAT_ERROR' });
      expect(parseTakeoffShiftInput('-100', 3600, true)).toEqual({ ok: false, error: 'FORMAT_ERROR' });
      expect(parseTakeoffShiftInput('10000', 3600, true)).toEqual({ ok: false, error: 'FORMAT_ERROR' });
      expect(parseTakeoffShiftInput('ABC', 3600, false)).toEqual({ ok: false, error: 'FORMAT_ERROR' });
    });

    it('rejects zero or shift >= runway length with OUT_OF_RANGE', () => {
      expect(parseTakeoffShiftInput('0', 3600, true)).toEqual({ ok: false, error: 'OUT_OF_RANGE' });
      expect(parseTakeoffShiftInput('3600', 3600, true)).toEqual({ ok: false, error: 'OUT_OF_RANGE' });
      expect(parseTakeoffShiftInput('3700', 3600, true)).toEqual({ ok: false, error: 'OUT_OF_RANGE' });
      // 3000 m is ~9842 ft -> 9842 ft should be rejected
      expect(parseTakeoffShiftInput('9842', 3000, false)).toEqual({ ok: false, error: 'OUT_OF_RANGE' });
    });
  });

  describe('formatTakeoffShiftCell', () => {
    it('formats metric and imperial placeholders and values cleanly', () => {
      expect(formatTakeoffShiftCell(null, true, 'cyan')).toBe('{small}[M]{end}[\xa0\xa0]*[color]cyan');
      expect(formatTakeoffShiftCell(null, false, 'cyan')).toBe('{small}[FT]{end}[\xa0\xa0]*[color]cyan');
      expect(formatTakeoffShiftCell(450, true, 'cyan')).toBe('{small}[M]{end}450[color]cyan');
      expect(formatTakeoffShiftCell(Units.footToMetre(1500), false, 'green')).toBe('{small}[FT]{end}1500[color]green');
    });
  });
});
