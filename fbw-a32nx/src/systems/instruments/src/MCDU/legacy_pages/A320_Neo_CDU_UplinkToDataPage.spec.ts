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
  runwayIdent: '27R',
  options: [
    {
      conditionLabel: 'CONF 1+F FLEX',
      airportIcao: 'EGLL',
      runwayIdent: '27R',
      toShiftMeters: 0,
      towKg: 68400,
      mtowKg: 79000,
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
      oatC: 15,
      qnhHpa: 1013,
      headwindKts: 8,
    },
    {
      conditionLabel: 'CONF 2 FLEX',
      airportIcao: 'EGLL',
      runwayIdent: '27R',
      toShiftMeters: 0,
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
    clearDisplay: vi.fn(),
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
  it('shows multi-option page counter, arrows, and cycles between options', () => {
    const mcdu = createMockMcdu(sampleUplink);
    CDUUplinkToDataPage.ShowPage(mcdu, FlightPlanIndex.Active, 0);

    expect(mcdu.setArrows).toHaveBeenCalledWith(false, false, false, true);
    expect(mcdu.getLastTemplate()[0]).toEqual(['UPLINK\xa0TO\xa0DATA', '1', '2']);
    expect(mcdu.getLastTemplate().flat().join(' ')).toContain('{green}EGLL/27R{end}');
    expect(mcdu.getLastTemplate().flat().join(' ')).toContain('58°');

    mcdu.onNextPage();
    expect(mcdu.setArrows).toHaveBeenLastCalledWith(false, false, true, false);
    expect(mcdu.getLastTemplate()[0]).toEqual(['UPLINK\xa0TO\xa0DATA', '2', '2']);
    expect(mcdu.getLastTemplate().flat().join(' ')).toContain('61°');
  });

  it('highlights runway in amber when mismatched and inserts selected option index', () => {
    const showTakeoffSpy = vi.spyOn(CDUPerformancePage, 'ShowTAKEOFFPage').mockImplementation(() => {});
    const mcdu = createMockMcdu(sampleUplink, 'EGLL27L');
    CDUUplinkToDataPage.ShowPage(mcdu, FlightPlanIndex.Active, 1);

    expect(mcdu.getLastTemplate().flat().join(' ')).toContain('{amber}EGLL/27R{end}');
    mcdu.onRightInput[5]('', () => {});
    expect(mcdu.takeoffUplinkController.tryInsertOption).toHaveBeenCalledWith(FlightPlanIndex.Active, 1);
    expect(showTakeoffSpy).toHaveBeenCalledTimes(1);

    showTakeoffSpy.mockRestore();
  });
});
