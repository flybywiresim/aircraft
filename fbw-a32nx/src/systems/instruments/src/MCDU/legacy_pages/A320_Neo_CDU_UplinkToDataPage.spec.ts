// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { describe, expect, it, vi } from 'vitest';
import { RunwayCondition, TakeoffAntiIceSetting, TakeoffPerformanceUplink } from '@flybywiresim/fbw-sdk';
import { CDUUplinkToDataPage } from './A320_Neo_CDU_UplinkToDataPage';
import { CDUPerformancePage } from './A320_Neo_CDU_PerformancePage';
import { FlightPlanIndex } from '../../../../fmgc/src/flightplanning/FlightPlanManager';

function createMockMcdu(
  pendingUplink: TakeoffPerformanceUplink | null,
  originAirportIdent = 'EGLL',
  originRunwayIdent = 'RW27R',
) {
  let lastTemplate: any[][] = [];
  const mcdu: any = {
    page: {
      Current: 0,
      PerformancePageTakeoff: 27,
      PerformancePageTakeoffUplink: 87,
    },
    onLeftInput: [],
    onRightInput: [],
    leftInputDelay: [],
    rightInputDelay: [],
    clearDisplay: vi.fn(),
    getDelayBasic: () => 100,
    getDelaySwitchPage: () => 100,
    setTemplate: vi.fn((template: any[][]) => {
      lastTemplate = template;
    }),
    getPendingTakeoffUplink: vi.fn(() => pendingUplink),
    tryInsertTakeoffUplink: vi.fn(() => true),
    rejectTakeoffUplink: vi.fn(),
    getFlightPlan: vi.fn(() => ({
      originAirport: originAirportIdent ? { ident: originAirportIdent } : undefined,
      originRunway: originRunwayIdent ? { ident: originRunwayIdent } : undefined,
    })),
    getLastTemplate: () => lastTemplate,
  };
  return mcdu;
}

const sampleUplink: TakeoffPerformanceUplink = {
  id: 'u-1',
  timestampUtc: 1700000000000,
  airportIcao: 'EGLL',
  runwayIdent: '27R',
  toShiftMeters: 300,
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
};

describe('CDUUplinkToDataPage', () => {
  it('shows NO UPLINK DATA when no uplink is pending', () => {
    const mcdu = createMockMcdu(null);
    CDUUplinkToDataPage.ShowPage(mcdu, FlightPlanIndex.Active);

    expect(mcdu.page.Current).toBe(mcdu.page.PerformancePageTakeoffUplink);
    expect(mcdu.getLastTemplate().flat().join(' ')).toContain('NO\xa0UPLINK\xa0DATA');
  });

  it('renders uplink details in green when runway matches and amber when mismatched', () => {
    const matchingMcdu = createMockMcdu(sampleUplink, 'EGLL', 'RW27R');
    CDUUplinkToDataPage.ShowPage(matchingMcdu, FlightPlanIndex.Active);
    const matchingText = matchingMcdu.getLastTemplate().flat().join(' ');
    expect(matchingText).toContain('{green}EGLL/27R{end}');
    expect(matchingText).toContain('1/UP0.4');
    expect(matchingText).toContain('58°');
    expect(matchingText).toContain('INSERT*');

    const mismatchMcdu = createMockMcdu(sampleUplink, 'EGLL', 'RW27L');
    CDUUplinkToDataPage.ShowPage(mismatchMcdu, FlightPlanIndex.Active);
    expect(mismatchMcdu.getLastTemplate().flat().join(' ')).toContain('{amber}EGLL/27R{end}');
  });

  it('wires LSK 6R to insert, LSK 5R to reject, and LSK 6L to return', () => {
    const showTakeoffSpy = vi.spyOn(CDUPerformancePage, 'ShowTAKEOFFPage').mockImplementation(() => {});
    const mcdu = createMockMcdu(sampleUplink);
    CDUUplinkToDataPage.ShowPage(mcdu, FlightPlanIndex.Active);

    mcdu.onRightInput[5]('', () => {});
    expect(mcdu.tryInsertTakeoffUplink).toHaveBeenCalledWith(FlightPlanIndex.Active);
    expect(showTakeoffSpy).toHaveBeenCalledTimes(1);

    mcdu.onRightInput[4]('', () => {});
    expect(mcdu.rejectTakeoffUplink).toHaveBeenCalledTimes(1);
    expect(showTakeoffSpy).toHaveBeenCalledTimes(2);

    mcdu.onLeftInput[5]('', () => {});
    expect(showTakeoffSpy).toHaveBeenCalledTimes(3);

    showTakeoffSpy.mockRestore();
  });
});
