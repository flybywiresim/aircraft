// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { describe, expect, it } from 'vitest';
import { Subject, UnitType } from '@microsoft/msfs-sdk';
import {
  AltitudeOrFlightLevelFormat,
  CrzTempFormat,
  DataEntryFormat,
  QnhFormat,
  RnpFormat,
  SpeedKnotsFormat,
  SpeedMachFormat,
  WeightFormat,
} from './DataEntryFormats';

async function incrementedText(
  format: DataEntryFormat<number>,
  value: number,
  direction: 1 | -1,
): Promise<string | null> {
  const [text] = format.format(format.increment!(value, direction));
  return text !== null && (await format.parse(text).catch(() => null)) !== null ? text : null;
}

describe('DataEntryFormat increments of the CCD wheel', () => {
  it('increment by the resolution, in the style that the field shows', async () => {
    expect(await incrementedText(new SpeedKnotsFormat(), 150, 1)).toBe('151');
    expect(await incrementedText(new SpeedMachFormat(), 0.85, 1)).toBe('.86');
    expect(await incrementedText(new CrzTempFormat(), 15, 1)).toBe('+16');
    expect(await incrementedText(new CrzTempFormat(), -50, 1)).toBe('-49');
  });

  it('increment by 0.1 of the weight unit on display', async () => {
    expect(await incrementedText(new WeightFormat(), 250_000, 1)).toBe('250.1');
    const pounds = new WeightFormat(undefined, undefined, Subject.create(UnitType.POUND));
    expect(await incrementedText(pounds, 250_000, -1)).toBe('551.1');
  });

  it('increment QNH and RNP by the resolution of their range', async () => {
    expect(await incrementedText(new QnhFormat(), 1013, 1)).toBe('1014');
    expect(await incrementedText(new QnhFormat(), 29.92, 1)).toBe('29.93');
    expect(await incrementedText(new RnpFormat(), 9.99, 1)).toBe('10.00');
    expect(await incrementedText(new RnpFormat(), 10, 1)).toBe('10.1');
    expect(await incrementedText(new RnpFormat(), 10, -1)).toBe('9.99');
  });

  it('increment by one flight level above the transition altitude, and one foot below it', async () => {
    const transAlt = Subject.create<number | null>(null);
    const format = new AltitudeOrFlightLevelFormat(transAlt);
    // The format reads the transition altitude only when it changes
    transAlt.set(5000);
    expect(await incrementedText(format, 35000, 1)).toBe('351');
    expect(await incrementedText(format, 4999, 1)).toBe('5000');
    expect(await incrementedText(format, 5000, 1)).toBe('051');
    expect(await incrementedText(format, 5100, -1)).toBe('5000');
  });

  it('do not increment past the limits of the field', async () => {
    expect(await incrementedText(new SpeedKnotsFormat(Subject.create(100), Subject.create(350)), 350, 1)).toBeNull();
    expect(await incrementedText(new RnpFormat(), 0.01, -1)).toBeNull();
  });
});
