// Copyright (c) 2023-2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { FlightPlanService } from '@fmgc/flightplanning/FlightPlanService';
import { GuidanceController } from '@fmgc/guidance/GuidanceController';
import { A380AircraftConfig } from '@fmgc/flightplanning/A380AircraftConfig';
import {
  ArraySubject,
  ClockEvents,
  ConsumerSubject,
  EventBus,
  MappedSubject,
  SimVarValueType,
  Subject,
  Subscribable,
  SubscribableMapFunctions,
  Subscription,
} from '@microsoft/msfs-sdk';
import { A380AltitudeUtils } from '@shared/OperatingAltitudes';
import { maxCertifiedAlt, maxCertifiedFlightLevel } from '@shared/PerformanceConstants';
import { FmgcFlightPhase } from '@shared/flightphase';
import { FmcAircraftInterface } from './FmcAircraftInterface';
import { CostIndexMode, FmgcDataService, LOWEST_FUEL_ESTIMATE_KGS } from './fmgc';
import { FmcInterface, FmcOperatingModes } from './FmcInterface';
import {
  a380EfisRangeSettings,
  Airport,
  Arinc429SignStatusMatrix,
  DatabaseItem,
  EfisSide,
  Fix,
  FMMessage,
  ISimbriefData,
  logTroubleshootingError,
  NXDataStore,
  NXLogicPulseNode,
  RegisteredSimVar,
  TimeFormatters,
  Units,
  UpdateThrottler,
  VerticalPathCheckpoint,
  Waypoint,
} from '@flybywiresim/fbw-sdk';
import {
  isTypeIIMessage,
  McduMessage,
  NXFictionalMessages,
  NXSystemMessages,
  TypeIIMessage,
  TypeIMessage,
} from '../shared/NXSystemMessages';
import { DataManager, LatLonFormatType, PilotWaypoint } from '@fmgc/flightplanning/DataManager';
import { bearingTo, Coordinates } from 'msfs-geo';
import { FmsDisplayInterface } from '@fmgc/flightplanning/interface/FmsDisplayInterface';
import { MfdDisplayInterface } from '../MFD';
import { FmcIndex } from './FmcServiceInterface';
import { FmsErrorType } from '@fmgc/FmsError';
import { FpmConfigs } from '@fmgc/flightplanning/FpmConfig';
import { FlightPhaseManager, FlightPhaseManagerEvents } from '@fmgc/flightphase';
import { MfdUIData } from '../shared/MfdUIData';
import { ActiveUriInformation } from '../pages/common/MfdUiService';
import { A380FlightPlanPerformanceData } from '@fmgc/flightplanning/plans/performance/A380FlightPlanPerformanceData';
import { EfisInterface } from '@fmgc/efis/EfisInterface';
import { Navigation } from '@fmgc/navigation/Navigation';
import { EfisSymbols } from '@fmgc/efis/EfisSymbols';
import { FlightPlanIndex } from '@fmgc/flightplanning/FlightPlanManager';
import { NavigationDatabase, NavigationDatabaseBackend } from '@fmgc/NavigationDatabase';
import { NavigationDatabaseService } from '@fmgc/flightplanning/NavigationDatabaseService';
import { FlightPlanRpcServer } from '@fmgc/flightplanning/rpc/FlightPlanRpcServer';
import { ReadonlyFlightPlan } from '@fmgc/flightplanning/plans/ReadonlyFlightPlan';
import { VdAltitudeConstraint } from '../../MsfsAvionicsCommon/providers/MfdSurvPublisher';
import { MsfsFlightPlanSync } from '@fmgc/flightplanning/MsfsFlightPlanSync';
import { SimBriefUplinkAdapter } from '@fmgc/flightplanning/uplink/SimBriefUplinkAdapter';
import { FlightPlanChangeNotifier } from '@fmgc/flightplanning/sync/FlightPlanChangeNotifier';
import { FlightPlanUtils } from '@fmgc/flightplanning/FlightPlanUtils';
import { A380SpeedsUtils } from '@shared/OperatingSpeeds';
import { AtsuStatusCodes } from '@datalink/common';
import { AtsuToFmsEvents, FmsToAtsuEvents, WindUplinkResponse } from '@providers/FmsAtsuBusPublisher';
import { PendingWindUplinkParser } from '@fmgc/flightplanning/plans/PendingWindUplinkParser';
import { formatWindRequest } from '@fmgc/flightplanning/uplink/WindUplinkUtilts';
import { FmsToDatalinkSubsystemEvents } from '../../../../shared/src/publishers/A380XFmsAtcBusPublisher';
import { FlightPlanOperationEvents } from '@fmgc/events/FlightPlanOperationEvents';
import { FlightPlanEvents } from '@fmgc/flightplanning/sync/FlightPlanEvents';
import { EquitimePoint } from '@fmgc/EquitimePoint';

export interface FmsErrorMessage {
  message: McduMessage;
  messageText: string;
  backgroundAmber?: boolean; // Whether the message should be colored as amber, otherwise as white.
  cleared: boolean; // If message has been cleared from footer
  isResolvedOverride: () => boolean;
  onClearOverride: () => void;
}

export const FMS_CYCLE_TIME = 250; // ms
export const A380X_NUM_LEGS_ON_FPLN_PAGE = 9;

/*
 * Handles navigation (and potentially other aspects) for MFD pages
 */
export class FlightManagementComputer implements FmcInterface {
  protected readonly subs = [] as Subscription[];

  // TODO change after tracers PR
  private readonly healythSimvar = RegisteredSimVar.createBoolean(
    `L:A32NX_FMC_${this.instance === FmcIndex.FmcA ? 'A' : this.instance === FmcIndex.FmcB ? 'B' : 'C'}_IS_HEALTHY`,
  );

  private readonly ndMessageFlags: Record<'L' | 'R', number> = {
    L: 0,
    R: 0,
  };

  #mfdReference: (FmsDisplayInterface & MfdDisplayInterface) | null;

  get mfdReference() {
    return this.#mfdReference;
  }

  set mfdReference(value: (FmsDisplayInterface & MfdDisplayInterface) | null) {
    this.#mfdReference = value;

    if (value) {
      this.dataManager = new DataManager(this.bus, value, { latLonFormat: LatLonFormatType.ExtendedFormat });
    }
  }

  get operatingMode(): FmcOperatingModes {
    // TODO amend once
    return this._operatingMode;
  }

  set operatingMode(mode: FmcOperatingModes) {
    this._operatingMode = mode;
  }

  #flightPlanService = new FlightPlanService<A380FlightPlanPerformanceData>(
    this.bus,
    new A380FlightPlanPerformanceData(),
    FpmConfigs.A380,
    this._operatingMode === FmcOperatingModes.Master, // TODO Dynamically change this within `FlightPlanService` (proxy things through to an RPC client?)
  );

  private readonly flightPhaseManager = new FlightPhaseManager(this.bus);

  #msfsFlightPlanSync: MsfsFlightPlanSync | undefined;

  #rpcServer: FlightPlanRpcServer | undefined;

  get flightPlanInterface() {
    return this.#flightPlanService;
  }

  private lastFlightPlanVersion: number | null = null;

  private readonly flightPlanChangeNotifier = new FlightPlanChangeNotifier(this.bus);
  #fmgc = new FmgcDataService(this.bus, this.flightPlanInterface);

  get fmgc() {
    return this.#fmgc;
  }

  private fmsUpdateThrottler = new UpdateThrottler(FMS_CYCLE_TIME);

  private efisInterfaces = {
    L: new EfisInterface(
      this.bus,
      'L',
      this.flightPlanInterface,
      A380X_NUM_LEGS_ON_FPLN_PAGE,
      A380AircraftConfig.fpmConfig.NUM_SECONDARY_FLIGHT_PLANS,
    ),
    R: new EfisInterface(
      this.bus,
      'R',
      this.flightPlanInterface,
      A380X_NUM_LEGS_ON_FPLN_PAGE,
      A380AircraftConfig.fpmConfig.NUM_SECONDARY_FLIGHT_PLANS,
    ),
  };

  #guidanceController!: GuidanceController;

  get guidanceController() {
    return this.#guidanceController;
  }

  #navigation: Navigation;

  get navigation() {
    if (this.instance !== FmcIndex.FmcA) {
      throw new Error('Multiple navigation instances not supported!');
    }
    return this.#navigation;
  }

  get navaidTuner() {
    if (this.instance !== FmcIndex.FmcA) {
      throw new Error('Multiple navaid tuners not supported!');
    }
    return this.#navigation.getNavaidTuner();
  }

  private efisSymbolsLeft!: EfisSymbols<number>;
  private efisSymbolsRight!: EfisSymbols<number>;

  // TODO remove this cyclic dependency, isWaypointInUse should be moved to DataInterface
  private dataManager: DataManager | null = null;

  private readonly sub = this.bus.getSubscriber<FlightPhaseManagerEvents & MfdUIData>();

  private readonly flightPhase = ConsumerSubject.create<FmgcFlightPhase>(
    this.sub.on('fmgc_flight_phase'),
    this.flightPhaseManager.phase,
  );
  private readonly activePage = ConsumerSubject.create<ActiveUriInformation | null>(
    this.sub.on('mfd_active_uri'),
    null,
  );

  private readonly isReset = Subject.create(true);

  private readonly shouldBePreflightPhase = MappedSubject.create(
    ([phase, page, isReset]) => {
      const isPreflight =
        phase === FmgcFlightPhase.Done &&
        isReset &&
        (page?.uri === 'fms/active/init' || page?.uri === 'fms/active/fuel-load' || page?.uri === 'fms/active/perf');
      return isPreflight;
    },
    this.flightPhase,
    this.activePage,
    this.isReset,
  );

  public getDataManager() {
    return this.dataManager;
  }

  #fmsErrors = ArraySubject.create<FmsErrorMessage>();

  get fmsErrors() {
    return this.#fmsErrors;
  }

  // TODO make private, and access methods through FmcInterface
  public acInterface!: FmcAircraftInterface;

  public revisedLegIndex = Subject.create<number | null>(null);

  public revisedLegPlanIndex = Subject.create<FlightPlanIndex | null>(null);

  public revisedLegIsAltn = Subject.create<boolean | null>(null);

  public enginesWereStarted = Subject.create<boolean>(false);

  public hasActiveFlightPlanWithCityPair = Subject.create<boolean>(false);

  private readonly legacyFmsIsHealthy = Subject.create(false);

  private wasReset = false;

  public readonly zeroFuelWeight = Subject.create<number | null>(null);
  public readonly zeroFuelWeightCenterOfGravity = Subject.create<number | null>(null);

  private readonly ZfwOrZfwCgUndefined = MappedSubject.create(
    ([zfw, zfwCg]) => zfw == null || zfwCg == null,
    this.zeroFuelWeight,
    this.zeroFuelWeightCenterOfGravity,
  );

  private readonly approachQnh = Subject.create<number | null>(null);
  private readonly approachTemperature = Subject.create<number | null>(null);
  private readonly approachWindDirection = Subject.create<number | null>(null);
  private readonly approachWindMagnitude = Subject.create<number | null>(null);
  private readonly destDataIsPilotEntered = Subject.create(false);
  /** For the active flight plan */
  private readonly destinationRunwayBearing = Subject.create<number | null>(null);

  /** For the active flight plan */
  private readonly approachHeadWindComponent = Subject.create<number | null>(null);

  private readonly destDataEntered = MappedSubject.create(
    ([qnh, temperature, windDirection, windMagnitude]) =>
      qnh !== null && temperature !== null && windDirection !== null && windMagnitude !== null,
    this.approachQnh,
    this.approachTemperature,
    this.approachWindDirection,
    this.approachWindMagnitude,
  );

  private readonly minimumDestinationFuel = Subject.create<number | null>(null);
  private readonly alternateFuel = Subject.create<number | null>(null);
  private readonly finalFuelWeight = Subject.create<number | null>(null);
  public readonly pilotEntryMinFuelBelowAltnPlusFinal = MappedSubject.create(
    ([minFuel, altnFuel, finalFuel]) =>
      minFuel != null && altnFuel != null && finalFuel != null && minFuel < altnFuel + finalFuel,
    this.minimumDestinationFuel,
    this.alternateFuel,
    this.finalFuelWeight,
  );

  private readonly checkDestDataMessage = Subject.create(false);

  public readonly approachFlapsThreeSelected = Subject.create(false);

  private destDataCheckedInCruise = false;

  private readonly cruiseMessageCheckThrotter = new UpdateThrottler(15000);

  private simBriefOfp: ISimbriefData | null = null;

  private lastUpdateTime: number | null = 0;

  private readonly cpnyFplnAvailable = Subject.create(false);
  private readonly cpnyFplnRequestedForPlan = Subject.create<FlightPlanIndex | null>(null);
  private readonly cpnyFplnUplinkInProgress = Subject.create(false);
  private readonly cpnyWindUplinkInProgress = Subject.create(false);
  private readonly uplinkRequestInProgress = MappedSubject.create(
    SubscribableMapFunctions.or(),
    this.cpnyFplnUplinkInProgress,
    this.cpnyWindUplinkInProgress,
  );

  private readonly windUplinkRecievedActive = Subject.create(false);
  private readonly windUplinkRecievedSec = Array.from({ length: FpmConfigs.A380.NUM_SECONDARY_FLIGHT_PLANS }, () =>
    Subject.create(false),
  );
  private readonly isAnyWindUplinkRecieved = MappedSubject.create(
    SubscribableMapFunctions.or(),
    this.windUplinkRecievedActive,
    ...this.windUplinkRecievedSec,
  );
  private readonly windUplinkPulse = new NXLogicPulseNode();
  private readonly companyWindUplinkPending = Subject.create(false);

  private readonly uplinkWaitingInsertionActive = MappedSubject.create(
    ([uplinkPendingDuetoTmpy, hasUplink]) => !uplinkPendingDuetoTmpy && hasUplink,
    this.companyWindUplinkPending,
    this.windUplinkRecievedActive,
  );

  private readonly uplinkWaitingInsertionSec = Array.from(
    { length: FpmConfigs.A380.NUM_SECONDARY_FLIGHT_PLANS },
    (_, i) =>
      MappedSubject.create(
        ([uplinkPendingDuetoTmpy, hasUplink]) => !uplinkPendingDuetoTmpy && hasUplink,
        this.companyWindUplinkPending,
        this.windUplinkRecievedSec[i],
      ),
  );

  private readonly atsuBusPublisher = this.bus.getPublisher<FmsToAtsuEvents>();
  private readonly datalinkBusPublisher = this.bus.getPublisher<FmsToDatalinkSubsystemEvents>();
  private readonly atsuBusSubscriber = this.bus.getSubscriber<AtsuToFmsEvents>();

  private readonly preselectedClimbSpeed = Subject.create<number | null>(null);
  private readonly preselectedCruiseSpeed = Subject.create<number | null>(null);

  constructor(
    private instance: FmcIndex,
    private _operatingMode: FmcOperatingModes,
    private readonly bus: EventBus,
    private readonly fmcInop: Subscribable<boolean>,
    mfdReference: (FmsDisplayInterface & MfdDisplayInterface) | null,
  ) {
    this.#mfdReference = mfdReference;

    const db = new NavigationDatabase(this.bus, NavigationDatabaseBackend.Msfs);
    NavigationDatabaseService.activeDatabase = db;

    this.#navigation = new Navigation(this.bus, this.flightPlanInterface);

    // FIXME implement sync between FMCs and also let FMC-B and FMC-C compute
    this.flightPlanInterface.createFlightPlans();
    this.acInterface = new FmcAircraftInterface(this.bus, this, this.fmgc, this.flightPlanInterface);

    this.#guidanceController = new GuidanceController(
      this.bus,
      this.fmgc,
      this.flightPlanInterface,
      this.efisInterfaces,
      a380EfisRangeSettings,
      A380AircraftConfig,
      this.#navigation,
    );
    this.efisSymbolsLeft = new EfisSymbols(
      this.bus,
      'L',
      this.#guidanceController,
      this.flightPlanInterface,
      this.navaidTuner,
      this.efisInterfaces.L,
      a380EfisRangeSettings,
      true,
    );
    this.efisSymbolsRight = new EfisSymbols(
      this.bus,
      'R',
      this.#guidanceController,
      this.flightPlanInterface,
      this.navaidTuner,
      this.efisInterfaces.R,
      a380EfisRangeSettings,
      true,
    );

    // FIXME this needs to be changed when operating mode can vary. Need some other way of only instantiating this on only
    // one FMC.
    if (this.operatingMode === FmcOperatingModes.Master) {
      this.#msfsFlightPlanSync = new MsfsFlightPlanSync(this.bus, this.flightPlanInterface);
    }

    this.#navigation.init();
    this.efisSymbolsLeft.init();
    this.efisSymbolsRight.init();
    this.flightPhaseManager.init();
    this.#guidanceController.init();
    this.fmgc.guidanceController = this.#guidanceController;

    this.initSimVars();

    this.flightPhaseManager.addOnPhaseChanged((prev, next) => this.onFlightPhaseChanged(prev, next));

    // When the active flight plan changes, re-pipe all related subjects
    this.subs.push(
      this.flightPlanChangeNotifier.flightPlanChanged.sub(() => this.onActiveFlightPlanChanged(), true),
      this.pilotEntryMinFuelBelowAltnPlusFinal,
    );

    this.subs.push(
      this.shouldBePreflightPhase.sub((shouldBePreflight) => {
        if (shouldBePreflight) {
          this.flightPhaseManager.changePhase(FmgcFlightPhase.Preflight);
        }
      }, true),
      this.enginesWereStarted.sub((val) => {
        if (val) {
          this.setCi0AndLrcIfActiveFlightplanHasNoCi();
        }
      }),
      this.legacyFmsIsHealthy.sub((v) => {
        // FIXME some of the systems require the A320 FMS health bits, need to refactor/split FMS stuff
        SimVar.SetSimVarValue('L:A32NX_FM1_HEALTHY_DISCRETE', 'boolean', v);
        SimVar.SetSimVarValue('L:A32NX_FM2_HEALTHY_DISCRETE', 'boolean', v);
      }, true),

      this.ZfwOrZfwCgUndefined,
      this.ZfwOrZfwCgUndefined.sub((v) => {
        if (!v) {
          this.removeMessageFromQueue(NXSystemMessages.initializeZfwOrZfwCg.text);
        }
      }),

      this.cpnyFplnAvailable.sub((v) => {
        if (v) {
          this.removeMessageFromQueue(NXSystemMessages.receivedCpnyFplnNotValid.text);
          this.addMessageToQueue(NXSystemMessages.comFplnReceivedPendingInsertion);
        } else {
          this.removeMessageFromQueue(NXSystemMessages.comFplnReceivedPendingInsertion.text);
        }
      }),
      this.destDataEntered,
      this.destDataEntered.sub((v) => {
        if (v) {
          this.removeMessageFromQueue(NXSystemMessages.enterDestData.text);
        }
      }),
      this.checkDestDataMessage.sub((v) => {
        if (v) {
          this.addMessageToQueue(NXSystemMessages.checkDestData);
        } else {
          this.removeMessageFromQueue(NXSystemMessages.checkDestData.text);
        }
      }),
      this.fmcInop.sub((value) => this.healythSimvar.set(!value), true),
      this.zeroFuelWeight.sub((zfw) => {
        if (zfw !== null) {
          this.setCi0AndLrcIfActiveFlightplanHasNoCi();
        }
      }),
    );

    this.subs.push(this.shouldBePreflightPhase, this.flightPhase, this.activePage);

    this.subs.push(
      this.fmgc.data.engineOut.sub((eo) => {
        if (eo) {
          this.enterEngineOut();
        } else {
          this.exitEngineOut();
        }
      }),
      this.approachWindDirection.sub((v) => {
        this.approachHeadWindComponent.set(
          v !== null ? this.calculateApproachWindComponent(FlightPlanIndex.Active, true) : null,
        );
      }),
      this.approachWindMagnitude.sub((v) => {
        this.approachHeadWindComponent.set(
          v !== null ? this.calculateApproachWindComponent(FlightPlanIndex.Active, true) : null,
        );
      }),
      this.destinationRunwayBearing.sub((v) => {
        this.approachHeadWindComponent.set(
          v !== null ? this.calculateApproachWindComponent(FlightPlanIndex.Active, true) : null,
        );
      }),
      this.approachHeadWindComponent.sub((v) => {
        this.acInterface.updateApproachHeadWindComponent(v);
      }),
      this.companyWindUplinkPending.sub((v) => {
        if (v) {
          this.addMessageToQueue(NXSystemMessages.comWindUplinkPending);
        } else {
          this.removeMessageFromQueue(NXSystemMessages.comWindUplinkPending.text);
        }
      }),
      this.uplinkWaitingInsertionActive.sub((v) => {
        if (v) {
          this.addMessageToQueue(NXSystemMessages.comWindRecievedPendingInsertionActive);
        } else {
          this.removeMessageFromQueue(NXSystemMessages.comWindRecievedPendingInsertionActive.text);
        }
      }),
      this.atsuBusSubscriber
        .on('wind_uplink_response')
        .handle((response) => this.onCompanyWindUplinkResponseReceived(response)),

      this.bus
        .getSubscriber<FlightPlanOperationEvents>()
        .on('fms_draft_winds_inserted')
        .handle(() => {
          this.addMessageToQueue(NXSystemMessages.draftWindsInserted, undefined, undefined);
        }),
      this.preselectedClimbSpeed.sub((v) => {
        if (v === null || this.flightPhase.get() === FmgcFlightPhase.Takeoff) {
          this.acInterface.updatePreSelSpeedMach(v);
        }
      }),
      this.preselectedCruiseSpeed.sub((v) => {
        if (v === null || this.flightPhase.get() === FmgcFlightPhase.Climb) {
          this.acInterface.updatePreSelSpeedMach(v);
        }
      }),
    );

    for (let i = 0; i < this.uplinkWaitingInsertionSec.length; i++) {
      this.subs.push(
        this.uplinkWaitingInsertionSec[i].sub((v) => {
          if (v) {
            this.addMessageToQueue(
              NXSystemMessages.comWindRecievedPendingInsertionInSecondary.getModifiedMessage(`${i + 1}`),
            );
          } else {
            this.removeMessageFromQueue(
              NXSystemMessages.comWindRecievedPendingInsertionInSecondary.getModifiedMessage(`${i + 1}`).text,
            );
          }
        }),
      );
    }

    this.subs.push(
      this.bus
        .getSubscriber<ClockEvents>()
        .on('simTimeHiFreq')
        .atFrequency(5)
        .handle((time) => {
          this.onUpdate(time - (this.lastUpdateTime ?? 0));
          this.lastUpdateTime = time;
        }),
    );

    const flightPlanSyncSub = this.bus.getSubscriber<FlightPlanEvents>();

    this.subs.push(
      flightPlanSyncSub.on('flightPlanManager.deleteAll').handle(() => {
        for (let i = 0; i < this.uplinkWaitingInsertionSec.length; i++) {
          this.windUplinkRecievedSec[i].set(false);
        }
        this.windUplinkRecievedActive.set(false);
      }),
      flightPlanSyncSub.on('flightPlanManager.delete').handle((data) => {
        if (data.planIndex >= FlightPlanIndex.FirstSecondary) {
          this.windUplinkRecievedSec[data.planIndex - FlightPlanIndex.FirstSecondary].set(false);
        } else if (data.planIndex === FlightPlanIndex.Active) {
          this.windUplinkRecievedActive.set(false);
        }
      }),
    );

    console.log(`${FmcIndex[this.instance]} initialized.`);
  }
  getApproachCrossWindComponent(forPlan = FlightPlanIndex.Active): number | null {
    return this.calculateApproachWindComponent(forPlan, false);
  }

  getApproachHeadWindComponent(forPlan = FlightPlanIndex.Active): number | null {
    return forPlan === FlightPlanIndex.Active
      ? this.approachHeadWindComponent.get()
      : this.calculateApproachWindComponent(forPlan, true);
  }

  private calculateApproachWindComponent(forPlan = FlightPlanIndex.Active, headWind: boolean): number | null {
    const plan = this.#flightPlanService.has(forPlan) ? this.#flightPlanService.get(forPlan) : undefined;
    if (!plan || !plan.destinationRunway) {
      return null;
    }
    const approachWindDirection = plan.performanceData.approachWindDirection.get();
    const approachWindSpeed = plan.performanceData.approachWindMagnitude.get();
    if (approachWindDirection === null || approachWindSpeed === null) {
      return null;
    }
    return A380SpeedsUtils.getHeadwind(
      approachWindSpeed,
      approachWindDirection,
      plan.destinationRunway.magneticBearing + (headWind ? 0 : 90),
    );
  }

  destroy() {
    this.flightPlanChangeNotifier.destroy();
    this.#fmgc.destroy();
    for (const s of this.subs) {
      s.destroy();
    }
  }

  public revisedWaypoint(): Fix | undefined {
    const revWptIdx = this.revisedLegIndex.get();
    const revPlanIdx = this.revisedLegPlanIndex.get();
    if (revWptIdx !== null && revPlanIdx !== null && this.flightPlanInterface.has(revPlanIdx)) {
      const flightPlan = this.revisedLegIsAltn.get()
        ? this.flightPlanInterface.get(revPlanIdx).alternateFlightPlan
        : this.flightPlanInterface.get(revPlanIdx);
      if (flightPlan.hasElement(revWptIdx) && flightPlan.elementAt(revWptIdx)?.isDiscontinuity === false) {
        return flightPlan.legElementAt(revWptIdx)?.definition?.waypoint;
      }
    }
    return undefined;
  }

  public setRevisedWaypoint(index: number, planIndex: number, isAltn: boolean) {
    this.revisedLegPlanIndex.set(planIndex);
    this.revisedLegIsAltn.set(isAltn);
    this.revisedLegIndex.set(index);
  }

  public resetRevisedWaypoint(): void {
    this.revisedLegIndex.set(null);
    this.revisedLegIsAltn.set(null);
    this.revisedLegPlanIndex.set(null);
  }

  public latLongStoredWaypoints: Waypoint[] = [];

  public pbdStoredWaypoints: Waypoint[] = [];

  public pbxStoredWaypoints: Waypoint[] = [];

  public deleteAllStoredWaypoints() {
    this.latLongStoredWaypoints = [];
    this.pbdStoredWaypoints = [];
    this.pbxStoredWaypoints = [];
  }

  /**
   * Checks whether a waypoint is currently in use
   * @param waypoint the waypoint to look for
   */
  async isWaypointInUse(waypoint: Waypoint): Promise<boolean> {
    // Check in all flight plans
    if (this.flightPlanInterface.hasActive) {
      return this.flightPlanInterface.isWaypointInUse(waypoint);
    }

    return false;
  }

  /** in kg */
  public getLandingWeight(forPlan = FlightPlanIndex.Active): number | null {
    const tow = this.getTakeoffWeight(forPlan);
    const gw = this.fmgc.getGrossWeightKg();
    const tf = this.getTripFuel(forPlan);

    if (!this.enginesWereStarted.get()) {
      // On ground, engines off
      // LW = TOW - TRIP
      return tow && tf ? tow - tf : null;
    }
    if (gw && tf && this.fmgc.getFlightPhase() >= FmgcFlightPhase.Takeoff) {
      // In flight
      // LW = GW - TRIP
      return gw - tf;
    }
    if (gw) {
      // Preflight, engines on
      // LW = GW - TRIP - TAXI
      return gw - (tf ?? 0) - (this.flightPlanInterface.get(forPlan).performanceData.taxiFuel.get() ?? 0) * 1000;
    }
    return null;
  }

  public getTakeoffWeight(forPlan = FlightPlanIndex.Active): number | null {
    return this.flightPlanInterface.get(forPlan).performanceData.takeoffWeight?.get() ?? null;
  }

  public calculateTakeoffWeight(forPlan = FlightPlanIndex.Active): void {
    if (!this.flightPlanInterface.has(forPlan)) {
      return;
    }
    const plan = this.flightPlanInterface.get(forPlan);
    const pd = plan.performanceData;
    const isActiveOrCopyOfActive = plan.isActiveOrCopiedFromActive();

    if (isActiveOrCopyOfActive && this.fmgc.getFlightPhase() >= FmgcFlightPhase.Takeoff) {
      return; // frozen at liftoff, don't overwrite
    }

    let tow: number | null;
    if (!isActiveOrCopyOfActive || !this.enginesWereStarted.get()) {
      // Engines off or secondary not copied from active: ZFW + BLOCK - TAXI
      const zfw = pd.zeroFuelWeight.get();
      const blockFuel = pd.blockFuel.get();
      const taxiFuel = pd.taxiFuel.get();
      tow = zfw != null && blockFuel !== null && taxiFuel !== null ? (zfw + blockFuel - taxiFuel) * 1000 : null;
    } else {
      // Engines on, preflight: GW - TAXI
      const gw = this.fmgc.getGrossWeightKg();
      tow = gw ? gw - (pd.taxiFuel.get() ?? 0) * 1000 : null;
    }

    pd.takeoffWeight?.set(tow);
  }

  public getTripFuel(forPlan = FlightPlanIndex.Active): number | null {
    if (forPlan == FlightPlanIndex.Active) {
      const destPred = this.guidanceController.vnavDriver.getDestinationPrediction();
      if (destPred) {
        const fob = this.fmgc.getFOB()! * 1_000;
        const destFuelKg = Units.poundToKilogram(destPred.estimatedFuelOnBoard);
        return fob - destFuelKg;
      }
    } // TODO SEC predictions
    return null;
  }

  public getExtraFuel(forPlan = FlightPlanIndex.Active): number | null {
    const destPred = this.guidanceController.vnavDriver.getDestinationPrediction();
    if (forPlan === FlightPlanIndex.Active && destPred) {
      const pd = this.flightPlanInterface.get(forPlan).performanceData;
      if (this.flightPhase.get() === FmgcFlightPhase.Preflight) {
        const trip = this.getTripFuel(forPlan);
        // EXTRA = BLOCK - TAXI - TRIP - MIN FUEL DEST - RTE RSV
        return Math.max(
          (this.enginesWereStarted.get() ? this.fmgc.getFOB()! : pd.blockFuel.get() ?? 0) * 1000 -
            (pd.taxiFuel.get() ?? 0) * 1000 -
            trip! -
            (pd.minimumDestinationFuelOnBoard.get() ?? 0) * 1000 -
            (this.getRouteReserveFuel(forPlan, trip!) ?? 0),
          LOWEST_FUEL_ESTIMATE_KGS,
        );
      } else {
        return Math.max(
          Units.poundToKilogram(destPred.estimatedFuelOnBoard) - (pd.minimumDestinationFuelOnBoard.get() ?? 0) * 1000,
          LOWEST_FUEL_ESTIMATE_KGS,
        );
      }
    }

    return null;
  }

  /**
   * Returns the estimated route reserve fuel. If a pilot entry for route reserve fuel exists, it will be used.
   * Otherwise it is calculated based upon the route reserve fuel percentage and the trip fuel, if any.
   * @returns the route reserve fuel in kg, or null if it cannot be calculated due to missing data.
   */
  public getRouteReserveFuel(forPlan = FlightPlanIndex.Active, tripFuel?: number | null): number | null {
    const pd = this.flightPlanInterface.get(forPlan).performanceData;
    const pilotEntry = pd.pilotRouteReserveFuel.get();
    if (pilotEntry !== null) {
      return pilotEntry * 1000;
    } else {
      const trip = tripFuel ?? this.getTripFuel(forPlan);
      if (trip !== null) {
        const rteReservePercentage = pd.routeReserveFuelPercentage.get();
        return rteReservePercentage !== null ? trip * (rteReservePercentage / 100) : null;
      }
    }
    return null;
  }

  /** @inheritdoc */
  public getRecMaxAltitude(forplan = FlightPlanIndex.Active, grossWeight?: number): number | null {
    if (forplan !== FlightPlanIndex.Active && forplan !== FlightPlanIndex.Temporary) {
      return null;
    }
    const gw = grossWeight ?? this.fmgc.getGrossWeightKg();
    if (!gw) {
      return null;
    }

    const isaTempDeviation = A380AltitudeUtils.getIsaTempDeviation();
    return Math.min(A380AltitudeUtils.calculateRecommendedMaxAltitude(gw, isaTempDeviation), maxCertifiedAlt);
  }

  /** @inheritdoc */
  public getRecMaxFlightLevel(forplan = FlightPlanIndex.Active, grossWeight?: number): number | null {
    const recMax = this.getRecMaxAltitude(forplan, grossWeight);
    return recMax !== null ? recMax / 100 : null;
  }

  /** @inheritdoc */
  public getOptFlightLevel(): number | null {
    const recMax = this.getRecMaxFlightLevel();
    return recMax != null && !this.fmgc.data.engineOut.get() && this.flightPhaseManager.phase <= FmgcFlightPhase.Cruise
      ? Math.floor((0.96 * recMax) / 5) * 5
      : null; // FIXME remove magic
  }

  /** @inheritdoc */
  public getEoMaxFlightLevel(): number | null {
    const recMax = this.getRecMaxFlightLevel();
    return recMax !== null ? Math.floor((0.8 * recMax) / 5) * 5 : null; // FIXME remove magic
  }

  /** @inheritdoc */
  getFlapRetractionSpeed(forPlan: FlightPlanIndex): number | null {
    if (forPlan === FlightPlanIndex.Active || forPlan === FlightPlanIndex.Temporary) {
      return this.fmgc.data.flapRetractionSpeed.get();
    }
    return null; // TODO secondary flight plans
  }

  /** @inheritdoc */
  getSlatRetractionSpeed(forPlan: FlightPlanIndex): number | null {
    if (forPlan === FlightPlanIndex.Active || forPlan === FlightPlanIndex.Temporary) {
      return this.fmgc.data.slatRetractionSpeed.get();
    }
    return null; // TODO secondary flight plans
  }

  /** @inheritdoc */
  getGreenDotSpeed(forPlan: FlightPlanIndex): number | null {
    if (forPlan === FlightPlanIndex.Active || forPlan === FlightPlanIndex.Temporary) {
      return this.fmgc.data.greenDotSpeed.get();
    }
    return null; // TODO secondary flight plans
  }

  /** @inheritdoc */
  getApproachFlapRetractionSpeed(forPlan: FlightPlanIndex): number | null {
    if (forPlan === FlightPlanIndex.Active || forPlan === FlightPlanIndex.Temporary) {
      return this.fmgc.data.approachFlapRetractionSpeed.get();
    }
    return null; // TODO secondary flight plans
  }

  /** @inheritdoc */
  getApproachSlatRetractionSpeed(forPlan: FlightPlanIndex): number | null {
    if (forPlan === FlightPlanIndex.Active || forPlan === FlightPlanIndex.Temporary) {
      return this.fmgc.data.approachSlatRetractionSpeed.get();
    }
    return null; // TODO secondary flight plans
  }

  getApproachGreenDotSpeed(forPlan: FlightPlanIndex): number | null {
    if (forPlan === FlightPlanIndex.Active || forPlan === FlightPlanIndex.Temporary) {
      return this.fmgc.data.approachGreenDotSpeed.get();
    }
    return null; // TODO secondary flight plans
  }

  /** @inheritdoc */
  getApproachVls(forPlan: FlightPlanIndex): number | null {
    if (forPlan === FlightPlanIndex.Active || forPlan === FlightPlanIndex.Temporary) {
      return this.fmgc.data.approachVls.get();
    }
    return null; // TODO secondary flight plans
  }

  /** @inheritdoc */
  getApproachVapp(forPlan: FlightPlanIndex): number | null {
    if (forPlan === FlightPlanIndex.Active || forPlan === FlightPlanIndex.Temporary) {
      return this.#fmgc.data.approachVapp.get();
    }
    return null; // TODO secondary flight plans
  }

  getApproachVref(forPlan: FlightPlanIndex): number | null {
    if (forPlan === FlightPlanIndex.Active || forPlan === FlightPlanIndex.Temporary) {
      return this.#fmgc.data.approachVref.get();
    }
    return null; // TODO secondary flight plans
  }

  /** @inheritdoc */
  inchesSelectedOnFcu(side: EfisSide): boolean {
    return this.acInterface.isInchesSelectedOnFcu(side);
  }

  private initSimVars() {
    // Reset SimVars
    SimVar.SetSimVarValue('L:A32NX_SPEEDS_MANAGED_PFD', 'knots', -1);

    SimVar.SetSimVarValue('L:A32NX_MachPreselVal', 'mach', -1);
    SimVar.SetSimVarValue('L:A32NX_SpeedPreselVal', 'knots', -1);

    SimVar.SetSimVarValue('L:AIRLINER_DECISION_HEIGHT', 'feet', -1);
    SimVar.SetSimVarValue('L:AIRLINER_MINIMUM_DESCENT_ALTITUDE', 'feet', 0);

    SimVar.SetSimVarValue('L:A32NX_FG_ALTITUDE_CONSTRAINT', 'feet', 0);
    SimVar.SetSimVarValue('L:A32NX_CABIN_READY', 'Bool', 0);
    SimVar.SetSimVarValue('L:A32NX_FM_GROSS_WEIGHT', 'Number', 0);

    if (SimVar.GetSimVarValue('L:A32NX_AUTOTHRUST_DISABLED', 'number') === 1) {
      SimVar.SetSimVarValue('K:A32NX.ATHR_RESET_DISABLE', 'number', 1);
    }

    SimVar.SetSimVarValue('L:A32NX_PFD_MSG_SET_HOLD_SPEED', 'bool', false);

    // Reset SimVars
    SimVar.SetSimVarValue('L:A32NX_AIRLINER_CRUISE_ALTITUDE', 'knots', -1);
  }

  public clearLatestFmsErrorMessage() {
    const arr = this.fmsErrors.getArray();
    const index = arr.findIndex((val) => !val.cleared);

    if (index > -1) {
      if (arr[index].message.isTypeTwo) {
        const old = arr[index];
        old.cleared = true;

        this.fmsErrors.set(arr);
        if (old.onClearOverride) {
          old.onClearOverride();
        }
      } else {
        this.fmsErrors.removeAt(index);
      }
    }
  }

  async cpnyFplnRequest(intoPlan: FlightPlanIndex) {
    if (this.uplinkRequestInProgress.get() || this.cpnyFplnRequestedForPlan.get() !== null) {
      return;
    }
    const navigraphUsername = NXDataStore.getLegacy('NAVIGRAPH_USERNAME');
    const overrideSimBriefUserID = NXDataStore.getLegacy('CONFIG_OVERRIDE_SIMBRIEF_USERID', '');

    if (!navigraphUsername && !overrideSimBriefUserID) {
      this.addMessageToQueue(NXFictionalMessages.noNavigraphUser, undefined, undefined);
      throw new Error('No Navigraph username provided');
    }
    try {
      this.simBriefOfp = await SimBriefUplinkAdapter.downloadOfpForUserID(navigraphUsername, overrideSimBriefUserID);
      this.cpnyFplnRequestedForPlan.set(intoPlan);
      await SimBriefUplinkAdapter.uplinkFlightPlanFromSimbrief(
        this,
        this.#flightPlanService,
        intoPlan,
        this.simBriefOfp,
        {
          doUplinkProcedures: false,
        },
      );
    } catch (e) {
      this.cpnyFplnRequestedForPlan.set(null);
      console.error(e);
      logTroubleshootingError(this.bus, e);
      this.addMessageToQueue(NXSystemMessages.receivedCpnyFplnNotValid, undefined, undefined);
      this.onUplinkDone(false);
    }
  }

  getCpnyFplnUplinkInProgress(): Subscribable<boolean> {
    return this.cpnyFplnUplinkInProgress;
  }

  requestCpnyWind(flightPlanIndex: FlightPlanIndex) {
    if (!this.uplinkRequestInProgress.get()) {
      const hasfp = this.flightPlanInterface.has(flightPlanIndex);
      if (!hasfp) {
        return;
      }
      const fp = this.flightPlanInterface.get(
        flightPlanIndex === FlightPlanIndex.Temporary ? FlightPlanIndex.Active : flightPlanIndex,
      );

      fp.pendingWindUplink.onUplinkRequested();
      const windReq = formatWindRequest(
        flightPlanIndex,
        fp,
        this.fmgc.data.flightPhase.get(),
        this.guidanceController,
        this.dataManager,
      );
      this.atsuBusPublisher.pub(
        'wind_uplink_request',
        {
          flightPlan: flightPlanIndex,
          message: windReq,
        },
        true,
        false,
      );
      this.cpnyWindUplinkInProgress.set(true);
    }
  }

  async insertCpnyWind(flightPlanIndex: number): Promise<void> {
    const hasfp = this.flightPlanInterface.has(flightPlanIndex);
    if (!hasfp || this.flightPlanInterface.hasTemporary) {
      return;
    }

    const plan = this.flightPlanInterface.get(flightPlanIndex);

    // CHECK ALTN WIND
    const uplinkAlternateWindCruiseAltitude = plan.pendingWindUplink.alternateWind?.altitude;
    const computedAlternateCruiseLevel = plan.getAlternateCruiseLevel();
    if (
      uplinkAlternateWindCruiseAltitude !== undefined &&
      computedAlternateCruiseLevel !== undefined &&
      Math.round(uplinkAlternateWindCruiseAltitude * 100) !== Math.round(computedAlternateCruiseLevel)
    ) {
      this.addMessageToQueue(NXSystemMessages.checkAltnWind);
    }

    await this.flightPlanInterface.insertWindUplink(flightPlanIndex);
    if (flightPlanIndex === FlightPlanIndex.Active) {
      this.windUplinkRecievedActive.set(false);
    } else {
      this.windUplinkRecievedSec[flightPlanIndex - 3].set(false);
    }
  }

  deleteCpnyWind(flightPlanIndex: number): void {
    const hasfp = this.flightPlanInterface.has(flightPlanIndex);
    if (!hasfp || this.flightPlanInterface.hasTemporary) {
      return;
    }
    const fp = this.flightPlanInterface.get(flightPlanIndex);
    fp.pendingWindUplink.delete();
    if (flightPlanIndex === FlightPlanIndex.Active) {
      this.windUplinkRecievedActive.set(false);
    } else {
      this.windUplinkRecievedSec[flightPlanIndex - 3].set(false);
    }
  }

  async insertCpnyFpln(intoPlan: FlightPlanIndex) {
    try {
      this.flightPlanInterface.uplinkInsert(intoPlan);
    } catch (e) {
      console.error(e);
      logTroubleshootingError(this.bus, e);
    }

    const plan = this.flightPlanInterface.get(intoPlan);

    if (intoPlan === FlightPlanIndex.Active) {
      this.acInterface.updateFmsData();
      if (this.simBriefOfp?.cruiseAltitude) {
        this.trySetCruiseFl(this.simBriefOfp.cruiseAltitude / 100, intoPlan);
      }
    }

    plan.setPerformanceData(
      'paxNumber',
      this.simBriefOfp?.weights.passengerCount !== undefined ? Number(this.simBriefOfp?.weights?.passengerCount) : null,
    );

    this.cpnyFplnAvailable.set(false);
    this.cpnyFplnRequestedForPlan.set(null);
  }

  deleteCpnyFpln(): void {
    this.flightPlanInterface.uplinkDelete();
    this.cpnyFplnAvailable.set(false);
    this.cpnyFplnRequestedForPlan.set(null);
  }

  getCpnyFplnAvailable(): Subscribable<boolean> {
    return this.cpnyFplnAvailable;
  }
  getUplinkInProgress(): Subscribable<boolean> {
    return this.uplinkRequestInProgress;
  }
  getCpnyFplnRequestedForPlan(): Subscribable<FlightPlanIndex | null> {
    return this.cpnyFplnRequestedForPlan;
  }

  /**
   * Called when a flight plan uplink is in progress
   */
  onUplinkInProgress() {
    this.cpnyFplnUplinkInProgress.set(true);
  }

  /**
   * Called when a flight plan uplink is done
   */
  onUplinkDone(fltPlnReceived: boolean) {
    this.cpnyFplnUplinkInProgress.set(false);
    this.cpnyFplnAvailable.set(fltPlnReceived);
  }

  canActivateOrSwapSecondary(secIndex: number): boolean {
    if (!this.flightPlanInterface.hasSecondary(secIndex) || this.flightPlanInterface.hasTemporary) {
      return false;
    }

    const activePlan = this.flightPlanInterface.active;

    const secPlan = this.flightPlanInterface.secondary(secIndex);
    if (!secPlan.originAirport || !secPlan.destinationAirport) {
      return false;
    }

    const activeToLeg = activePlan.activeLeg;
    const secToLeg = secPlan.activeLeg;

    return (
      this.acInterface.isHdgOrTrackModeEngaged().get() ||
      (activeToLeg === undefined && secToLeg === undefined) ||
      (activeToLeg !== undefined &&
        secToLeg !== undefined &&
        FlightPlanUtils.areFlightPlanElementsSame(activeToLeg, secToLeg) &&
        activePlan.activeLegIndex === secPlan.activeLegIndex) ||
      this.flightPhase.get() === FmgcFlightPhase.Preflight
    );
  }

  public async swapActiveAndSecondaryPlan(index: number) {
    const canActivateOrSwapSec = this.canActivateOrSwapSecondary(index);

    if (!canActivateOrSwapSec) {
      return;
    }

    const zfwDiff = this.computeZfwDiffToSecondary(index);
    const zfwCgDiff = this.computeZfwCgDiffToSecondary(index);
    const oldDestination = this.#flightPlanService.active?.destinationAirport;

    if (this.#flightPlanService.hasActive) {
      await this.#flightPlanService.activeAndSecondarySwap(index, !this.enginesWereStarted.get());
    } else {
      await this.#flightPlanService.secondaryActivate(index, !this.enginesWereStarted.get());
    }

    await this.onSecondaryActivated(zfwDiff, zfwCgDiff, oldDestination);
  }

  private async onSecondaryActivated(
    zfwDiff: number | null,
    zfwCgDiff: number | null,
    oldDestination: Airport | undefined,
  ) {
    const phase = this.#fmgc.getFlightPhase();

    if (phase === FmgcFlightPhase.Preflight || phase === FmgcFlightPhase.Done) {
      this.addMessageToQueue(NXSystemMessages.checkToData);
      const flex = this.#flightPlanService.active?.performanceData.flexTakeoffTemperature.get();
      SimVar.SetSimVarValue('L:A32NX_AIRLINER_TO_FLEX_TEMP', 'Number', flex === 0 ? 0.1 : flex ?? 0);
    }

    if (zfwDiff !== null && zfwDiff > 5 && zfwCgDiff !== null && zfwCgDiff > 0.5) {
      this.addMessageToQueue(NXSystemMessages.checkZfw);
      const sub = this.#flightPlanService.active?.performanceData.zeroFuelWeight.sub((_) => {
        this.removeMessageFromQueue(NXSystemMessages.checkZfw.text);
        sub.destroy();
      });
    }

    if (oldDestination) {
      this.checkDestination(oldDestination.ident);
    }
  }

  /**
   * Called when the active flight plan changes, e.g. when a secondary flight plan is activated.
   */
  private async onActiveFlightPlanChanged(): Promise<void> {
    this.hasActiveFlightPlanWithCityPair.set(
      this.#flightPlanService.hasActive &&
        this.#flightPlanService.active.originAirport !== undefined &&
        this.#flightPlanService.active.destinationAirport !== undefined,
    );

    if (this.#flightPlanService.hasActive) {
      // We invalidate because we don't want to show the old active plan predictions on the newly activated secondary plan.
      this.guidanceController?.vnavDriver?.invalidateFlightPlanProfile();

      const flightNumber = this.#flightPlanService.active.flightNumber.get();
      if (flightNumber !== null) {
        await this.onActiveFlightNumberChanged(flightNumber);
      }
      // Invalidate preselected speeds if we are beyond the relevant flight phases.
      const flightPhase = this.#fmgc.getFlightPhase();
      if (flightPhase > FmgcFlightPhase.Takeoff) {
        this.#flightPlanService.active.setPerformanceData('preselectedClimbSpeed', null);
      }
      if (flightPhase > FmgcFlightPhase.Climb) {
        this.#flightPlanService.active.setPerformanceData('preselectedCruiseSpeed', null);
      }
    }
    this.loadActiveFlightPlanFuelAndApproachData();
  }

  public async updateFlightNumber(
    flightNumber: string,
    forPlan: FlightPlanIndex,
    callback = EmptyCallback.Boolean,
  ): Promise<void> {
    await this.#flightPlanService.setFlightNumber(flightNumber, forPlan);

    if (forPlan === FlightPlanIndex.Active) {
      await this.onActiveFlightNumberChanged(flightNumber);
    }

    return callback(true);
  }

  /**
   * This updates the Arinc429 words for the flight number and set the flight number in the sim for third party stuff.
   * To be called after the flight number of the active flight plan has changed.
   * FIXME should probably just be a subscription handler for the flight number subject once we have that
   * @param flightNumber The flight number to set
   */
  private async onActiveFlightNumberChanged(flightNumber: string) {
    this.acInterface.arincFlightNumber1.setIso5Value(
      flightNumber.substring(0, 2),
      Arinc429SignStatusMatrix.NormalOperation,
    );
    this.acInterface.arincFlightNumber2.setIso5Value(
      flightNumber.substring(2, 4),
      Arinc429SignStatusMatrix.NormalOperation,
    );
    this.acInterface.arincFlightNumber3.setIso5Value(
      flightNumber.substring(4, 6),
      Arinc429SignStatusMatrix.NormalOperation,
    );
    this.acInterface.arincFlightNumber4.setIso5Value(
      flightNumber.substring(6, 8),
      Arinc429SignStatusMatrix.NormalOperation,
    );

    this.acInterface.arincFlightNumber5.setIso5Value(
      flightNumber.substring(9, 10),
      Arinc429SignStatusMatrix.NormalOperation,
    );

    // Send to the sim for third party stuff.
    SimVar.SetSimVarValue('ATC FLIGHT NUMBER', 'string', flightNumber, 'FMC');
  }

  private computeZfwDiffToSecondary(secIndex: number): number | null {
    const activePlan = this.#flightPlanService.active;
    const secondaryPlan = this.#flightPlanService.secondary(secIndex);

    const activeZfw = activePlan.performanceData.zeroFuelWeight.get();
    const secondaryZfw = secondaryPlan.performanceData.zeroFuelWeight.get();

    return activeZfw !== null && secondaryZfw !== null ? Math.abs(activeZfw - secondaryZfw) : null;
  }

  private computeZfwCgDiffToSecondary(secIndex: number): number | null {
    const activePlan = this.#flightPlanService.active;
    const secondaryPlan = this.#flightPlanService.secondary(secIndex);

    const activeZfwCg = activePlan.performanceData.zeroFuelWeightCenterOfGravity.get();
    const secondaryZfwCg = secondaryPlan.performanceData.zeroFuelWeightCenterOfGravity.get();

    return activeZfwCg !== null && secondaryZfwCg !== null ? Math.abs(activeZfwCg - secondaryZfwCg) : null;
  }

  computeAlternateCruiseLevel(forPlan: FlightPlanIndex): number | undefined {
    const plan = this.#flightPlanService.get(forPlan);
    if (!plan) {
      return undefined;
    }

    if (!plan.destinationAirport || !plan.alternateDestinationAirport) {
      return undefined;
    }

    // TODO use actual flight plan distance rather than great circle distance
    const distance = Avionics.Utils.computeGreatCircleDistance(
      plan.destinationAirport.location,
      plan.alternateDestinationAirport.location,
    );

    if (distance > 300) {
      return 310;
    } else if (distance > 150) {
      return 220;
    }

    return 100;
  }

  private checkDestination(oldDestination: string) {
    const newDestination = this.#flightPlanService.active.destinationAirport?.ident;

    // Enabling alternate or new DEST should sequence out of the GO AROUND phase
    if (newDestination && newDestination !== oldDestination) {
      this.flightPhaseManager.handleNewDestinationAirportEntered();
    }
  }

  /**
   * Calling this function with a message should display the message in the FMS' message area,
   * such as the scratchpad or a dedicated error line. The FMS error type given should be translated
   * into the appropriate message for the UI
   *
   * @param errorType the message to show
   * @param details extra text to be appended on the second line of the message area
   */
  showFmsErrorMessage(errorType: FmsErrorType, details?: string) {
    switch (errorType) {
      case FmsErrorType.EntryOutOfRange:
        this.addMessageToQueue(NXSystemMessages.entryOutOfRange, undefined, undefined, details);
        break;
      case FmsErrorType.FormatError:
        this.addMessageToQueue(NXSystemMessages.formatError, undefined, undefined, details);
        break;
      case FmsErrorType.NotInDatabase:
        this.addMessageToQueue(NXSystemMessages.notInDatabase, undefined, undefined);
        break;
      case FmsErrorType.NotYetImplemented:
        this.addMessageToQueue(NXFictionalMessages.notYetImplemented, undefined, undefined);
        break;
      case FmsErrorType.NotAllowed:
        this.addMessageToQueue(NXSystemMessages.notAllowed, undefined, undefined);
        break;
      default:
        break;
    }
  }

  /**
   * Duplicate implementation, because WaypointEntryUtils needs one parameter with both DataInterface and DisplayInterface
   */
  async deduplicateFacilities<T extends DatabaseItem<any>>(items: T[]): Promise<T | undefined> {
    return this.mfdReference?.deduplicateFacilities(items);
  }

  /**
   * Duplicate implementation, because WaypointEntryUtils needs one parameter with both DataInterface and DisplayInterface
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async createNewWaypoint(ident: string): Promise<Waypoint | undefined> {
    // TODO navigate to DATA/NAVAID --> PILOT STORED NAVAIDS --> NEW NAVAID
    return undefined;
  }

  /**
   * Add message to fmgc message queue
   * @param _message MessageObject
   * @param _isResolvedOverride Function that determines if the error is resolved at this moment (type II only).
   * @param _onClearOverride Function that executes when the error is actively cleared by the pilot (type II only).
   * @param details text to be appended to the second line of the message if applicable
   */
  public addMessageToQueue(
    _message: TypeIMessage | TypeIIMessage,
    _isResolvedOverride: (() => boolean) | undefined = undefined,
    _onClearOverride: (() => void) | undefined = undefined,
    details?: string,
  ) {
    const message =
      _isResolvedOverride === undefined && _onClearOverride === undefined
        ? _message
        : _message.getModifiedMessage('', _isResolvedOverride, _onClearOverride);

    const msg: FmsErrorMessage = {
      message: _message,
      messageText: details ? message.text.concat('\n').concat(details) : message.text,
      backgroundAmber: message.isAmber,
      cleared: false,
      onClearOverride: isTypeIIMessage(message) ? message.onClear : () => {},
      isResolvedOverride: isTypeIIMessage(message) ? message.isResolved : () => false,
    };

    const exists = this.fmsErrors.getArray().findIndex((el) => el.messageText === msg.messageText && el.cleared);
    if (exists !== -1) {
      this.fmsErrors.removeAt(exists);
    }
    this.fmsErrors.insert(msg, 0);
  }

  /**
   * Removes a message from the queue
   * @param value {String}
   */
  removeMessageFromQueue(value: string) {
    const exists = this.fmsErrors.getArray().findIndex((el) => el.messageText === value);
    if (exists !== -1) {
      this.fmsErrors.removeAt(exists);
    }
  }

  private updateMessageQueue() {
    this.fmsErrors.getArray().forEach((it, idx) => {
      if (it.message.isTypeTwo && it.isResolvedOverride()) {
        console.warn(`message "${it.messageText}" is resolved.`);
        this.fmsErrors.removeAt(idx);
      }
    });
  }

  openMessageList() {
    this.mfdReference?.openMessageList();
  }

  createLatLonWaypoint(coordinates: Coordinates, stored: boolean, ident?: string): PilotWaypoint | null {
    return this.dataManager?.createLatLonWaypoint(coordinates, stored, ident) ?? null;
  }

  createPlaceBearingPlaceBearingWaypoint(
    place1: Fix,
    bearing1: DegreesTrue,
    place2: Fix,
    bearing2: DegreesTrue,
    stored?: boolean,
    ident?: string,
  ): PilotWaypoint | null {
    return (
      this.dataManager?.createPlaceBearingPlaceBearingWaypoint(place1, bearing1, place2, bearing2, stored, ident) ??
      null
    );
  }

  createPlaceBearingDistWaypoint(
    place: Fix,
    bearing: DegreesTrue,
    distance: NauticalMiles,
    stored?: boolean,
    ident?: string,
  ): PilotWaypoint | null {
    return this.dataManager?.createPlaceBearingDistWaypoint(place, bearing, distance, stored, ident) ?? null;
  }

  getStoredWaypointsByIdent(ident: string): PilotWaypoint[] {
    return this.dataManager?.getStoredWaypointsByIdent(ident) ?? [];
  }

  /**
   * This method is called by the FlightPhaseManager after a flight phase change
   * @param prevPhase Previous FmgcFlightPhase
   * @param nextPhase New FmgcFlightPhase
   */
  onFlightPhaseChanged(prevPhase: FmgcFlightPhase, nextPhase: FmgcFlightPhase) {
    SimVar.SetSimVarValue('L:A32NX_CABIN_READY', 'Bool', 0);
    this.isReset.set(false);
    this.fmgc.data.flightPhase.set(nextPhase);

    switch (nextPhase) {
      case FmgcFlightPhase.Takeoff: {
        this.destDataCheckedInCruise = false;

        const plan = this.flightPlanInterface.active;
        const pd = this.fmgc.data;
        let thrustOrAccelerationChanged = false;

        if (!plan.performanceData.accelerationAltitude.get()) {
          // it's important to set this immediately as we don't want to immediately sequence to the climb phase
          plan.setPerformanceData(
            'pilotAccelerationAltitude',
            SimVar.GetSimVarValue('INDICATED ALTITUDE', 'feet') +
              parseInt(NXDataStore.getLegacy('CONFIG_ACCEL_ALT', '1500')),
          );
          thrustOrAccelerationChanged = true;
        }
        if (!plan.performanceData.engineOutAccelerationAltitude.get()) {
          // it's important to set this immediately as we don't want to immediately sequence to the climb phase
          plan.setPerformanceData(
            'pilotEngineOutAccelerationAltitude',
            SimVar.GetSimVarValue('INDICATED ALTITUDE', 'feet') +
              parseInt(NXDataStore.getLegacy('CONFIG_ACCEL_ALT', '1500')),
          );
          thrustOrAccelerationChanged = true;
        }

        pd.tripFuelAtPreflight.set((this.getTripFuel() ?? 0) / 1000); // in tons
        this.flightPlanInterface.active.setPerformanceData('takeoffWeight', this.fmgc.getGrossWeightKg());

        this.#flightPlanService.active.setPerformanceData('pilotTaxiFuel', null);
        this.#flightPlanService.active.setPerformanceData('pilotRouteReserveFuel', null);
        this.#flightPlanService.active.setPerformanceData('pilotRouteReserveFuelPercentage', 0);

        this.fmgc.data.climbPredictionsReferenceAutomatic.set(
          this.guidanceController.verticalProfileComputationParametersObserver.get().fcuAltitude,
        );

        /** Arm preselected speed/mach for next flight phase */
        const climbPreSel = plan.performanceData.preselectedClimbSpeed.get();
        this.acInterface.updatePreSelSpeedMach(climbPreSel);
        if (thrustOrAccelerationChanged) {
          this.acInterface.updateThrustReductionAcceleration();
        }

        break;
      }

      case FmgcFlightPhase.Climb: {
        this.destDataCheckedInCruise = false;

        const plan = this.flightPlanInterface.active;
        /** Activate pre selected speed/mach */
        if (prevPhase === FmgcFlightPhase.Takeoff) {
          const climbPreSel = plan.performanceData.preselectedClimbSpeed.get();
          if (climbPreSel !== null) {
            this.acInterface.activatePreSelSpeedMach(climbPreSel);
          }
        }

        /** Arm preselected speed/mach for next flight phase */
        const preselectedSpeed = plan.performanceData.preselectedCruiseSpeed.get();
        this.acInterface.updatePreSelSpeedMach(preselectedSpeed);

        const fcuAltitude = this.acInterface.getFcuSelectedAltitude();

        if (fcuAltitude !== null && !plan.performanceData.cruiseFlightLevel.get()) {
          this.flightPlanInterface.active.setPerformanceData('cruiseFlightLevel', fcuAltitude / 100);
          SimVar.SetSimVarValue('L:A32NX_AIRLINER_CRUISE_ALTITUDE', 'number', fcuAltitude);
        }
        this.flightPlanInterface.active.setPerformanceData('preselectedClimbSpeed', null);

        break;
      }

      case FmgcFlightPhase.Cruise: {
        this.destDataCheckedInCruise = false;
        const preselectedCruiseSpeed = this.flightPlanInterface.active.performanceData.preselectedCruiseSpeed.get();

        /** Activate pre selected speed/mach */
        if (prevPhase === FmgcFlightPhase.Climb && preselectedCruiseSpeed !== null) {
          this.acInterface.activatePreSelSpeedMach(preselectedCruiseSpeed);
        }
        this.flightPlanInterface.active.setPerformanceData('preselectedCruiseSpeed', null);
        break;
      }

      case FmgcFlightPhase.Descent: {
        this.removeMessageFromQueue(NXSystemMessages.newCrzAlt.text);
        this.checkDestData();

        this.triggerCheckSpeedModeMessage(null);

        this.deleteWindUplinkOrDraftFromAllPlans();

        /** Clear pre selected speed/mach */
        this.acInterface.updatePreSelSpeedMach(null);
        this.flightPlanInterface.active.setPerformanceData('cruiseFlightLevel', null);

        break;
      }

      case FmgcFlightPhase.Approach: {
        this.removeMessageFromQueue(NXSystemMessages.newCrzAlt.text);
        this.checkDestData();
        this.deleteWindUplinkOrDraftFromAllPlans();

        break;
      }

      case FmgcFlightPhase.GoAround: {
        this.deleteWindUplinkOrDraftFromAllPlans();
        SimVar.SetSimVarValue('L:A32NX_GOAROUND_INIT_SPEED', 'number', Simplane.getIndicatedSpeed());

        this.flightPlanInterface.stringMissedApproach(
          /** @type {FlightPlanLeg} */ (map) => {
            this.addMessageToQueue(NXSystemMessages.cstrDelUpToWpt.getModifiedMessage(map.ident));
          },
        );

        const activePlan = this.flightPlanInterface.active;
        if (!activePlan.performanceData.missedAccelerationAltitude.get()) {
          // it's important to set this immediately as we don't want to immediately sequence to the climb phase
          activePlan.setPerformanceData(
            'pilotMissedAccelerationAltitude',
            SimVar.GetSimVarValue('INDICATED ALTITUDE', 'feet') +
              parseInt(NXDataStore.getLegacy('CONFIG_ENG_OUT_ACCEL_ALT', '1500')),
          );
          this.acInterface.updateThrustReductionAcceleration();
        }
        if (!activePlan.performanceData.missedEngineOutAccelerationAltitude.get()) {
          // it's important to set this immediately as we don't want to immediately sequence to the climb phase
          activePlan.setPerformanceData(
            'pilotMissedEngineOutAccelerationAltitude',
            SimVar.GetSimVarValue('INDICATED ALTITUDE', 'feet') +
              parseInt(NXDataStore.getLegacy('CONFIG_ENG_OUT_ACCEL_ALT', '1500')),
          );
          this.acInterface.updateThrustReductionAcceleration();
        }

        break;
      }

      case FmgcFlightPhase.Done:
        this.flightPlanInterface
          .reset()
          .then(() => {
            this.fmgc.data.reset(true);
            this.initSimVars();
            this.deleteAllStoredWaypoints();
            this.clearLatestFmsErrorMessage();
            this.acInterface.resetDestinationPredictions();
            SimVar.SetSimVarValue('L:A32NX_COLD_AND_DARK_SPAWN', 'Bool', true).then(() => {
              this.mfdReference?.uiService.navigateTo('fms/data/status');
              this.isReset.set(true);
            });
          })
          .catch(console.error);
        break;

      default:
        break;
    }
  }

  triggerCheckSpeedModeMessage(preselectedSpeed: number | null) {
    const isSpeedSelected = this.acInterface.isAirspeedSelected() === true;
    const hasPreselectedSpeed = preselectedSpeed !== null;

    const checkSpeedModeMessageActive =
      this.fmsErrors.getArray().filter((it) => it.message === NXSystemMessages.checkSpeedMode).length > 0;
    if (!checkSpeedModeMessageActive && isSpeedSelected && !hasPreselectedSpeed) {
      this.addMessageToQueue(
        NXSystemMessages.checkSpeedMode,
        () => !checkSpeedModeMessageActive,
        () => {
          SimVar.SetSimVarValue('L:A32NX_PFD_MSG_CHECK_SPEED_MODE', 'bool', false);
        },
      );
      SimVar.SetSimVarValue('L:A32NX_PFD_MSG_CHECK_SPEED_MODE', 'bool', true);
    }
  }

  clearCheckSpeedModeMessage() {
    const checkSpeedModeMessageActive =
      this.fmsErrors.getArray().filter((it) => it.message === NXSystemMessages.checkSpeedMode).length > 0;
    if (checkSpeedModeMessageActive && (this.acInterface.isAirspeedManaged() ?? true)) {
      this.removeMessageFromQueue(NXSystemMessages.checkSpeedMode.text);
      SimVar.SetSimVarValue('L:A32NX_PFD_MSG_CHECK_SPEED_MODE', 'bool', false);
    }
  }

  resetAtisAutoUpdate() {
    this.datalinkBusPublisher.pub('reset_auto_update', null, false, false);
  }

  getWindUplinkAvailableForPlan(flightPlanIndex?: FlightPlanIndex): Subscribable<boolean> {
    if (flightPlanIndex !== undefined) {
      if (flightPlanIndex === FlightPlanIndex.Active) {
        return this.uplinkWaitingInsertionActive;
      } else if (flightPlanIndex >= FlightPlanIndex.FirstSecondary) {
        return this.uplinkWaitingInsertionSec[flightPlanIndex - 3];
      }
    }
    return this.isAnyWindUplinkRecieved;
  }

  getCpnyWindUplinkInProgress(): Subscribable<boolean> {
    return this.cpnyWindUplinkInProgress;
  }

  private checkDestData(): void {
    if (!this.destDataEntered.get()) {
      this.addMessageToQueue(NXSystemMessages.enterDestData);
    }
    const shoudTriggerCheckDestData = this.approachWindDirection.get() !== null && !this.destDataIsPilotEntered.get();
    this.checkDestDataMessage.set(shoudTriggerCheckDestData);
  }

  private zfwInitDisplayed = 0;

  private initMessageSettable = false;

  private checkZfwParams(): void {
    const eng2state = SimVar.GetSimVarValue('L:A32NX_ENGINE_STATE:2', 'Number');
    const eng3state = SimVar.GetSimVarValue('L:A32NX_ENGINE_STATE:3', 'Number');

    if (eng2state === 2 || eng3state === 2) {
      if (this.zfwInitDisplayed < 1 && this.flightPhaseManager.phase < FmgcFlightPhase.Takeoff) {
        this.initMessageSettable = true;
      }
    }
    // INITIALIZE ZFW/ZFW CG
    if (this.fmgc.isAnEngineOn() && this.ZfwOrZfwCgUndefined.get() && this.initMessageSettable) {
      this.addMessageToQueue(NXSystemMessages.initializeZfwOrZfwCg);
      this.zfwInitDisplayed++;
      this.initMessageSettable = false;
    }
  }

  private onUpdate(dt: number) {
    // Stop early, if not FmcA or if all FMCs failed
    const allFmcResetsPulled =
      SimVar.GetSimVarValue('L:A32NX_RESET_PANEL_FMC_A', SimVarValueType.Bool) &&
      SimVar.GetSimVarValue('L:A32NX_RESET_PANEL_FMC_B', SimVarValueType.Bool) &&
      SimVar.GetSimVarValue('L:A32NX_RESET_PANEL_FMC_B', SimVarValueType.Bool);
    const allFmcInop =
      !SimVar.GetSimVarValue('L:A32NX_FMC_A_IS_HEALTHY', SimVarValueType.Bool) &&
      !SimVar.GetSimVarValue('L:A32NX_FMC_B_IS_HEALTHY', SimVarValueType.Bool) &&
      !SimVar.GetSimVarValue('L:A32NX_FMC_C_IS_HEALTHY', SimVarValueType.Bool);

    this.legacyFmsIsHealthy.set(!allFmcInop);
    // FIXME remove this condition if proper FMC sync is implemented. For now, we only reset if all FMCs failed.
    if (allFmcResetsPulled || allFmcInop) {
      if (this.wasReset === false) {
        this.reset();
      }
      return;
    }

    this.wasReset = false;

    this.flightPhaseManager.shouldActivateNextPhase(dt);

    const throttledDt = this.fmsUpdateThrottler.canUpdate(dt);

    if (throttledDt !== -1) {
      this.navigation.update(throttledDt);
      if (this.flightPlanInterface.hasActive) {
        const flightPhase = this.flightPhase.get();
        this.enginesWereStarted.set(
          flightPhase >= FmgcFlightPhase.Takeoff ||
            (flightPhase == FmgcFlightPhase.Preflight &&
              (SimVar.GetSimVarValue('L:A32NX_ENGINE_N2:1', 'number') > 20 ||
                SimVar.GetSimVarValue('L:A32NX_ENGINE_N2:2', 'number') > 20 ||
                SimVar.GetSimVarValue('L:A32NX_ENGINE_N2:3', 'number') > 20 ||
                SimVar.GetSimVarValue('L:A32NX_ENGINE_N2:4', 'number') > 20)),
        );

        this.acInterface.sfccAquisition();
        this.acInterface.updateThrustReductionAcceleration();
        this.acInterface.updateTransitionAltitudeLevel();
        this.acInterface.updatePerformanceData();
        this.acInterface.updatePerfSpeeds();
        this.acInterface.updateWeights();
        this.acInterface.toSpeedsChecks();
        this.acInterface.checkForCruiseStep();
        this.acInterface.checkTooSteepPath();
        this.acInterface.checkDestEfobBelowMin();
        this.acInterface.checkDestEfobBelowMinScratchPadMessage(throttledDt);
        this.acInterface.checkEngineOut();
        this.acInterface.checkLateralDiscontinuityAhead();
        const toFlaps = this.fmgc.getTakeoffFlapsSetting();
        this.acInterface.setTakeoffFlaps(toFlaps ?? null);

        const thsFor = this.flightPlanInterface.active.performanceData.takeoffThsFor.get();
        if (thsFor) {
          this.acInterface.setTakeoffTrim(thsFor);
        }

        const destPred = this.guidanceController.vnavDriver.getDestinationPrediction();
        this.acInterface.updateDestinationPredictions(destPred);
        this.acInterface.updateIlsCourse(this.navigation.getNavaidTuner().getMmrRadioTuningStatus(1));
        this.acInterface.updatePerfSpeeds();
        this.acInterface.checkCruiseLevelChangeDueToFcu(throttledDt);
        this.acInterface.updateManagedSpeed();
        this.acInterface.updateConstraints();
      } else {
        this.acInterface.resetDestinationPredictions();
      }
      this.checkZfwParams();
      this.updateMessageQueue();
      this.updateVerticalPath();

      this.acInterface.checkSpeedLimit();
      this.acInterface.thrustReductionAccelerationChecks();
      if (this.cruiseMessageCheckThrotter.canUpdate(dt) !== -1) {
        if (this.flightPhaseManager.phase === FmgcFlightPhase.Cruise && !this.destDataCheckedInCruise) {
          const destPred = this.guidanceController.vnavDriver.getDestinationPrediction();
          if (destPred && Number.isFinite(destPred.distanceFromAircraft) && destPred.distanceFromAircraft < 180) {
            this.destDataCheckedInCruise = true;
            this.checkDestData();
          }
        }
      }
      this.companyWindUplinkPending.set(
        this.windUplinkPulse.write(this.isAnyWindUplinkRecieved.get()) && this.#flightPlanService.hasTemporary,
      );
      // TODO port over from legacy code
      // this.updatePerfPageAltPredictions();

      const flightPlanChanged = this.flightPlanInterface.activeOrTemporary.version !== this.lastFlightPlanVersion;

      if (flightPlanChanged) {
        this.acInterface.updateManagedProfile();
        this.acInterface.updateDestinationData();
        this.loadActiveFlightPlanFuelAndApproachData();

        // Update ND plan center, but only if not on F-PLN page. There has to be a better solution though.
        if (this.mfdReference?.uiService.activeUri.get().page !== 'f-pln') {
          this.updateEfisPlanCentre(
            this.mfdReference?.uiService.captOrFo === 'FO' ? 'R' : 'L',
            FlightPlanIndex.Active,
            this.#flightPlanService.active.activeLegIndex,
            this.#flightPlanService.active.activeLegIndex >= this.#flightPlanService.active.allLegs.length,
          );
        }

        this.lastFlightPlanVersion = this.flightPlanInterface.activeOrTemporary.version;
      }
      this.guidanceController.update(dt);

      this.efisSymbolsLeft.update();
      this.efisSymbolsRight.update();

      this.acInterface.arincBusOutputs.forEach((word) => word.writeToSimVarIfDirty());
    }
  }

  updateEfisPlanCentre(
    side: EfisSide,
    planDisplayForPlan: number,
    planDisplayLegIndex: number,
    planDisplayInAltn: boolean,
  ) {
    this.efisInterfaces[side].setNumLegsOnFplnPage(this.flightPlanInterface.hasTemporary ? 7 : 8);
    this.efisInterfaces[side].setPlanCentre(planDisplayForPlan, planDisplayLegIndex, planDisplayInAltn);
    this.efisInterfaces[side].setSecRelatedPageOpen(
      planDisplayForPlan >= FlightPlanIndex.FirstSecondary
        ? planDisplayForPlan - FlightPlanIndex.FirstSecondary + 1
        : null,
    );
  }

  handleFcuAltKnobPushPull(): void {
    this.flightPhaseManager.handleFcuAltKnobPushPull(
      this.fmgc.getDistanceToDestination() ?? -1,
      this.guidanceController.hasStepDescent(),
    );
  }

  handleFcuAltKnobTurn(): void {
    this.flightPhaseManager.handleFcuAltKnobTurn(
      this.fmgc.getDistanceToDestination() ?? -1,
      this.guidanceController.hasStepDescent(),
    );
  }

  handleFcuVSKnob(onStepClimbDescent: () => void): void {
    this.flightPhaseManager.handleFcuVSKnob(
      this.fmgc.getDistanceToDestination() ?? -1,
      this.guidanceController.hasStepDescent(),
      onStepClimbDescent,
    );
  }

  handleNewCruiseAltitudeEntered(newCruiseFlightLevel: number): void {
    this.flightPhaseManager.handleNewCruiseAltitudeEntered(newCruiseFlightLevel);
  }

  tryGoInApproachPhase(): void {
    const appr = this.flightPhaseManager.tryGoInApproachPhase();
    if (appr && this.#flightPlanService.hasActive) {
      this.#flightPlanService.active.setPerformanceData('cruiseFlightLevel', null);
    }
  }

  private updateVerticalPath() {
    // Transmit active vertical geometry
    const predictions = this.guidanceController.vnavDriver.mcduProfile?.waypointPredictions;
    const plan: ReadonlyFlightPlan<A380FlightPlanPerformanceData> = this.flightPlanInterface.active;

    if (!predictions || !this.flightPlanInterface.hasActive) {
      this.acInterface.transmitVerticalPath([], [], [], [], null);
      return;
    }

    const targetProfile = this.guidanceController.vnavDriver.mcduProfile;
    const descentProfile = this.guidanceController.vnavDriver.descentProfile;
    const actualProfile = this.guidanceController.vnavDriver.ndProfile;

    const targetProfileVd: VerticalPathCheckpoint[] = [];
    const showFromLegIndex = Math.max(0, plan.activeLegIndex - 1);

    if (targetProfile) {
      targetProfile.checkpoints.forEach((c) => {
        const currentDistance = targetProfile.distanceToPresentPosition;

        targetProfileVd.push({
          distanceFromAircraft: c.distanceFromStart - currentDistance,
          altitude: c.altitude,
        });
      });
    }

    // Separately extract all altitude constraints
    const vdAltitudeConstraints: VdAltitudeConstraint[] = plan.allLegs
      .slice(showFromLegIndex)
      .filter((leg, legIndex) => leg.isDiscontinuity === false && predictions.get(legIndex + showFromLegIndex))
      .map((_, legIndex) => {
        const legPrediction = predictions.get(legIndex + showFromLegIndex);

        return {
          altitudeConstraint: legPrediction?.altitudeConstraint,
          isAltitudeConstraintMet: legPrediction?.isAltitudeConstraintMet,
        };
      });

    const descentProfileVd: VerticalPathCheckpoint[] = descentProfile
      ? descentProfile.checkpoints.map((c) => {
          return {
            distanceFromAircraft:
              c.distanceFromStart +
              this.guidanceController.vnavDriver.computeTacticalToGuidanceProfileOffset() -
              descentProfile.distanceToPresentPosition,
            altitude: c.altitude,
            altitudeConstraint: undefined,
            isAltitudeConstraintMet: undefined,
          };
        })
      : [];

    const actualProfileVd: VerticalPathCheckpoint[] = actualProfile
      ? actualProfile.checkpoints.map((c) => {
          return {
            distanceFromAircraft: c.distanceFromStart - actualProfile.distanceToPresentPosition,
            altitude: c.altitude,
            altitudeConstraint: undefined,
            isAltitudeConstraintMet: undefined,
          };
        })
      : [];

    // Start of grey area
    // FIXME improve, currently only works on a per-leg-basis
    let lastBearing: number | null = null;
    let trackChangesSignificantlyAtDistance: number | null = null;
    const previousLeg = plan.allLegs[showFromLegIndex - 1];
    let lastLegLatLong: Coordinates =
      showFromLegIndex > 0 && previousLeg.isDiscontinuity === false && previousLeg.definition.waypoint
        ? previousLeg.definition.waypoint.location
        : this.guidanceController.lnavDriver.ppos;

    plan.allLegs.slice(showFromLegIndex).forEach((leg, legIndex) => {
      const legPrediction = predictions.get(legIndex + showFromLegIndex);
      if (leg.isDiscontinuity === false && legPrediction) {
        if (leg.definition.waypoint && trackChangesSignificantlyAtDistance === null) {
          const bearing = bearingTo(lastLegLatLong, leg.definition.waypoint.location);
          if (lastBearing !== null && Math.abs(lastBearing - bearing) > 3) {
            trackChangesSignificantlyAtDistance = legPrediction.distanceFromAircraft;
          }
          lastBearing = bearing;
        }

        lastLegLatLong = leg.definition.waypoint?.location ?? lastLegLatLong;
      }
    });

    this.acInterface.transmitVerticalPath(
      targetProfileVd,
      vdAltitudeConstraints,
      actualProfileVd,
      descentProfileVd,
      trackChangesSignificantlyAtDistance,
    );
  }

  public enterEngineOut() {
    // Managed speed targets are handled in FmcAircraftInterface.updateManagedSpeed()

    // Update drift-down altitude if in CRZ phase
    // FIXME need to add drift-down PWP to fmsv2

    // Delete pre-selected speeds
    const activePlan = this.flightPlanInterface.active;
    activePlan.setPerformanceData('preselectedClimbSpeed', null);
    activePlan.setPerformanceData('preselectedCruiseSpeed', null);
    let stepDeleted = false;

    // Delete planned/future altitude steps
    this.flightPlanInterface.active.allLegs
      .filter(
        (l, index) =>
          l.isDiscontinuity === false && index >= this.flightPlanInterface.active.activeLegIndex && l.cruiseStep,
      )
      .forEach((l) => {
        if (l.isDiscontinuity === false) {
          l.cruiseStep = undefined;
          stepDeleted = true;
        }
      });

    if (stepDeleted) {
      this.addMessageToQueue(NXSystemMessages.stepDeleted);
    }

    // Delete time constraints
    // no-op

    // Display PERF page
    this.mfdReference?.uiService.navigateTo('fms/active/perf');
  }

  public exitEngineOut() {
    // Restore long-term guidance targets
  }

  public engineOutActive(): boolean {
    return this.fmgc.data.engineOut.get();
  }

  async swapNavDatabase(): Promise<void> {
    await this.reset();
  }

  async reset(): Promise<void> {
    this.wasReset = true;
    await this.flightPlanInterface.reset();
    this.fmgc.data.reset();
    this.acInterface.invalidateManagedSpeed();
    this.initSimVars();
    this.deleteAllStoredWaypoints();
    this.clearLatestFmsErrorMessage();
    this.mfdReference?.uiService.navigateTo('fms/data/status');
    this.navigation.resetState();
    this.acInterface.resetDestinationPredictions();
    this.resetAtisAutoUpdate();
  }

  public logTroubleshootingError(msg: any) {
    logTroubleshootingError(this.bus, msg);
  }

  // TODO refactor in order to transmit message text to the ND. E.g. LEG/AREA/MAN RNP XXX.X
  public sendNdFmMessage(message: FMMessage, side: EfisSide) {
    if (!message.ndFlag) {
      console.warn('FMMessage has no ND flag set, cannot send message', message);
      return;
    }
    const old = this.ndMessageFlags[side];
    this.ndMessageFlags[side] |= message.ndFlag;
    if (this.ndMessageFlags[side] !== old) {
      SimVar.SetSimVarValue(`L:A32NX_EFIS_${side}_ND_FM_MESSAGE_FLAGS`, 'number', this.ndMessageFlags[side]);
    }
  }

  public removeNdFmMessage(message: FMMessage, side: EfisSide) {
    if (!message.ndFlag) {
      console.warn('FMMessage has no ND flag set, cannot recall message', message);
      return;
    }
    const old = this.ndMessageFlags[side];
    this.ndMessageFlags[side] &= ~message.ndFlag;
    if (this.ndMessageFlags[side] !== old) {
      SimVar.SetSimVarValue(`L:A32NX_EFIS_${side}_ND_FM_MESSAGE_FLAGS`, 'number', this.ndMessageFlags[side]);
    }
  }

  setApproachWindDirection(value: number | null, forPlan: number): void {
    if (value === null) {
      this.#flightPlanService.deleteApproachWind(forPlan);
    } else {
      this.#flightPlanService.setApproachWind(value, null, forPlan);
    }
  }
  setApproachWindSpeed(value: number | null, forPlan: number): void {
    if (value === null) {
      this.#flightPlanService.deleteApproachWind(forPlan);
    } else {
      this.#flightPlanService.setApproachWind(null, value, forPlan);
    }
  }

  private setCi0AndLrcIfActiveFlightplanHasNoCi(): void {
    if (this.flightPlanInterface.hasActive && this.flightPlanInterface.active.destinationAirport !== undefined) {
      const pd = this.flightPlanInterface.active.performanceData;
      if (pd.costIndex.get() === null) {
        pd.costIndex.set(0);
        pd.costIndexMode.set(CostIndexMode.LRC);
        this.addMessageToQueue(NXSystemMessages.lrcInUse);
      }
    }
  }

  private loadActiveFlightPlanFuelAndApproachData(): void {
    const flightplan = this.flightPlanInterface.hasActive ? this.flightPlanInterface.active : null;
    const pd = flightplan?.performanceData;
    this.approachFlapsThreeSelected.set(pd?.approachFlapsThreeSelected.get() ?? false);
    this.zeroFuelWeight.set(pd?.zeroFuelWeight.get() ?? null);
    this.zeroFuelWeightCenterOfGravity.set(pd?.zeroFuelWeightCenterOfGravity.get() ?? null);
    this.approachQnh.set(pd?.approachQnh.get() ?? null);
    this.approachTemperature.set(pd?.approachTemperature.get() ?? null);
    this.approachWindDirection.set(pd?.approachWindDirection.get() ?? null);
    this.approachWindMagnitude.set(pd?.approachWindMagnitude.get() ?? null);
    this.destDataIsPilotEntered.set(pd?.isApproachWindPilotEntered.get() ?? false);
    this.minimumDestinationFuel.set(pd?.minimumDestinationFuelOnBoard.get() ?? null);
    this.alternateFuel.set(pd?.alternateFuel.get() ?? null);
    this.finalFuelWeight.set(pd?.finalHoldingFuel.get() ?? null);
    this.destinationRunwayBearing.set(flightplan?.destinationRunway?.magneticBearing ?? null);
    this.preselectedClimbSpeed.set(pd?.preselectedClimbSpeed.get() ?? null);
    this.preselectedCruiseSpeed.set(pd?.preselectedCruiseSpeed.get() ?? null);
  }

  public trySetCruiseFl(fl: number, intoPlan: FlightPlanIndex = FlightPlanIndex.Active): boolean {
    if (!this.flightPlanInterface.has(intoPlan)) {
      return false;
    }
    const plan = this.#flightPlanService.get(intoPlan);
    if (!Number.isFinite(fl)) {
      this.addMessageToQueue(NXSystemMessages.formatError, undefined, undefined);
      return false;
    }
    const flBelowMinOrMax = fl <= 0 || fl > maxCertifiedAlt / 100;
    if (flBelowMinOrMax) {
      this.addMessageToQueue(NXSystemMessages.entryOutOfRange, undefined, undefined);
      return false;
    }
    let flightLevelToInsert = fl;
    let newCrzAltMessage = false;
    const isActive = intoPlan === FlightPlanIndex.Active;
    if (isActive) {
      const phase = this.flightPhase.get();
      if (phase >= FmgcFlightPhase.Climb && phase < FmgcFlightPhase.Done) {
        const fcuFl = Math.floor(Math.max(0, this.acInterface.getFcuSelectedAltitude() ?? 0) / 100);
        if (fl < fcuFl) {
          flightLevelToInsert = fcuFl;
          newCrzAltMessage =
            phase === FmgcFlightPhase.Cruise || phase === FmgcFlightPhase.Descent || phase === FmgcFlightPhase.Approach;
        } else {
          flightLevelToInsert = fl;
        }
      }
    }
    plan.setPerformanceData('cruiseFlightLevel', flightLevelToInsert);
    if (flightLevelToInsert > (this.getRecMaxFlightLevel(intoPlan) ?? Infinity)) {
      this.addMessageToQueue(NXSystemMessages.crzFlAboveMaxFL, undefined, undefined);
    }
    if (isActive) {
      this.acInterface.onUpdateCruiseLevel(flightLevelToInsert);
      if (newCrzAltMessage) {
        this.addMessageToQueue(
          NXSystemMessages.newCrzAlt.getModifiedMessage((flightLevelToInsert * 100).toFixed(0)),
          undefined,
          undefined,
        );
      }
    }
    return true;
  }
  /**
   * Loads company wind uplink response into the flight plan associated with the uplink.
   * @param response the company wind uplink response
   */
  private onCompanyWindUplinkResponseReceived(response: WindUplinkResponse) {
    const planIndex = response.flightPlan;
    const hasPln = this.flightPlanInterface.has(planIndex);

    if (!hasPln) {
      console.warn('Received company wind uplink for plan index ' + planIndex + ', but no such plan exists');
      this.logTroubleshootingError(
        'Received company wind uplink for plan index ' + planIndex + ', but no such plan exists',
      );
      this.addMessageToQueue(NXSystemMessages.receivedCpnyWindNotValid);
    } else {
      const status = response.status;
      const plan = this.flightPlanInterface.get(planIndex);
      // If we have initiated a request before cruise phase and we entered another phase while it was still pending, delete it.
      if (plan.isActiveOrCopiedFromActive() && this.flightPhase.get() > FmgcFlightPhase.Cruise) {
        plan.pendingWindUplink.onUplinkAborted();
      } else {
        let deletePendingUplink = true;
        if (status === AtsuStatusCodes.Ok) {
          const message = response.message;
          if (message === null) {
            console.warn('Received OK status for company wind uplink, but message was null');
            this.logTroubleshootingError(
              'Received OK status for company wind uplink, but message was null for plan ' + planIndex,
            );
            this.addMessageToQueue(NXSystemMessages.receivedCpnyWindNotValid);
          } else {
            try {
              PendingWindUplinkParser.setFromUplink(
                message,
                plan,
                this.flightPhaseManager.phase,
                FpmConfigs.A380,
                maxCertifiedFlightLevel,
                false,
              );
              // Remove messages related to failed wind uplink.
              this.removeMessageFromQueue(NXSystemMessages.receivedCpnyWindNotValid.text);
              this.removeMessageFromQueue(NXSystemMessages.noCompanyReply.text);
              this.removeMessageFromQueue(NXSystemMessages.notTransmittedToAcr.text);
              if (planIndex === FlightPlanIndex.Active) {
                this.windUplinkRecievedActive.set(true);
              } else if (planIndex >= FlightPlanIndex.FirstSecondary) {
                this.windUplinkRecievedSec[planIndex - FlightPlanIndex.FirstSecondary].set(true);
              }
              deletePendingUplink = false;
            } catch (e) {
              console.warn('Error processing company wind uplink for plan ' + planIndex, e);
              this.logTroubleshootingError(e);
              this.addMessageToQueue(NXSystemMessages.receivedCpnyWindNotValid);
            }
          }
        } else if (status === AtsuStatusCodes.RequestTimeout) {
          this.addMessageToQueue(NXSystemMessages.noCompanyReply);
        } else if (status === AtsuStatusCodes.ComFailed) {
          this.addMessageToQueue(NXSystemMessages.notTransmittedToAcr); // TODO this should probably be sent immedieatly on uplink attempt instead of waiting for a response
        } else {
          this.addMessageToQueue(NXSystemMessages.receivedCpnyWindNotValid);
        }
        if (deletePendingUplink) {
          plan.pendingWindUplink.onUplinkAborted();
        }
      }
    }
    this.cpnyWindUplinkInProgress.set(false);
  }

  // Deletes all the company wind uplinks or draft winds from flightplans which wind modification is disabled starting in descent phase (active & secs copy of active)
  private deleteWindUplinkOrDraftFromAllPlans(): void {
    for (let i = 0; i < FpmConfigs.A380.NUM_SECONDARY_FLIGHT_PLANS; i++) {
      const planIndex = i + FlightPlanIndex.FirstSecondary;
      if (this.flightPlanInterface.has(planIndex)) {
        const plan = this.flightPlanInterface.get(planIndex);
        if (plan.isActiveOrCopiedFromActive()) {
          plan.deleteDraftWindEntries();
          plan.pendingWindUplink.onUplinkAborted();
          this.windUplinkRecievedSec[i].set(false);
        }
      }
    }
    const active = this.flightPlanInterface.hasActive ? this.flightPlanInterface.active : null;
    if (active) {
      active.deleteDraftWindEntries();
      active.pendingWindUplink.onUplinkAborted();
      this.windUplinkRecievedActive.set(false);
    }
  }

  formatEta(secondsFromPresent: number | null, forPlan = FlightPlanIndex.Active): string {
    if (secondsFromPresent === null) {
      return '--:--';
    }
    const phase = this.flightPhase.get();
    const plan = this.flightPlanInterface.has(forPlan) ? this.flightPlanInterface.get(forPlan) : null;
    let time: number | null = null;
    if (plan?.isActiveOrCopiedFromActive() && phase > FmgcFlightPhase.Preflight && phase < FmgcFlightPhase.Done) {
      time = this.acInterface.getTime();
    } else {
      const ett = plan ? plan.performanceData.estimatedTakeoffTime.get() : null;
      if (ett !== null) {
        time = plan?.performanceData.estimatedTakeoffTimeExpired.get() ? this.acInterface.getTime() : ett;
      }
    }
    if (time !== null) {
      return TimeFormatters.milisecondsTohhmm(time + secondsFromPresent * 1000, true);
    } else {
      return TimeFormatters.secondsTohhmm(secondsFromPresent, true);
    }
  }

  getTimePredictionHeader(forPlan = FlightPlanIndex.Active): 'UTC' | 'TIME' {
    const phase = this.flightPhase.get();
    const plan = this.flightPlanInterface.has(forPlan) ? this.flightPlanInterface.get(forPlan) : null;
    const ett = plan?.performanceData.estimatedTakeoffTime.get() ?? null;
    if (
      (plan?.isActiveOrCopiedFromActive() && phase > FmgcFlightPhase.Preflight && phase < FmgcFlightPhase.Done) ||
      ett !== null
    ) {
      //TODO check for valid clock signal
      return 'UTC';
    } else {
      return 'TIME';
    }
  }

  public getEquitimePoint(): EquitimePoint {
    return this.guidanceController.equitimePoint;
  }
}
