//  Copyright (c) 2023 FlyByWire Simulations
//  SPDX-License-Identifier: GPL-3.0

import {
  AtsuStatusCodes,
  AtisType,
  FreetextMessage,
  TakeoffDataRequestMessage,
  TakeoffDataUplinkMessage,
  TakeoffPerformanceMessage,
  WeatherMessage,
  WindUplinkMessage,
  WindRequestMessage,
} from '../../../common/src';

export interface AocFmsMessages {
  aocResetData: boolean;

  aocRequestSentToGround: number;
  aocWeatherResponse: { requestId: number; data: [AtsuStatusCodes, WeatherMessage] };

  aocSystemStatus: AtsuStatusCodes;
  aocTransmissionResponse: { requestId: number; status: AtsuStatusCodes };

  aocResynchronizeWeatherMessage: WeatherMessage;
  aocResynchronizeFreetextMessage: FreetextMessage;
  aocResynchronizeTakeoffPerformanceMessage: TakeoffPerformanceMessage;
  // FIXME when sending the object via the event bus, the prototype is lost, so AtsuMessage methods are not available anymores
  aocPrintMessage: string;
  aocDeleteMessage: number;

  aocWindsResponse: { requestId: number; data: [AtsuStatusCodes, WindUplinkMessage | null] };
  aocTakeoffDataResponse: { requestId: number; data: [AtsuStatusCodes, TakeoffDataUplinkMessage | null] };
}

export interface FmsAocMessages {
  aocSendFreetextMessage: { message: FreetextMessage; requestId: number };
  aocRequestAtis: { icao: string; type: AtisType; requestId: number };
  aocRequestWeather: { icaos: string[]; requestMetar: boolean; requestId: number };
  aocRegisterWeatherMessages: WeatherMessage[];
  aocRegisterFreetextMessages: FreetextMessage[];
  aocMessageRead: number;
  aocRemoveMessage: number;
  aocRequestWinds: WindRequestMessage & { requestId: number };
  aocRequestTakeoffData: TakeoffDataRequestMessage & { requestId: number };
}
