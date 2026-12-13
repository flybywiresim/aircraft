// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { describe, expect, it } from 'vitest';
import { AtsuMessageDirection, AtsuMessageSerializationFormat, AtsuMessageType } from './AtsuMessage';
import { TakeoffPerformanceMessage } from './TakeoffPerformanceMessage';

describe('TakeoffPerformanceMessage', () => {
  it('defaults to COMPANY uplink with TakeoffPerformance type and preserves explicit lines on FMS display', () => {
    const msg = new TakeoffPerformanceMessage();
    msg.Message = 'TO PERF UPLINK\nEGLL RWY 27R FULL RWY\nV1 142 VR 145 V2 149';

    expect(msg.Type).toBe(AtsuMessageType.TakeoffPerformance);
    expect(msg.Direction).toBe(AtsuMessageDirection.Uplink);
    expect(msg.Station).toBe('COMPANY');

    const fmsLines = msg.serialize(AtsuMessageSerializationFormat.FmsDisplay).split('\n');
    expect(fmsLines[0]).toBe('{green}TO PERF UPLINK{end}');
    expect(fmsLines[1]).toBe('{green}EGLL RWY 27R FULL RWY{end}');
    expect(fmsLines[2]).toBe('{green}V1 142 VR 145 V2 149{end}');
    expect(fmsLines[3]).toBe('{white}------------------------{end}');

    expect(msg.serialize(AtsuMessageSerializationFormat.Printer)).toBe(msg.Message);
  });

  it('deserializes plain event-bus payload back into a TakeoffPerformanceMessage instance', () => {
    const raw = {
      Type: AtsuMessageType.TakeoffPerformance,
      Direction: AtsuMessageDirection.Uplink,
      Station: 'COMPANY',
      Message: 'TO PERF UPLINK\nV1 140 VR 144 V2 148',
    };
    const hydrated = TakeoffPerformanceMessage.deserialize(raw);
    expect(hydrated).toBeInstanceOf(TakeoffPerformanceMessage);
    expect(hydrated.serialize(AtsuMessageSerializationFormat.FmsDisplay)).toContain('{green}TO PERF UPLINK{end}');
  });
});
