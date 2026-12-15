// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { describe, expect, it } from 'vitest';
import { AtsuMessageDirection, AtsuMessageSerializationFormat, AtsuMessageType } from './AtsuMessage';
import { TakeoffPerformanceMessage } from './TakeoffPerformanceMessage';

describe('TakeoffPerformanceMessage', () => {
  it('defaults to COMPANY uplink and preserves line breaks on FMS display and printer', () => {
    const msg = new TakeoffPerformanceMessage();
    msg.Message = 'TO PERF UPLINK\nEGLL RWY 27R\nOPT1 C1 FLX58 PKON UP0.4';

    expect(msg.Type).toBe(AtsuMessageType.TakeoffPerformance);
    expect(msg.Direction).toBe(AtsuMessageDirection.Uplink);
    expect(msg.Station).toBe('COMPANY');

    const lines = msg.serialize(AtsuMessageSerializationFormat.FmsDisplay).split('\n');
    expect(lines[0]).toBe('{green}TO PERF UPLINK{end}');
    expect(lines[1]).toBe('{green}EGLL RWY 27R{end}');
    expect(lines[2]).toBe('{green}OPT1 C1 FLX58 PKON UP0.4{end}');
    expect(lines[3]).toBe('{white}------------------------{end}');
    expect(msg.serialize(AtsuMessageSerializationFormat.Printer)).toBe(msg.Message);
  });

  it('deserializes plain event-bus payload back into a TakeoffPerformanceMessage', () => {
    const hydrated = TakeoffPerformanceMessage.deserialize({
      Type: AtsuMessageType.TakeoffPerformance,
      Direction: AtsuMessageDirection.Uplink,
      Station: 'COMPANY',
      Message: 'TO PERF UPLINK\nV1 142 VR 145 V2 149',
    });
    expect(hydrated).toBeInstanceOf(TakeoffPerformanceMessage);
    expect(hydrated.serialize(AtsuMessageSerializationFormat.FmsDisplay)).toContain('{green}TO PERF UPLINK{end}');
  });
});
