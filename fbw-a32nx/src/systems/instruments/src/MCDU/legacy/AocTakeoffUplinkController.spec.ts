// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { describe, expect, it, vi } from 'vitest';
import {
  computeTakeoffDataOptions,
  RunwayCondition,
  TakeoffAntiIceSetting,
  TakeoffDataRequestMessage,
  TakeoffDataUplinkMessage,
} from '@flybywiresim/fbw-sdk';
import { AtsuStatusCodes } from '@datalink/common';
import { A320251NTakeoffPerformanceCalculator } from '../../../../shared/src/performance/a32nx_takeoff';
import { FlightPlanIndex } from '../../../../fmgc/src/flightplanning/FlightPlanManager';
import { NXSystemMessages } from '../messages/NXSystemMessages';
import { AocTakeoffUplinkController, AocTakeoffUplinkHost } from './AocTakeoffUplinkController';

function createMockHost(
  requestImpl?: (
    req: TakeoffDataRequestMessage,
    sentCb: () => void,
  ) => Promise<[AtsuStatusCodes, TakeoffDataUplinkMessage | null]>,
  options?: {
    isPreflightPhase?: boolean;
    originAirportIdent?: string;
    originRunwayIdent?: string;
    towKg?: number | null;
    cgPercent?: number | null;
  },
) {
  const realCalculator = new A320251NTakeoffPerformanceCalculator();
  const host: AocTakeoffUplinkHost = {
    getFlightPlan: vi.fn(() => ({
      originAirport: { ident: options?.originAirportIdent ?? 'EGLL', location: { alt: 83 } },
      originRunway: {
        ident: options?.originRunwayIdent ?? 'EGLL27R',
        length: 3660,
        magneticBearing: 270,
        gradient: 0,
        magVar: 0,
        thresholdLocation: { alt: 83 },
      },
    })),
    isPreflightPhase: vi.fn(() => options?.isPreflightPhase ?? true),
    getTakeoffWeightKg: vi.fn(() => (options && 'towKg' in options ? options.towKg ?? null : 68400)),
    getTakeoffCgPercent: vi.fn(() => (options && 'cgPercent' in options ? options.cgPercent ?? null : 26.5)),
    getAmbientOatC: vi.fn(() => 15),
    getAmbientQnhHpa: vi.fn(() => 1013),
    getAmbientWind: vi.fn(() => ({ directionMag: 270, speedKts: 8 })),
    requestTakeoffData: vi.fn(
      requestImpl ??
        (async (req, sentCb) => {
          sentCb();
          return [AtsuStatusCodes.Ok, computeTakeoffDataOptions(realCalculator, req, 'real-uplink-1')];
        }),
    ),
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
    refreshTakeoffUplinkPages: vi.fn(),
  };
  return host;
}

describe('AocTakeoffUplinkController', () => {
  it('requests multi-option takeoff data using real A320-251N calculator and inserts selected option', async () => {
    const host = createMockHost();
    const controller = new AocTakeoffUplinkController(host);

    const ok = await controller.sendRequest(FlightPlanIndex.Active);
    expect(ok).toBe(true);
    expect(controller.hasPendingUplink()).toBe(true);

    const uplink = controller.getPendingUplink()!;
    expect(uplink.options.length).toBeGreaterThanOrEqual(2);
    expect(uplink.options.length).toBeLessThanOrEqual(4);
    expect(host.addMessageToQueue).toHaveBeenCalledWith(NXSystemMessages.toDataUplink, expect.any(Function));

    const chosen = uplink.options[1];
    expect(controller.tryInsertOption(FlightPlanIndex.Active, 1)).toBe(true);
    expect(host.setV1Speed).toHaveBeenCalledWith(chosen.v1, FlightPlanIndex.Active);
    expect(host.setVrSpeed).toHaveBeenCalledWith(chosen.vr, FlightPlanIndex.Active);
    expect(host.setV2Speed).toHaveBeenCalledWith(chosen.v2, FlightPlanIndex.Active);
    expect(host.setTakeoffFlaps).toHaveBeenCalledWith(chosen.flapsConfig, FlightPlanIndex.Active);
    expect(host.markFlexChecked).toHaveBeenCalledTimes(1);
    expect(controller.hasPendingUplink()).toBe(false);
  });

  it('preserves pilot THS when uplinked option has null thsTrim and encodes flex 0 as 0.1', async () => {
    const host = createMockHost(async (_req, sentCb) => {
      sentCb();
      return [
        AtsuStatusCodes.Ok,
        {
          id: 'u-null-ths',
          timestampUtc: 1000,
          airportIcao: 'EGLL',
          runwayIdent: '27R',
          options: [
            {
              conditionLabel: 'CONF 1+F FLEX',
              airportIcao: 'EGLL',
              runwayIdent: '27R',
              toShiftMeters: null,
              towKg: 68400,
              mtowKg: 79000,
              cgPercent: null,
              v1: 142,
              vr: 145,
              v2: 149,
              flapsConfig: 1,
              thsTrim: null,
              flexTempC: 0,
              packsOn: true,
              antiIce: TakeoffAntiIceSetting.Off,
              runwayCondition: RunwayCondition.Dry,
              oatC: 15,
              qnhHpa: 1013,
              headwindKts: 8,
            },
          ],
        },
      ];
    });
    const controller = new AocTakeoffUplinkController(host);
    await controller.sendRequest(FlightPlanIndex.Active);

    expect(controller.tryInsertOption(FlightPlanIndex.Active, 0)).toBe(true);
    expect(host.setTakeoffTrim).not.toHaveBeenCalled();
    expect(host.setFlexTakeoffTemperature).toHaveBeenCalledWith(0.1, FlightPlanIndex.Active);
  });

  it('handles datalink failure with COM UNAVAILABLE and empty solution with INVALID TO DATA UPLK', async () => {
    const comFailHost = createMockHost(async () => [AtsuStatusCodes.ComFailed, null]);
    const comFailCtrl = new AocTakeoffUplinkController(comFailHost);
    expect(await comFailCtrl.sendRequest(FlightPlanIndex.Active)).toBe(false);
    expect(comFailHost.setScratchpadMessage).toHaveBeenCalledWith(NXSystemMessages.comUnavailable);

    const overweightHost = createMockHost(undefined, { towKg: 95000 });
    const overweightCtrl = new AocTakeoffUplinkController(overweightHost);
    expect(await overweightCtrl.sendRequest(FlightPlanIndex.Active)).toBe(false);
    expect(overweightHost.addMessageToQueue).toHaveBeenCalledWith(NXSystemMessages.invalidToDataUplk);
  });

  it('edits request draft fields cleanly and locks edits while request is pending', async () => {
    let resolveReq: (v: [AtsuStatusCodes, TakeoffDataUplinkMessage | null]) => void;
    const host = createMockHost(
      () =>
        new Promise((resolve) => {
          resolveReq = resolve;
        }),
    );
    const controller = new AocTakeoffUplinkController(host);

    expect(controller.trySetDraftToShift('400', FlightPlanIndex.Active, true)).toBe(true);
    expect(controller.trySetDraftTowCg('70.5/28.0', true)).toBe(true);
    expect(controller.trySetDraftWind('250/15')).toBe(true);
    expect(controller.trySetDraftOat('22')).toBe(true);
    expect(controller.trySetDraftQnh('29.92')).toBe(true);
    expect(controller.trySetDraftFlaps('2')).toBe(true);
    expect(controller.toggleDraftRunwayCondition()).toBe(true);
    expect(controller.toggleDraftPacks()).toBe(true);
    expect(controller.cycleDraftAntiIce()).toBe(true);

    const resolved = controller.getResolvedRequestValues(FlightPlanIndex.Active)!;
    expect(resolved.toShiftMeters).toBe(400);
    expect(resolved.towKg).toBe(70500);
    expect(resolved.cgPercent).toBe(28.0);
    expect(resolved.windDirection).toBe(250);
    expect(resolved.windSpeedKts).toBe(15);
    expect(resolved.oatC).toBe(22);
    expect(resolved.qnhHpa).toBe(1013);
    expect(resolved.flapsConfig).toBe(2);
    expect(resolved.runwayCondition).toBe(RunwayCondition.Wet);
    expect(resolved.packsOn).toBe(false);
    expect(resolved.antiIce).toBe(TakeoffAntiIceSetting.Engine);

    // Start request and verify editing is locked while pending
    const reqPromise = controller.sendRequest(FlightPlanIndex.Active);
    expect(controller.isRequestPending()).toBe(true);
    expect(controller.trySetDraftOat('10')).toBe(false);
    expect(host.setScratchpadMessage).toHaveBeenCalledWith(NXSystemMessages.notAllowed);

    resolveReq!([AtsuStatusCodes.ComFailed, null]);
    await reqPromise;
    expect(controller.isRequestPending()).toBe(false);
  });

  it('alerts CHECK TAKE OFF DATA reactively on TOW drift > 1000 kg and clears tracking on manual edit', async () => {
    const host = createMockHost();
    const controller = new AocTakeoffUplinkController(host);
    await controller.sendRequest(FlightPlanIndex.Active);
    controller.tryInsertOption(FlightPlanIndex.Active, 0);
    vi.mocked(host.addMessageToQueue).mockClear();

    controller.onTakeoffWeightChanged(69200);
    expect(host.addMessageToQueue).not.toHaveBeenCalled();

    controller.onTakeoffWeightChanged(69600);
    expect(host.addMessageToQueue).toHaveBeenCalledWith(NXSystemMessages.checkToData);

    // Manual edit clears inserted tracking so subsequent weight changes don't re-trigger uplink alert
    controller.onManualTakeoffDataEdited(FlightPlanIndex.Active);
    vi.mocked(host.addMessageToQueue).mockClear();
    controller.onTakeoffWeightChanged(72000);
    expect(host.addMessageToQueue).not.toHaveBeenCalled();
  });
});
