// @ts-strict-ignore
//  Copyright (c) 2023 FlyByWire Simulations
//  SPDX-License-Identifier: GPL-3.0

import { EventBus, EventSubscriber, Publisher } from '@microsoft/msfs-sdk';
import { AtcAocRouterMessages } from '../../router/src';
import {
  AtisType,
  AtsuMessage,
  AtsuMessageSerializationFormat,
  AtsuMessageType,
  AtsuStatusCodes,
  FreetextMessage,
  SimVarSources,
  TakeoffDataRequestMessage,
  TakeoffDataUplinkMessage,
  TakeoffPerformanceMessage,
  WeatherMessage,
  WindRequestMessage,
  WindUplinkMessage,
} from '../../common/src';
import { AocFmsMessages } from './databus/FmsBus';

export class DigitalOutputs {
  private requestId: number = 0;

  private subscriber: EventSubscriber<AtcAocRouterMessages> = null;

  private publisher: Publisher<AtcAocRouterMessages & AocFmsMessages> = null;

  private sendMessageCallbacks: ((requestId: number, code: AtsuStatusCodes) => boolean)[] = [];

  private requestSentCallbacks: ((requestId: number) => boolean)[] = [];

  private weatherResponseCallbacks: ((requestId: number, response: [AtsuStatusCodes, WeatherMessage]) => boolean)[] =
    [];

  private windRequestCallbacks: ((
    requestId: number,
    response: [AtsuStatusCodes, WindUplinkMessage | null],
  ) => boolean)[] = [];

  private takeoffDataRequestCallbacks: ((
    requestId: number,
    response: [AtsuStatusCodes, TakeoffDataUplinkMessage | null],
  ) => boolean)[] = [];

  constructor(
    private readonly bus: EventBus,
    private readonly synchronizedRouter: boolean,
  ) {
    this.subscriber = this.bus.getSubscriber<AtcAocRouterMessages>();
    this.publisher = this.bus.getPublisher<AtcAocRouterMessages & AocFmsMessages>();

    this.subscriber.on('routerSendMessageResponse').handle((response) => {
      this.sendMessageCallbacks.every((callback, index) => {
        if (callback(response.requestId, response.status)) {
          this.sendMessageCallbacks.splice(index, 1);
          return false;
        }
        return true;
      });
    });

    this.subscriber.on('routerRequestSent').handle((response) => {
      this.requestSentCallbacks.every((callback, index) => {
        if (callback(response)) {
          this.requestSentCallbacks.splice(index, 1);
          return false;
        }
        return true;
      });
    });

    this.subscriber.on('routerReceivedWeather').handle((response) => {
      this.weatherResponseCallbacks.every((callback, index) => {
        if (callback(response.requestId, response.response)) {
          this.weatherResponseCallbacks.splice(index, 1);
          return false;
        }
        return true;
      });
    });

    this.subscriber.on('routerReceivedWinds').handle((response) => {
      this.windRequestCallbacks.every((callback, index) => {
        if (callback(response.requestId, response.response)) {
          this.windRequestCallbacks.splice(index, 1);
          return false;
        }
        return true;
      });
    });

    this.subscriber.on('routerReceivedTakeoffData').handle((response) => {
      this.takeoffDataRequestCallbacks.every((callback, index) => {
        if (callback(response.requestId, response.response)) {
          this.takeoffDataRequestCallbacks.splice(index, 1);
          return false;
        }
        return true;
      });
    });
  }

  public powerDown(): void {
    this.publisher.pub('aocResetData', true, true, false);
  }

  public async sendMessage(message: FreetextMessage, force: boolean): Promise<AtsuStatusCodes> {
    return new Promise<AtsuStatusCodes>((resolve, _reject) => {
      const requestId = this.requestId++;
      this.publisher.pub('routerSendFreetextMessage', { requestId, message, force }, this.synchronizedRouter, false);
      this.sendMessageCallbacks.push((id: number, code: AtsuStatusCodes) => {
        if (id === requestId) resolve(code);
        return id === requestId;
      });
    });
  }

  public async receiveAtis(
    icao: string,
    type: AtisType,
    sentCallback: () => void,
  ): Promise<[AtsuStatusCodes, WeatherMessage]> {
    return new Promise<[AtsuStatusCodes, WeatherMessage]>((resolve, _reject) => {
      const requestId = this.requestId++;
      this.publisher.pub('routerRequestAtis', { requestId, icao, type }, this.synchronizedRouter, false);
      this.requestSentCallbacks.push((id: number) => {
        if (id === requestId) sentCallback();
        return id === requestId;
      });
      this.weatherResponseCallbacks.push((id, response) => {
        if (id === requestId) resolve(response);
        return requestId === id;
      });
    });
  }

  public async receiveMetar(icaos: string[], sentCallback: () => void): Promise<[AtsuStatusCodes, WeatherMessage]> {
    return new Promise<[AtsuStatusCodes, WeatherMessage]>((resolve, _reject) => {
      const requestId = this.requestId++;
      this.publisher.pub('routerRequestMetar', { requestId, icaos }, this.synchronizedRouter, false);
      this.requestSentCallbacks.push((id: number) => {
        if (id === requestId) sentCallback();
        return id === requestId;
      });
      this.weatherResponseCallbacks.push((id, response) => {
        if (id === requestId) resolve(response);
        return requestId === id;
      });
    });
  }

  public async receiveTaf(icaos: string[], sentCallback: () => void): Promise<[AtsuStatusCodes, WeatherMessage]> {
    return new Promise<[AtsuStatusCodes, WeatherMessage]>((resolve, _reject) => {
      const requestId = this.requestId++;
      this.publisher.pub('routerRequestTaf', { requestId, icaos }, this.synchronizedRouter, false);
      this.requestSentCallbacks.push((id: number) => {
        if (id === requestId) sentCallback();
        return id === requestId;
      });
      this.weatherResponseCallbacks.push((id, response) => {
        if (id === requestId) resolve(response);
        return requestId === id;
      });
    });
  }

  public sendAtsuSystemStatus(status: AtsuStatusCodes): void {
    this.publisher.pub('aocSystemStatus', status, true, false);
  }

  // FIXME when sending the object via the event bus, the prototype is lost, so AtsuMessage methods are not available anymores
  public sendPrintMessage(message: AtsuMessage): void {
    this.publisher.pub('aocPrintMessage', message.serialize(AtsuMessageSerializationFormat.Printer), true, false);
  }

  public deleteMessage(uid: number): void {
    this.publisher.pub('aocDeleteMessage', uid, true, false);
  }

  public resynchronizeAocMessage(message: AtsuMessage): void {
    if (message.Type === AtsuMessageType.Freetext) {
      this.publisher.pub('aocResynchronizeFreetextMessage', message as FreetextMessage, true, false);
    } else if (message.Type === AtsuMessageType.TakeoffPerformance) {
      this.publisher.pub(
        'aocResynchronizeTakeoffPerformanceMessage',
        message as TakeoffPerformanceMessage,
        true,
        false,
      );
    } else {
      this.publisher.pub('aocResynchronizeWeatherMessage', message as WeatherMessage, true, false);
    }
  }

  public setCompanyMessageCount(count: number): void {
    SimVar.SetSimVarValue(SimVarSources.companyMessageCount, 'number', count);
  }

  public requestWinds(
    request: WindRequestMessage,
    sentCallback: () => void,
  ): Promise<[AtsuStatusCodes, WindUplinkMessage | null]> {
    return new Promise<[AtsuStatusCodes, WindUplinkMessage | null]>((resolve, _reject) => {
      const requestId = this.requestId++;
      this.publisher.pub('routerRequestWinds', { ...request, requestId }, this.synchronizedRouter, false);
      this.requestSentCallbacks.push((id: number) => {
        if (id === requestId) sentCallback();
        return id === requestId;
      });
      this.windRequestCallbacks.push((id, response) => {
        if (id === requestId) resolve(response);
        return requestId === id;
      });
    });
  }

  public requestTakeoffData(
    request: TakeoffDataRequestMessage,
    sentCallback: () => void,
  ): Promise<[AtsuStatusCodes, TakeoffDataUplinkMessage | null]> {
    return new Promise<[AtsuStatusCodes, TakeoffDataUplinkMessage | null]>((resolve) => {
      const requestId = this.requestId++;
      this.publisher.pub('routerRequestTakeoffData', { ...request, requestId }, this.synchronizedRouter, false);
      this.requestSentCallbacks.push((id: number) => {
        if (id === requestId) sentCallback();
        return id === requestId;
      });
      this.takeoffDataRequestCallbacks.push((id, response) => {
        if (id === requestId) resolve(response);
        return requestId === id;
      });
    });
  }
}
