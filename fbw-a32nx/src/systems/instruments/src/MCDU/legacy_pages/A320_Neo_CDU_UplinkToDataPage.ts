// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import {
  formatThsTrim,
  normalizeRunwayIdent,
  RunwayCondition,
  TakeoffAntiIceSetting,
  TakeoffUplinkThrustType,
  Units,
} from '@flybywiresim/fbw-sdk';
import { FlightPlanIndex } from '../../../../fmgc/src/flightplanning/FlightPlanManager';
import { LegacyFmsPageInterface } from '../legacy/LegacyFmsPageInterface';
import { CDUPerformancePage } from './A320_Neo_CDU_PerformancePage';
import { CDUUplinkToDataReqPage } from './A320_Neo_CDU_UplinkToDataReqPage';

export class CDUUplinkToDataPage {
  static ShowPage(
    mcdu: LegacyFmsPageInterface,
    forPlan: FlightPlanIndex = FlightPlanIndex.Active,
    entryIndex = 0,
    thrustMode: TakeoffUplinkThrustType = 'MAX',
  ): void {
    mcdu.clearDisplay();
    mcdu.page.Current = mcdu.page.PerformancePageTakeoffUplink;

    const controller = mcdu.takeoffUplinkController;
    const uplink = controller.getPendingUplink();

    mcdu.leftInputDelay[5] = () => mcdu.getDelaySwitchPage();
    mcdu.onLeftInput[5] = () => {
      CDUUplinkToDataReqPage.ShowPage(mcdu, forPlan);
    };

    if (!uplink || uplink.entries.length === 0) {
      mcdu.setArrows(false, false, false, false);
      mcdu.setTemplate([
        ['UPLINK\xa0MAX\xa0TO\xa0DATA'],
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

    const total = uplink.entries.length;
    const safeIndex = Math.max(0, Math.min(total - 1, entryIndex));
    const entry = uplink.entries[safeIndex];

    // Fall back to the available variant if the requested thrust mode is not available for this entry
    const effectiveMode: TakeoffUplinkThrustType =
      thrustMode === 'FLEX' ? (entry.flex ? 'FLEX' : 'MAX') : entry.max ? 'MAX' : 'FLEX';
    const option = effectiveMode === 'FLEX' ? entry.flex : entry.max;

    if (!option) {
      return;
    }

    const usingMetric = Units.usingMetric;
    const hasPrev = safeIndex > 0;
    const hasNext = safeIndex < total - 1;

    if (hasPrev) {
      mcdu.onPrevPage = () => {
        CDUUplinkToDataPage.ShowPage(mcdu, forPlan, safeIndex - 1, effectiveMode);
      };
    }
    if (hasNext) {
      mcdu.onNextPage = () => {
        CDUUplinkToDataPage.ShowPage(mcdu, forPlan, safeIndex + 1, effectiveMode);
      };
    }

    const plan = mcdu.getFlightPlan(forPlan);
    const activeAirport = plan.originAirport?.ident?.trim().toUpperCase() ?? '';
    const activeRunway = normalizeRunwayIdent(plan.originRunway?.ident);
    const airportMatches = !activeAirport || activeAirport === option.airportIcao;
    const runwayMatches = !activeRunway || activeRunway === normalizeRunwayIdent(option.runwayIdent);
    const rwyColor = airportMatches && runwayMatches ? 'green' : 'amber';

    const rwyDisplay = option.airportIcao ? `${option.airportIcao}/${option.runwayIdent}` : option.runwayIdent;

    const towUser = ((usingMetric ? option.towKg : Units.kilogramToPound(option.towKg)) / 1000).toFixed(1);
    const cgStr = option.cgPercent !== null ? option.cgPercent.toFixed(1) : '--.-';
    const towCgDisplay = `${towUser}/${cgStr}`;

    const qnhDisplay = `${Math.round(option.qnhHpa)}`;

    const windSpeed = option.windSpeedKts ?? option.headwindKts;
    let windDisplay: string;
    if (option.windDirection !== undefined) {
      windDisplay = `${Math.round(option.windDirection).toString().padStart(3, '0')}/${Math.round(windSpeed).toString().padStart(2, '0')}`;
    } else if (windSpeed === 0) {
      windDisplay = '0';
    } else {
      windDisplay = `${windSpeed > 0 ? 'HD' : 'TL'}${Math.abs(Math.round(windSpeed)).toString().padStart(2, '0')}`;
    }

    const oatDisplay = `${Math.round(option.oatC)}°`;

    const antiIceShort =
      option.antiIce === TakeoffAntiIceSetting.EngineWing
        ? 'E+W'
        : option.antiIce === TakeoffAntiIceSetting.Engine
          ? 'ENG'
          : 'OFF';
    const packsAntiIceDisplay = `${option.packsOn ? 'ON' : 'OFF'}/${antiIceShort}`;
    const rwyCondDisplay = option.runwayCondition === RunwayCondition.Dry ? 'DRY' : 'WET';

    const shiftUnit = usingMetric ? '[M]' : '[FT]';
    const shiftMeters = option.toShiftMeters ?? 0;
    const shiftVal = Math.round(usingMetric ? shiftMeters : Units.metreToFoot(shiftMeters));
    const toShiftDisplay = `{small}${shiftUnit}{end}${shiftVal.toFixed(0)}`;

    const thsDisplay = formatThsTrim(option.thsTrim) ?? '---';
    const flapsThsDisplay = `${option.flapsConfig}/${thsDisplay}`;

    const isFlex = effectiveMode === 'FLEX';
    const pageTitle = isFlex ? 'UPLINK\xa0FLX\xa0TO\xa0DATA\xa0\xa0' : 'UPLINK\xa0MAX\xa0TO\xa0DATA\xa0\xa0';
    const headerRow = total > 1 ? [pageTitle, `${safeIndex + 1}`, `${total}`] : [pageTitle];

    const center4Label = isFlex ? 'FLX' : 'THRUST';
    const center4Value = isFlex && option.flexTempC !== null ? `${option.flexTempC.toFixed(0)}°` : 'TOGA';

    // [4R] switches between UPLINK MAX TO DATA and UPLINK FLX TO DATA for the current runway/intersection
    let switchModePrompt = '';
    if (!isFlex && entry.flex !== null) {
      switchModePrompt = 'FLX\xa0TO>';
      mcdu.rightInputDelay[3] = () => mcdu.getDelaySwitchPage();
      mcdu.onRightInput[3] = () => {
        CDUUplinkToDataPage.ShowPage(mcdu, forPlan, safeIndex, 'FLEX');
      };
    } else if (isFlex && entry.max !== null) {
      switchModePrompt = 'MAX\xa0TO>';
      mcdu.rightInputDelay[3] = () => mcdu.getDelaySwitchPage();
      mcdu.onRightInput[3] = () => {
        CDUUplinkToDataPage.ShowPage(mcdu, forPlan, safeIndex, 'MAX');
      };
    }

    mcdu.rightInputDelay[4] = () => mcdu.getDelayBasic();
    mcdu.onRightInput[4] = () => {
      controller.reject();
      CDUPerformancePage.ShowTAKEOFFPage(mcdu, forPlan);
    };

    mcdu.rightInputDelay[5] = () => mcdu.getDelayBasic();
    mcdu.onRightInput[5] = () => {
      if (controller.tryInsertOption(forPlan, safeIndex, effectiveMode)) {
        CDUPerformancePage.ShowTAKEOFFPage(mcdu, forPlan);
      }
    };

    mcdu.setTemplate([
      headerRow,
      ['\xa0TOW/CG', 'RWY\xa0', 'V1'],
      [`{green}${towCgDisplay}{end}`, `{${rwyColor}}${rwyDisplay}{end}`, `{green}${option.v1.toFixed(0)}{end}`],
      ['\xa0QNH', 'TO\xa0SHIFT\xa0', 'VR'],
      [`{green}${qnhDisplay}{end}`, `{green}${toShiftDisplay}{end}`, `{green}${option.vr.toFixed(0)}{end}`],
      ['\xa0WIND', 'FLAPS/THS', 'V2'],
      [`{green}${windDisplay}{end}`, `{green}${flapsThsDisplay}{end}`, `{green}${option.v2.toFixed(0)}{end}`],
      ['\xa0OAT', '', center4Label],
      [`{green}${oatDisplay}{end}`, switchModePrompt, `{green}${center4Value}{end}`],
      ['\xa0PK/AI', '', 'COND'],
      [`{green}${packsAntiIceDisplay}{end}`, '{amber}REJECT*{end}', `{green}${rwyCondDisplay}{end}`],
      ['\xa0TO\xa0DATA', 'UPLINK\xa0'],
      ['<REQ', '{amber}INSERT*{end}'],
    ]);
  }
}
