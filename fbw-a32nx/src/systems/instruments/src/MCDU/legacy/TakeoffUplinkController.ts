// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import {
  isTakeoffUplinkWeightStale,
  normalizeRunwayIdent,
  TakeoffPerformanceUplink,
  TakeoffPerformanceUplinkState,
  TakeoffUplinkValidationError,
  validateTakeoffPerformanceUplink,
} from '@flybywiresim/fbw-sdk';
import { FlightPlanIndex } from '../../../../fmgc/src/flightplanning/FlightPlanManager';
import { McduMessage, NXSystemMessages, TypeIIMessage } from '../messages/NXSystemMessages';

export interface TakeoffUplinkHost {
  getFlightPlan(forPlan: FlightPlanIndex): {
    originAirport?: { ident: string };
    originRunway?: { ident: string };
  } | null;
  isPreflightPhase(): boolean;
  setV1Speed(speed: number, forPlan: FlightPlanIndex): void;
  setVrSpeed(speed: number, forPlan: FlightPlanIndex): void;
  setV2Speed(speed: number, forPlan: FlightPlanIndex): void;
  clearUnconfirmedTakeoffSpeeds(): void;
  setTakeoffFlaps(flaps: 1 | 2 | 3, forPlan: FlightPlanIndex): void;
  setTakeoffTrim(ths: number, forPlan: FlightPlanIndex): void;
  setFlexTakeoffTemperature(flex: number | null, forPlan: FlightPlanIndex): void;
  markFlexChecked(): void;
  setScratchpadMessage(message: McduMessage): void;
  addMessageToQueue(message: TypeIIMessage, isResolvedOverride?: (mcdu: any) => boolean): void;
  removeMessageFromQueue(text: string): void;
  registerAocTakeoffMessage(uplink: TakeoffPerformanceUplink): void;
  refreshTakeoffPageIfOpen(): void;
  publishUplinkState(state: TakeoffPerformanceUplinkState): void;
}

export class TakeoffUplinkController {
  public static readonly DELIVERY_DELAY_MS = 2500;

  private pendingUplink: TakeoffPerformanceUplink | null = null;
  private insertedUplink: TakeoffPerformanceUplink | null = null;
  private lastAlertedTowKg: number | null = null;
  private runwayStaleNotified = false;
  private deliveryTimeout: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly host: TakeoffUplinkHost) {}

  public getPendingUplink(): TakeoffPerformanceUplink | null {
    return this.pendingUplink;
  }

  public hasPendingUplink(): boolean {
    return this.pendingUplink !== null;
  }

  public handleIncomingUplink(uplink: TakeoffPerformanceUplink): void {
    if (this.deliveryTimeout !== null) {
      clearTimeout(this.deliveryTimeout);
      this.deliveryTimeout = null;
    }

    this.host.publishUplinkState({ status: 'PENDING', uplinkId: uplink.id });
    this.deliveryTimeout = setTimeout(() => {
      this.deliveryTimeout = null;
      this.receiveUplink(uplink);
    }, TakeoffUplinkController.DELIVERY_DELAY_MS);
  }

  private receiveUplink(uplink: TakeoffPerformanceUplink): void {
    this.pendingUplink = uplink;
    this.host.publishUplinkState({ status: 'READY', uplinkId: uplink.id });
    this.host.addMessageToQueue(NXSystemMessages.toDataUplink, () => this.pendingUplink?.id !== uplink.id);
    this.host.registerAocTakeoffMessage(uplink);
    this.host.refreshTakeoffPageIfOpen();
  }

  public reject(): void {
    const uplinkId = this.pendingUplink?.id;
    this.pendingUplink = null;
    this.host.removeMessageFromQueue(NXSystemMessages.toDataUplink.text);
    this.host.publishUplinkState({ status: 'IDLE', uplinkId });
  }

  public tryInsert(forPlan: FlightPlanIndex): boolean {
    const uplink = this.pendingUplink;
    const plan = this.host.getFlightPlan(forPlan);
    if (!uplink || !plan) {
      this.host.setScratchpadMessage(NXSystemMessages.notAllowed);
      return false;
    }

    const validation = validateTakeoffPerformanceUplink(uplink, {
      isPreflightPhase: this.host.isPreflightPhase(),
      originAirportIcao: plan.originAirport?.ident,
      originRunwayIdent: plan.originRunway?.ident,
    });

    if (!validation.valid) {
      switch (validation.reason) {
        case TakeoffUplinkValidationError.NotAllowedInFlightPhase:
          this.host.setScratchpadMessage(NXSystemMessages.notAllowed);
          break;
        case TakeoffUplinkValidationError.AirportMismatch:
        case TakeoffUplinkValidationError.RunwayMismatch:
          this.host.setScratchpadMessage(NXSystemMessages.rwyToDataMismatch);
          break;
        default:
          this.host.setScratchpadMessage(NXSystemMessages.entryOutOfRange);
          break;
      }
      return false;
    }

    this.host.setV1Speed(uplink.v1, forPlan);
    this.host.setVrSpeed(uplink.vr, forPlan);
    this.host.setV2Speed(uplink.v2, forPlan);
    if (forPlan === FlightPlanIndex.Active) {
      this.host.clearUnconfirmedTakeoffSpeeds();
    }

    this.host.setTakeoffFlaps(uplink.flapsConfig, forPlan);
    if (uplink.thsTrim !== null) {
      this.host.setTakeoffTrim(uplink.thsTrim, forPlan);
    }

    // Match setPerfTOFlexTemp's 0 -> 0.1 sentinel convention so flex 0°C is distinguished from unset.
    const flexValue = uplink.flexTempC !== null ? (uplink.flexTempC === 0 ? 0.1 : uplink.flexTempC) : null;
    this.host.setFlexTakeoffTemperature(flexValue, forPlan);
    if (forPlan === FlightPlanIndex.Active) {
      this.host.markFlexChecked();
    }

    this.host.removeMessageFromQueue(NXSystemMessages.checkToData.text);
    this.host.removeMessageFromQueue(NXSystemMessages.toDataUplink.text);

    this.insertedUplink = uplink;
    this.lastAlertedTowKg = null;
    this.runwayStaleNotified = false;
    this.pendingUplink = null;
    this.host.publishUplinkState({ status: 'INSERTED', uplinkId: uplink.id });

    return true;
  }

  public onRunwayChanged(newRunwayIdent: string, hadPreviousRunway: boolean): void {
    if (!this.insertedUplink || !this.host.isPreflightPhase()) {
      return;
    }

    const matches = normalizeRunwayIdent(newRunwayIdent) === normalizeRunwayIdent(this.insertedUplink.runwayIdent);
    if (!matches && !this.runwayStaleNotified) {
      this.runwayStaleNotified = true;
      this.host.publishUplinkState({ status: 'STALE', uplinkId: this.insertedUplink.id });
      if (!hadPreviousRunway) {
        this.host.addMessageToQueue(NXSystemMessages.checkToData);
      }
    }
  }

  public onTakeoffWeightChanged(currentTowKg: number | null): void {
    if (!this.insertedUplink || !this.host.isPreflightPhase() || currentTowKg === null) {
      return;
    }

    if (isTakeoffUplinkWeightStale(this.insertedUplink.towKg, currentTowKg)) {
      const shouldAlert =
        this.lastAlertedTowKg === null || isTakeoffUplinkWeightStale(this.lastAlertedTowKg, currentTowKg);
      if (shouldAlert) {
        this.lastAlertedTowKg = currentTowKg;
        this.host.addMessageToQueue(NXSystemMessages.checkToData);
        this.host.publishUplinkState({ status: 'STALE', uplinkId: this.insertedUplink.id });
      }
    } else if (this.lastAlertedTowKg !== null) {
      this.lastAlertedTowKg = null;
      if (!this.runwayStaleNotified) {
        this.host.publishUplinkState({ status: 'INSERTED', uplinkId: this.insertedUplink.id });
      }
    }
  }

  public onManualTakeoffDataEdited(forPlan: FlightPlanIndex): void {
    if (forPlan !== FlightPlanIndex.Active || !this.insertedUplink) {
      return;
    }

    const uplinkId = this.insertedUplink.id;
    this.insertedUplink = null;
    this.lastAlertedTowKg = null;
    this.runwayStaleNotified = false;
    this.host.publishUplinkState({ status: 'IDLE', uplinkId });
  }

  public reset(): void {
    if (this.deliveryTimeout !== null) {
      clearTimeout(this.deliveryTimeout);
      this.deliveryTimeout = null;
    }
    this.pendingUplink = null;
    this.insertedUplink = null;
    this.lastAlertedTowKg = null;
    this.runwayStaleNotified = false;
    this.host.publishUplinkState({ status: 'IDLE' });
  }
}
