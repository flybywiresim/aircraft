// Copyright (c) 2021-2026 FlyByWire Simulations
//
// SPDX-License-Identifier: GPL-3.0

import {
  AdcPublisher,
  Clock,
  ClockEvents,
  EventBus,
  HEventPublisher,
  InstrumentBackplane,
  MathUtils,
  StallWarningPublisher,
} from '@microsoft/msfs-sdk';
import { AtsuSystem } from './systems/atsu';
import { PowerSupplyBusses } from './systems/powersupply';
import { FuelSystemPublisher } from '../instruments/src/MsfsAvionicsCommon/providers/FuelSystemPublisher';
import { A32NXFcuBusPublisher } from '@shared/publishers/A32NXFcuBusPublisher';
import { PseudoFwcSimvarPublisher } from '../instruments/src/MsfsAvionicsCommon/providers/PseudoFwcPublisher';
import { A32NXAdrBusPublisher } from '@shared/publishers/A32NXAdrBusPublisher';
import { A32NXDisplayManagementPublisher } from '@shared/publishers/A32NXDisplayManagementPublisher';
import { A32NXElectricalSystemPublisher } from '@shared/publishers/A32NXElectricalSystemPublisher';
import { Ecp } from './systems/ECP/Ecp';
import { A32NXOverheadDiscretePublisher } from '../shared/src/publishers/A32NXOverheadDiscretePublisher';
import { A32NXEcpBusPublisher } from '../shared/src/publishers/A32NXEcpBusPublisher';
import { FakeDmc } from './systems/ECP/FakeDmc';
import { FwsManager } from './systems/FWC/FwsManager';
import { DmcSdPageLogic } from './systems/DmcSdPageLogic/DmcSdPageLogic';
import { A32NXFacBusPublisher } from '../shared/src/publishers/A32NXFacBusPublisher';
import { FbwAircraftSentryClient } from '@flybywiresim/fbw-sdk';
import { A32NXSfccBusPublisher } from '../shared/src/publishers/A32NXSfccBusPublisher';

class SystemsHost extends BaseInstrument {
  private readonly bus = new EventBus();

  private readonly backplane = new InstrumentBackplane();

  private readonly clock = new Clock(this.bus);

  private readonly hEventPublisher = new HEventPublisher(this.bus);

  private readonly powerSupply = new PowerSupplyBusses(this.bus);

  private readonly atsu = new AtsuSystem(this.bus);

  private readonly fuelSystemPublisher = new FuelSystemPublisher(this.bus);

  private readonly adcPublisher = new AdcPublisher(this.bus);
  // stall warning publisher depends on adc publisher
  private readonly stallWarningPublisher = new StallWarningPublisher(this.bus, 0.9);

  private readonly adrBusPublisher = new A32NXAdrBusPublisher(this.bus);
  private readonly dmcBusPublisher = new A32NXDisplayManagementPublisher(this.bus);
  private readonly elecSysPublisher = new A32NXElectricalSystemPublisher(this.bus);
  private readonly fcuBusPublisher = new A32NXFcuBusPublisher(this.bus);
  private readonly facBusPublisher = new A32NXFacBusPublisher(this.bus);
  private readonly sfccBusPublisher = new A32NXSfccBusPublisher(this.bus);

  private readonly pseudoFwcPublisher = new PseudoFwcSimvarPublisher(this.bus);

  private readonly fwc = new FwsManager(this.bus);

  private readonly dmcSdPage = new DmcSdPageLogic(this.bus);

  constructor() {
    super();

    this.backplane.addInstrument('Clock', this.clock);
    this.backplane.addInstrument('AtsuSystem', this.atsu);
    this.backplane.addInstrument('Ecp', new Ecp(this.bus));
    this.backplane.addInstrument('FakeDmc', new FakeDmc(this.bus));

    this.backplane.addPublisher('HEvent', this.hEventPublisher);
    this.backplane.addPublisher('FuelSystem', this.fuelSystemPublisher);
    this.backplane.addPublisher('PowerPublisher', this.powerSupply);
    this.backplane.addPublisher('Adc', this.adcPublisher);
    this.backplane.addPublisher('stallWarning', this.stallWarningPublisher);
    this.backplane.addPublisher('AdrBus', this.adrBusPublisher);
    this.backplane.addPublisher('DmcBus', this.dmcBusPublisher);
    this.backplane.addPublisher('ElecSys', this.elecSysPublisher);
    this.backplane.addPublisher('FcuBus', this.fcuBusPublisher);
    this.backplane.addPublisher('PseudoFwcPublisher', this.pseudoFwcPublisher);
    this.backplane.addPublisher('OverheadPublisher', new A32NXOverheadDiscretePublisher(this.bus));
    this.backplane.addPublisher('A32NXEcpBusPublisher', new A32NXEcpBusPublisher(this.bus));
    this.backplane.addPublisher('FacBus', this.facBusPublisher);
    this.backplane.addPublisher('SfccBus', this.sfccBusPublisher);

    this.fwc.init();
    this.dmcSdPage.init();
    let lastUpdateTime: number;
    this.bus
      .getSubscriber<ClockEvents>()
      .on('simTimeHiFreq')
      .atFrequency(50)
      .handle((now) => {
        const dt = lastUpdateTime === undefined ? 0 : MathUtils.clamp(now - lastUpdateTime, 0, 1000);
        lastUpdateTime = now;

        this.fwc.update(dt);
        this.dmcSdPage.update(dt);
      });
  }

  get templateID(): string {
    return 'A32NX_SYSTEMSHOST';
  }

  public getDeltaTime() {
    return this.deltaTime;
  }

  public onInteractionEvent(args: string[]): void {
    this.hEventPublisher.dispatchHEvent(args[0]);
  }

  public connectedCallback(): void {
    super.connectedCallback();

    // Needed to fetch METARs from the sim
    RegisterViewListener(
      'JS_LISTENER_FACILITY',
      () => {
        console.log('JS_LISTENER_FACILITY registered.');
      },
      true,
    );

    new FbwAircraftSentryClient().onInstrumentLoaded({
      dsn: process.env.SENTRY_DSN,
      buildInfoFilePrefix: process.env.AIRCRAFT_PROJECT_PREFIX,
    });

    this.backplane.init();
  }

  public Update(): void {
    super.Update();

    this.backplane.onUpdate();
  }
}

registerInstrument('systems-host', SystemsHost);
