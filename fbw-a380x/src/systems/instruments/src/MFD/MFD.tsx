//  Copyright (c) 2024-2026 FlyByWire Simulations
//  SPDX-License-Identifier: GPL-3.0

import './pages/common/style.scss';

import {
  ClockEvents,
  ComponentProps,
  Consumer,
  ConsumerSubject,
  DisplayComponent,
  EventBus,
  FSComponent,
  MappedSubject,
  Subject,
  Subscribable,
  Subscription,
  VNode,
} from '@microsoft/msfs-sdk';
import { DatabaseItem, EfisSide, logTroubleshootingError, Waypoint } from '@flybywiresim/fbw-sdk';

import { CcdOffOverlay, MouseCursor } from '../MsfsAvionicsCommon/UiWidgets/MouseCursor';
import { Key, keyEvents } from '../MsfsAvionicsCommon/providers/KeyBus';
import { InteractionMode, releaseWithin } from '../MsfsAvionicsCommon/providers/DisplayFocus';
import { Kccu } from '../MsfsAvionicsCommon/providers/Kccu';

import { MfdMsgList } from './pages/FMS/MfdMsgList';
import { ActiveUriInformation, MfdSystem, MfdUiService } from './pages/common/MfdUiService';
import { MfdFmsFplnDuplicateNames } from './pages/FMS/F-PLN/MfdFmsFplnDuplicateNames';
import { headerForSystem, pageForUrl } from './MfdPageDirectory';
import { FmsDisplayInterface } from '@fmgc/flightplanning/interface/FmsDisplayInterface';
import { FmsErrorType } from '@fmgc/FmsError';
import { FmcServiceInterface } from './FMC/FmcServiceInterface';
import { CdsDisplayUnit, DisplayUnitID } from '../MsfsAvionicsCommon/CdsDisplayUnit';
import { MfdSimvars } from './shared/MFDSimvarPublisher';
import { MfdFmsPageNotAvail } from './pages/FMS/MfdFmsPageNotAvail';

import { AtcDatalinkSystem } from './ATCCOM/AtcDatalinkSystem';
import { FlightPlanInterface } from '@fmgc/flightplanning/FlightPlanInterface';
import {
  activeFlightPlanPageUri,
  dirToUri,
  fmsActivePagePrefix,
  initPage,
  performancePage,
  secIndexPageUri,
} from './shared/utils';

// The MAILBOX and ND keys move the KCCU cursor to another display and do not show a page
const PAGE_KEYS: Partial<Record<string, string>> = {
  [Key.DIR]: dirToUri,
  [Key.PERF]: fmsActivePagePrefix + performancePage,
  [Key.INIT]: fmsActivePagePrefix + initPage,
  [Key.NAVAID]: 'fms/position/navaids',
  [Key.FPLN]: `${activeFlightPlanPageUri}/top`,
  [Key.DEST]: `${activeFlightPlanPageUri}/dest`,
  [Key.SECINDEX]: secIndexPageUri,
  [Key.SURV]: 'surv/controls',
  [Key.ATCCOM]: 'atccom/connect',
};

export const getDisplayIndex = () => {
  const url = document.getElementsByTagName('a380x-mfd')[0].getAttribute('url');
  return url ? parseInt(url.substring(url.length - 1), 10) : 0;
};

export interface AbstractMfdPageProps extends ComponentProps {
  pageTitle?: string;
  bus: EventBus;
  mfd: FmsDisplayInterface & MfdDisplayInterface;
  fmcService: FmcServiceInterface;
  flightPlanInterface: FlightPlanInterface;
}

export interface AtccomMfdPageProps extends ComponentProps {
  pageTitle?: string;
  bus: EventBus;
  mfd: MfdDisplayInterface;
  atcService: AtcDatalinkSystem;
}

interface MfdComponentProps extends ComponentProps {
  bus: EventBus;
  fmcService: FmcServiceInterface;
  atcService: AtcDatalinkSystem;
  captOrFo: 'CAPT' | 'FO';
}

// TODO integrate in fmgc's DisplayInterface
export interface MfdDisplayInterface {
  side: EfisSide;

  get uiService(): MfdUiService;

  hEventConsumer: Consumer<string>;

  interactionMode: Subscribable<InteractionMode>;

  openMessageList(): void;

  /** The displayed page receives the arrow and wheel keys first, and returns true if it used the key */
  kccuNavigationHandler: ((key: string) => boolean) | null;
}

export class MfdComponent
  extends DisplayComponent<MfdComponentProps>
  implements FmsDisplayInterface, MfdDisplayInterface
{
  private readonly subs: Subscription[] = [];

  private readonly sub = this.props.bus.getSubscriber<ClockEvents & MfdSimvars>();

  side: EfisSide = this.props.captOrFo === 'CAPT' ? 'L' : 'R';

  #uiService = new MfdUiService(this.props.captOrFo, this.props.bus);

  get uiService() {
    return this.#uiService;
  }

  public readonly hEventConsumer = keyEvents(this.props.bus, this.side);

  private readonly fmsDataKnob = ConsumerSubject.create(this.sub.on('fmsDataKnob').whenChanged(), 0);

  private readonly fmcAIsHealthy = ConsumerSubject.create(this.sub.on('fmcAIsHealthy').whenChanged(), true);

  private readonly fmcBIsHealthy = ConsumerSubject.create(this.sub.on('fmcBIsHealthy').whenChanged(), true);

  private readonly activeFmsSource = MappedSubject.create(
    ([knob, a, b]) => {
      const capt = a ? 'FMS 1' : 'FMS 1-C';
      const fo = b ? 'FMS 2' : 'FMS 2-C';

      switch (knob) {
        case 0:
          return fo;
        case 1:
          return this.props.captOrFo === 'CAPT' ? capt : fo;
        case 2:
          return capt;
        default:
          return 'FMS 1';
      }
    },
    this.fmsDataKnob,
    this.fmcAIsHealthy,
    this.fmcBIsHealthy,
  );

  private readonly mouseCursorRef = FSComponent.createRef<MouseCursor>();

  private readonly topRef = FSComponent.createRef<HTMLDivElement>();

  private readonly displayUnitOn = Subject.create(false);

  public kccuNavigationHandler: ((key: string) => boolean) | null = null;

  private readonly kccu = new Kccu(this.props.bus, this.side, 'MFD', this.topRef, this.mouseCursorRef, {
    displayUnitOn: this.displayUnitOn,
    shortcutKeys: new Set([...Object.keys(PAGE_KEYS), Key.CLRINFO]),
    kccuNavigationHandler: (key) => this.kccuNavigationHandler?.(key) ?? false,
  });

  public readonly interactionMode = this.kccu.interactionMode;

  private readonly activePageRef = FSComponent.createRef<HTMLDivElement>();

  private activePage: VNode | null = null;

  private readonly activeHeaderRef = FSComponent.createRef<HTMLDivElement>();

  private activeHeader: VNode | null = null;

  private readonly messageListOpened = Subject.create<boolean>(false);

  private readonly duplicateNamesOpened = Subject.create<boolean>(false);

  private readonly duplicateNamesRef = FSComponent.createRef<MfdFmsFplnDuplicateNames>();

  // Necessary to enable mouse interaction
  get isInteractive(): boolean {
    return true;
  }

  public openMessageList() {
    this.messageListOpened.set(true);
  }

  /**
   * Called when a flight plan uplink is in progress
   */
  onUplinkInProgress() {
    this.props.fmcService.master.onUplinkInProgress();
  }

  /**
   * Called when a flight plan uplink is done
   */
  onUplinkDone(fltPlnReceived: boolean) {
    this.props.fmcService.master.onUplinkDone(fltPlnReceived);
  }

  /**
   * Calling this function with a message should display the message in the FMS' message area,
   * such as the scratchpad or a dedicated error line. The FMS error type given should be translated
   * into the appropriate message for the UI
   *
   * @param errorType the message to show
   */
  showFmsErrorMessage(errorType: FmsErrorType) {
    this.props.fmcService.master.showFmsErrorMessage(errorType);
  }

  /**
   * Calling this function with an array of items should display a UI allowing the user to
   * select the right item from a list of duplicates, and return the one chosen by the user or
   * `undefined` if the operation is cancelled.
   *
   * @param items the items to de-duplicate
   *
   * @returns the chosen item
   * @throws If another request came in over top of this one.
   */
  async deduplicateFacilities<T extends DatabaseItem<any>>(items: T[]): Promise<T | undefined> {
    if (items.length > 1) {
      return this.duplicateNamesRef.instance.deduplicateFacilities(items);
    }
    return items[0];
  }

  /**
   * Calling this function should show a UI allowing the pilot to create a new waypoint with the ident
   * provided
   *
   * @param ident the identifier the waypoint should have
   *
   * @returns the created waypoint, or `undefined` if the operation is cancelled
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async createNewWaypoint(ident: string): Promise<Waypoint | undefined> {
    // TODO navigate to DATA/NAVAID --> PILOT STORED NAVAIDS --> NEW NAVAID
    return undefined;
  }

  /**
   * Checks whether a waypoint is currently in use
   * @param waypoint the waypoint to look for
   */
  async isWaypointInUse(waypoint: Waypoint): Promise<boolean> {
    return this.props.fmcService.master.isWaypointInUse(waypoint) ?? false;
  }

  public async onAfterRender(node: VNode): Promise<void> {
    super.onAfterRender(node);

    this.kccu.init();

    this.subs.push(
      this.hEventConsumer.handle((key) => {
        const page = PAGE_KEYS[key];
        if (page !== undefined) {
          // The page keys move the KCCU cursor to the MFD first, so that the new page can place it
          this.kccu.takeCursor();
          this.uiService.navigateTo(page);
        } else if (key === Key.CLRINFO) {
          if (this.uiService.activeUri.get().sys === MfdSystem.Atccom) {
            this.props.atcService.clearLatestAtcErrorMessage();
          } else {
            this.props.fmcService.master.clearLatestFmsErrorMessage();
          }
        }
      }),
    );

    this.subs.push(
      this.uiService.activeUri.sub((uri) => {
        this.activeUriChanged(uri);
      }),
    );

    this.subs.push(this.fmsDataKnob, this.fmcAIsHealthy, this.fmcBIsHealthy, this.activeFmsSource);
  }

  private activeUriChanged(uri: ActiveUriInformation) {
    if (!this.props.fmcService.master) {
      return;
    }

    releaseWithin(this.props.bus, this.side, this.topRef.instance);

    // Remove and destroy old header
    if (this.activeHeaderRef.getOrDefault()) {
      while (this.activeHeaderRef.instance.firstChild) {
        this.activeHeaderRef.instance.removeChild(this.activeHeaderRef.instance.firstChild);
      }
    }
    MfdComponent.destroyTree(this.activeHeader);

    // Remove and destroy old MFD page
    if (this.activePageRef.getOrDefault()) {
      while (this.activePageRef.instance.firstChild) {
        this.activePageRef.instance.removeChild(this.activePageRef.instance.firstChild);
      }
    }
    MfdComponent.destroyTree(this.activePage);

    // Different systems use different navigation bars
    this.activeHeader = headerForSystem(
      uri.sys,
      this,
      this.props.fmcService.master.fmgc.data.atcCallsign,
      this.activeFmsSource,
      this.uiService,
    );

    // Mapping from URL to page component
    if (uri.page) {
      this.activePage = pageForUrl(
        `${uri.sys}/${uri.category}/${uri.page}`,
        this.props.bus,
        this,
        this.props.fmcService,
        this.props.atcService,
      );
    } else {
      this.activePage = pageForUrl(
        `${uri.sys}/${uri.category}`,
        this.props.bus,
        this,
        this.props.fmcService,
        this.props.atcService,
      );
    }

    FSComponent.render(this.activeHeader, this.activeHeaderRef.getOrDefault());
    FSComponent.render(this.activePage, this.activePageRef?.getOrDefault());
    this.kccu.onPageShown();

    SimVar.SetSimVarValue(`L:A380X_MFD_${this.props.captOrFo === 'CAPT' ? 'L' : 'R'}_ACTIVE_PAGE`, 'string', uri.uri);
  }

  fmcChanged() {
    // Will be called if the FMC providing all the data has changed.
  }

  public logTroubleshootingError(msg: any) {
    logTroubleshootingError(this.props.bus, msg);
  }

  destroy(): void {
    this.kccu.destroy();
    this.mouseCursorRef.getOrDefault()?.destroy();
    this.duplicateNamesRef.getOrDefault()?.destroy();

    for (const s of this.subs) {
      s.destroy();
    }

    this.mouseCursorRef.instance.destroy();
    this.duplicateNamesRef.instance.destroy();

    MfdComponent.destroyTree(this.activeHeader);
    MfdComponent.destroyTree(this.activePage);

    super.destroy();
  }

  // Pages and headers do not destroy their own widgets, so every component within them is destroyed
  private static destroyTree(root: VNode | null): void {
    if (root) {
      FSComponent.visitNodes(root, (node) => {
        if (node.instance instanceof DisplayComponent) {
          node.instance.destroy();
        }
        return false;
      });
    }
  }

  render(): VNode {
    return (
      <CdsDisplayUnit
        bus={this.props.bus}
        displayUnitId={this.props.captOrFo === 'CAPT' ? DisplayUnitID.CaptMfd : DisplayUnitID.FoMfd}
        isOn={this.displayUnitOn}
      >
        <div class="mfd-main" ref={this.topRef}>
          <div ref={this.activeHeaderRef} />
          <MfdFmsPageNotAvail
            bus={this.props.bus}
            fmcService={this.props.fmcService}
            captOrFo={this.props.captOrFo}
            requestedSystem={this.uiService.activeUri.map((uri) => uri.sys)}
          />
          <MfdMsgList visible={this.messageListOpened} bus={this.props.bus} fmcService={this.props.fmcService} />
          <MfdFmsFplnDuplicateNames
            ref={this.duplicateNamesRef}
            visible={this.duplicateNamesOpened}
            fmcService={this.props.fmcService}
          />
          <div ref={this.activePageRef} class="mfd-navigator-container" />
          <CcdOffOverlay ccdOn={this.kccu.ccdOn} />
          <MouseCursor isDoubleScreenMfd side={Subject.create(this.props.captOrFo)} ref={this.mouseCursorRef} />
        </div>
      </CdsDisplayUnit>
    );
  }
}
