//  Copyright (c) 2025-2026 FlyByWire Simulations
//  SPDX-License-Identifier: GPL-3.0

import {
  ConsumerSubject,
  DisplayComponent,
  EventBus,
  FSComponent,
  MappedSubject,
  MappedSubscribable,
  NodeReference,
  SimVarValueType,
  Subscribable,
  Subscription,
  VNode,
} from '@microsoft/msfs-sdk';
import { EfisSide } from '@flybywiresim/fbw-sdk';
import { destroyTree } from '@flybywiresim/msfs-avionics-common';
import { OisDomain } from './OIT';
import { OitUiService, OitUriInformation } from './OitUiService';
import { getDisplayIndex, OitDisplayUnit } from './OitDisplayUnit';
import { fltOpsPageForUrl } from './OitPageDirectory';
import { OitFltOpsHeader } from './Pages/FltOps/OitFltOpsHeader';
import { OitNotFound } from './Pages/OitNotFound';
import { OitFltOpsFooter } from './Pages/FltOps/OitFltOpsFooter';
import { OisLaptop } from './OisLaptop';
import { OitSimvars } from './OitSimvarPublisher';
import { keyEvents } from '../MsfsAvionicsCommon/KeyEvents';
import { InteractionMode, discardWithin } from '../MsfsAvionicsCommon/DisplayFocus';
import { OitFltOpsLoadingScreen } from './Pages/FltOps/OitFltOpsLoadingScreen';
import { OitFltOpsLogin } from './Pages/FltOps/OitFltOpsLogin';

interface OitFltOpsContainerProps {
  readonly bus: EventBus;
  readonly laptop: OisLaptop;
  readonly displayUnitRef: NodeReference<OitDisplayUnit>;
  readonly captOrFo: 'CAPT' | 'FO';
  readonly side: EfisSide;
  readonly avncsOrFltOps: Subscribable<OisDomain>;
}

export abstract class OitFltOpsContainer extends DisplayComponent<OitFltOpsContainerProps> {
  // Make sure to collect all subscriptions here, otherwise page navigation doesn't work.
  protected readonly subscriptions = [] as Subscription[];

  private readonly sub = this.props.bus.getSubscriber<OitSimvars>();

  #uiService = new OitUiService(this.props.captOrFo);

  get uiService() {
    return this.#uiService;
  }

  get laptop() {
    return this.props.laptop;
  }

  get laptopData() {
    return this.props.laptop.data;
  }

  public readonly hEventConsumer = keyEvents(this.props.bus, this.props.side);

  public get interactionMode(): Subscribable<InteractionMode> {
    return this.props.displayUnitRef.instance.interactionMode;
  }

  private readonly topRef = FSComponent.createRef<HTMLDivElement>();

  private readonly laptopHealthy = ConsumerSubject.create(
    this.sub.on(this.props.captOrFo === 'CAPT' ? 'laptopCaptHealthy' : 'laptopFoHealthy'),
    false,
  );

  private readonly hideContent = MappedSubject.create(
    ([mode, healthy]) => mode === 'nss-avncs' || !healthy,
    this.props.avncsOrFltOps,
    this.laptopHealthy,
  );

  private readonly hideContainer = this.props.avncsOrFltOps.map((mode) => mode === 'nss-avncs');

  private readonly activePageRef = FSComponent.createRef<HTMLDivElement>();

  private activePage: VNode = (<OitNotFound uiService={this.uiService} />);

  private readonly showChartsSimvar = `L:A32NX_OIS_${getDisplayIndex()}_SHOW_CHARTS`;
  private readonly showOfpSimvar = `L:A32NX_OIS_${getDisplayIndex()}_SHOW_OFP`;

  private overlaySub: MappedSubscribable<void> | undefined;

  public onAfterRender(node: VNode): void {
    super.onAfterRender(node);

    this.overlaySub = MappedSubject.create(
      ([uri, displayFailed, displayPowered, laptopHealthy, operationMode]) => {
        // Activate EFB overlay if on charts or flt-folder page
        SimVar.SetSimVarValue(
          this.showChartsSimvar,
          SimVarValueType.Bool,
          uri.uri === 'flt-ops/charts' &&
            operationMode === 'flt-ops' &&
            !displayFailed &&
            displayPowered &&
            laptopHealthy,
        );
        SimVar.SetSimVarValue(
          this.showOfpSimvar,
          SimVarValueType.Bool,
          uri.uri === 'flt-ops/flt-folder' &&
            operationMode === 'flt-ops' &&
            !displayFailed &&
            displayPowered &&
            laptopHealthy,
        );
      },
      this.uiService.activeUri,
      this.props.displayUnitRef.instance.failed,
      this.props.displayUnitRef.instance.powered,
      this.laptopHealthy,
      this.props.avncsOrFltOps,
    );

    this.subscriptions.push(
      this.uiService.activeUri.sub((uri) => {
        this.activeUriChanged(uri);
      }),
      this.laptopHealthy.sub((healthy) => {
        if (!healthy) {
          this.uiService.resetFltOpsSession();
        }
      }, true),
      this.overlaySub,
      this.laptopHealthy,
      this.hideContent,
      this.hideContainer,
    );

    this.uiService.navigateTo('flt-ops');
  }

  private activeUriChanged(uri: OitUriInformation) {
    discardWithin(this.props.bus, this.props.side, this.topRef.instance);

    // Remove and destroy old OIT page
    if (this.activePageRef.getOrDefault()) {
      while (this.activePageRef.instance.firstChild) {
        this.activePageRef.instance.removeChild(this.activePageRef.instance.firstChild);
      }
    }
    destroyTree(this.activePage);

    // Mapping from URL to page component
    if (uri.page) {
      this.activePage = fltOpsPageForUrl(`${uri.sys}/${uri.page}`, this.props.bus, this.uiService, this);
    } else {
      this.activePage = fltOpsPageForUrl(`${uri.sys}`, this.props.bus, this.uiService, this);
    }

    FSComponent.render(this.activePage, this.activePageRef?.getOrDefault());
  }

  public destroy(): void {
    // Destroy all subscriptions to remove all references to this instance.
    for (const s of this.subscriptions) {
      s.destroy();
    }

    super.destroy();
  }

  render(): VNode {
    return (
      <>
        <div ref={this.topRef} class={{ 'oit-main': true, hidden: this.hideContainer }}>
          <div class={{ 'oit-page-container': true, hidden: this.hideContent }}>
            <OitFltOpsHeader uiService={this.uiService} avncsOrFltOps={this.props.avncsOrFltOps} />
            <div ref={this.activePageRef} class="mfd-navigator-container" />
            <OitFltOpsFooter uiService={this.uiService} avncsOrFltOps={this.props.avncsOrFltOps} />
          </div>
          <OitFltOpsLogin bus={this.props.bus} uiService={this.uiService} captOrFo={this.props.captOrFo} />
          <OitFltOpsLoadingScreen bus={this.props.bus} captOrFo={this.props.captOrFo} />
        </div>
      </>
    );
  }
}
