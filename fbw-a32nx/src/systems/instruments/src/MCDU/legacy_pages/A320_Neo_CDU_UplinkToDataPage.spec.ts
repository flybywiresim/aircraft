// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { describe, expect, it, vi } from 'vitest';
import { RunwayCondition, TakeoffAntiIceSetting, TakeoffDataUplinkMessage } from '@flybywiresim/fbw-sdk';
import { FlightPlanIndex } from '../../../../fmgc/src/flightplanning/FlightPlanManager';
import { CDUPerformancePage } from './A320_Neo_CDU_PerformancePage';
import { CDUUplinkToDataPage } from './A320_Neo_CDU_UplinkToDataPage';

const sampleUplink: TakeoffDataUplinkMessage = {
  id: 'u-multi',
  timestampUtc: 1700000000000,
  airportIcao: 'EGLL',
  runwayIdents: ['27R'],
  entries: [
    {
      airportIcao: 'EGLL',
      runwayIdent: '27R',
      toShiftMeters: 0,
      max: {
        thrustType: 'MAX',
        conditionLabel: 'CONF 1+F MAX',
        airportIcao: 'EGLL',
        runwayIdent: '27R',
        toShiftMeters: null,
        towKg: 68400,
        mtowKg: 79000,
        cgPercent: 26.5,
        v1: 142,
        vr: 145,
        v2: 149,
        flapsConfig: 1,
        thsTrim: 0.4,
        flexTempC: null,
        packsOn: true,
        antiIce: TakeoffAntiIceSetting.Off,
        runwayCondition: RunwayCondition.Dry,
        oatC: 15,
        qnhHpa: 1013,
        headwindKts: 8,
      },
      flex: {
        thrustType: 'FLEX',
        conditionLabel: 'CONF 2 FLX',
        airportIcao: 'EGLL',
        runwayIdent: '27R',
        toShiftMeters: null,
        towKg: 68400,
        mtowKg: 79000,
        cgPercent: 26.5,
        v1: 136,
        vr: 139,
        v2: 143,
        flapsConfig: 2,
        thsTrim: 0.4,
        flexTempC: 61,
        packsOn: true,
        antiIce: TakeoffAntiIceSetting.Off,
        runwayCondition: RunwayCondition.Dry,
        oatC: 15,
        qnhHpa: 1013,
        headwindKts: 8,
      },
    },
    {
      airportIcao: 'EGLL',
      runwayIdent: '27R',
      toShiftMeters: 600,
      max: {
        thrustType: 'MAX',
        conditionLabel: 'CONF 1+F MAX',
        airportIcao: 'EGLL',
        runwayIdent: '27R',
        toShiftMeters: 600,
        towKg: 68400,
        mtowKg: 76000,
        cgPercent: 26.5,
        v1: 140,
        vr: 144,
        v2: 148,
        flapsConfig: 1,
        thsTrim: 0.4,
        flexTempC: null,
        packsOn: true,
        antiIce: TakeoffAntiIceSetting.Off,
        runwayCondition: RunwayCondition.Dry,
        oatC: 15,
        qnhHpa: 1013,
        headwindKts: 8,
      },
      flex: {
        thrustType: 'FLEX',
        conditionLabel: 'CONF 2 FLX',
        airportIcao: 'EGLL',
        runwayIdent: '27R',
        toShiftMeters: 600,
        towKg: 68400,
        mtowKg: 76000,
        cgPercent: 26.5,
        v1: 134,
        vr: 138,
        v2: 142,
        flapsConfig: 2,
        thsTrim: 0.4,
        flexTempC: 57,
        packsOn: true,
        antiIce: TakeoffAntiIceSetting.Off,
        runwayCondition: RunwayCondition.Dry,
        oatC: 15,
        qnhHpa: 1013,
        headwindKts: 8,
      },
    },
  ],
};

function createMockMcdu(uplink: TakeoffDataUplinkMessage | null, originRunwayIdent = 'EGLL27R') {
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
    setArrows: vi.fn(),
    getDelayBasic: () => 100,
    getDelaySwitchPage: () => 100,
    setTemplate: vi.fn((template: any[][]) => {
      lastTemplate = template;
    }),
    takeoffUplinkController: {
      getPendingUplink: vi.fn(() => uplink),
      tryInsertOption: vi.fn(() => true),
      reject: vi.fn(),
    },
    getFlightPlan: vi.fn(() => ({
      originAirport: { ident: 'EGLL' },
      originRunway: { ident: originRunwayIdent },
    })),
    getLastTemplate: () => lastTemplate,
  };
  return mcdu;
}

describe('CDUUplinkToDataPage', () => {
  it('switches between UPLINK MAX TO DATA and UPLINK FLX TO DATA via 4R and pages across intersections', () => {
    const mcdu = createMockMcdu(sampleUplink);
    CDUUplinkToDataPage.ShowPage(mcdu, FlightPlanIndex.Active, 0, 'MAX');

    // Page 1/2 MAX TO DATA (full length)
    expect(mcdu.getLastTemplate()[0]).toEqual(['UPLINK\xa0MAX\xa0TO\xa0DATA\xa0\xa0', '1', '2']);
    expect(mcdu.getLastTemplate()[8]).toEqual(['{cyan}TOGA{end}', 'FLX\xa0TO>']);
    expect(mcdu.getLastTemplate().flat().join(' ')).toContain('{green}EGLL/27R{end}');

    // Press 4R -> switches to Page 1/2 UPLINK FLX TO DATA
    mcdu.onRightInput[3]('', () => {});
    expect(mcdu.getLastTemplate()[0]).toEqual(['UPLINK\xa0FLX\xa0TO\xa0DATA\xa0\xa0', '1', '2']);
    expect(mcdu.getLastTemplate()[8]).toEqual(['{cyan}61°{end}', 'MAX\xa0TO>']);

    // Press Next Page -> stays in FLX mode on Page 2/2 (600m intersection)
    mcdu.onNextPage();
    expect(mcdu.getLastTemplate()[0]).toEqual(['UPLINK\xa0FLX\xa0TO\xa0DATA\xa0\xa0', '2', '2']);
    expect(mcdu.getLastTemplate()[8]).toEqual(['{cyan}57°{end}', 'MAX\xa0TO>']);

    // Press 4R -> switches back to Page 2/2 UPLINK MAX TO DATA
    mcdu.onRightInput[3]('', () => {});
    expect(mcdu.getLastTemplate()[0]).toEqual(['UPLINK\xa0MAX\xa0TO\xa0DATA\xa0\xa0', '2', '2']);
    expect(mcdu.getLastTemplate()[8]).toEqual(['{cyan}TOGA{end}', 'FLX\xa0TO>']);
  });

  it('highlights runway in amber when mismatched and inserts selected entry and thrust mode', () => {
    const showTakeoffSpy = vi.spyOn(CDUPerformancePage, 'ShowTAKEOFFPage').mockImplementation(() => {});
    const mcdu = createMockMcdu(sampleUplink, 'EGLL27L');
    CDUUplinkToDataPage.ShowPage(mcdu, FlightPlanIndex.Active, 1, 'FLEX');

    expect(mcdu.getLastTemplate().flat().join(' ')).toContain('{amber}EGLL/27R{end}');
    mcdu.onRightInput[5]('', () => {});
    expect(mcdu.takeoffUplinkController.tryInsertOption).toHaveBeenCalledWith(FlightPlanIndex.Active, 1, 'FLEX');
    expect(showTakeoffSpy).toHaveBeenCalledTimes(1);

    showTakeoffSpy.mockRestore();
  });
});
