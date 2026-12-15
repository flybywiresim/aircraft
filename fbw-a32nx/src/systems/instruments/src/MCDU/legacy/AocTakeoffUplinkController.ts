// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import {
  isTakeoffUplinkWeightStale,
  normalizeRunwayIdent,
  RunwayCondition,
  TakeoffAntiIceSetting,
  TakeoffDataRequestMessage,
  TakeoffDataUplinkMessage,
  TakeoffDataUplinkOption,
  TakeoffUplinkValidationError,
  Units,
  validateTakeoffDataOption,
} from '@flybywiresim/fbw-sdk';
import { AtsuStatusCodes } from '@datalink/common';
import { FlightPlanIndex } from '../../../../fmgc/src/flightplanning/FlightPlanManager';
import { Keypad } from './A320_Neo_CDU_Keypad';
import { McduMessage, NXSystemMessages, TypeIIMessage } from '../messages/NXSystemMessages';

export type TakeoffRequestStatus = 'IDLE' | 'SENDING' | 'PENDING_RESPONSE';

export interface TakeoffRequestDraft {
  toShiftMeters: number;
  towKgOverride: number | null;
  cgPercentOverride: number | null;
  windDirectionOverride: number | undefined;
  windSpeedKtsOverride: number | null;
  oatCOverride: number | null;
  qnhHpaOverride: number | null;
  flapsConfig: 1 | 2 | 3 | null;
  packsOn: boolean;
  antiIce: TakeoffAntiIceSetting;
  runwayCondition: RunwayCondition;
}

export interface ResolvedTakeoffRequestValues {
  airportIcao: string;
  runwayIdent: string;
  runwayLengthMeters: number;
  runwayBearing: number;
  runwaySlopePercent: number;
  runwayElevationFt: number;
  toShiftMeters: number;
  towKg: number | null;
  towIsPilotEntered: boolean;
  cgPercent: number | null;
  cgIsPilotEntered: boolean;
  windDirection: number | undefined;
  windSpeedKts: number;
  windIsPilotEntered: boolean;
  oatC: number;
  oatIsPilotEntered: boolean;
  qnhHpa: number;
  qnhIsPilotEntered: boolean;
  flapsConfig: 1 | 2 | 3 | null;
  packsOn: boolean;
  antiIce: TakeoffAntiIceSetting;
  runwayCondition: RunwayCondition;
}

export interface AocTakeoffFlightPlanLike {
  originAirport?: { ident: string; location?: { alt?: number } };
  originRunway?: {
    ident: string;
    length: number;
    magneticBearing: number;
    gradient: number;
    magVar: number | null;
    thresholdLocation?: { alt?: number };
  };
}

export interface AocTakeoffUplinkHost {
  getFlightPlan(forPlan: FlightPlanIndex): AocTakeoffFlightPlanLike | null;
  isPreflightPhase(): boolean;
  getTakeoffWeightKg(forPlan: FlightPlanIndex): number | null;
  getTakeoffCgPercent(forPlan: FlightPlanIndex): number | null;
  getAmbientOatC(): number;
  getAmbientQnhHpa(): number;
  getAmbientWind(): { directionMag: number; speedKts: number };
  requestTakeoffData(
    request: TakeoffDataRequestMessage,
    sentCallback: () => void,
  ): Promise<[AtsuStatusCodes, TakeoffDataUplinkMessage | null]>;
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
  refreshTakeoffUplinkPages(): void;
}

function createInitialDraft(): TakeoffRequestDraft {
  return {
    toShiftMeters: 0,
    towKgOverride: null,
    cgPercentOverride: null,
    windDirectionOverride: undefined,
    windSpeedKtsOverride: null,
    oatCOverride: null,
    qnhHpaOverride: null,
    flapsConfig: null,
    packsOn: true,
    antiIce: TakeoffAntiIceSetting.Off,
    runwayCondition: RunwayCondition.Dry,
  };
}

export class AocTakeoffUplinkController {
  private draft: TakeoffRequestDraft = createInitialDraft();
  private requestStatus: TakeoffRequestStatus = 'IDLE';
  private activeRequestToken = 0;

  private pendingUplink: TakeoffDataUplinkMessage | null = null;
  private insertedOption: TakeoffDataUplinkOption | null = null;
  private lastAlertedTowKg: number | null = null;
  private runwayStaleNotified = false;

  constructor(private readonly host: AocTakeoffUplinkHost) {}

  public getRequestStatus(): TakeoffRequestStatus {
    return this.requestStatus;
  }

  public isRequestPending(): boolean {
    return this.requestStatus !== 'IDLE';
  }

  public getPendingUplink(): TakeoffDataUplinkMessage | null {
    return this.pendingUplink;
  }

  public hasPendingUplink(): boolean {
    return this.pendingUplink !== null && this.pendingUplink.options.length > 0;
  }

  public getResolvedRequestValues(forPlan: FlightPlanIndex): ResolvedTakeoffRequestValues | null {
    const plan = this.host.getFlightPlan(forPlan);
    if (!plan?.originAirport || !plan?.originRunway) {
      return null;
    }

    const rwy = plan.originRunway;
    const airportIcao = plan.originAirport.ident.trim().toUpperCase();
    const runwayIdent = normalizeRunwayIdent(rwy.ident);
    const runwayElevationFt = rwy.thresholdLocation?.alt ?? plan.originAirport.location?.alt ?? 0;
    const runwaySlopePercent = Number.isFinite(rwy.gradient) ? Math.tan((rwy.gradient * Math.PI) / 180) * 100 : 0;

    const autoTowKg = this.host.getTakeoffWeightKg(forPlan);
    const towKg = this.draft.towKgOverride ?? autoTowKg;
    const autoCg = this.host.getTakeoffCgPercent(forPlan);
    const cgPercent = this.draft.cgPercentOverride ?? autoCg;

    const ambientWind = this.host.getAmbientWind();
    const windIsPilotEntered = this.draft.windSpeedKtsOverride !== null;
    const windDirection = windIsPilotEntered ? this.draft.windDirectionOverride : ambientWind.directionMag;
    const windSpeedKts = windIsPilotEntered ? this.draft.windSpeedKtsOverride : ambientWind.speedKts;

    const oatC = this.draft.oatCOverride ?? this.host.getAmbientOatC();
    const qnhHpa = this.draft.qnhHpaOverride ?? this.host.getAmbientQnhHpa();

    return {
      airportIcao,
      runwayIdent,
      runwayLengthMeters: rwy.length,
      runwayBearing: rwy.magneticBearing,
      runwaySlopePercent,
      runwayElevationFt,
      toShiftMeters: this.draft.toShiftMeters,
      towKg,
      towIsPilotEntered: this.draft.towKgOverride !== null,
      cgPercent,
      cgIsPilotEntered: this.draft.cgPercentOverride !== null,
      windDirection,
      windSpeedKts,
      windIsPilotEntered,
      oatC,
      oatIsPilotEntered: this.draft.oatCOverride !== null,
      qnhHpa,
      qnhIsPilotEntered: this.draft.qnhHpaOverride !== null,
      flapsConfig: this.draft.flapsConfig,
      packsOn: this.draft.packsOn,
      antiIce: this.draft.antiIce,
      runwayCondition: this.draft.runwayCondition,
    };
  }

  private ensureEditable(): boolean {
    if (this.isRequestPending() || !this.host.isPreflightPhase()) {
      this.host.setScratchpadMessage(NXSystemMessages.notAllowed);
      return false;
    }
    return true;
  }

  public trySetDraftToShift(input: string, forPlan: FlightPlanIndex, usingMetric: boolean): boolean {
    if (!this.ensureEditable()) {
      return false;
    }
    if (input === Keypad.clrValue) {
      this.draft.toShiftMeters = 0;
      return true;
    }

    const plan = this.host.getFlightPlan(forPlan);
    const rwyLength = plan?.originRunway?.length ?? 9999;
    const maxDigits = usingMetric ? 4 : 5;
    if (!new RegExp(`^\\d{1,${maxDigits}}$`).test(input)) {
      this.host.setScratchpadMessage(NXSystemMessages.formatError);
      return false;
    }

    const valUser = parseInt(input, 10);
    const maxUser = Math.floor(usingMetric ? rwyLength : Units.metreToFoot(rwyLength));
    if (!Number.isFinite(valUser) || valUser < 0 || valUser >= maxUser) {
      this.host.setScratchpadMessage(NXSystemMessages.entryOutOfRange);
      return false;
    }

    this.draft.toShiftMeters = Math.round(usingMetric ? valUser : Units.footToMetre(valUser));
    return true;
  }

  public trySetDraftTowCg(input: string, usingMetric: boolean): boolean {
    if (!this.ensureEditable()) {
      return false;
    }
    if (input === Keypad.clrValue) {
      this.draft.towKgOverride = null;
      this.draft.cgPercentOverride = null;
      return true;
    }

    const parts = input.split('/');
    if (parts.length > 2) {
      this.host.setScratchpadMessage(NXSystemMessages.formatError);
      return false;
    }

    const [towStr, cgStr] = parts;
    let newTowKg: number | undefined;
    let newCg: number | undefined;

    if (towStr && towStr.length > 0) {
      if (!/^\d{1,3}(\.\d)?$/.test(towStr)) {
        this.host.setScratchpadMessage(NXSystemMessages.formatError);
        return false;
      }
      const towTonnesOrKl = parseFloat(towStr);
      const towKg = usingMetric ? towTonnesOrKl * 1000 : Units.poundToKilogram(towTonnesOrKl * 1000);
      if (!Number.isFinite(towKg) || towKg < 35000 || towKg > 85000) {
        this.host.setScratchpadMessage(NXSystemMessages.entryOutOfRange);
        return false;
      }
      newTowKg = Math.round(towKg);
    }

    if (cgStr !== undefined && cgStr.length > 0) {
      if (!/^\d{1,2}(\.\d)?$/.test(cgStr)) {
        this.host.setScratchpadMessage(NXSystemMessages.formatError);
        return false;
      }
      const cg = parseFloat(cgStr);
      if (!Number.isFinite(cg) || cg < 10 || cg > 45) {
        this.host.setScratchpadMessage(NXSystemMessages.entryOutOfRange);
        return false;
      }
      newCg = Number(cg.toFixed(1));
    }

    if (newTowKg === undefined && newCg === undefined) {
      this.host.setScratchpadMessage(NXSystemMessages.formatError);
      return false;
    }

    if (newTowKg !== undefined) {
      this.draft.towKgOverride = newTowKg;
    }
    if (newCg !== undefined) {
      this.draft.cgPercentOverride = newCg;
    }
    return true;
  }

  public trySetDraftWind(input: string): boolean {
    if (!this.ensureEditable()) {
      return false;
    }
    if (input === Keypad.clrValue) {
      this.draft.windDirectionOverride = undefined;
      this.draft.windSpeedKtsOverride = null;
      return true;
    }

    const trimmed = input.trim().toUpperCase();
    if (trimmed === '0') {
      this.draft.windDirectionOverride = undefined;
      this.draft.windSpeedKtsOverride = 0;
      return true;
    }

    const dirSpdMatch = /^(\d{3})\/(\d{1,2})$/.exec(trimmed);
    if (dirSpdMatch) {
      const dir = parseInt(dirSpdMatch[1], 10);
      const spd = parseInt(dirSpdMatch[2], 10);
      if (dir > 360 || spd > 99) {
        this.host.setScratchpadMessage(NXSystemMessages.entryOutOfRange);
        return false;
      }
      this.draft.windDirectionOverride = dir === 360 ? 0 : dir;
      this.draft.windSpeedKtsOverride = spd;
      return true;
    }

    const compMatch = /^(HD|TL|H|T|\+|-)(\d{1,2})$/.exec(trimmed);
    if (compMatch) {
      const sign = compMatch[1] === 'TL' || compMatch[1] === 'T' || compMatch[1] === '-' ? -1 : 1;
      const mag = parseInt(compMatch[2], 10);
      if (mag > 60) {
        this.host.setScratchpadMessage(NXSystemMessages.entryOutOfRange);
        return false;
      }
      this.draft.windDirectionOverride = undefined;
      this.draft.windSpeedKtsOverride = sign * mag;
      return true;
    }

    this.host.setScratchpadMessage(NXSystemMessages.formatError);
    return false;
  }

  public trySetDraftOat(input: string): boolean {
    if (!this.ensureEditable()) {
      return false;
    }
    if (input === Keypad.clrValue) {
      this.draft.oatCOverride = null;
      return true;
    }
    if (!/^[+-]?\d{1,2}$/.test(input)) {
      this.host.setScratchpadMessage(NXSystemMessages.formatError);
      return false;
    }
    const oat = parseInt(input, 10);
    if (!Number.isFinite(oat) || oat < -60 || oat > 60) {
      this.host.setScratchpadMessage(NXSystemMessages.entryOutOfRange);
      return false;
    }
    this.draft.oatCOverride = oat;
    return true;
  }

  public trySetDraftQnh(input: string): boolean {
    if (!this.ensureEditable()) {
      return false;
    }
    if (input === Keypad.clrValue) {
      this.draft.qnhHpaOverride = null;
      return true;
    }

    if (/^\d{3,4}$/.test(input)) {
      const hpa = parseInt(input, 10);
      if (hpa < 800 || hpa > 1200) {
        this.host.setScratchpadMessage(NXSystemMessages.entryOutOfRange);
        return false;
      }
      this.draft.qnhHpaOverride = hpa;
      return true;
    }

    if (/^\d{2}\.\d{2}$/.test(input)) {
      const inHg = parseFloat(input);
      const hpa = Units.inchOfMercuryToHectopascal(inHg);
      if (hpa < 800 || hpa > 1200) {
        this.host.setScratchpadMessage(NXSystemMessages.entryOutOfRange);
        return false;
      }
      this.draft.qnhHpaOverride = Math.round(hpa);
      return true;
    }

    this.host.setScratchpadMessage(NXSystemMessages.formatError);
    return false;
  }

  public trySetDraftFlaps(input: string): boolean {
    if (!this.ensureEditable()) {
      return false;
    }
    if (input === Keypad.clrValue || input.toUpperCase() === 'OPT') {
      this.draft.flapsConfig = null;
      return true;
    }
    if (input === '') {
      const order: (1 | 2 | 3 | null)[] = [null, 1, 2, 3];
      const idx = order.indexOf(this.draft.flapsConfig);
      this.draft.flapsConfig = order[(idx + 1) % order.length];
      return true;
    }
    if (input === '1' || input === '2' || input === '3') {
      this.draft.flapsConfig = parseInt(input, 10) as 1 | 2 | 3;
      return true;
    }
    this.host.setScratchpadMessage(NXSystemMessages.entryOutOfRange);
    return false;
  }

  public toggleDraftRunwayCondition(): boolean {
    if (!this.ensureEditable()) {
      return false;
    }
    this.draft.runwayCondition =
      this.draft.runwayCondition === RunwayCondition.Dry ? RunwayCondition.Wet : RunwayCondition.Dry;
    return true;
  }

  public toggleDraftPacks(): boolean {
    if (!this.ensureEditable()) {
      return false;
    }
    this.draft.packsOn = !this.draft.packsOn;
    return true;
  }

  public cycleDraftAntiIce(): boolean {
    if (!this.ensureEditable()) {
      return false;
    }
    if (this.draft.antiIce === TakeoffAntiIceSetting.Off) {
      this.draft.antiIce = TakeoffAntiIceSetting.Engine;
    } else if (this.draft.antiIce === TakeoffAntiIceSetting.Engine) {
      this.draft.antiIce = TakeoffAntiIceSetting.EngineWing;
    } else {
      this.draft.antiIce = TakeoffAntiIceSetting.Off;
    }
    return true;
  }

  public async sendRequest(forPlan: FlightPlanIndex): Promise<boolean> {
    if (!this.ensureEditable()) {
      return false;
    }

    const values = this.getResolvedRequestValues(forPlan);
    if (!values || values.towKg === null || !Number.isFinite(values.towKg)) {
      this.host.setScratchpadMessage(NXSystemMessages.initializeWeightOrCg);
      return false;
    }

    const request: TakeoffDataRequestMessage = {
      airportIcao: values.airportIcao,
      runwayIdent: values.runwayIdent,
      runwayLengthMeters: values.runwayLengthMeters,
      runwayBearing: values.runwayBearing,
      runwaySlopePercent: values.runwaySlopePercent,
      runwayElevationFt: values.runwayElevationFt,
      toShiftMeters: values.toShiftMeters,
      towKg: values.towKg,
      cgPercent: values.cgPercent ?? undefined,
      forwardCg: values.cgPercent !== null ? values.cgPercent < 27 : false,
      windDirection: values.windDirection,
      windSpeedKts: values.windSpeedKts,
      oatC: values.oatC,
      qnhHpa: values.qnhHpa,
      flapsConfig: values.flapsConfig,
      packsOn: values.packsOn,
      antiIce: values.antiIce,
      runwayCondition: values.runwayCondition,
    };

    const token = ++this.activeRequestToken;
    this.requestStatus = 'SENDING';
    this.host.refreshTakeoffUplinkPages();

    try {
      const [status, uplink] = await this.host.requestTakeoffData(request, () => {
        if (this.activeRequestToken === token) {
          this.requestStatus = 'PENDING_RESPONSE';
          this.host.refreshTakeoffUplinkPages();
        }
      });

      if (this.activeRequestToken !== token) {
        return false;
      }

      this.requestStatus = 'IDLE';

      if (status !== AtsuStatusCodes.Ok || !uplink) {
        this.host.setScratchpadMessage(
          status === AtsuStatusCodes.ComFailed ? NXSystemMessages.comUnavailable : NXSystemMessages.noAnswerToRequest,
        );
        this.host.refreshTakeoffUplinkPages();
        return false;
      }

      if (uplink.options.length === 0) {
        this.host.addMessageToQueue(NXSystemMessages.invalidToDataUplk);
        this.host.refreshTakeoffUplinkPages();
        return false;
      }

      this.pendingUplink = uplink;
      this.host.addMessageToQueue(NXSystemMessages.toDataUplink, () => this.pendingUplink?.id !== uplink.id);
      this.host.refreshTakeoffUplinkPages();
      return true;
    } catch {
      if (this.activeRequestToken === token) {
        this.requestStatus = 'IDLE';
        this.host.setScratchpadMessage(NXSystemMessages.comUnavailable);
        this.host.refreshTakeoffUplinkPages();
      }
      return false;
    }
  }

  public reject(): void {
    this.pendingUplink = null;
    this.host.removeMessageFromQueue(NXSystemMessages.toDataUplink.text);
  }

  public tryInsertOption(forPlan: FlightPlanIndex, optionIndex: number): boolean {
    const uplink = this.pendingUplink;
    const option = uplink?.options[optionIndex];
    const plan = this.host.getFlightPlan(forPlan);
    if (!uplink || !option || !plan) {
      this.host.setScratchpadMessage(NXSystemMessages.notAllowed);
      return false;
    }

    const validation = validateTakeoffDataOption(option, {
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

    this.host.setV1Speed(option.v1, forPlan);
    this.host.setVrSpeed(option.vr, forPlan);
    this.host.setV2Speed(option.v2, forPlan);
    if (forPlan === FlightPlanIndex.Active) {
      this.host.clearUnconfirmedTakeoffSpeeds();
    }

    this.host.setTakeoffFlaps(option.flapsConfig, forPlan);
    if (option.thsTrim !== null) {
      this.host.setTakeoffTrim(option.thsTrim, forPlan);
    }

    // Match setPerfTOFlexTemp's 0 -> 0.1 sentinel convention so flex 0°C is distinguished from unset.
    const flexValue = option.flexTempC !== null ? (option.flexTempC === 0 ? 0.1 : option.flexTempC) : null;
    this.host.setFlexTakeoffTemperature(flexValue, forPlan);
    if (forPlan === FlightPlanIndex.Active) {
      this.host.markFlexChecked();
    }

    this.host.removeMessageFromQueue(NXSystemMessages.checkToData.text);
    this.host.removeMessageFromQueue(NXSystemMessages.toDataUplink.text);

    this.insertedOption = option;
    this.lastAlertedTowKg = null;
    this.runwayStaleNotified = false;
    this.pendingUplink = null;

    return true;
  }

  public onRunwayChanged(newRunwayIdent: string, hadPreviousRunway: boolean): void {
    this.draft.toShiftMeters = 0;

    if (!this.insertedOption || !this.host.isPreflightPhase()) {
      return;
    }

    const matches = normalizeRunwayIdent(newRunwayIdent) === normalizeRunwayIdent(this.insertedOption.runwayIdent);
    if (!matches && !this.runwayStaleNotified) {
      this.runwayStaleNotified = true;
      if (!hadPreviousRunway) {
        this.host.addMessageToQueue(NXSystemMessages.checkToData);
      }
    }
  }

  public onTakeoffWeightChanged(currentTowKg: number | null): void {
    if (!this.insertedOption || !this.host.isPreflightPhase() || currentTowKg === null) {
      return;
    }

    if (isTakeoffUplinkWeightStale(this.insertedOption.towKg, currentTowKg)) {
      const shouldAlert =
        this.lastAlertedTowKg === null || isTakeoffUplinkWeightStale(this.lastAlertedTowKg, currentTowKg);
      if (shouldAlert) {
        this.lastAlertedTowKg = currentTowKg;
        this.host.addMessageToQueue(NXSystemMessages.checkToData);
      }
    } else if (this.lastAlertedTowKg !== null) {
      this.lastAlertedTowKg = null;
    }
  }

  public onManualTakeoffDataEdited(forPlan: FlightPlanIndex): void {
    if (forPlan !== FlightPlanIndex.Active || !this.insertedOption) {
      return;
    }
    this.insertedOption = null;
    this.lastAlertedTowKg = null;
    this.runwayStaleNotified = false;
  }

  public reset(): void {
    this.activeRequestToken++;
    this.draft = createInitialDraft();
    this.requestStatus = 'IDLE';
    this.pendingUplink = null;
    this.insertedOption = null;
    this.lastAlertedTowKg = null;
    this.runwayStaleNotified = false;
  }
}
