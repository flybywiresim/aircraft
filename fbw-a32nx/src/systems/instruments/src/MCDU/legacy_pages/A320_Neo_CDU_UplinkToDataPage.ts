// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { formatThsTrim, normalizeRunwayIdent, TakeoffAntiIceSetting } from '@flybywiresim/fbw-sdk';
import { FlightPlanIndex } from '../../../../fmgc/src/flightplanning/FlightPlanManager';
import { LegacyFmsPageInterface } from '../legacy/LegacyFmsPageInterface';
import { CDUPerformancePage } from './A320_Neo_CDU_PerformancePage';

export class CDUUplinkToDataPage {
  static ShowPage(mcdu: LegacyFmsPageInterface, forPlan: FlightPlanIndex = FlightPlanIndex.Active): void {
    mcdu.clearDisplay();
    mcdu.page.Current = mcdu.page.PerformancePageTakeoffUplink;

    const uplink = mcdu.getPendingTakeoffUplink();

    mcdu.leftInputDelay[5] = () => mcdu.getDelaySwitchPage();
    mcdu.onLeftInput[5] = () => {
      CDUPerformancePage.ShowTAKEOFFPage(mcdu, forPlan);
    };

    if (!uplink) {
      mcdu.setTemplate([
        ['UPLINK\xa0TO\xa0DATA'],
        [''],
        [''],
        [''],
        ['\xa0\xa0\xa0\xa0NO\xa0UPLINK\xa0DATA'],
        [''],
        [''],
        [''],
        [''],
        [''],
        [''],
        ['\xa0PERF\xa0TO'],
        ['<RETURN'],
      ]);
      return;
    }

    const plan = mcdu.getFlightPlan(forPlan);
    const activeAirport = plan.originAirport?.ident?.trim().toUpperCase() ?? '';
    const activeRunway = normalizeRunwayIdent(plan.originRunway?.ident);
    const airportMatches = !activeAirport || activeAirport === uplink.airportIcao;
    const runwayMatches = !activeRunway || activeRunway === normalizeRunwayIdent(uplink.runwayIdent);
    const rwyColor = airportMatches && runwayMatches ? 'green' : 'amber';

    const rwyDisplay = uplink.airportIcao ? `${uplink.airportIcao}/${uplink.runwayIdent}` : uplink.runwayIdent;

    const toShiftDisplay =
      uplink.toShiftMeters !== null && uplink.toShiftMeters > 0
        ? `{small}[M]{end}${uplink.toShiftMeters.toFixed(0)}`
        : '{small}[M]{end}0';

    const thsDisplay = formatThsTrim(uplink.thsTrim) ?? '---';
    const flapsThsDisplay = `${uplink.flapsConfig}/${thsDisplay}`;

    const towTonnes = (uplink.towKg / 1000).toFixed(1);
    const cgDisplay = uplink.cgPercent !== null ? uplink.cgPercent.toFixed(1) : '--.-';
    const towCgDisplay = `${towTonnes}/${cgDisplay}`;

    const flexDisplay = uplink.flexTempC !== null ? `${uplink.flexTempC.toFixed(0)}°` : 'TOGA';

    const antiIceShort =
      uplink.antiIce === TakeoffAntiIceSetting.EngineWing
        ? 'ENG+WNG'
        : uplink.antiIce === TakeoffAntiIceSetting.Engine
          ? 'ENG'
          : 'OFF';
    const packsAntiIceDisplay = `${uplink.packsOn ? 'ON' : 'OFF'}/${antiIceShort}`;

    mcdu.rightInputDelay[4] = () => mcdu.getDelayBasic();
    mcdu.onRightInput[4] = () => {
      mcdu.rejectTakeoffUplink();
      CDUPerformancePage.ShowTAKEOFFPage(mcdu, forPlan);
    };

    mcdu.rightInputDelay[5] = () => mcdu.getDelayBasic();
    mcdu.onRightInput[5] = () => {
      if (mcdu.tryInsertTakeoffUplink(forPlan)) {
        CDUPerformancePage.ShowTAKEOFFPage(mcdu, forPlan);
      }
    };

    mcdu.setTemplate([
      ['UPLINK\xa0TO\xa0DATA'],
      ['\xa0V1', 'RWY\xa0'],
      [`{cyan}${uplink.v1.toFixed(0).padEnd(3)}{end}`, `{${rwyColor}}${rwyDisplay}{end}`],
      ['\xa0VR', 'TO\xa0SHIFT\xa0'],
      [`{cyan}${uplink.vr.toFixed(0).padEnd(3)}{end}`, `{cyan}${toShiftDisplay}{end}`],
      ['\xa0V2', 'FLAPS/THS'],
      [`{cyan}${uplink.v2.toFixed(0).padEnd(3)}{end}`, `{cyan}${flapsThsDisplay}{end}`],
      ['TOW/CG', 'FLEX\xa0TO\xa0TEMP'],
      [`{cyan}${towCgDisplay}{end}`, `{cyan}${flexDisplay}{end}`],
      ['PACKS/A.ICE', ''],
      [`{cyan}${packsAntiIceDisplay}{end}`, '{amber}REJECT*{end}'],
      ['\xa0PERF\xa0TO', 'UPLINK\xa0'],
      ['<RETURN', '{amber}INSERT*{end}'],
    ]);
  }
}
