import { FlightPlanIndex } from '@fmgc/flightplanning/FlightPlanManager';
import {
  ConsumerSubject,
  DisplayComponent,
  FSComponent,
  LifecycleComponent,
  MappedSubject,
  Subject,
  SubscribableMapFunctions,
  Subscription,
  VNode,
} from '@microsoft/msfs-sdk';
import { AbstractMfdPageProps } from '../../MFD';
import { dataStatusUri, flightPlanUriPage, fuelAndLoadPage, lateralRevisionHoldPage } from '../../shared/utils';
import { ActivePageTitleBar } from './ActivePageTitleBar';
import { MfdSimvars } from '../../shared/MFDSimvarPublisher';
import { FlightPlanEvents } from '@fmgc/flightplanning/sync/FlightPlanEvents';
import { MfdSystem } from './MfdUiService';
import {
  dataStatusUri,
  fuelAndLoadPage,
  flightPlanUriPage,
  lateralRevisionHoldPage,
  performancePage,
  secIndexPageUri,
  initPage,
  dirToUri,
  airwaysPage,
  departurePage,
  arrivalPage,
  lateralRevisionPage,
  verticalRevisionPage,
  fixInfoUri,
} from '../../shared/utils';
import { ReadonlyFlightPlan } from '@fmgc/flightplanning/plans/ReadonlyFlightPlan';
import { AlternateFlightPlan } from '@fmgc/flightplanning/plans/AlternateFlightPlan';
import { FlightPlanPerformanceData } from '@fmgc/flightplanning/plans/performance/FlightPlanPerformanceData';

export abstract class FmsPage<T extends AbstractMfdPageProps = AbstractMfdPageProps> extends DisplayComponent<T> {
  // Make sure to collect all subscriptions here, otherwise page navigation doesn't work.
  protected readonly subs = [] as Subscription[];

  protected readonly activePageTitle = Subject.create<string>('');

  protected readonly eoActive = Subject.create<boolean>(false);

  private readonly penaltyActive = Subject.create<boolean>(false);

  /** Penalty is only displayed in DATA STATUS, FUEL & LOAD, F-PLN, HOLD, ALTERNATE & WHAT IF Pages */
  private readonly penaltyUri = this.props.mfd.uiService.activeUri.map(
    (uri) =>
      uri.uri === dataStatusUri ||
      uri.page === fuelAndLoadPage ||
      uri.page === flightPlanUriPage ||
      uri.page === lateralRevisionHoldPage,
  );

  protected readonly displayPenalty = MappedSubject.create(
    SubscribableMapFunctions.and(),
    this.penaltyUri,
    this.penaltyActive,
  );

  public onAfterRender(node: VNode): void {
    super.onAfterRender(node);
    this.subs.push(
      this.props.mfd.uiService.activeUri.sub((val) => {
        this.activePageTitle.set(`${val.category.toUpperCase()}/${this.props.pageTitle}`);
      }, true),
      this.props.fmcService.masterFmcChanged.sub(() => {
        // Check if master FMC exists, re-route subjects
        this.props.fmcService.master.fmgc.data.engineOut.pipe(this.eoActive);
        this.props.fmcService.master.fmgc.data.fuelPenaltyActive.pipe(this.penaltyActive);
      }, true),
    );

    this.onFlightPlanChanged(false);
    this.onNewDataChecks();
    this.onNewData();
    this.newDataIntervalId = setInterval(() => this.checkIfNewData(), 500);
  }

  protected checkIfNewData() {
    // Check for current flight plan, whether it has changed (TODO switch to Subscribable in the future)
    if (this.loadedFlightPlan?.version !== this.currentFlightPlanVersion) {
      this.onNewDataChecks();
      this.onNewData();
      this.currentFlightPlanVersion = this.loadedFlightPlan?.version ?? 0;
    }
  }

  protected onFlightPlanChanged(dueToEvent = true) {
    const activeUri = this.props.mfd.uiService.activeUri.get();
    const hasTmpy = this.props.flightPlanInterface.hasTemporary;
    switch (activeUri.category) {
      case 'active':
        if (this.props.flightPlanInterface.hasActive || hasTmpy) {
          this.loadedFlightPlan = this.props.flightPlanInterface.activeOrTemporary ?? null;
          this.loadedAlternateFlightPlan = this.props.flightPlanInterface.get(
            hasTmpy ? FlightPlanIndex.Temporary : FlightPlanIndex.Active,
          ).alternateFlightPlan;
          this.loadedFlightPlanIndex.set(hasTmpy ? FlightPlanIndex.Temporary : FlightPlanIndex.Active);
          this.tmpyActive.set(hasTmpy ?? false);
        } else if (activeUri.page === initPage) {
          // Flight plan might not have been created yet
          this.loadedFlightPlanIndex.set(FlightPlanIndex.Active);
        }
        this.secActive.set(false);
        break;
      case 'sec1':
        if (this.props.flightPlanInterface.hasSecondary(1)) {
          this.loadedFlightPlan = this.props.flightPlanInterface.secondary(1) ?? null;
          this.loadedAlternateFlightPlan = this.props.flightPlanInterface.get(
            FlightPlanIndex.FirstSecondary,
          ).alternateFlightPlan;
          this.tmpyActive.set(false);
        } else if (activeUri.page === initPage) {
          this.loadedFlightPlan = null;
          this.loadedAlternateFlightPlan = null;
          this.loadedFlightPlanIndex.set(FlightPlanIndex.FirstSecondary);
        } else if (dueToEvent) {
          // If sec has been deleted, navigate to equivelant active page and load the active or tmpy.
          this.loadedFlightPlanIndex.set(hasTmpy ? FlightPlanIndex.Temporary : FlightPlanIndex.Active);
          this.props.mfd.uiService.navigateTo(activeUri.uri.replace('sec1', 'active'));
          return;
        }
        this.loadedFlightPlanIndex.set(FlightPlanIndex.FirstSecondary);
        this.secActive.set(true);
        break;
      case 'sec2':
        if (this.props.flightPlanInterface.hasSecondary(2)) {
          this.loadedFlightPlan = this.props.flightPlanInterface.secondary(2) ?? null;
          this.loadedAlternateFlightPlan = this.props.flightPlanInterface.get(
            FlightPlanIndex.FirstSecondary + 1,
          ).alternateFlightPlan;
          this.tmpyActive.set(false);
        } else if (activeUri.page === initPage) {
          this.loadedFlightPlan = null;
          this.loadedAlternateFlightPlan = null;
        } else if (dueToEvent) {
          this.loadedFlightPlanIndex.set(hasTmpy ? FlightPlanIndex.Temporary : FlightPlanIndex.Active);
          this.props.mfd.uiService.navigateTo(activeUri.uri.replace('sec2', 'active'));
          return;
        }
        this.loadedFlightPlanIndex.set(FlightPlanIndex.FirstSecondary + 1);
        this.secActive.set(true);
        break;
      case 'sec3':
        if (this.props.flightPlanInterface.hasSecondary(3)) {
          this.loadedFlightPlan = this.props.flightPlanInterface.secondary(3) ?? null;
          this.loadedAlternateFlightPlan = this.props.flightPlanInterface.get(
            FlightPlanIndex.FirstSecondary + 2,
          ).alternateFlightPlan;
          this.tmpyActive.set(false);
        } else if (activeUri.page === initPage) {
          this.loadedFlightPlan = null;
          this.loadedAlternateFlightPlan = null;
        } else if (dueToEvent) {
          this.loadedFlightPlanIndex.set(hasTmpy ? FlightPlanIndex.Temporary : FlightPlanIndex.Active);
          this.props.mfd.uiService.navigateTo(activeUri.uri.replace('sec3', 'active'));
          return;
        }
        this.loadedFlightPlanIndex.set(FlightPlanIndex.FirstSecondary + 2);
        this.secActive.set(true);
        break;

      default:
        if (this.props.flightPlanInterface.hasActive || hasTmpy) {
          this.loadedFlightPlan = this.props.flightPlanInterface.activeOrTemporary ?? null;
          this.loadedAlternateFlightPlan =
            this.props.flightPlanInterface.get(hasTmpy ? FlightPlanIndex.Temporary : FlightPlanIndex.Active)
              .alternateFlightPlan ?? null;
        }
        break;
    }
    this.onNewDataChecks();
    this.onNewData();
    this.currentFlightPlanVersion = this.loadedFlightPlan?.version ?? 0;
  }

  protected abstract onNewData(): void;

  private onNewDataChecks() {
    const fm = this.props.fmcService.master.fmgc.data;
    const fps = this.props.flightPlanInterface;
    const activeFlightPlan = fps?.hasActive ? fps.active : undefined;
    const pdActive = activeFlightPlan?.performanceData;

    // CHECK TO DATA
    if (activeFlightPlan && pdActive && activeFlightPlan.originRunway) {
      if (!fm?.vSpeedsForRunway.get()) {
        fm?.vSpeedsForRunway.set(activeFlightPlan.originRunway.ident);
      } else if (fm.vSpeedsForRunway.get() !== activeFlightPlan.originRunway.ident) {
        fm.vSpeedsForRunway.set(activeFlightPlan.originRunway.ident);
        fm.v1ToBeConfirmed.set(pdActive?.v1.get() ?? null);
        fps?.setPerformanceData('v1', null, FlightPlanIndex.Active);
        fm.vrToBeConfirmed.set(pdActive?.vr.get() ?? null);
        fps?.setPerformanceData('vr', null, FlightPlanIndex.Active);
        fm.v2ToBeConfirmed.set(pdActive?.v2.get() ?? null);
        fps?.setPerformanceData('v2', null, FlightPlanIndex.Active);
        this.props.fmcService.master.addMessageToQueue(
          NXSystemMessages.checkToData,
          () => activeFlightPlan.performanceData.vr.get() !== null,
          undefined,
        );
      }
    }

    this.props.fmcService.master.acInterface.updateFmsData();
  }

  public destroy(): void {
    // Destroy all subscriptions to remove all references to this instance.
    for (const s of this.subs) {
      s.destroy();
    }

    super.destroy();
  }

  render(): VNode {
    return (
      <ActivePageTitleBar
        activePage={this.activePageTitle}
        offset={Subject.create('')}
        eoIsActive={this.eoActive}
        penaltyIsActive={this.displayPenalty}
        isFmsSubsystemPage={true}
      />
    );
  }
}
