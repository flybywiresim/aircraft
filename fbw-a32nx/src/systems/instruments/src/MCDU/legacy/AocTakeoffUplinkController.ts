// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import {
  isTakeoffUplinkWeightStale,
  normalizeRunwayIdent,
  RunwayCondition,
  TakeoffAntiIceSetting,
  TakeoffDataRequestMessage,
  TakeoffDataRunwayRequest,
  TakeoffDataUplinkMessage,
  TakeoffDataUplinkOption,
  TakeoffUplinkThrustType,
  TakeoffUplinkValidationError,
  Units,
  validateTakeoffDataOption,
} from '@flybywiresim/fbw-sdk';
import { AtsuStatusCodes } from '@datalink/common';
import { FlightPlanIndex } from '../../../../fmgc/src/flightplanning/FlightPlanManager';
import { Keypad } from './A320_Neo_CDU_Keypad';
import { McduMessage, NXSystemMessages, TypeIIMessage } from '../messages/NXSystemMessages';

export type TakeoffRequestStatus = 'IDLE' | 'SENDING' | 'PENDING_RESPONSE';
export type TakeoffRequestPageIndex = 0 | 1;

export interface RunwayRequestDraft {
  runwayIdentOverride: string | null;
  toShiftMeters: number;
  towKgOverride: number | null;
  cgPercentOverride: number | null;
  oatCOverride: number | null;
  flapsConfig: 1 | 2 | 3 | null;
  packsOn: boolean;
  antiIce: TakeoffAntiIceSetting;
  runwayCondition: RunwayCondition;
}

/** Fields common between UPLINK TO DATA REQ Page 1 and Page 2 (QNH and wind). */
export interface SharedTakeoffRequestDraft {
  windDirectionOverride: number | undefined;
  windSpeedKtsOverride: number | null;
  qnhHpaOverride: number | null;
}

export interface TakeoffRunwayLike {
  ident: string;
  length: number;
  magneticBearing: number;
  gradient: number;
  magVar: number | null;
  thresholdLocation?: { alt?: number };
}

export interface AocTakeoffFlightPlanLike {
  originAirport?: { ident: string; location?: { alt?: number } };
  originRunway?: TakeoffRunwayLike;
  availableOriginRunways?: readonly TakeoffRunwayLike[];
}

export interface ResolvedTakeoffRequestPageValues {
  pageIndex: TakeoffRequestPageIndex;
  airportIcao: string | null;
  runwayIdent: string | null;
  runwayIsPilotOverride: boolean;
  runwayLengthMeters: number | null;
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
  /** Number of runways currently configured across pages 1/2 and 2/2 (0, 1, or 2). */
  configuredRunwayCount: number;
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

function createInitialRunwayDraft(): RunwayRequestDraft {
  return {
    runwayIdentOverride: null,
    toShiftMeters: 0,
    towKgOverride: null,
    cgPercentOverride: null,
    oatCOverride: null,
    flapsConfig: null,
    packsOn: true,
    antiIce: TakeoffAntiIceSetting.Off,
    runwayCondition: RunwayCondition.Dry,
  };
}

function createInitialSharedDraft(): SharedTakeoffRequestDraft {
  return {
    windDirectionOverride: undefined,
    windSpeedKtsOverride: null,
    qnhHpaOverride: null,
  };
}

export class AocTakeoffUplinkController {
  private runwayDrafts: [RunwayRequestDraft, RunwayRequestDraft] = [
    createInitialRunwayDraft(),
    createInitialRunwayDraft(),
  ];
  private sharedDraft: SharedTakeoffRequestDraft = createInitialSharedDraft();
  private activeReqPageIndex: TakeoffRequestPageIndex = 0;

  private requestStatus: TakeoffRequestStatus = 'IDLE';
  private activeRequestToken = 0;

  private pendingUplink: TakeoffDataUplinkMessage | null = null;
  private insertedOption: TakeoffDataUplinkOption | null = null;
  private lastAlertedTowKg: number | null = null;
  private runwayStaleNotified = false;

  constructor(private readonly host: AocTakeoffUplinkHost) {}

  public getActiveReqPageIndex(): TakeoffRequestPageIndex {
    return this.activeReqPageIndex;
  }

  public setActiveReqPageIndex(pageIndex: TakeoffRequestPageIndex): void {
    this.activeReqPageIndex = pageIndex;
  }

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
    return this.pendingUplink !== null && this.pendingUplink.entries.length > 0;
  }

  private getAvailableRunways(plan: AocTakeoffFlightPlanLike): TakeoffRunwayLike[] {
    if (plan.availableOriginRunways && plan.availableOriginRunways.length > 0) {
      return [...plan.availableOriginRunways].sort((a, b) => a.ident.localeCompare(b.ident));
    }
    return plan.originRunway ? [plan.originRunway] : [];
  }

  private findRunwayByIdent(plan: AocTakeoffFlightPlanLike, ident: string): TakeoffRunwayLike | undefined {
    const target = normalizeRunwayIdent(ident);
    if (!target) {
      return undefined;
    }
    return this.getAvailableRunways(plan).find((r) => normalizeRunwayIdent(r.ident) === target);
  }

  private resolveRunwayForPage(
    plan: AocTakeoffFlightPlanLike,
    pageIndex: TakeoffRequestPageIndex,
  ): { runway: TakeoffRunwayLike | undefined; isOverride: boolean } {
    const draft = this.runwayDrafts[pageIndex];
    if (draft.runwayIdentOverride !== null) {
      const found = this.findRunwayByIdent(plan, draft.runwayIdentOverride);
      if (found) {
        return { runway: found, isOverride: true };
      }
      // Clear stale override if origin airport changed
      this.runwayDrafts[pageIndex] = createInitialRunwayDraft();
    }

    if (pageIndex === 0) {
      return { runway: plan.originRunway, isOverride: false };
    }
    return { runway: undefined, isOverride: false };
  }

  public getResolvedRequestValues(
    forPlan: FlightPlanIndex,
    pageIndex: TakeoffRequestPageIndex = 0,
  ): ResolvedTakeoffRequestPageValues {
    const plan = this.host.getFlightPlan(forPlan);
    const airportIcao = plan?.originAirport?.ident?.trim().toUpperCase() ?? null;

    const rwy0 = plan ? this.resolveRunwayForPage(plan, 0) : { runway: undefined, isOverride: false };
    const rwy1 = plan ? this.resolveRunwayForPage(plan, 1) : { runway: undefined, isOverride: false };
    const configuredRunwayCount = (rwy0.runway ? 1 : 0) + (rwy1.runway ? 1 : 0);

    const resolved = pageIndex === 0 ? rwy0 : rwy1;
    const draft = this.runwayDrafts[pageIndex];

    const autoTowKg = this.host.getTakeoffWeightKg(forPlan);
    const towKg = draft.towKgOverride ?? autoTowKg;
    const autoCg = this.host.getTakeoffCgPercent(forPlan);
    const cgPercent = draft.cgPercentOverride ?? autoCg;

    const ambientWind = this.host.getAmbientWind();
    const windIsPilotEntered = this.sharedDraft.windSpeedKtsOverride !== null;
    const windDirection = windIsPilotEntered ? this.sharedDraft.windDirectionOverride : ambientWind.directionMag;
    const windSpeedKts = windIsPilotEntered ? this.sharedDraft.windSpeedKtsOverride : ambientWind.speedKts;

    const oatC = draft.oatCOverride ?? this.host.getAmbientOatC();
    const qnhHpa = this.sharedDraft.qnhHpaOverride ?? this.host.getAmbientQnhHpa();

    return {
      pageIndex,
      airportIcao,
      runwayIdent: resolved.runway ? normalizeRunwayIdent(resolved.runway.ident) : null,
      runwayIsPilotOverride: resolved.isOverride,
      runwayLengthMeters: resolved.runway ? resolved.runway.length : null,
      toShiftMeters: draft.toShiftMeters,
      towKg,
      towIsPilotEntered: draft.towKgOverride !== null,
      cgPercent,
      cgIsPilotEntered: draft.cgPercentOverride !== null,
      windDirection,
      windSpeedKts,
      windIsPilotEntered,
      oatC,
      oatIsPilotEntered: draft.oatCOverride !== null,
      qnhHpa,
      qnhIsPilotEntered: this.sharedDraft.qnhHpaOverride !== null,
      flapsConfig: draft.flapsConfig,
      packsOn: draft.packsOn,
      antiIce: draft.antiIce,
      runwayCondition: draft.runwayCondition,
      configuredRunwayCount,
    };
  }

  private ensureEditable(): boolean {
    if (this.isRequestPending() || !this.host.isPreflightPhase()) {
      this.host.setScratchpadMessage(NXSystemMessages.notAllowed);
      return false;
    }
    return true;
  }

  public trySetDraftRunway(input: string, pageIndex: TakeoffRequestPageIndex, forPlan: FlightPlanIndex): boolean {
    if (!this.ensureEditable()) {
      return false;
    }
    const plan = this.host.getFlightPlan(forPlan);
    if (!plan?.originAirport) {
      this.host.setScratchpadMessage(NXSystemMessages.notAllowed);
      return false;
    }

    if (input === Keypad.clrValue) {
      this.runwayDrafts[pageIndex] = createInitialRunwayDraft();
      return true;
    }

    const available = this.getAvailableRunways(plan);
    if (available.length === 0) {
      this.host.setScratchpadMessage(NXSystemMessages.notInDatabase);
      return false;
    }

    const applyRunwaySelection = (ident: string): void => {
      // Entering/changing a runway populates this page with default per-runway values (while keeping shared QNH & wind)
      this.runwayDrafts[pageIndex] = {
        ...createInitialRunwayDraft(),
        runwayIdentOverride: ident,
      };
    };

    if (input === '') {
      // Empty press cycles through available origin runways (on page 2, starts with first runway different from page 1)
      const current = this.resolveRunwayForPage(plan, pageIndex).runway;
      const otherRunwayIdent =
        pageIndex === 1 ? normalizeRunwayIdent(this.resolveRunwayForPage(plan, 0).runway?.ident) : undefined;

      if (!current) {
        const preferred = available.find((r) => normalizeRunwayIdent(r.ident) !== otherRunwayIdent) ?? available[0];
        applyRunwaySelection(normalizeRunwayIdent(preferred.ident));
        return true;
      }

      const curIdx = available.findIndex((r) => normalizeRunwayIdent(r.ident) === normalizeRunwayIdent(current.ident));
      const next = available[(curIdx + 1) % available.length];
      applyRunwaySelection(normalizeRunwayIdent(next.ident));
      return true;
    }

    const normalized = normalizeRunwayIdent(input);
    if (!/^\d{2}[LCRTABW]?$/.test(normalized)) {
      this.host.setScratchpadMessage(NXSystemMessages.formatError);
      return false;
    }

    const matched = this.findRunwayByIdent(plan, normalized);
    if (!matched) {
      this.host.setScratchpadMessage(NXSystemMessages.notInDatabase);
      return false;
    }

    applyRunwaySelection(normalizeRunwayIdent(matched.ident));
    return true;
  }

  public trySetDraftToShift(
    input: string,
    pageIndex: TakeoffRequestPageIndex,
    forPlan: FlightPlanIndex,
    usingMetric: boolean,
  ): boolean {
    if (!this.ensureEditable()) {
      return false;
    }
    const plan = this.host.getFlightPlan(forPlan);
    const resolved = plan ? this.resolveRunwayForPage(plan, pageIndex).runway : undefined;
    if (!resolved) {
      this.host.setScratchpadMessage(NXSystemMessages.notAllowed);
      return false;
    }

    const draft = this.runwayDrafts[pageIndex];
    if (input === Keypad.clrValue) {
      draft.toShiftMeters = 0;
      return true;
    }

    const maxDigits = usingMetric ? 4 : 5;
    if (!new RegExp(`^\\d{1,${maxDigits}}$`).test(input)) {
      this.host.setScratchpadMessage(NXSystemMessages.formatError);
      return false;
    }

    const valUser = parseInt(input, 10);
    const maxUser = Math.floor(usingMetric ? resolved.length : Units.metreToFoot(resolved.length));
    if (!Number.isFinite(valUser) || valUser < 0 || valUser >= maxUser) {
      this.host.setScratchpadMessage(NXSystemMessages.entryOutOfRange);
      return false;
    }

    draft.toShiftMeters = Math.round(usingMetric ? valUser : Units.footToMetre(valUser));
    return true;
  }

  public trySetDraftTowCg(
    input: string,
    pageIndex: TakeoffRequestPageIndex,
    forPlan: FlightPlanIndex,
    usingMetric: boolean,
  ): boolean {
    if (!this.ensureEditable()) {
      return false;
    }
    const plan = this.host.getFlightPlan(forPlan);
    if (!plan || !this.resolveRunwayForPage(plan, pageIndex).runway) {
      this.host.setScratchpadMessage(NXSystemMessages.notAllowed);
      return false;
    }

    const draft = this.runwayDrafts[pageIndex];
    if (input === Keypad.clrValue) {
      draft.towKgOverride = null;
      draft.cgPercentOverride = null;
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
      draft.towKgOverride = newTowKg;
    }
    if (newCg !== undefined) {
      draft.cgPercentOverride = newCg;
    }
    return true;
  }

  public trySetDraftWind(input: string): boolean {
    if (!this.ensureEditable()) {
      return false;
    }
    if (input === Keypad.clrValue) {
      this.sharedDraft.windDirectionOverride = undefined;
      this.sharedDraft.windSpeedKtsOverride = null;
      return true;
    }

    const trimmed = input.trim().toUpperCase();
    if (trimmed === '0') {
      this.sharedDraft.windDirectionOverride = undefined;
      this.sharedDraft.windSpeedKtsOverride = 0;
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
      this.sharedDraft.windDirectionOverride = dir === 360 ? 0 : dir;
      this.sharedDraft.windSpeedKtsOverride = spd;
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
      this.sharedDraft.windDirectionOverride = undefined;
      this.sharedDraft.windSpeedKtsOverride = sign * mag;
      return true;
    }

    this.host.setScratchpadMessage(NXSystemMessages.formatError);
    return false;
  }

  public trySetDraftOat(input: string, pageIndex: TakeoffRequestPageIndex, forPlan: FlightPlanIndex): boolean {
    if (!this.ensureEditable()) {
      return false;
    }
    const plan = this.host.getFlightPlan(forPlan);
    if (!plan || !this.resolveRunwayForPage(plan, pageIndex).runway) {
      this.host.setScratchpadMessage(NXSystemMessages.notAllowed);
      return false;
    }

    const draft = this.runwayDrafts[pageIndex];
    if (input === Keypad.clrValue) {
      draft.oatCOverride = null;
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
    draft.oatCOverride = oat;
    return true;
  }

  public trySetDraftQnh(input: string): boolean {
    if (!this.ensureEditable()) {
      return false;
    }
    if (input === Keypad.clrValue) {
      this.sharedDraft.qnhHpaOverride = null;
      return true;
    }

    if (/^\d{3,4}$/.test(input)) {
      const hpa = parseInt(input, 10);
      if (hpa < 800 || hpa > 1200) {
        this.host.setScratchpadMessage(NXSystemMessages.entryOutOfRange);
        return false;
      }
      this.sharedDraft.qnhHpaOverride = hpa;
      return true;
    }

    if (/^\d{2}\.\d{2}$/.test(input)) {
      const inHg = parseFloat(input);
      const hpa = Units.inchOfMercuryToHectopascal(inHg);
      if (hpa < 800 || hpa > 1200) {
        this.host.setScratchpadMessage(NXSystemMessages.entryOutOfRange);
        return false;
      }
      this.sharedDraft.qnhHpaOverride = Math.round(hpa);
      return true;
    }

    this.host.setScratchpadMessage(NXSystemMessages.formatError);
    return false;
  }

  public trySetDraftFlaps(input: string, pageIndex: TakeoffRequestPageIndex, forPlan: FlightPlanIndex): boolean {
    if (!this.ensureEditable()) {
      return false;
    }
    const plan = this.host.getFlightPlan(forPlan);
    if (!plan || !this.resolveRunwayForPage(plan, pageIndex).runway) {
      this.host.setScratchpadMessage(NXSystemMessages.notAllowed);
      return false;
    }

    const draft = this.runwayDrafts[pageIndex];
    if (input === Keypad.clrValue || input.toUpperCase() === 'OPT') {
      draft.flapsConfig = null;
      return true;
    }
    if (input === '') {
      const order: (1 | 2 | 3 | null)[] = [null, 1, 2, 3];
      const idx = order.indexOf(draft.flapsConfig);
      draft.flapsConfig = order[(idx + 1) % order.length];
      return true;
    }
    if (input === '1' || input === '2' || input === '3') {
      draft.flapsConfig = parseInt(input, 10) as 1 | 2 | 3;
      return true;
    }
    this.host.setScratchpadMessage(NXSystemMessages.entryOutOfRange);
    return false;
  }

  public toggleDraftRunwayCondition(pageIndex: TakeoffRequestPageIndex, forPlan: FlightPlanIndex): boolean {
    if (!this.ensureEditable()) {
      return false;
    }
    const plan = this.host.getFlightPlan(forPlan);
    if (!plan || !this.resolveRunwayForPage(plan, pageIndex).runway) {
      this.host.setScratchpadMessage(NXSystemMessages.notAllowed);
      return false;
    }

    const draft = this.runwayDrafts[pageIndex];
    draft.runwayCondition = draft.runwayCondition === RunwayCondition.Dry ? RunwayCondition.Wet : RunwayCondition.Dry;
    return true;
  }

  public toggleDraftPacks(pageIndex: TakeoffRequestPageIndex, forPlan: FlightPlanIndex): boolean {
    if (!this.ensureEditable()) {
      return false;
    }
    const plan = this.host.getFlightPlan(forPlan);
    if (!plan || !this.resolveRunwayForPage(plan, pageIndex).runway) {
      this.host.setScratchpadMessage(NXSystemMessages.notAllowed);
      return false;
    }

    this.runwayDrafts[pageIndex].packsOn = !this.runwayDrafts[pageIndex].packsOn;
    return true;
  }

  public cycleDraftAntiIce(pageIndex: TakeoffRequestPageIndex, forPlan: FlightPlanIndex): boolean {
    if (!this.ensureEditable()) {
      return false;
    }
    const plan = this.host.getFlightPlan(forPlan);
    if (!plan || !this.resolveRunwayForPage(plan, pageIndex).runway) {
      this.host.setScratchpadMessage(NXSystemMessages.notAllowed);
      return false;
    }

    const draft = this.runwayDrafts[pageIndex];
    if (draft.antiIce === TakeoffAntiIceSetting.Off) {
      draft.antiIce = TakeoffAntiIceSetting.Engine;
    } else if (draft.antiIce === TakeoffAntiIceSetting.Engine) {
      draft.antiIce = TakeoffAntiIceSetting.EngineWing;
    } else {
      draft.antiIce = TakeoffAntiIceSetting.Off;
    }
    return true;
  }

  public async sendRequest(forPlan: FlightPlanIndex): Promise<boolean> {
    if (!this.ensureEditable()) {
      return false;
    }

    const plan = this.host.getFlightPlan(forPlan);
    if (!plan?.originAirport) {
      this.host.setScratchpadMessage(NXSystemMessages.notAllowed);
      return false;
    }

    const values0 = this.getResolvedRequestValues(forPlan, 0);
    if (!values0.airportIcao) {
      this.host.setScratchpadMessage(NXSystemMessages.notAllowed);
      return false;
    }

    const runways: TakeoffDataRunwayRequest[] = [];
    for (const idx of [0, 1] as TakeoffRequestPageIndex[]) {
      const rwy = this.resolveRunwayForPage(plan, idx).runway;
      if (!rwy) {
        continue;
      }
      const pageVals = this.getResolvedRequestValues(forPlan, idx);
      if (pageVals.towKg === null || !Number.isFinite(pageVals.towKg)) {
        this.host.setScratchpadMessage(NXSystemMessages.initializeWeightOrCg);
        return false;
      }

      const draft = this.runwayDrafts[idx];
      const runwayElevationFt = rwy.thresholdLocation?.alt ?? plan.originAirport.location?.alt ?? 0;
      const runwaySlopePercent = Number.isFinite(rwy.gradient) ? Math.tan((rwy.gradient * Math.PI) / 180) * 100 : 0;

      runways.push({
        runwayIdent: normalizeRunwayIdent(rwy.ident),
        runwayLengthMeters: rwy.length,
        runwayBearing: rwy.magneticBearing,
        runwaySlopePercent,
        runwayElevationFt,
        toShiftMeters: draft.toShiftMeters,
        flapsConfig: draft.flapsConfig,
        packsOn: draft.packsOn,
        antiIce: draft.antiIce,
        runwayCondition: draft.runwayCondition,
        towKg: pageVals.towKg,
        cgPercent: pageVals.cgPercent ?? undefined,
        forwardCg: pageVals.cgPercent !== null ? pageVals.cgPercent < 27 : false,
        oatC: pageVals.oatC,
      });
    }

    if (runways.length === 0) {
      this.host.setScratchpadMessage(NXSystemMessages.mandatoryFields);
      return false;
    }

    const primaryRunway = runways[0];
    const request: TakeoffDataRequestMessage = {
      airportIcao: values0.airportIcao,
      runways,
      towKg: primaryRunway.towKg ?? 0,
      cgPercent: primaryRunway.cgPercent,
      forwardCg: primaryRunway.forwardCg ?? false,
      windDirection: values0.windDirection,
      windSpeedKts: values0.windSpeedKts,
      oatC: primaryRunway.oatC ?? values0.oatC,
      qnhHpa: values0.qnhHpa,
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

      if (uplink.entries.length === 0) {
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

  public tryInsertOption(
    forPlan: FlightPlanIndex,
    entryIndex: number,
    thrustType: TakeoffUplinkThrustType = 'MAX',
  ): boolean {
    const uplink = this.pendingUplink;
    const entry = uplink?.entries[entryIndex];
    const option = thrustType === 'FLEX' ? entry?.flex : entry?.max;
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
    if (this.runwayDrafts[0].runwayIdentOverride === null) {
      this.runwayDrafts[0].toShiftMeters = 0;
    }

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
    this.runwayDrafts = [createInitialRunwayDraft(), createInitialRunwayDraft()];
    this.sharedDraft = createInitialSharedDraft();
    this.activeReqPageIndex = 0;
    this.requestStatus = 'IDLE';
    this.pendingUplink = null;
    this.insertedOption = null;
    this.lastAlertedTowKg = null;
    this.runwayStaleNotified = false;
  }
}
