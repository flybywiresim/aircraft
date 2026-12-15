// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { describe, expect, it, vi } from 'vitest';
import { RunwayCondition, TakeoffAntiIceSetting } from '@flybywiresim/fbw-sdk';
import { FlightPlanIndex } from '../../../../fmgc/src/flightplanning/FlightPlanManager';
import { ResolvedTakeoffRequestPageValues } from '../legacy/AocTakeoffUplinkController';
import { CDUUplinkToDataReqPage } from './A320_Neo_CDU_UplinkToDataReqPage';

function createResolvedValues(
  overrides: Partial<ResolvedTakeoffRequestPageValues> = {},
): ResolvedTakeoffRequestPageValues {
  return {
    pageIndex: 0,
    airportIcao: 'EGLL',
    runwayIdent: '27R',
    runwayIsPilotOverride: false,
    runwayLengthMeters: 3902,
    toShiftMeters: 0,
    towKg: 68400,
    towIsPilotEntered: false,
    cgPercent: 26.5,
    cgIsPilotEntered: false,
    windDirection: 270,
    windSpeedKts: 8,
    windIsPilotEntered: false,
    oatC: 15,
    oatIsPilotEntered: false,
    qnhHpa: 1013,
    qnhIsPilotEntered: false,
    flapsConfig: null,
    packsOn: true,
    antiIce: TakeoffAntiIceSetting.Off,
    runwayCondition: RunwayCondition.Dry,
    configuredRunwayCount: 1,
    ...overrides,
  };
}

function createMockMcdu(valuesByPage: [ResolvedTakeoffRequestPageValues, ResolvedTakeoffRequestPageValues]) {
  let lastTemplate: any[][] = [];
  const mcdu: any = {
    page: {
      Current: 0,
      PerformancePageTakeoff: 27,
      PerformancePageTakeoffUplink: 87,
      PerformancePageTakeoffUplinkReq: 88,
    },
    onLeftInput: [],
    onRightInput: [],
    leftInputDelay: [],
    rightInputDelay: [],
    onPrevPage: undefined,
    onNextPage: undefined,
    clearDisplay: vi.fn(() => {
      mcdu.onLeftInput = [];
      mcdu.onRightInput = [];
      mcdu.onPrevPage = undefined;
      mcdu.onNextPage = undefined;
    }),
    getDelayBasic: () => 100,
    getDelaySwitchPage: () => 100,
    setTemplate: vi.fn((template: any[][]) => {
      lastTemplate = template;
    }),
    takeoffUplinkController: {
      setActiveReqPageIndex: vi.fn(),
      getResolvedRequestValues: vi.fn((_forPlan: FlightPlanIndex, pageIndex: 0 | 1) => valuesByPage[pageIndex]),
      isRequestPending: vi.fn(() => false),
      hasPendingUplink: vi.fn(() => false),
      trySetDraftRunway: vi.fn(() => true),
      sendRequest: vi.fn(),
    },
    getLastTemplate: () => lastTemplate,
  };
  return mcdu;
}

describe('CDUUplinkToDataReqPage', () => {
  it('renders dashes on all fields when neither origin airport nor runway is selected', () => {
    const empty0 = createResolvedValues({
      pageIndex: 0,
      airportIcao: null,
      runwayIdent: null,
      runwayLengthMeters: null,
      configuredRunwayCount: 0,
    });
    const empty1 = createResolvedValues({
      pageIndex: 1,
      airportIcao: null,
      runwayIdent: null,
      runwayLengthMeters: null,
      configuredRunwayCount: 0,
    });
    const mcdu = createMockMcdu([empty0, empty1]);

    CDUUplinkToDataReqPage.ShowPage(mcdu, FlightPlanIndex.Active, 0);
    const tpl = mcdu.getLastTemplate();

    expect(tpl[0]).toEqual(['UPLINK\xa0TO\xa0DATA\xa0REQ', '1', '2']);
    expect(tpl[2]).toEqual(['{white}---.-/--.-{end}', '{white}---{end}']);
    expect(tpl[4]).toEqual(['{white}----{end}', '{white}----{end}']);
    expect(tpl[6]).toEqual(['{white}---/--{end}', '{white}---{end}']);
    expect(tpl[8]).toEqual(['{white}---{end}', '{white}---{end}']);
    expect(tpl[10]).toEqual(['{white}---{end}', '{white}---{end}']);
    expect(tpl[12][1]).toBe('{white}REQUEST\xa0{end}');
    expect(mcdu.onLeftInput[0]).toBeUndefined();
    expect(mcdu.onRightInput[0]).toBeUndefined();
    expect(mcdu.onRightInput[5]).toBeUndefined();

    // Paging to 2/2 and back still works
    mcdu.onNextPage();
    expect(mcdu.getLastTemplate()[0]).toEqual(['UPLINK\xa0TO\xa0DATA\xa0REQ', '2', '2']);
    mcdu.onPrevPage();
    expect(mcdu.getLastTemplate()[0]).toEqual(['UPLINK\xa0TO\xa0DATA\xa0REQ', '1', '2']);
  });

  it('shows cyan runway brackets and dashes for other fields when origin airport is set without a runway', () => {
    const noRwy0 = createResolvedValues({
      pageIndex: 0,
      airportIcao: 'EGLL',
      runwayIdent: null,
      runwayLengthMeters: null,
      configuredRunwayCount: 0,
    });
    const noRwy1 = createResolvedValues({
      pageIndex: 1,
      airportIcao: 'EGLL',
      runwayIdent: null,
      runwayLengthMeters: null,
      configuredRunwayCount: 0,
    });
    const mcdu = createMockMcdu([noRwy0, noRwy1]);

    CDUUplinkToDataReqPage.ShowPage(mcdu, FlightPlanIndex.Active, 0);
    const tpl = mcdu.getLastTemplate();

    expect(tpl[2]).toEqual(['{white}---.-/--.-{end}', '{cyan}[\xa0\xa0\xa0]{end}']);
    expect(tpl[4]).toEqual(['{white}----{end}', '{white}----{end}']);
    expect(tpl[6]).toEqual(['{white}---/--{end}', '{white}---{end}']);
    expect(tpl[8]).toEqual(['{white}---{end}', '{white}---{end}']);
    expect(tpl[10]).toEqual(['{white}---{end}', '{white}---{end}']);
    expect(tpl[12][1]).toBe('{white}REQUEST\xa0{end}');
    expect(mcdu.onRightInput[0]).toBeTypeOf('function');
    expect(mcdu.onLeftInput[0]).toBeUndefined();
    expect(mcdu.onRightInput[5]).toBeUndefined();
  });

  it('populates values on a page with a runway and shows dashes on an unselected second page', () => {
    const page0 = createResolvedValues({ pageIndex: 0, runwayIdent: '27R', configuredRunwayCount: 1 });
    const page1 = createResolvedValues({
      pageIndex: 1,
      runwayIdent: null,
      runwayLengthMeters: null,
      configuredRunwayCount: 1,
    });
    const mcdu = createMockMcdu([page0, page1]);

    CDUUplinkToDataReqPage.ShowPage(mcdu, FlightPlanIndex.Active, 0);
    const tpl0 = mcdu.getLastTemplate();
    expect(tpl0[2][1]).toBe('{green}EGLL/27R{end}');
    expect(tpl0[4][0]).toBe('{cyan}{small}1013{end}{end}');
    expect(tpl0[6][0]).toBe('{cyan}{small}270/08{end}{end}');
    expect(tpl0[6][1]).toBe('{cyan}DRY{end}');
    expect(tpl0[8][0]).toBe('{cyan}{small}15°{end}{end}');
    expect(tpl0[8][1]).toBe('{cyan}OPT{end}');
    expect(tpl0[10]).toEqual(['{cyan}ON{end}', '{cyan}OFF{end}']);
    expect(tpl0[12][1]).toBe('{cyan}REQUEST*{end}');
    expect(mcdu.onRightInput[5]).toBeTypeOf('function');

    mcdu.onNextPage();
    const tpl1 = mcdu.getLastTemplate();
    expect(tpl1[0]).toEqual(['UPLINK\xa0TO\xa0DATA\xa0REQ', '2', '2']);
    expect(tpl1[2]).toEqual(['{white}---.-/--.-{end}', '{cyan}[\xa0\xa0\xa0]{end}']);
    expect(tpl1[4]).toEqual(['{white}----{end}', '{white}----{end}']);
    expect(tpl1[12][1]).toBe('{cyan}REQUEST*{end}');
  });
});
