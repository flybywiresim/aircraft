// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { formatThsTrim, normalizeRunwayIdent, TakeoffAntiIceSetting, Units } from '@flybywiresim/fbw-sdk';
import { FlightPlanIndex } from '../../../../fmgc/src/flightplanning/FlightPlanManager';
import { LegacyFmsPageInterface } from '../legacy/LegacyFmsPageInterface';
import { CDUPerformancePage } from './A320_Neo_CDU_PerformancePage';
import { CDUUplinkToDataReqPage } from './A320_Neo_CDU_UplinkToDataReqPage';

export class CDUUplinkToDataPage {
  static ShowPage(
    mcdu: LegacyFmsPageInterface,
    forPlan: FlightPlanIndex = FlightPlanIndex.Active,
    optionIndex = 0,
  ): void {
    mcdu.clearDisplay();
    mcdu.page.Current = mcdu.page.PerformancePageTakeoffUplink;

    const controller = mcdu.takeoffUplinkController;
    const uplink = controller.getPendingUplink();

    mcdu.leftInputDelay[5] = () => mcdu.getDelaySwitchPage();
    mcdu.onLeftInput[5] = () => {
      CDUUplinkToDataReqPage.ShowPage(mcdu, forPlan);
    };

    if (!uplink || uplink.options.length === 0) {
      mcdu.setArrows(false, false, false, false);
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
        ['\xa0TO\xa0DATA'],
        ['<REQ'],
      ]);
      return;
    }

    const total = uplink.options.length;
    const safeIndex = Math.max(0, Math.min(total - 1, optionIndex));
    const option = uplink.options[safeIndex];
    const usingMetric = Units.usingMetric;

    const hasPrev = safeIndex > 0;
    const hasNext = safeIndex < total - 1;

    if (hasPrev) {
      mcdu.onPrevPage = () => {
        CDUUplinkToDataPage.ShowPage(mcdu, forPlan, safeIndex - 1);
      };
    }
    if (hasNext) {
      mcdu.onNextPage = () => {
        CDUUplinkToDataPage.ShowPage(mcdu, forPlan, safeIndex + 1);
      };
    }

    const plan = mcdu.getFlightPlan(forPlan);
    const activeAirport = plan.originAirport?.ident?.trim().toUpperCase() ?? '';
    const activeRunway = normalizeRunwayIdent(plan.originRunway?.ident);
    const airportMatches = !activeAirport || activeAirport === option.airportIcao;
    const runwayMatches = !activeRunway || activeRunway === normalizeRunwayIdent(option.runwayIdent);
    const rwyColor = airportMatches && runwayMatches ? 'green' : 'amber';

    const rwyDisplay = option.airportIcao ? `${option.airportIcao}/${option.runwayIdent}` : option.runwayIdent;

    const shiftUnit = usingMetric ? '[M]' : '[FT]';
    const shiftMeters = option.toShiftMeters ?? 0;
    const shiftVal = Math.round(usingMetric ? shiftMeters : Units.metreToFoot(shiftMeters));
    const toShiftDisplay = `{small}${shiftUnit}{end}${shiftVal.toFixed(0)}`;

    const thsDisplay = formatThsTrim(option.thsTrim) ?? '---';
    const flapsThsDisplay = `${option.flapsConfig}/${thsDisplay}`;

    const towUser = ((usingMetric ? option.towKg : Units.kilogramToPound(option.towKg)) / 1000).toFixed(1);
    const mtowUser =
      option.mtowKg !== null
        ? ((usingMetric ? option.mtowKg : Units.kilogramToPound(option.mtowKg)) / 1000).toFixed(1)
        : '--.-';
    const towMtowDisplay = `${towUser}/${mtowUser}`;

    const isFlex = option.thrustType ? option.thrustType === 'FLEX' : option.flexTempC !== null;
    const pageTitle = isFlex ? 'UPLINK\xa0FLEX\xa0TO\xa0DATA\xa0\xa0' : 'UPLINK\xa0MAX\xa0TO\xa0DATA\xa0\xa0';
    const headerRow = total > 1 ? [pageTitle, `${safeIndex + 1}`, `${total}`] : [pageTitle];
    const confHeader = option.flapsConfig === 1 ? 'CONF\xa01+F' : `CONF\xa0${option.flapsConfig}`;

    const thrustLabel = isFlex ? 'FLEX\xa0TO\xa0TEMP' : 'TO\xa0THRUST\xa0';
    const thrustDisplay = isFlex && option.flexTempC !== null ? `${option.flexTempC.toFixed(0)}°` : 'TOGA';

    const antiIceShort =
      option.antiIce === TakeoffAntiIceSetting.EngineWing
        ? 'ENG+WNG'
        : option.antiIce === TakeoffAntiIceSetting.Engine
          ? 'ENG'
          : 'OFF';
    const packsAntiIceDisplay = `${option.packsOn ? 'ON' : 'OFF'}/${antiIceShort}`;

    mcdu.rightInputDelay[4] = () => mcdu.getDelayBasic();
    mcdu.onRightInput[4] = () => {
      controller.reject();
      CDUPerformancePage.ShowTAKEOFFPage(mcdu, forPlan);
    };

    mcdu.rightInputDelay[5] = () => mcdu.getDelayBasic();
    mcdu.onRightInput[5] = () => {
      if (controller.tryInsertOption(forPlan, safeIndex)) {
        CDUPerformancePage.ShowTAKEOFFPage(mcdu, forPlan);
      }
    };

    mcdu.setTemplate([
      headerRow,
      ['\xa0V1', 'RWY\xa0', confHeader],
      [`{cyan}${option.v1.toFixed(0).padEnd(3)}{end}`, `{${rwyColor}}${rwyDisplay}{end}`],
      ['\xa0VR', 'TO\xa0SHIFT\xa0'],
      [`{cyan}${option.vr.toFixed(0).padEnd(3)}{end}`, `{cyan}${toShiftDisplay}{end}`],
      ['\xa0V2', 'FLAPS/THS'],
      [`{cyan}${option.v2.toFixed(0).padEnd(3)}{end}`, `{cyan}${flapsThsDisplay}{end}`],
      ['\xa0TOW/MTOW', thrustLabel],
      [`{cyan}${towMtowDisplay}{end}`, `{cyan}${thrustDisplay}{end}`],
      ['\xa0PACKS/A.ICE', ''],
      [`{cyan}${packsAntiIceDisplay}{end}`, '{amber}REJECT*{end}'],
      ['\xa0TO\xa0DATA', 'UPLINK\xa0'],
      ['<REQ', '{amber}INSERT*{end}'],
    ]);
  }
}
