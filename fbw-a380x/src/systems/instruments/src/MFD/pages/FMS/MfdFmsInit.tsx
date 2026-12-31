// Copyright (c) 2024-2026 FlyByWire Simulations
//
// SPDX-License-Identifier: GPL-3.0
import { ArraySubject, FSComponent, MappedSubject, MappedSubscribable, Subject, VNode } from '@microsoft/msfs-sdk';

import { AbstractMfdPageProps } from '../../MFD';
import { Footer } from '../common/Footer';
import { InputField } from '../../../MsfsAvionicsCommon/UiWidgets/InputField';
import {
  AirportFormat,
  CostIndexFormat,
  CrzTempFormat,
  FlightLevelFormat,
  LongAlphanumericFormat,
  TripWindFormat,
  TropoFormat,
} from '../common/DataEntryFormats';
import { Button, ButtonMenuItem } from '../../../MsfsAvionicsCommon/UiWidgets/Button';
import { maxCertifiedAlt } from '@shared/PerformanceConstants';
import { FmsFlightPlanPage } from '../common/FmsFlightPlanPage';
import { FmgcFlightPhase } from '@shared/flightphase';
import { A380AltitudeUtils } from '@shared/OperatingAltitudes';
import { AtsuStatusCodes } from '@datalink/common';
import { FmsRouterMessages } from '@datalink/router';
import { DropdownMenu } from '../../../MsfsAvionicsCommon/UiWidgets/DropdownMenu';
import { secIndexPageUri, showReturnButtonUriExtra } from '../../shared/utils';

import './MfdFmsInit.scss';
import { FlightPlanChangeNotifier } from '@fmgc/flightplanning/sync/FlightPlanChangeNotifier';
import { CostIndexMode } from '@fmgc/flightplanning/plans/performance/FlightPlanPerformanceData';
import { FlightPlanIndex } from '@fmgc/flightplanning/FlightPlanManager';
import { CpnyFplnButtonUtils } from '../../shared/CpnyFplnButtonUtils';
import { NavigationDatabaseService } from '@fmgc/flightplanning/NavigationDatabaseService';
import { FmsError, FmsErrorType } from '@fmgc/FmsError';
import { CpnyWindRequestButton } from './CpnyWindButtonUtils';

interface MfdFmsInitProps extends AbstractMfdPageProps {}

export class MfdFmsInit extends FmsFlightPlanPage<MfdFmsInitProps> {
  /** FIX ME WE shouldn't require this but since we completely delete flightplan from memory, it is possible that we are on this page on one MFD and delete the SEC on the other, meaning, we end up with no flightplan.
   * As such, disable callsign and tropo if that's the case.
   */
  private readonly noFlightPlan = Subject.create(false);

  private readonly flightPlanChangeNotifier = new FlightPlanChangeNotifier(this.props.bus);

  private readonly cpnyFplnButtonLabel = CpnyFplnButtonUtils.cpnyFplnButtonLabel(this.props.fmcService.master);

  private readonly cpnyFplnButtonMenuItems: MappedSubscribable<ButtonMenuItem[]> =
    CpnyFplnButtonUtils.cpnyFplnButtonMenuItems(this.props.fmcService.master, FlightPlanIndex.Active);

  private readonly cpnyFplnButtonDisabled = CpnyFplnButtonUtils.cpnyFplnButtonDisabled(
    this.props.fmcService.master,
    FlightPlanIndex.Active,
  );

  private readonly fpIsActiveOrCopyOfActive = Subject.create(false);

  private readonly mandatoryAndActiveFpln = this.loadedFlightPlanIndex.map(
    (it) => it === FlightPlanIndex.Active || it === FlightPlanIndex.Temporary,
  );

  private readonly visibilityOnlyInActive = this.loadedFlightPlanIndex.map((it) =>
    it === FlightPlanIndex.Active || it === FlightPlanIndex.Temporary ? 'inherit' : 'hidden',
  );

  private readonly visibleInSec = this.loadedFlightPlanIndex.map((it) =>
    it !== FlightPlanIndex.Active && it !== FlightPlanIndex.Temporary ? 'inherit' : 'hidden',
  );

  private readonly fromIcao = Subject.create<string | null>(null);

  private readonly toIcao = Subject.create<string | null>(null);

  private readonly cityPairDisabled = MappedSubject.create(
    ([fp, tmpy, activeOrCopyOfActive]) => (fp > FmgcFlightPhase.Preflight && activeOrCopyOfActive) || tmpy,
    this.activeFlightPhase,
    this.tmpyActive,
    this.fpIsActiveOrCopyOfActive,
  );

  private readonly altnIcao = Subject.create<string | null>(null);

  private readonly altnDisabled = MappedSubject.create(
    ([toIcao, fromIcao, tmpy]) => tmpy || !toIcao || !fromIcao,
    this.fromIcao,
    this.toIcao,
    this.tmpyActive,
  );

  private readonly cpnyRte = Subject.create<string | null>(null); // FIXME not found

  private readonly altnRte = Subject.create<string | null>(null); // FIXME not found

  private readonly crzFl = Subject.create<number | null>(null);

  private readonly crzFlIsMandatory = Subject.create(true);

  private readonly crzFlNoLongerRequired = Subject.create(false);

  private readonly costIndex = Subject.create<number | null>(null);

  private readonly costIndexMode = Subject.create<CostIndexMode>(CostIndexMode.ECON);

  private readonly costIndexModeLabels = ArraySubject.create(['LRC', 'ECON']);

  private readonly costIndexModeDisabled = MappedSubject.create(
    ([toIcao, fromIcao, flightPhase, isActiveOrCopyOfActive]) =>
      !toIcao || !fromIcao || (flightPhase >= FmgcFlightPhase.Descent && isActiveOrCopyOfActive),
    this.fromIcao,
    this.toIcao,
    this.activeFlightPhase,
    this.fpIsActiveOrCopyOfActive,
  );

  private readonly costIndexDisabled = MappedSubject.create(
    ([ciModeDisabled, ciMode]) => ciModeDisabled || ciMode === CostIndexMode.LRC,
    this.costIndexModeDisabled,
    this.costIndexMode,
  );

  private readonly tropopause = Subject.create<number | null>(null);
  private readonly tropopauseIsPilotEntered = Subject.create<boolean>(false);

  private readonly fpHasWindEntries = Subject.create(false);
  private readonly tripWindEnteredByPilot = Subject.create(false);
  private readonly tripWind = Subject.create<number | null>(null);

  private readonly tripWindDisabled = MappedSubject.create(
    ([toIcao, fromIcao, fpHasWindEntries]) => !toIcao || !fromIcao || fpHasWindEntries,
    this.fromIcao,
    this.toIcao,
    this.fpHasWindEntries,
  );

  private readonly tripWindTextAlign = this.tripWindDisabled.map((it) => (it ? 'center' : 'flex-start'));

  private readonly cpnyRteMandatory = MappedSubject.create(
    ([toIcao, fromIcao, mandatoryAndActive]) => (!toIcao || !fromIcao) && mandatoryAndActive,
    this.fromIcao,
    this.toIcao,
    this.mandatoryAndActiveFpln,
  );

  private readonly departureButtonDisabled = MappedSubject.create(
    ([toIcao, fromIcao, phase]) => !toIcao || !fromIcao || phase !== FmgcFlightPhase.Preflight,
    this.fromIcao,
    this.toIcao,
    this.activeFlightPhase,
  );

  private readonly cruiseTemperature = Subject.create<number | null>(null);
  private readonly cruiseTemperatureIsPilotEntered = Subject.create<boolean>(false);

  private readonly crzTempDisabled = MappedSubject.create(
    ([crzFl, isActiveOrCopyOfActive, flightPhase]) =>
      crzFl === null || (isActiveOrCopyOfActive && flightPhase >= FmgcFlightPhase.Cruise),
    this.crzFl,
    this.fpIsActiveOrCopyOfActive,
    this.activeFlightPhase,
  );

  private readonly flightNumber = Subject.create<string | null>(null);

  private readonly validatedPages = Subject.create(this.props.fmcService.master.fmgc.getValidatedInitPages());

  /** FIXME workaround as newCity pair deletes the flightplan and we don't want to show ---- on the FROM/TO pair */
  private creationInProgress = false;

  public onAfterRender(node: VNode): void {
    super.onAfterRender(node);

    this.subs.push(
      this.props.bus
        .getSubscriber<FmsRouterMessages>()
        .on('routerManagementResponse')
        .handle((data) => {
          this.routerResponseCallbacks.every((callback, index) => {
            if (callback(data.status, data.requestId)) {
              this.routerResponseCallbacks.splice(index, 1);
              return false;
            }
            return true;
          });
        }),
    );

    if (this.props.fmcService.master) {
      this.subs.push(
        this.flightNumber.sub((c) => {
          if (this.loadedFlightPlanIndex.get() === FlightPlanIndex.Active) {
            if (c) {
              this.connectToNetworks(c);
              this.props.fmcService.master.updateFlightNumber(c, this.loadedFlightPlanIndex.get(), () => {});
            } else {
              this.disconnectFromNetworks();
            }
            this.props.fmcService.master.acInterface.updateFmsData();
          }
        }),
      );
    }

    this.subs.push(
      this.eoActive.sub((v) => {
        this.costIndexModeLabels.set(v ? ['EO-LRC', 'EO-ECON'] : ['LRC', 'ECON']);
      }, true),
    );

    this.subs.push(
      this.cpnyFplnButtonMenuItems,
      this.mandatoryAndActiveFpln,
      this.visibilityOnlyInActive,
      this.visibleInSec,
      this.cityPairDisabled,
      this.altnDisabled,
      this.costIndexDisabled,
      this.tripWindDisabled,
      this.cpnyRteMandatory,
      this.departureButtonDisabled,
      this.costIndexModeDisabled,
      this.tripWindTextAlign,
      this.crzTempDisabled,
    );
  }
  private invalidateDataFields() {
    if (!this.creationInProgress) {
      this.toIcao.set(null);
      this.fromIcao.set(null);
    }
    this.altnIcao.set(null);
    this.flightNumber.set(null);
    this.cpnyRte.set(null);
    this.altnRte.set(null);
    this.tropopause.set(null);
    this.tropopauseIsPilotEntered.set(false);
    this.tripWind.set(null);
    this.crzFl.set(null);
    this.cruiseTemperature.set(null);
    this.cruiseTemperatureIsPilotEntered.set(false);
    this.costIndex.set(null);
    this.costIndexMode.set(CostIndexMode.ECON);
  }

  private loadFlightPlanPerformanceData(): void {
    if (!this.creationInProgress) {
      const fpIndex = this.loadedFlightPlanIndex.get();
      const fp = this.props.flightPlanInterface.has(fpIndex) ? this.props.flightPlanInterface.get(fpIndex) : undefined;
      const pd = fp?.performanceData;
      this.fpIsActiveOrCopyOfActive.set(fp?.isActiveOrCopiedFromActive() ?? false);
      this.tropopause.set(pd?.tropopause.get() ?? null);
      this.tropopauseIsPilotEntered.set(pd?.tropopauseIsPilotEntered.get() ?? false);
      this.costIndexMode.set(pd?.costIndexMode?.get() ?? CostIndexMode.ECON);
      this.flightNumber.set(
        this.loadedFlightPlan !== null ? this.props.flightPlanInterface.get(fpIndex).getFlightNumber().get() : null,
      );
      const hasWind = this.props.flightPlanInterface.has(fpIndex)
        ? this.props.flightPlanInterface.get(fpIndex).hasWindEntries()
        : false;
      this.fpHasWindEntries.set(hasWind);
      if (this.tripWindDisabled.get() || !fp || !pd) {
        this.tripWind.set(null);
        this.tripWindEnteredByPilot.set(false);
      } else {
        const trip = pd.pilotTripWind.get();
        this.tripWindEnteredByPilot.set(trip !== null);
        this.tripWind.set(trip ?? 0);
      }

      // Cruise temp is shown as -- once in the cruise phase.
      const cruiseTemp =
        !fp?.isActiveOrCopiedFromActive() || this.activeFlightPhase.get() < FmgcFlightPhase.Cruise
          ? pd?.cruiseTemperature.get()
          : null;
      this.cruiseTemperature.set(cruiseTemp ?? null);
      this.cruiseTemperatureIsPilotEntered.set(pd?.isCruiseTemperaturePilotEntered.get() ?? false);
      this.crzFl.set(pd?.cruiseFlightLevel.get() ?? null);
      this.costIndex.set(pd?.costIndex.get() ?? null);
    }
  }

  protected onNewData() {
    if (!this.props.fmcService.master || !this.loadedFlightPlan) {
      return;
    }

    this.loadFlightPlanPerformanceData();
    this.validatedPages.set(this.props.fmcService.master.fmgc.getValidatedInitPages());

    // Update internal subjects for display purposes or input fields
    if (this.loadedFlightPlan.originAirport) {
      this.fromIcao.set(this.loadedFlightPlan.originAirport.ident);
    }

    if (this.loadedFlightPlan.destinationAirport) {
      this.toIcao.set(this.loadedFlightPlan.destinationAirport.ident);
    }

    if (this.loadedAlternateFlightPlan?.destinationAirport) {
      this.altnIcao.set(this.loadedAlternateFlightPlan.destinationAirport.ident);
    } else {
      this.altnIcao.set(this.loadedFlightPlan.originAirport && this.loadedFlightPlan.destinationAirport ? 'NONE' : '');
    }

    const fpIndex = this.loadedFlightPlanIndex.get();
    this.crzFlIsMandatory.set(
      this.props.fmcService.master.fmgc.getFlightPhase() < FmgcFlightPhase.Descent &&
        this.fpIsActiveOrCopyOfActive.get(),
    );
    this.crzFlNoLongerRequired.set(this.fpIsActiveOrCopyOfActive.get() && !this.crzFlIsMandatory.get());
    const cruiseLevel = this.loadedFlightPlan.performanceData.cruiseFlightLevel.get();
    const cruiseTemp = this.loadedFlightPlan.performanceData.cruiseTemperature.get();

    if (
      cruiseLevel &&
      (!cruiseTemp ||
        (!this.loadedFlightPlan.performanceData.isCruiseTemperaturePilotEntered.get() &&
          cruiseTemp - A380AltitudeUtils.getIsaTemp(cruiseLevel * 100) > 0.5))
    ) {
      this.props.flightPlanInterface.setPerformanceData(
        'cruiseTemperatureIsaTemp',
        A380AltitudeUtils.getIsaTemp(cruiseLevel * 100),
        fpIndex,
      );
    }

    // Set some empty fields with pre-defined values
    if (this.fromIcao.get() && this.toIcao.get()) {
      if (!this.cpnyRte.get()) {
        this.cpnyRte.set('NONE');
      }

      if (!this.altnRte.get()) {
        this.altnRte.set('NONE');
      }
    }
  }

  protected onFlightPlanChanged(): void {
    super.onFlightPlanChanged();

    const fpIndex = this.loadedFlightPlanIndex.get();
    const hasfp = this.loadedFlightPlan !== null && this.props.flightPlanInterface.has(fpIndex);
    this.noFlightPlan.set(!hasfp);
    if (hasfp) {
      this.loadFlightPlanPerformanceData();
    } else {
      this.invalidateDataFields();
    }
  }

  private async cityPairModified() {
    const fromIcao = this.fromIcao.get();
    const toIcao = this.toIcao.get();
    const cityPairIsDifferent =
      fromIcao !== this.loadedFlightPlan?.originAirport?.ident ||
      toIcao !== this.loadedFlightPlan?.destinationAirport?.ident;
    if (fromIcao && toIcao && cityPairIsDifferent) {
      this.creationInProgress = true;
      // We can't use this.loadedFlightPlanIndex here because the flight plan might not exist yet
      await this.props.flightPlanInterface.newCityPair(
        fromIcao,
        toIcao,
        this.altnIcao.get() ?? undefined,
        this.loadedFlightPlanIndex.get(),
      );

      if (this.loadedFlightPlanIndex.get() === FlightPlanIndex.Active) {
        this.props.fmcService.master.acInterface.updateFmsData();
        // Update once as the new flight plan has been created as we need these for MIN DEST EFOB in active.
        this.props.fmcService.master.acInterface.calculateFinalAndAlternateFuel(this.loadedFlightPlanIndex.get());
      }
      this.creationInProgress = false;
    }
  }

  private requestId = 0;

  private routerResponseCallbacks: ((code: AtsuStatusCodes, requestId: number) => boolean)[] = []; //FIXME this should not be here. Move to datalink system instead.

  private async connectToNetworks(callsign: string): Promise<AtsuStatusCodes> {
    const publisher = this.props.bus.getPublisher<FmsRouterMessages>();
    return new Promise<AtsuStatusCodes>((resolve, _reject) => {
      const disconnectRequestId = this.requestId++;
      publisher.pub('routerDisconnect', disconnectRequestId, true, false);
      this.routerResponseCallbacks.push((_code: AtsuStatusCodes, id: number) => {
        if (id === disconnectRequestId) {
          const connectRequestId = this.requestId++;
          publisher.pub('routerConnect', { callsign, requestId: connectRequestId }, true, false);
          this.routerResponseCallbacks.push((code: AtsuStatusCodes, id: number) => {
            if (id === connectRequestId) resolve(code);
            return id === connectRequestId;
          });
        }
        return id === disconnectRequestId;
      });
    });
  }

  private async disconnectFromNetworks(): Promise<AtsuStatusCodes> {
    const publisher = this.props.bus.getPublisher<FmsRouterMessages>();
    return new Promise<AtsuStatusCodes>((resolve, _reject) => {
      const disconnectRequestId = this.requestId++;
      publisher.pub('routerDisconnect', disconnectRequestId, true, false);
      this.routerResponseCallbacks.push((code: AtsuStatusCodes, id: number) => {
        if (id === disconnectRequestId) resolve(code);
        return id === disconnectRequestId;
      });
    });
  }

  public destroy(): void {
    this.flightPlanChangeNotifier.destroy();

    super.destroy();
  }

  render(): VNode {
    return (
      this.props.fmcService.master && (
        <>
          {super.render()}
          {/* begin page content */}
          <div class="mfd-page-container">
            <div class="mfd-fms-init-line">
              <div class="mfd-label init-input-field">FLT NBR</div>
              <div data-cursor-initial-focus data-cursor-next-focused-widget="acft-status">
                <InputField<string, string, false>
                  dataEntryFormat={new LongAlphanumericFormat()}
                  disabled={this.noFlightPlan}
                  dataHandlerDuringValidation={async (v) => {
                    this.props.flightPlanInterface.get(this.loadedFlightPlanIndex.get()).setFlightNumber(v!);
                  }}
                  mandatory={this.mandatoryAndActiveFpln}
                  readonlyValue={this.flightNumber}
                  containerStyle="width: 200px; margin-right: 5px;"
                  alignText="center"
                  canBeCleared={false}
                  errorHandler={(e) => this.props.fmcService.master.showFmsErrorMessage(e.type, e.details)}
                  hEventConsumer={this.props.mfd.hEventConsumer}
                />
              </div>
              <div
                data-cursor-widget-ident="acft-status"
                data-cursor-next-focused-widget="from"
                data-cursor-widget-validated // Optional, so INIT never starts on it.
              >
                <Button
                  label="ACFT STATUS"
                  onClick={() => this.props.mfd.uiService.navigateTo(`fms/data/status/${showReturnButtonUriExtra}`)}
                  buttonStyle="margin-right: 10px; width: 200px;"
                />
              </div>
              <div style="flex-grow: 1" />
              <Button
                label={this.cpnyFplnButtonLabel}
                disabled={this.cpnyFplnButtonDisabled}
                onClick={() => this.props.fmcService.master.cpnyFplnRequest(this.loadedFlightPlanIndex.get())}
                buttonStyle="width: 175px;"
                idPrefix={`${this.props.mfd.uiService.captOrFo}_MFD_fplnreq`}
                menuItems={this.cpnyFplnButtonMenuItems}
                showArrow={false}
              />
            </div>
            <div class="mfd-fms-init-line second-line">
              <div class="mfd-label init-input-field">FROM</div>
              <div data-cursor-widget-ident="from" data-cursor-next-focused-widget="to">
                <InputField<string>
                  dataEntryFormat={new AirportFormat()}
                  onModified={async (v) => {
                    if (v) {
                      const airport = await NavigationDatabaseService.activeDatabase.searchAirport(v);
                      if (!airport) {
                        throw new FmsError(FmsErrorType.NotInDatabase);
                      }
                      this.fromIcao.set(v);
                      this.cityPairModified();
                    }
                  }}
                  mandatory={this.mandatoryAndActiveFpln}
                  canBeCleared={false}
                  value={this.fromIcao}
                  alignText="center"
                  disabled={this.cityPairDisabled}
                  errorHandler={(e) => this.props.fmcService.master.showFmsErrorMessage(e.type, e.details)}
                  hEventConsumer={this.props.mfd.hEventConsumer}
                />
              </div>
              <div class="mfd-label init-space-lr">TO</div>
              <div data-cursor-widget-ident="to" data-cursor-next-focused-widget="altn">
                <InputField<string>
                  dataEntryFormat={new AirportFormat()}
                  onModified={async (v) => {
                    if (v) {
                      const airport = await NavigationDatabaseService.activeDatabase.searchAirport(v);
                      if (!airport) {
                        throw new FmsError(FmsErrorType.NotInDatabase);
                      }
                      this.toIcao.set(v);
                      this.cityPairModified();
                    }
                  }}
                  mandatory={this.mandatoryAndActiveFpln}
                  canBeCleared={false}
                  value={this.toIcao}
                  alignText="center"
                  disabled={this.cityPairDisabled}
                  errorHandler={(e) => this.props.fmcService.master.showFmsErrorMessage(e.type, e.details)}
                  hEventConsumer={this.props.mfd.hEventConsumer}
                />
              </div>
              <div class="mfd-label init-space-lr">ALTN</div>
              <div data-cursor-widget-ident="altn" data-cursor-next-focused-widget="crz-fl">
                <InputField<string>
                  dataEntryFormat={new AirportFormat()}
                  onModified={async (v) => {
                    const isClear = !v || v === 'NONE';
                    if (v) {
                      if (!isClear) {
                        const airport = await NavigationDatabaseService.activeDatabase.searchAirport(v);
                        if (!airport) {
                          throw new FmsError(FmsErrorType.NotInDatabase);
                        }
                      }
                      await this.props.flightPlanInterface.setAlternate(
                        isClear ? undefined : v,
                        this.loadedFlightPlanIndex.get(),
                      );
                      this.props.fmcService.master.acInterface.updateFmsData();
                    }
                    this.altnIcao.set(isClear ? null : v);
                  }}
                  mandatory={this.mandatoryAndActiveFpln}
                  disabled={this.altnDisabled}
                  canBeCleared={true}
                  value={this.altnIcao}
                  alignText="center"
                  errorHandler={(e) => this.props.fmcService.master.showFmsErrorMessage(e.type, e.details)}
                  hEventConsumer={this.props.mfd.hEventConsumer}
                />
              </div>
            </div>
            <div class="mfd-fms-init-line">
              <div class="mfd-label init-input-field">CPNY RTE</div>
              <InputField<string>
                dataEntryFormat={new LongAlphanumericFormat()}
                mandatory={this.cpnyRteMandatory}
                canBeCleared={Subject.create(false)}
                value={this.cpnyRte}
                containerStyle="width: 200px; margin-right: 5px;"
                alignText="center"
                disabled={Subject.create(true)} // TODO
                errorHandler={(e) => this.props.fmcService.master.showFmsErrorMessage(e.type, e.details)}
                hEventConsumer={this.props.mfd.hEventConsumer}
              />
              <Button
                disabled={true}
                label="RTE SEL"
                onClick={() => console.log('RTE SEL')}
                buttonStyle="margin-right: 10px; width: 200px;"
              />
            </div>
            <div class="mfd-fms-init-line altn-rte">
              <div class="mfd-label init-input-field">ALTN RTE</div>
              <InputField<string>
                dataEntryFormat={new LongAlphanumericFormat()}
                disabled={Subject.create(true)} // TODO
                canBeCleared={Subject.create(false)}
                value={this.altnRte}
                containerStyle="width: 200px; margin-right: 5px;"
                alignText="center"
                errorHandler={(e) => this.props.fmcService.master.showFmsErrorMessage(e.type, e.details)}
                hEventConsumer={this.props.mfd.hEventConsumer}
              />
              <Button
                label="ALTN RTE SEL"
                disabled={Subject.create(true /* this.altnDisabled */)}
                onClick={() => console.log('ALTN RTE SEL')}
                buttonStyle="margin-right: 10px; width: 200px;"
              />
            </div>
            <div class="mfd-fms-init-line" data-cursor-next-focused-widget="ci">
              <div class="mfd-label init-input-field">CRZ FL</div>
              <div
                data-cursor-widget-ident="crz-fl"
                data-cursor-next-focused-widget="ci"
                data-cursor-widget-validated={this.crzFlNoLongerRequired}
              >
                <InputField<number>
                  dataEntryFormat={new FlightLevelFormat(Subject.create(0), Subject.create(maxCertifiedAlt / 100))}
                  dataHandlerDuringValidation={async (v) =>
                    v ? this.props.fmcService.master.trySetCruiseFl(v, this.loadedFlightPlanIndex.get()) : false
                  }
                  mandatory={this.crzFlIsMandatory}
                  disabled={this.altnDisabled}
                  canBeCleared={Subject.create(false)}
                  value={this.crzFl}
                  class="mfd-init-crz-fl"
                  errorHandler={(e) => this.props.fmcService.master.showFmsErrorMessage(e.type, e.details)}
                  hEventConsumer={this.props.mfd.hEventConsumer}
                />
              </div>
              <div class="mfd-label init-input-field" style="width: auto;">
                CRZ TEMP
              </div>
              <InputField<number, number, false>
                dataEntryFormat={new CrzTempFormat()}
                dataHandlerDuringValidation={async (v) => {
                  this.props.flightPlanInterface.setPerformanceData(
                    'cruiseTemperaturePilotEntry',
                    v,
                    this.loadedFlightPlanIndex.get(),
                  );
                }}
                enteredByPilot={this.cruiseTemperatureIsPilotEntered}
                disabled={this.crzTempDisabled}
                readonlyValue={this.cruiseTemperature}
                containerStyle="width: 110px; justify-content: flex-end;"
                alignText="center"
                errorHandler={(e) => this.props.fmcService.master.showFmsErrorMessage(e.type, e.details)}
                hEventConsumer={this.props.mfd.hEventConsumer}
              />
            </div>

            <div class="mfd-fms-init-line" style="margin-top: 10px;" data-cursor-next-focused-widget="ci">
              <div class="mfd-label init-input-field">MODE</div>
              <DropdownMenu
                disabled={this.costIndexModeDisabled}
                values={this.costIndexModeLabels}
                selectedIndex={this.costIndexMode}
                onModified={(v) =>
                  this.props.flightPlanInterface.setPerformanceData(
                    'costIndexMode',
                    v,
                    this.loadedFlightPlanIndex.get(),
                  )
                }
                idPrefix={`${this.props.mfd.uiService.captOrFo}_MFD_initCostIndexModeDropdown`}
                freeTextAllowed={false}
                containerStyle="width: 175px; margin-right: 65px; "
                numberOfDigitsForInputField={7}
                alignLabels="center"
                hEventConsumer={this.props.mfd.hEventConsumer}
              />
              <div class="mfd-label init-input-field" style="width: auto;">
                TROPO
              </div>
              <InputField<number, number, false>
                dataEntryFormat={new TropoFormat()}
                disabled={this.noFlightPlan}
                dataHandlerDuringValidation={async (v) =>
                  this.props.flightPlanInterface.setPerformanceData(
                    'pilotTropopause',
                    v,
                    this.loadedFlightPlanIndex.get(),
                  )
                }
                enteredByPilot={this.tropopauseIsPilotEntered}
                readonlyValue={this.tropopause}
                onModified={() => {}}
                alignText="flex-end"
                errorHandler={(e) => this.props.fmcService.master.showFmsErrorMessage(e.type, e.details)}
                hEventConsumer={this.props.mfd.hEventConsumer}
              />
            </div>
            <div class="mfd-fms-init-line trip-wind">
              <div class="fc" style="align-self: flex-start; margin-top: 15px;">
                <div class="mfd-label init-input-field">CI</div>
                <div class="mfd-label init-input-field" style="margin-top: 27px;">
                  TRIP WIND
                </div>
              </div>
              <div class="fc" style="align-self: flex-start; margin-top: 5px;">
                <div data-cursor-widget-ident="ci" data-cursor-next-focused-widget="trip-wind">
                  <InputField<number>
                    dataEntryFormat={new CostIndexFormat()}
                    dataHandlerDuringValidation={async (v) => {
                      this.props.flightPlanInterface?.setPerformanceData(
                        'costIndex',
                        v,
                        this.loadedFlightPlanIndex.get(),
                      );
                    }}
                    mandatory={this.mandatoryAndActiveFpln}
                    disabled={this.costIndexDisabled}
                    value={this.costIndex}
                    containerStyle="width: 70px; margin-right: 90px; justify-content: center;"
                    alignText="center"
                    errorHandler={(e) => this.props.fmcService.master.showFmsErrorMessage(e.type, e.details)}
                    hEventConsumer={this.props.mfd.hEventConsumer}
                  />
                </div>
                <div data-cursor-widget-ident="trip-wind" data-cursor-next-focused-widget="wind">
                  <InputField<number, number, false>
                    dataEntryFormat={new TripWindFormat()}
                    dataHandlerDuringValidation={async (v) =>
                      this.props.flightPlanInterface.setPerformanceData(
                        'pilotTripWind',
                        v,
                        this.loadedFlightPlanIndex.get(),
                      )
                    }
                    disabled={this.tripWindDisabled}
                    readonlyValue={this.tripWind}
                    enteredByPilot={this.tripWindEnteredByPilot}
                    containerStyle="width: 125px; margin-right: 80px; margin-top: 10px;"
                    alignText={this.tripWindTextAlign}
                    errorHandler={(e) => this.props.fmcService.master.showFmsErrorMessage(e.type, e.details)}
                    hEventConsumer={this.props.mfd.hEventConsumer}
                  />
                </div>
              </div>
              <div
                data-cursor-widget-ident="wind"
                data-cursor-next-focused-widget="irs"
                data-cursor-widget-validated // Optional, so INIT never starts on it.
              >
                <Button
                  label="WIND"
                  onClick={() =>
                    this.props.mfd.uiService.navigateTo(
                      `fms/${this.props.mfd.uiService.activeUri.get().category}/wind/${showReturnButtonUriExtra}`,
                    )
                  }
                  buttonStyle="margin-right: 10px; margin-top: 52px;"
                />
              </div>
              <div style="flex-grow: 1" />
              <CpnyWindRequestButton
                fmc={this.props.fmcService.master}
                flightPlanIndex={this.loadedFlightPlanIndex}
                tmpyExists={this.tmpyActive}
                isActiveOrCopiedFromActive={this.fpIsActiveOrCopyOfActive}
              />
            </div>
            <div style={{ visibility: this.visibilityOnlyInActive }}>
              <div
                data-cursor-widget-ident="irs"
                data-cursor-next-focused-widget="departure"
                data-cursor-widget-validated={this.validatedPages.map((pages) => pages.irs)}
              >
                <Button
                  label="IRS"
                  onClick={() => this.props.mfd.uiService.navigateTo('fms/position/irs')}
                  buttonStyle="width: 160px; margin-left: 150px; margin-bottom: 10px;"
                />
              </div>
              <div class="fr">
                <div
                  data-cursor-widget-ident="departure"
                  data-cursor-next-focused-widget="navaids"
                  data-cursor-widget-validated={this.validatedPages.map((pages) => pages.departure)}
                >
                  <Button
                    label="DEPARTURE"
                    disabled={this.departureButtonDisabled}
                    onClick={() => {
                      this.props.fmcService.master.resetRevisedWaypoint();
                      this.props.mfd.uiService.navigateTo(
                        `fms/${this.props.mfd.uiService.activeUri.get().category}/f-pln-departure`,
                      );
                    }}
                    buttonStyle="width: 160px; margin-left: 150px; margin-bottom: 10px;"
                  />
                </div>
                <Button
                  disabled={true}
                  label="RTE SUMMARY"
                  onClick={() => this.props.mfd.uiService.navigateTo('fms/data/route')}
                  buttonStyle="margin-left: 50px; margin-bottom: 10px;"
                />
              </div>
              <div
                data-cursor-widget-ident="navaids"
                data-cursor-next-focused-widget="fuel-load"
                data-cursor-widget-validated={this.validatedPages.map((pages) => pages.navaids)}
              >
                <Button
                  label="NAVAIDS"
                  onClick={() =>
                    this.props.mfd.uiService.navigateTo(`fms/position/navaids/${showReturnButtonUriExtra}`)
                  }
                  buttonStyle="width: 160px; margin-left: 150px; margin-bottom: 10px;"
                />
              </div>
              <div
                data-cursor-widget-ident="fuel-load"
                data-cursor-next-focused-widget="to-perf"
                data-cursor-widget-validated={this.validatedPages.map((pages) => pages.fuelLoad)}
              >
                <Button
                  label="FUEL&LOAD"
                  onClick={() =>
                    this.props.mfd.uiService.navigateTo(
                      `fms/${this.props.mfd.uiService.activeUri.get().category}/fuel-load`,
                    )
                  }
                  buttonStyle="width: 160px; margin-left: 150px; margin-bottom: 10px;"
                />
              </div>
              <div style="display: flex; flex-direction: row;">
                <div
                  data-cursor-widget-ident="to-perf"
                  data-cursor-next-focused-widget="return"
                  data-cursor-widget-validated={this.validatedPages.map((pages) => pages.toPerf)}
                >
                  <Button
                    label="T.O. PERF"
                    onClick={() =>
                      this.props.mfd.uiService.navigateTo(
                        `fms/${this.props.mfd.uiService.activeUri.get().category}/perf/to`,
                      )
                    }
                    buttonStyle="width: 160px; margin-left: 150px; margin-bottom: 10px; height: 40px;"
                  />
                </div>
                <div style="flex-grow: 1" />
                <Button
                  disabled={true}
                  label="CPNY T.O.<br />REQUEST"
                  onClick={() => console.log('CPNY T.O. REQUEST')}
                  buttonStyle="margin-right: 10px; justify-self: flex-end; width: 175px;"
                />
              </div>
            </div>
            <div style={{ visibility: this.visibleInSec }} data-cursor-widget-ident="return">
              <Button
                label="RETURN"
                onClick={() =>
                  this.props.mfd.uiService.navigateTo(secIndexPageUri + '/' + (this.loadedFlightPlanIndex.get() - 2))
                }
                buttonStyle="margin-right: 5px; width:150px;"
              />
            </div>
            {/* end page content */}
          </div>
          <Footer
            bus={this.props.bus}
            mfd={this.props.mfd}
            fmcService={this.props.fmcService}
            flightPlanInterface={this.props.fmcService.master.flightPlanInterface}
          />
        </>
      )
    );
  }
}
