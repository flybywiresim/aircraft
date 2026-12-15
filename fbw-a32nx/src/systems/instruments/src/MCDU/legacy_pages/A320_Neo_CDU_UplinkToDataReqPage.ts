// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { RunwayCondition, TakeoffAntiIceSetting, Units } from '@flybywiresim/fbw-sdk';
import { FlightPlanIndex } from '../../../../fmgc/src/flightplanning/FlightPlanManager';
import { LegacyFmsPageInterface } from '../legacy/LegacyFmsPageInterface';
import { CDUPerformancePage } from './A320_Neo_CDU_PerformancePage';
import { CDUUplinkToDataPage } from './A320_Neo_CDU_UplinkToDataPage';

export class CDUUplinkToDataReqPage {
  static ShowPage(mcdu: LegacyFmsPageInterface, forPlan: FlightPlanIndex = FlightPlanIndex.Active): void {
    mcdu.clearDisplay();
    mcdu.page.Current = mcdu.page.PerformancePageTakeoffUplinkReq;

    const controller = mcdu.takeoffUplinkController;
    const values = controller.getResolvedRequestValues(forPlan);
    const isPending = controller.isRequestPending();
    const hasPendingUplink = controller.hasPendingUplink();
    const usingMetric = Units.usingMetric;

    mcdu.leftInputDelay[5] = () => mcdu.getDelaySwitchPage();
    mcdu.onLeftInput[5] = () => {
      CDUPerformancePage.ShowTAKEOFFPage(mcdu, forPlan);
    };

    if (!values) {
      mcdu.setTemplate([
        ['UPLINK\xa0TO\xa0DATA\xa0REQ'],
        [''],
        [''],
        [''],
        ['\xa0\xa0\xa0SELECT\xa0ORIGIN\xa0RWY'],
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

    const rwyCell = `{green}${values.airportIcao}/${values.runwayIdent}{end}`;

    const shiftUnit = usingMetric ? '[M]' : '[FT]';
    const shiftDisplayed = Math.round(usingMetric ? values.toShiftMeters : Units.metreToFoot(values.toShiftMeters));
    const shiftColor = isPending ? 'white' : 'cyan';
    const toShiftCell = `{${shiftColor}}{small}${shiftUnit}{end}${shiftDisplayed.toFixed(0)}{end}`;

    let towCgCell: string;
    if (values.towKg !== null) {
      const towUser = (usingMetric ? values.towKg : Units.kilogramToPound(values.towKg)) / 1000;
      const towStr = towUser.toFixed(1);
      const cgStr = values.cgPercent !== null ? values.cgPercent.toFixed(1) : '--.-';
      const sizeTag = values.towIsPilotEntered || values.cgIsPilotEntered ? 'big' : 'small';
      towCgCell = `{${isPending ? 'white' : 'cyan'}}{${sizeTag}}${towStr}/${cgStr}{end}{end}`;
    } else {
      towCgCell = '{amber}___._/__.__{end}';
    }

    const rwyCondCell = `{${isPending ? 'white' : 'cyan'}}${values.runwayCondition === RunwayCondition.Dry ? 'DRY' : 'WET'}{end}`;

    const windSize = values.windIsPilotEntered ? 'big' : 'small';
    let windStr: string;
    if (values.windDirection !== undefined) {
      windStr = `${Math.round(values.windDirection).toString().padStart(3, '0')}/${Math.round(values.windSpeedKts).toString().padStart(2, '0')}`;
    } else if (values.windSpeedKts === 0) {
      windStr = '0';
    } else {
      windStr = `${values.windSpeedKts > 0 ? 'HD' : 'TL'}${Math.abs(Math.round(values.windSpeedKts)).toString().padStart(2, '0')}`;
    }
    const windCell = `{${isPending ? 'white' : 'cyan'}}{${windSize}}${windStr}{end}{end}`;

    const oatSize = values.oatIsPilotEntered ? 'big' : 'small';
    const oatCell = `{${isPending ? 'white' : 'cyan'}}{${oatSize}}${Math.round(values.oatC)}°{end}{end}`;

    const qnhSize = values.qnhIsPilotEntered ? 'big' : 'small';
    const qnhCell = `{${isPending ? 'white' : 'cyan'}}{${qnhSize}}${Math.round(values.qnhHpa)}{end}{end}`;

    const confText = values.flapsConfig === null ? 'OPT' : `CONF\xa0${values.flapsConfig}`;
    const confCell = `{${isPending ? 'white' : 'cyan'}}${confText}{end}`;

    const packsCell = `{${isPending ? 'white' : 'cyan'}}${values.packsOn ? 'ON' : 'OFF'}{end}`;
    const antiIceText =
      values.antiIce === TakeoffAntiIceSetting.EngineWing
        ? 'ENG+WNG'
        : values.antiIce === TakeoffAntiIceSetting.Engine
          ? 'ENG'
          : 'OFF';
    const antiIceCell = `{${isPending ? 'white' : 'cyan'}}${antiIceText}{end}`;

    mcdu.onRightInput[0] = (value, scratchpadCallback) => {
      if (controller.trySetDraftToShift(value, forPlan, usingMetric)) {
        CDUUplinkToDataReqPage.ShowPage(mcdu, forPlan);
      } else {
        scratchpadCallback();
      }
    };

    mcdu.onLeftInput[1] = (value, scratchpadCallback) => {
      if (controller.trySetDraftTowCg(value, usingMetric)) {
        CDUUplinkToDataReqPage.ShowPage(mcdu, forPlan);
      } else {
        scratchpadCallback();
      }
    };

    mcdu.onRightInput[1] = () => {
      if (controller.toggleDraftRunwayCondition()) {
        CDUUplinkToDataReqPage.ShowPage(mcdu, forPlan);
      }
    };

    mcdu.onLeftInput[2] = (value, scratchpadCallback) => {
      if (controller.trySetDraftWind(value)) {
        CDUUplinkToDataReqPage.ShowPage(mcdu, forPlan);
      } else {
        scratchpadCallback();
      }
    };

    mcdu.onRightInput[2] = (value, scratchpadCallback) => {
      if (controller.trySetDraftOat(value)) {
        CDUUplinkToDataReqPage.ShowPage(mcdu, forPlan);
      } else {
        scratchpadCallback();
      }
    };

    mcdu.onLeftInput[3] = (value, scratchpadCallback) => {
      if (controller.trySetDraftQnh(value)) {
        CDUUplinkToDataReqPage.ShowPage(mcdu, forPlan);
      } else {
        scratchpadCallback();
      }
    };

    mcdu.onRightInput[3] = (value, scratchpadCallback) => {
      if (controller.trySetDraftFlaps(value)) {
        CDUUplinkToDataReqPage.ShowPage(mcdu, forPlan);
      } else {
        scratchpadCallback();
      }
    };

    mcdu.onLeftInput[4] = () => {
      if (controller.toggleDraftPacks()) {
        CDUUplinkToDataReqPage.ShowPage(mcdu, forPlan);
      }
    };

    mcdu.onRightInput[4] = () => {
      if (controller.cycleDraftAntiIce()) {
        CDUUplinkToDataReqPage.ShowPage(mcdu, forPlan);
      }
    };

    let right6Label = 'TO\xa0DATA\xa0';
    let right6Cell = '{cyan}REQUEST*{end}';
    if (isPending) {
      right6Label = 'TO\xa0DATA\xa0';
      right6Cell = '{white}REQ\xa0PENDING{end}';
    } else if (hasPendingUplink) {
      right6Label = '{cyan}RECEIVED\xa0{end}';
      right6Cell = '{cyan}TO\xa0DATA>{end}';
      mcdu.rightInputDelay[5] = () => mcdu.getDelaySwitchPage();
      mcdu.onRightInput[5] = () => {
        CDUUplinkToDataPage.ShowPage(mcdu, forPlan, 0);
      };
    } else {
      mcdu.rightInputDelay[5] = () => mcdu.getDelayBasic();
      mcdu.onRightInput[5] = () => {
        controller.sendRequest(forPlan);
      };
    }

    // If an uplink already exists, allow requesting a fresh one via LSK 1L
    if (hasPendingUplink && !isPending) {
      mcdu.onLeftInput[0] = () => {
        controller.sendRequest(forPlan);
      };
    }

    const rwyLabel = hasPendingUplink && !isPending ? '\xa0RWY\xa0(RE-REQ)' : '\xa0RWY';

    mcdu.setTemplate([
      ['UPLINK\xa0TO\xa0DATA\xa0REQ'],
      [rwyLabel, 'TO\xa0SHIFT\xa0'],
      [rwyCell, toShiftCell],
      ['\xa0TOW/CG', 'RWY\xa0COND\xa0'],
      [towCgCell, rwyCondCell],
      ['\xa0WIND', 'OAT\xa0'],
      [windCell, oatCell],
      ['\xa0QNH', 'CONF\xa0'],
      [qnhCell, confCell],
      ['\xa0PACKS', 'ANTI\xa0ICE\xa0'],
      [packsCell, antiIceCell],
      ['\xa0PERF\xa0TO', right6Label],
      ['<RETURN', right6Cell],
    ]);
  }
}
