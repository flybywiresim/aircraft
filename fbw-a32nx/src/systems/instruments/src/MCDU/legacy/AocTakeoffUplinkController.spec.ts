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
import { Keypad } from './A320_Neo_CDU_Keypad';
import { NXSystemMessages } from '../messages/NXSystemMessages';
import { AocTakeoffUplinkController, AocTakeoffUplinkHost } from './AocTakeoffUplinkController';

const sampleRunways = [
  {
    ident: 'EGLL27R',
    length: 3902,
    magneticBearing: 270,
    gradient: 0,
    magVar: 0,
    thresholdLocation: { alt: 83 },
  },
  {
    ident: 'EGLL27L',
    length: 3658,
    magneticBearing: 270,
    gradient: 0,
    magVar: 0,
    thresholdLocation: { alt: 83 },
  },
];

function createMockHost(
  requestImpl?: (
    req: TakeoffDataRequestMessage,
    sentCb: () => void,
  ) => Promise<[AtsuStatusCodes, TakeoffDataUplinkMessage | null]>,
  options?: {
    isPreflightPhase?: boolean;
    originAirportIdent?: string | null;
    originRunwayIdent?: string | null;
    towKg?: number | null;
    cgPercent?: number | null;
  },
) {
  const realCalculator = new A320251NTakeoffPerformanceCalculator();
  const hasOriginAirport = !(options && 'originAirportIdent' in options && options.originAirportIdent === null);
  const originRwy =
    options && 'originRunwayIdent' in options
      ? options.originRunwayIdent === null
        ? undefined
        : sampleRunways.find((r) => r.ident === options.originRunwayIdent)
      : sampleRunways[0];

  const host: AocTakeoffUplinkHost = {
    getFlightPlan: vi.fn(() => ({
      originAirport: hasOriginAirport
        ? { ident: options?.originAirportIdent ?? 'EGLL', location: { alt: 83 } }
        : undefined,
      originRunway: hasOriginAirport ? originRwy : undefined,
      availableOriginRunways: hasOriginAirport ? sampleRunways : [],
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
    expect(uplink.runwayIdents).toEqual(['27R']);
    expect(uplink.entries).toHaveLength(4);
    expect(uplink.entries[0].toShiftMeters).toBe(0);
    expect(uplink.entries[0].max).not.toBeNull();
    expect(uplink.entries[0].flex).not.toBeNull();
    expect(host.addMessageToQueue).toHaveBeenCalledWith(NXSystemMessages.toDataUplink, expect.any(Function));

    const chosen = uplink.entries[0].flex!;
    expect(controller.tryInsertOption(FlightPlanIndex.Active, 0, 'FLEX')).toBe(true);
    expect(host.setV1Speed).toHaveBeenCalledWith(chosen.v1, FlightPlanIndex.Active);
    expect(host.setVrSpeed).toHaveBeenCalledWith(chosen.vr, FlightPlanIndex.Active);
    expect(host.setV2Speed).toHaveBeenCalledWith(chosen.v2, FlightPlanIndex.Active);
    expect(host.setTakeoffFlaps).toHaveBeenCalledWith(chosen.flapsConfig, FlightPlanIndex.Active);
    expect(host.markFlexChecked).toHaveBeenCalledTimes(1);
    expect(controller.hasPendingUplink()).toBe(false);
  });

  it('supports configuring a second runway on page 2/2 and downlinks both runways together', async () => {
    const host = createMockHost();
    const controller = new AocTakeoffUplinkController(host);

    // Page 2 starts empty
    expect(controller.getResolvedRequestValues(FlightPlanIndex.Active, 1)?.runwayIdent).toBeNull();
    expect(controller.getResolvedRequestValues(FlightPlanIndex.Active, 1)?.configuredRunwayCount).toBe(1);

    // Invalid runway rejected with NOT IN DATABASE
    expect(controller.trySetDraftRunway('09C', 1, FlightPlanIndex.Active)).toBe(false);
    expect(host.setScratchpadMessage).toHaveBeenCalledWith(NXSystemMessages.notInDatabase);

    // Valid second runway + independent shift/flaps on page 2
    expect(controller.trySetDraftRunway('27L', 1, FlightPlanIndex.Active)).toBe(true);
    expect(controller.trySetDraftToShift('400', 1, FlightPlanIndex.Active, true)).toBe(true);
    expect(controller.trySetDraftFlaps('2', 1, FlightPlanIndex.Active)).toBe(true);

    const page2 = controller.getResolvedRequestValues(FlightPlanIndex.Active, 1)!;
    expect(page2.runwayIdent).toBe('27L');
    expect(page2.toShiftMeters).toBe(400);
    expect(page2.flapsConfig).toBe(2);
    expect(page2.configuredRunwayCount).toBe(2);

    // Page 1 remains independent
    const page1 = controller.getResolvedRequestValues(FlightPlanIndex.Active, 0)!;
    expect(page1.runwayIdent).toBe('27R');
    expect(page1.toShiftMeters).toBe(0);
    expect(page1.flapsConfig).toBeNull();

    // Send dual-runway request
    expect(await controller.sendRequest(FlightPlanIndex.Active)).toBe(true);
    const uplink = controller.getPendingUplink()!;
    expect(uplink.runwayIdents).toEqual(['27R', '27L']);
    expect(uplink.entries).toHaveLength(4);
    expect(uplink.entries[0].runwayIdent).toBe('27R');
    expect(uplink.entries[0].toShiftMeters).toBe(0);
    expect(uplink.entries[2].runwayIdent).toBe('27L');
    expect(uplink.entries[2].toShiftMeters).toBe(0);
    expect(uplink.entries[3].runwayIdent).toBe('27L');
    expect(uplink.entries[3].toShiftMeters).toBe(400);
    expect(uplink.entries.every((e) => e.max !== null && e.flex !== null)).toBe(true);

    // Clearing page 2 runway reverts to 1-runway request
    controller.reject();
    expect(controller.trySetDraftRunway(Keypad.clrValue, 1, FlightPlanIndex.Active)).toBe(true);
    expect(controller.getResolvedRequestValues(FlightPlanIndex.Active, 1)?.runwayIdent).toBeNull();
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
          runwayIdents: ['27R'],
          entries: [
            {
              airportIcao: 'EGLL',
              runwayIdent: '27R',
              toShiftMeters: 0,
              max: null,
              flex: {
                thrustType: 'FLEX',
                conditionLabel: 'CONF 1+F FLX',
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
            },
          ],
        },
      ];
    });
    const controller = new AocTakeoffUplinkController(host);
    await controller.sendRequest(FlightPlanIndex.Active);

    expect(controller.tryInsertOption(FlightPlanIndex.Active, 0, 'FLEX')).toBe(true);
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

    expect(controller.trySetDraftToShift('400', 0, FlightPlanIndex.Active, true)).toBe(true);
    expect(controller.trySetDraftTowCg('70.5/28.0', 0, FlightPlanIndex.Active, true)).toBe(true);
    expect(controller.trySetDraftWind('250/15')).toBe(true);
    expect(controller.trySetDraftOat('22', 0, FlightPlanIndex.Active)).toBe(true);
    expect(controller.trySetDraftQnh('29.92')).toBe(true);
    expect(controller.trySetDraftFlaps('2', 0, FlightPlanIndex.Active)).toBe(true);
    expect(controller.toggleDraftRunwayCondition(0, FlightPlanIndex.Active)).toBe(true);
    expect(controller.toggleDraftPacks(0, FlightPlanIndex.Active)).toBe(true);
    expect(controller.cycleDraftAntiIce(0, FlightPlanIndex.Active)).toBe(true);

    const resolved = controller.getResolvedRequestValues(FlightPlanIndex.Active, 0)!;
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

    const reqPromise = controller.sendRequest(FlightPlanIndex.Active);
    expect(controller.isRequestPending()).toBe(true);
    expect(controller.trySetDraftOat('10', 0, FlightPlanIndex.Active)).toBe(false);
    expect(host.setScratchpadMessage).toHaveBeenCalledWith(NXSystemMessages.notAllowed);

    resolveReq!([AtsuStatusCodes.ComFailed, null]);
    await reqPromise;
    expect(controller.isRequestPending()).toBe(false);
  });

  it('alerts CHECK TAKE OFF DATA reactively on TOW drift > 1000 kg and clears tracking on manual edit', async () => {
    const host = createMockHost();
    const controller = new AocTakeoffUplinkController(host);
    await controller.sendRequest(FlightPlanIndex.Active);
    controller.tryInsertOption(FlightPlanIndex.Active, 0, 'MAX');
    vi.mocked(host.addMessageToQueue).mockClear();

    controller.onTakeoffWeightChanged(69200);
    expect(host.addMessageToQueue).not.toHaveBeenCalled();

    controller.onTakeoffWeightChanged(69600);
    expect(host.addMessageToQueue).toHaveBeenCalledWith(NXSystemMessages.checkToData);

    controller.onManualTakeoffDataEdited(FlightPlanIndex.Active);
    vi.mocked(host.addMessageToQueue).mockClear();
    controller.onTakeoffWeightChanged(72000);
    expect(host.addMessageToQueue).not.toHaveBeenCalled();
  });

  it('resolves empty state when no airport or runway is selected and allows selecting a runway on page 1', async () => {
    const noAirportHost = createMockHost(undefined, { originAirportIdent: null, originRunwayIdent: null });
    const noAirportCtrl = new AocTakeoffUplinkController(noAirportHost);
    const noAirportVals = noAirportCtrl.getResolvedRequestValues(FlightPlanIndex.Active, 0);
    expect(noAirportVals.airportIcao).toBeNull();
    expect(noAirportVals.runwayIdent).toBeNull();
    expect(noAirportVals.configuredRunwayCount).toBe(0);
    expect(await noAirportCtrl.sendRequest(FlightPlanIndex.Active)).toBe(false);
    expect(noAirportHost.setScratchpadMessage).toHaveBeenCalledWith(NXSystemMessages.notAllowed);

    const noRunwayHost = createMockHost(undefined, { originAirportIdent: 'EGLL', originRunwayIdent: null });
    const noRunwayCtrl = new AocTakeoffUplinkController(noRunwayHost);
    const noRunwayVals = noRunwayCtrl.getResolvedRequestValues(FlightPlanIndex.Active, 0);
    expect(noRunwayVals.airportIcao).toBe('EGLL');
    expect(noRunwayVals.runwayIdent).toBeNull();
    expect(noRunwayVals.configuredRunwayCount).toBe(0);

    expect(await noRunwayCtrl.sendRequest(FlightPlanIndex.Active)).toBe(false);
    expect(noRunwayHost.setScratchpadMessage).toHaveBeenCalledWith(NXSystemMessages.mandatoryFields);

    expect(noRunwayCtrl.trySetDraftRunway('27R', 0, FlightPlanIndex.Active)).toBe(true);
    const populated = noRunwayCtrl.getResolvedRequestValues(FlightPlanIndex.Active, 0);
    expect(populated.runwayIdent).toBe('27R');
    expect(populated.runwayIsPilotOverride).toBe(true);
    expect(populated.configuredRunwayCount).toBe(1);
    expect(await noRunwayCtrl.sendRequest(FlightPlanIndex.Active)).toBe(true);
  });

  it('fills Page 2 with default per-page values on runway entry while sharing QNH and wind with Page 1', () => {
    const host = createMockHost();
    const controller = new AocTakeoffUplinkController(host);

    // Customize Page 1 fields (both per-page and shared QNH/wind)
    expect(controller.trySetDraftTowCg('71.0/29.0', 0, FlightPlanIndex.Active, true)).toBe(true);
    expect(controller.trySetDraftOat('24', 0, FlightPlanIndex.Active)).toBe(true);
    expect(controller.trySetDraftToShift('250', 0, FlightPlanIndex.Active, true)).toBe(true);
    expect(controller.toggleDraftRunwayCondition(0, FlightPlanIndex.Active)).toBe(true);
    expect(controller.trySetDraftFlaps('2', 0, FlightPlanIndex.Active)).toBe(true);
    expect(controller.toggleDraftPacks(0, FlightPlanIndex.Active)).toBe(true);
    expect(controller.trySetDraftQnh('1021')).toBe(true);
    expect(controller.trySetDraftWind('260/14')).toBe(true);

    // Enter runway on Page 2 -> Page 2 gets default per-page values, common QNH and wind
    expect(controller.trySetDraftRunway('27L', 1, FlightPlanIndex.Active)).toBe(true);
    const page2 = controller.getResolvedRequestValues(FlightPlanIndex.Active, 1);
    expect(page2.runwayIdent).toBe('27L');
    expect(page2.towKg).toBe(68400);
    expect(page2.towIsPilotEntered).toBe(false);
    expect(page2.cgPercent).toBe(26.5);
    expect(page2.oatC).toBe(15);
    expect(page2.oatIsPilotEntered).toBe(false);
    expect(page2.toShiftMeters).toBe(0);
    expect(page2.runwayCondition).toBe(RunwayCondition.Dry);
    expect(page2.flapsConfig).toBeNull();
    expect(page2.packsOn).toBe(true);
    expect(page2.antiIce).toBe(TakeoffAntiIceSetting.Off);
    expect(page2.qnhHpa).toBe(1021);
    expect(page2.qnhIsPilotEntered).toBe(true);
    expect(page2.windDirection).toBe(260);
    expect(page2.windSpeedKts).toBe(14);
    expect(page2.windIsPilotEntered).toBe(true);

    // Editing QNH/wind on Page 2 updates Page 1 as well, while Page 1 per-page overrides stay intact
    expect(controller.trySetDraftQnh('1008')).toBe(true);
    expect(controller.trySetDraftWind('280/11')).toBe(true);
    const page1 = controller.getResolvedRequestValues(FlightPlanIndex.Active, 0);
    expect(page1.qnhHpa).toBe(1008);
    expect(page1.windDirection).toBe(280);
    expect(page1.windSpeedKts).toBe(11);
    expect(page1.towKg).toBe(71000);
    expect(page1.oatC).toBe(24);
  });
});
