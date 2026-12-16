// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { AtsuMessage, AtsuMessageDirection, AtsuMessageSerializationFormat, AtsuMessageType } from './AtsuMessage';

export type {
  TakeoffDataRequestMessage,
  TakeoffDataRunwayRequest,
  TakeoffDataUplinkEntry,
  TakeoffDataUplinkMessage,
  TakeoffDataUplinkOption,
  TakeoffUplinkThrustType,
} from '../../../../shared/src/performance/takeoffUplink';

/**
 * Defines an AOC Takeoff Performance uplink message with line-preserved MCDU and printer formatting.
 */
export class TakeoffPerformanceMessage extends AtsuMessage {
  constructor() {
    super();
    this.Type = AtsuMessageType.TakeoffPerformance;
    this.Direction = AtsuMessageDirection.Uplink;
    this.Station = 'COMPANY';
  }

  public serialize(format: AtsuMessageSerializationFormat): string {
    if (
      format === AtsuMessageSerializationFormat.FmsDisplay ||
      format === AtsuMessageSerializationFormat.FmsDisplayMonitored
    ) {
      let message = '';
      this.Message.split('\n').forEach((line) => {
        message += `{green}${line.toUpperCase()}{end}\n`;
      });
      message += '{white}------------------------{end}\n';
      return message;
    }

    return this.Message;
  }

  public static deserialize(jsonData: Record<string, unknown> | TakeoffPerformanceMessage): TakeoffPerformanceMessage {
    const retval = new TakeoffPerformanceMessage();
    AtsuMessage.deserialize(jsonData, retval);
    return retval;
  }
}
