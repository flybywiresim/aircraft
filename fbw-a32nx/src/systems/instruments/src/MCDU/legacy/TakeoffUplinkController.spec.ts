// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunwayCondition, TakeoffAntiIceSetting, TakeoffPerformanceUplink } from '@flybywiresim/fbw-sdk';
import { FlightPlanIndex } from '../../../../fmgc/src/flightplanning/FlightPlanManager';
import { NXSystemMessages } from '../messages/NXSystemMessages';
import { TakeoffUplinkController, TakeoffUplinkHost } from './TakeoffUplinkController';

function makeUplink(overrides: Partial<TakeoffPerformanceUplink> = {}): TakeoffPerformanceUplink {
  return {
    id: 'uplink-1',
    timestampUtc: 1700000000000,
    airportIcao: 'EGLL',
    runwayIdent: '27R',
    toShiftMeters: 250,
    towKg: 68400,
    cgPercent: 26.5,
    v1: 142,
    vr: 145,
    v2: 149,
    flapsConfig: 1,
    thsTrim: 0.4,
    flexTempC: 58,
    packsOn: true,
    antiIce: TakeoffAntiIceSetting.Off,
    runwayCondition: RunwayCondition.Dry,
    ...overrides,
  };
}

function createMockHost(options?: {
  isPreflightPhase?: boolean;
  originAirportIdent?: string | null;
  originRunwayIdent?: string | null;
}) {
  let isPreflight = options?.isPreflightPhase ?? true;
  const host: TakeoffUplinkHost & { setPreflight: (v: boolean) => void } = {
    setPreflight: (v: boolean) => {
      isPreflight = v;
    },
    getFlightPlan: vi.fn(() => ({
      originAirport:
        options?.originAirportIdent === null ? undefined : { ident: options?.originAirportIdent ?? 'EGLL' },
      originRunway: options?.originRunwayIdent === null ? undefined : { ident: options?.originRunwayIdent ?? 'RW27R' },
    })),
    isPreflightPhase: vi.fn(() => isPreflight),
    setV1Speed: vi.fn(),
    setVrSpeed: vi.fn(),
    setV2Speed: vi.fn(),
    clearUnconfirmedTakeoffSpeeds: vi.fn(),
    setTakeoffFlaps: vi.fn(),
    setTakeoffTrim: vi.fn(),
    setFlexTakeoffTemperature: vi.fn(),
    markFlexChecked: vi.fn(),
    setScratchpadMessage: vi.fn(),
    addMessageToQueue: vi.fn(),
    removeMessageFromQueue: vi.fn(),
    registerAocTakeoffMessage: vi.fn(),
    refreshTakeoffPageIfOpen: vi.fn(),
    publishUplinkState: vi.fn(),
  };
  return host;
}

describe('TakeoffUplinkController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('delivers incoming uplink after delay, notifies AOC, and refreshes takeoff page', () => {
    const host = createMockHost();
    const controller = new TakeoffUplinkController(host);
    const uplink = makeUplink();

    controller.handleIncomingUplink(uplink);
    expect(controller.hasPendingUplink()).toBe(false);
    expect(host.publishUplinkState).toHaveBeenCalledWith({ status: 'PENDING', uplinkId: 'uplink-1' });

    vi.advanceTimersByTime(TakeoffUplinkController.DELIVERY_DELAY_MS);
    expect(controller.hasPendingUplink()).toBe(true);
    expect(controller.getPendingUplink()).toEqual(uplink);
    expect(host.publishUplinkState).toHaveBeenCalledWith({ status: 'READY', uplinkId: 'uplink-1' });
    expect(host.addMessageToQueue).toHaveBeenCalledWith(NXSystemMessages.toDataUplink, expect.any(Function));
    expect(host.registerAocTakeoffMessage).toHaveBeenCalledWith(uplink);
    expect(host.refreshTakeoffPageIfOpen).toHaveBeenCalledTimes(1);
  });

  it('cancels an in-flight delivery when superseded by a newer uplink', () => {
    const host = createMockHost();
    const controller = new TakeoffUplinkController(host);

    controller.handleIncomingUplink(makeUplink({ id: 'first' }));
    vi.advanceTimersByTime(1000);
    controller.handleIncomingUplink(makeUplink({ id: 'second', v1: 140 }));
    vi.advanceTimersByTime(TakeoffUplinkController.DELIVERY_DELAY_MS);

    expect(controller.getPendingUplink()?.id).toBe('second');
    expect(host.registerAocTakeoffMessage).toHaveBeenCalledTimes(1);
  });

  it('inserts valid uplink data into FMGC and clears pending state', () => {
    const host = createMockHost();
    const controller = new TakeoffUplinkController(host);
    controller.handleIncomingUplink(makeUplink());
    vi.advanceTimersByTime(TakeoffUplinkController.DELIVERY_DELAY_MS);

    expect(controller.tryInsert(FlightPlanIndex.Active)).toBe(true);
    expect(host.setV1Speed).toHaveBeenCalledWith(142, FlightPlanIndex.Active);
    expect(host.setVrSpeed).toHaveBeenCalledWith(145, FlightPlanIndex.Active);
    expect(host.setV2Speed).toHaveBeenCalledWith(149, FlightPlanIndex.Active);
    expect(host.clearUnconfirmedTakeoffSpeeds).toHaveBeenCalledTimes(1);
    expect(host.setTakeoffFlaps).toHaveBeenCalledWith(1, FlightPlanIndex.Active);
    expect(host.setTakeoffTrim).toHaveBeenCalledWith(0.4, FlightPlanIndex.Active);
    expect(host.setFlexTakeoffTemperature).toHaveBeenCalledWith(58, FlightPlanIndex.Active);
    expect(host.markFlexChecked).toHaveBeenCalledTimes(1);
    expect(host.removeMessageFromQueue).toHaveBeenCalledWith(NXSystemMessages.checkToData.text);
    expect(host.removeMessageFromQueue).toHaveBeenCalledWith(NXSystemMessages.toDataUplink.text);
    expect(controller.hasPendingUplink()).toBe(false);
    expect(host.publishUplinkState).toHaveBeenLastCalledWith({ status: 'INSERTED', uplinkId: 'uplink-1' });
  });

  it('preserves existing pilot THS when uplink thsTrim is null and applies 0 -> 0.1 FLEX sentinel', () => {
    const host = createMockHost();
    const controller = new TakeoffUplinkController(host);
    controller.handleIncomingUplink(makeUplink({ thsTrim: null, flexTempC: 0 }));
    vi.advanceTimersByTime(TakeoffUplinkController.DELIVERY_DELAY_MS);

    expect(controller.tryInsert(FlightPlanIndex.Active)).toBe(true);
    expect(host.setTakeoffTrim).not.toHaveBeenCalled();
    expect(host.setFlexTakeoffTemperature).toHaveBeenCalledWith(0.1, FlightPlanIndex.Active);
  });

  it('sets FLEX to null for TOGA uplinks', () => {
    const host = createMockHost();
    const controller = new TakeoffUplinkController(host);
    controller.handleIncomingUplink(makeUplink({ flexTempC: null }));
    vi.advanceTimersByTime(TakeoffUplinkController.DELIVERY_DELAY_MS);

    expect(controller.tryInsert(FlightPlanIndex.Active)).toBe(true);
    expect(host.setFlexTakeoffTemperature).toHaveBeenCalledWith(null, FlightPlanIndex.Active);
  });

  it('rejects insertion on runway mismatch or non-preflight phase with appropriate scratchpad message', () => {
    const mismatchHost = createMockHost({ originRunwayIdent: 'RW27L' });
    const mismatchCtrl = new TakeoffUplinkController(mismatchHost);
    mismatchCtrl.handleIncomingUplink(makeUplink());
    vi.advanceTimersByTime(TakeoffUplinkController.DELIVERY_DELAY_MS);

    expect(mismatchCtrl.tryInsert(FlightPlanIndex.Active)).toBe(false);
    expect(mismatchHost.setScratchpadMessage).toHaveBeenCalledWith(NXSystemMessages.rwyToDataMismatch);
    expect(mismatchHost.setV1Speed).not.toHaveBeenCalled();

    const inFlightHost = createMockHost({ isPreflightPhase: false });
    const inFlightCtrl = new TakeoffUplinkController(inFlightHost);
    inFlightCtrl.handleIncomingUplink(makeUplink());
    vi.advanceTimersByTime(TakeoffUplinkController.DELIVERY_DELAY_MS);

    expect(inFlightCtrl.tryInsert(FlightPlanIndex.Active)).toBe(false);
    expect(inFlightHost.setScratchpadMessage).toHaveBeenCalledWith(NXSystemMessages.notAllowed);
  });

  it('flags STALE on runway change and queues CHECK TAKE OFF DATA when no prior runway existed', () => {
    const host = createMockHost({ originRunwayIdent: null });
    const controller = new TakeoffUplinkController(host);
    controller.handleIncomingUplink(makeUplink({ runwayIdent: '27R' }));
    vi.advanceTimersByTime(TakeoffUplinkController.DELIVERY_DELAY_MS);
    controller.tryInsert(FlightPlanIndex.Active);
    vi.mocked(host.addMessageToQueue).mockClear();

    controller.onRunwayChanged('RW27R', false);
    expect(host.addMessageToQueue).not.toHaveBeenCalled();

    controller.onRunwayChanged('RW09L', false);
    expect(host.publishUplinkState).toHaveBeenLastCalledWith({ status: 'STALE', uplinkId: 'uplink-1' });
    expect(host.addMessageToQueue).toHaveBeenCalledWith(NXSystemMessages.checkToData);
  });

  it('tracks TOW drift reactively, re-alerts on further drift, and recovers if TOW returns within threshold', () => {
    const host = createMockHost();
    const controller = new TakeoffUplinkController(host);
    controller.handleIncomingUplink(makeUplink({ towKg: 68400 }));
    vi.advanceTimersByTime(TakeoffUplinkController.DELIVERY_DELAY_MS);
    controller.tryInsert(FlightPlanIndex.Active);
    vi.mocked(host.addMessageToQueue).mockClear();

    // Small drift within 1000 kg -> no alert
    controller.onTakeoffWeightChanged(69200);
    expect(host.addMessageToQueue).not.toHaveBeenCalled();

    // Exceeds 1000 kg -> alerts once
    controller.onTakeoffWeightChanged(69600);
    expect(host.addMessageToQueue).toHaveBeenCalledTimes(1);
    expect(host.publishUplinkState).toHaveBeenLastCalledWith({ status: 'STALE', uplinkId: 'uplink-1' });

    // Minor change near 69600 -> does not spam
    controller.onTakeoffWeightChanged(69800);
    expect(host.addMessageToQueue).toHaveBeenCalledTimes(1);

    // Another > 1000 kg jump -> alerts again
    controller.onTakeoffWeightChanged(70800);
    expect(host.addMessageToQueue).toHaveBeenCalledTimes(2);

    // Weight returns within threshold -> restores INSERTED
    controller.onTakeoffWeightChanged(68600);
    expect(host.publishUplinkState).toHaveBeenLastCalledWith({ status: 'INSERTED', uplinkId: 'uplink-1' });
  });

  it('clears INSERTED status when pilot manually edits takeoff data on active plan', () => {
    const host = createMockHost();
    const controller = new TakeoffUplinkController(host);
    controller.handleIncomingUplink(makeUplink());
    vi.advanceTimersByTime(TakeoffUplinkController.DELIVERY_DELAY_MS);
    controller.tryInsert(FlightPlanIndex.Active);

    // Secondary plan edit should not clear active uplink state
    controller.onManualTakeoffDataEdited(FlightPlanIndex.FirstSecondary);
    expect(host.publishUplinkState).toHaveBeenLastCalledWith({ status: 'INSERTED', uplinkId: 'uplink-1' });

    // Active plan manual edit resets flyPad status to IDLE
    controller.onManualTakeoffDataEdited(FlightPlanIndex.Active);
    expect(host.publishUplinkState).toHaveBeenLastCalledWith({ status: 'IDLE', uplinkId: 'uplink-1' });
  });

  it('rejects pending uplink and cancels timers cleanly on reset', () => {
    const host = createMockHost();
    const controller = new TakeoffUplinkController(host);

    controller.handleIncomingUplink(makeUplink({ id: 'u-reset' }));
    controller.reset();
    vi.advanceTimersByTime(TakeoffUplinkController.DELIVERY_DELAY_MS);
    expect(controller.hasPendingUplink()).toBe(false);

    controller.handleIncomingUplink(makeUplink({ id: 'u-reject' }));
    vi.advanceTimersByTime(TakeoffUplinkController.DELIVERY_DELAY_MS);
    controller.reject();
    expect(controller.hasPendingUplink()).toBe(false);
    expect(host.removeMessageFromQueue).toHaveBeenCalledWith(NXSystemMessages.toDataUplink.text);
    expect(host.publishUplinkState).toHaveBeenLastCalledWith({ status: 'IDLE', uplinkId: 'u-reject' });
  });
});
