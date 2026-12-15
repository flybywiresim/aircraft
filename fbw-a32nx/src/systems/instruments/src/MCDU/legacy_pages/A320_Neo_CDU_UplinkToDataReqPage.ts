// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { RunwayCondition, TakeoffAntiIceSetting, Units } from '@flybywiresim/fbw-sdk';
import { FlightPlanIndex } from '../../../../fmgc/src/flightplanning/FlightPlanManager';
import { TakeoffRequestPageIndex } from '../legacy/AocTakeoffUplinkController';
import { LegacyFmsPageInterface } from '../legacy/LegacyFmsPageInterface';
import { CDUPerformancePage } from './A320_Neo_CDU_PerformancePage';
import { CDUUplinkToDataPage } from './A320_Neo_CDU_UplinkToDataPage';

export class CDUUplinkToDataReqPage {
  static ShowPage(
    mcdu: LegacyFmsPageInterface,
    forPlan: FlightPlanIndex = FlightPlanIndex.Active,
    pageIndex: TakeoffRequestPageIndex = 0,
  ): void {
    mcdu.clearDisplay();
    mcdu.page.Current = mcdu.page.PerformancePageTakeoffUplinkReq;

    const controller = mcdu.takeoffUplinkController;
    controller.setActiveReqPageIndex(pageIndex);

    const values = controller.getResolvedRequestValues(forPlan, pageIndex);
    const isPending = controller.isRequestPending();
    const hasPendingUplink = controller.hasPendingUplink();
    const usingMetric = Units.usingMetric;

    // Horizontal paging between Runway 1 (1/2) and Runway 2 (2/2)
    if (pageIndex === 0) {
      mcdu.onNextPage = () => {
        CDUUplinkToDataReqPage.ShowPage(mcdu, forPlan, 1);
      };
    } else {
      mcdu.onPrevPage = () => {
        CDUUplinkToDataReqPage.ShowPage(mcdu, forPlan, 0);
      };
    }

    const hasAirport = values.airportIcao !== null;
    const hasRunwayOnPage = values.runwayIdent !== null;
    const fieldColor = isPending ? 'white' : 'cyan';

    let rwyCell: string;
    if (hasRunwayOnPage) {
      const rwyColor = isPending ? 'white' : values.runwayIsPilotOverride ? 'cyan' : 'green';
      rwyCell = `{${rwyColor}}${values.airportIcao}/${values.runwayIdent}{end}`;
    } else if (hasAirport) {
      rwyCell = `{${fieldColor}}[\xa0\xa0\xa0]{end}`;
    } else {
      rwyCell = '{white}---{end}';
    }

    const shiftUnit = usingMetric ? '[M]' : '[FT]';
    const shiftDisplayed = Math.round(usingMetric ? values.toShiftMeters : Units.metreToFoot(values.toShiftMeters));
    const toShiftCell = hasRunwayOnPage
      ? `{${fieldColor}}{small}${shiftUnit}{end}${shiftDisplayed.toFixed(0)}{end}`
      : '{white}----{end}';

    let towCgCell: string;
    if (!hasRunwayOnPage) {
      towCgCell = '{white}---.-/--.-{end}';
    } else if (values.towKg !== null) {
      const towUser = (usingMetric ? values.towKg : Units.kilogramToPound(values.towKg)) / 1000;
      const towStr = towUser.toFixed(1);
      const cgStr = values.cgPercent !== null ? values.cgPercent.toFixed(1) : '--.-';
      const sizeTag = values.towIsPilotEntered || values.cgIsPilotEntered ? 'big' : 'small';
      towCgCell = `{${fieldColor}}{${sizeTag}}${towStr}/${cgStr}{end}{end}`;
    } else {
      towCgCell = '{amber}___._/__.__{end}';
    }

    const rwyCondCell = hasRunwayOnPage
      ? `{${fieldColor}}${values.runwayCondition === RunwayCondition.Dry ? 'DRY' : 'WET'}{end}`
      : '{white}---{end}';

    let windCell: string;
    if (!hasRunwayOnPage) {
      windCell = '{white}---/--{end}';
    } else {
      const windSize = values.windIsPilotEntered ? 'big' : 'small';
      let windStr: string;
      if (values.windDirection !== undefined) {
        windStr = `${Math.round(values.windDirection).toString().padStart(3, '0')}/${Math.round(values.windSpeedKts).toString().padStart(2, '0')}`;
      } else if (values.windSpeedKts === 0) {
        windStr = '0';
      } else {
        windStr = `${values.windSpeedKts > 0 ? 'HD' : 'TL'}${Math.abs(Math.round(values.windSpeedKts)).toString().padStart(2, '0')}`;
      }
      windCell = `{${fieldColor}}{${windSize}}${windStr}{end}{end}`;
    }

    const oatSize = values.oatIsPilotEntered ? 'big' : 'small';
    const oatCell = hasRunwayOnPage
      ? `{${fieldColor}}{${oatSize}}${Math.round(values.oatC)}°{end}{end}`
      : '{white}---{end}';

    const qnhSize = values.qnhIsPilotEntered ? 'big' : 'small';
    const qnhCell = hasRunwayOnPage
      ? `{${fieldColor}}{${qnhSize}}${Math.round(values.qnhHpa)}{end}{end}`
      : '{white}----{end}';

    const confText = values.flapsConfig === null ? 'OPT' : `CONF\xa0${values.flapsConfig}`;
    const confCell = hasRunwayOnPage ? `{${fieldColor}}${confText}{end}` : '{white}---{end}';

    const packsCell = hasRunwayOnPage ? `{${fieldColor}}${values.packsOn ? 'ON' : 'OFF'}{end}` : '{white}---{end}';
    const antiIceText =
      values.antiIce === TakeoffAntiIceSetting.EngineWing
        ? 'ENG+WNG'
        : values.antiIce === TakeoffAntiIceSetting.Engine
          ? 'ENG'
          : 'OFF';
    const antiIceCell = hasRunwayOnPage ? `{${fieldColor}}${antiIceText}{end}` : '{white}---{end}';

    if (hasAirport) {
      mcdu.onRightInput[0] = (value, scratchpadCallback) => {
        if (controller.trySetDraftRunway(value, pageIndex, forPlan)) {
          CDUUplinkToDataReqPage.ShowPage(mcdu, forPlan, pageIndex);
        } else {
          scratchpadCallback();
        }
      };
    }

    if (hasRunwayOnPage) {
      mcdu.onLeftInput[0] = (value, scratchpadCallback) => {
        if (controller.trySetDraftTowCg(value, pageIndex, forPlan, usingMetric)) {
          CDUUplinkToDataReqPage.ShowPage(mcdu, forPlan, pageIndex);
        } else {
          scratchpadCallback();
        }
      };

      mcdu.onLeftInput[1] = (value, scratchpadCallback) => {
        if (controller.trySetDraftQnh(value)) {
          CDUUplinkToDataReqPage.ShowPage(mcdu, forPlan, pageIndex);
        } else {
          scratchpadCallback();
        }
      };

      mcdu.onRightInput[1] = (value, scratchpadCallback) => {
        if (controller.trySetDraftToShift(value, pageIndex, forPlan, usingMetric)) {
          CDUUplinkToDataReqPage.ShowPage(mcdu, forPlan, pageIndex);
        } else {
          scratchpadCallback();
        }
      };

      mcdu.onLeftInput[2] = (value, scratchpadCallback) => {
        if (controller.trySetDraftWind(value)) {
          CDUUplinkToDataReqPage.ShowPage(mcdu, forPlan, pageIndex);
        } else {
          scratchpadCallback();
        }
      };

      mcdu.onRightInput[2] = () => {
        if (controller.toggleDraftRunwayCondition(pageIndex, forPlan)) {
          CDUUplinkToDataReqPage.ShowPage(mcdu, forPlan, pageIndex);
        }
      };

      mcdu.onLeftInput[3] = (value, scratchpadCallback) => {
        if (controller.trySetDraftOat(value, pageIndex, forPlan)) {
          CDUUplinkToDataReqPage.ShowPage(mcdu, forPlan, pageIndex);
        } else {
          scratchpadCallback();
        }
      };

      mcdu.onRightInput[3] = (value, scratchpadCallback) => {
        if (controller.trySetDraftFlaps(value, pageIndex, forPlan)) {
          CDUUplinkToDataReqPage.ShowPage(mcdu, forPlan, pageIndex);
        } else {
          scratchpadCallback();
        }
      };

      mcdu.onLeftInput[4] = () => {
        if (controller.toggleDraftPacks(pageIndex, forPlan)) {
          CDUUplinkToDataReqPage.ShowPage(mcdu, forPlan, pageIndex);
        }
      };

      mcdu.onRightInput[4] = () => {
        if (controller.cycleDraftAntiIce(pageIndex, forPlan)) {
          CDUUplinkToDataReqPage.ShowPage(mcdu, forPlan, pageIndex);
        }
      };
    }

    let left6Label = '\xa0PERF\xa0TO';
    let left6Cell = '<RETURN';
    mcdu.leftInputDelay[5] = () => mcdu.getDelaySwitchPage();
    if (hasPendingUplink) {
      left6Label = '{cyan}\xa0RECEIVED{end}';
      left6Cell = '{cyan}<TO\xa0DATA{end}';
      mcdu.onLeftInput[5] = () => {
        CDUUplinkToDataPage.ShowPage(mcdu, forPlan, 0);
      };
    } else {
      mcdu.onLeftInput[5] = () => {
        CDUPerformancePage.ShowTAKEOFFPage(mcdu, forPlan);
      };
    }

    const canSend = !isPending && values.configuredRunwayCount > 0;
    const right6Label = 'TO\xa0DATA\xa0';
    let right6Cell = '{cyan}REQUEST*{end}';
    if (isPending) {
      right6Cell = '{white}REQ\xa0PENDING{end}';
    } else if (!canSend) {
      right6Cell = '{white}REQUEST\xa0{end}';
    } else {
      mcdu.rightInputDelay[5] = () => mcdu.getDelayBasic();
      mcdu.onRightInput[5] = () => {
        controller.sendRequest(forPlan);
      };
    }

    mcdu.setTemplate([
      ['UPLINK\xa0TO\xa0DATA\xa0REQ', `${pageIndex + 1}`, '2'],
      ['\xa0TOW/CG', 'RWY\xa0'],
      [towCgCell, rwyCell],
      ['\xa0QNH', 'TO\xa0SHIFT\xa0'],
      [qnhCell, toShiftCell],
      ['\xa0WIND', 'RWY\xa0COND\xa0'],
      [windCell, rwyCondCell],
      ['\xa0OAT', 'CONF\xa0'],
      [oatCell, confCell],
      ['\xa0PACKS', 'ANTI\xa0ICE\xa0'],
      [packsCell, antiIceCell],
      [left6Label, right6Label],
      [left6Cell, right6Cell],
    ]);
  }
}
