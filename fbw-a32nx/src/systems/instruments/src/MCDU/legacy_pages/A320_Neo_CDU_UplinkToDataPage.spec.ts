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
        windDirection: 270,
        windSpeedKts: 8,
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
        windDirection: 270,
        windSpeedKts: 8,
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
        windDirection: 270,
        windSpeedKts: 8,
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
        windDirection: 270,
        windSpeedKts: 8,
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
  it('mirrors REQ fields with V-speeds in the center column and toggles MAX/FLX via 4R', () => {
    const mcdu = createMockMcdu(sampleUplink);
    CDUUplinkToDataPage.ShowPage(mcdu, FlightPlanIndex.Active, 0, 'MAX');

    // Page 1/2 MAX TO DATA (full length)
    const tplMax = mcdu.getLastTemplate();
    expect(tplMax[0]).toEqual(['UPLINK\xa0MAX\xa0TO\xa0DATA\xa0\xa0', '1', '2']);
    expect(tplMax[1]).toEqual(['\xa0TOW/CG', 'RWY\xa0', 'V1']);
    expect(tplMax[2]).toEqual(['{green}68.4/26.5{end}', '{green}EGLL/27R{end}', '{green}142{end}']);
    expect(tplMax[3]).toEqual(['\xa0QNH', 'TO\xa0SHIFT\xa0', 'VR']);
    expect(tplMax[4]).toEqual(['{green}1013{end}', '{green}{small}[M]{end}0{end}', '{green}145{end}']);
    expect(tplMax[5]).toEqual(['\xa0WIND', 'FLAPS/THS', 'V2']);
    expect(tplMax[6]).toEqual(['{green}270/08{end}', '{green}1/UP0.4{end}', '{green}149{end}']);
    expect(tplMax[8]).toEqual(['{green}15°{end}', 'FLX\xa0TO>', '{green}TOGA{end}']);
    expect(tplMax[10]).toEqual(['{green}ON/OFF{end}', '{amber}REJECT*{end}', '{green}DRY{end}']);

    // Press 4R -> switches to Page 1/2 UPLINK FLX TO DATA
    mcdu.onRightInput[3]('', () => {});
    const tplFlx = mcdu.getLastTemplate();
    expect(tplFlx[0]).toEqual(['UPLINK\xa0FLX\xa0TO\xa0DATA\xa0\xa0', '1', '2']);
    expect(tplFlx[2][2]).toBe('{green}136{end}');
    expect(tplFlx[4][2]).toBe('{green}139{end}');
    expect(tplFlx[6][2]).toBe('{green}143{end}');
    expect(tplFlx[8]).toEqual(['{green}15°{end}', 'MAX\xa0TO>', '{green}61°{end}']);

    // Press Next Page -> stays in FLX mode on Page 2/2 (600m intersection)
    mcdu.onNextPage();
    expect(mcdu.getLastTemplate()[0]).toEqual(['UPLINK\xa0FLX\xa0TO\xa0DATA\xa0\xa0', '2', '2']);
    expect(mcdu.getLastTemplate()[8]).toEqual(['{green}15°{end}', 'MAX\xa0TO>', '{green}57°{end}']);

    // Press 4R -> switches back to Page 2/2 UPLINK MAX TO DATA
    mcdu.onRightInput[3]('', () => {});
    expect(mcdu.getLastTemplate()[0]).toEqual(['UPLINK\xa0MAX\xa0TO\xa0DATA\xa0\xa0', '2', '2']);
    expect(mcdu.getLastTemplate()[8]).toEqual(['{green}15°{end}', 'FLX\xa0TO>', '{green}TOGA{end}']);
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
