//  Copyright (c) 2025-2026 FlyByWire Simulations
//  SPDX-License-Identifier: GPL-3.0

import {
  ComponentProps,
  ConsumerSubject,
  DisplayComponent,
  EventBus,
  FSComponent,
  MappedSubscribable,
  Subscription,
  VNode,
} from '@microsoft/msfs-sdk';

import './style.scss';
import { OitDisplayUnit, OitDisplayUnitID } from './OitDisplayUnit';
import { FailuresConsumer } from '@flybywiresim/fbw-sdk';
import { OisLaptop } from './OisLaptop';
import { OitFltOpsContainer } from './OitFltOpsContainer';
import { OitUiService } from './OitUiService';
import { OitAvncsContainer } from './OitAvncsContainer';
import { OitSimvars } from './OitSimvarPublisher';
import { AnsuOps } from './System/AnsuOps';
import { focusNextField } from '../MsfsAvionicsCommon/UiWidgets/CursorNavigation';
import { DropdownListNavigation } from '../MsfsAvionicsCommon/UiWidgets/DropdownListNavigation';
import { HEventKeyPublisher, Key, keyEvents, PcKeyboardPublisher } from '../MsfsAvionicsCommon/providers/KeyBus';
import { DisplayFocus, InteractionMode, releaseWithin } from '../MsfsAvionicsCommon/providers/DisplayFocus';

export interface AbstractOitFltOpsPageProps extends ComponentProps {
  bus: EventBus;
  uiService: OitUiService;
  container: OitFltOpsContainer;
}

export interface AbstractOitAvncsPageProps extends ComponentProps {
  bus: EventBus;
  uiService: OitUiService;
  container: OitAvncsContainer;
}

export type OisDomain = 'nss-avncs' | 'flt-ops';

export interface OitProps extends ComponentProps {
  readonly bus: EventBus;
  readonly instrument: BaseInstrument;
  readonly captOrFo: 'CAPT' | 'FO';
  readonly failuresConsumer: FailuresConsumer;
  readonly laptop: OisLaptop;
  readonly avncsAnsu: AnsuOps;
}

export class OIT extends DisplayComponent<OitProps> {
  private readonly subscriptions: Subscription[] = [];

  private readonly sub = this.props.bus.getSubscriber<OitSimvars>();

  private readonly side = this.props.captOrFo === 'CAPT' ? 'L' : 'R';

  /** True: NSS AVNCS, False: FLT OPS */
  private readonly oisDomainSwitch = ConsumerSubject.create(
    this.sub.on(this.props.captOrFo === 'CAPT' ? 'oisDomainSwitchCapt' : 'oisDomainSwitchFo'),
    false,
  );

  public readonly avncsOrFltOps: MappedSubscribable<OisDomain> = this.oisDomainSwitch.map((domainSwitch) =>
    domainSwitch ? 'nss-avncs' : 'flt-ops',
  );

  public readonly displayUnitRef = FSComponent.createRef<OitDisplayUnit>();

  private laptopKeys?: HEventKeyPublisher;

  private pcKeys?: PcKeyboardPublisher;

  private displayFocus?: DisplayFocus;

  public onAfterRender(node: VNode): void {
    super.onAfterRender(node);

    const unit = this.displayUnitRef.instance;
    const root = unit.oitRef.instance;
    // The OIS keyboard and the PC keyboard reach the OIT only whilst it is on, as the OIT switches its keyboard off
    const accepts = () => unit.interactionMode.get() === InteractionMode.KeyboardOn;
    this.laptopKeys = new HEventKeyPublisher(this.props.bus, 'A380X_LAPTOP_KEYBOARD', this.side, accepts);
    this.pcKeys = new PcKeyboardPublisher(root, this.props.bus, this.side, accepts);
    this.displayFocus = new DisplayFocus(this.props.bus, 'OIT', this.side, root, unit.interactionMode);

    this.subscriptions.push(
      this.oisDomainSwitch,
      this.avncsOrFltOps,
      keyEvents(this.props.bus, this.side).handle((key) => {
        if (!DropdownListNavigation.handleFocusedKey(root, key) && key === Key.TAB) {
          focusNextField(root);
        }
      }),
      // A domain change cancels any edit or open list in the old domain, as on the ND when OANS hides
      this.avncsOrFltOps.sub(() => releaseWithin(this.props.bus, this.side, root)),
    );
  }

  destroy(): void {
    for (const s of this.subscriptions) {
      s.destroy();
    }
    this.laptopKeys?.destroy();
    this.pcKeys?.destroy();
    this.displayFocus?.destroy();

    super.destroy();
  }

  render(): VNode | null {
    return (
      <OitDisplayUnit
        ref={this.displayUnitRef}
        bus={this.props.bus}
        displayUnitId={this.props.captOrFo === 'CAPT' ? OitDisplayUnitID.CaptOit : OitDisplayUnitID.FoOit}
        failuresConsumer={this.props.failuresConsumer}
        avncsOrFltOps={this.avncsOrFltOps}
      >
        <OitFltOpsContainer
          bus={this.props.bus}
          laptop={this.props.laptop}
          displayUnitRef={this.displayUnitRef}
          captOrFo={this.props.captOrFo}
          avncsOrFltOps={this.avncsOrFltOps}
        />
        <OitAvncsContainer
          bus={this.props.bus}
          ansu={this.props.avncsAnsu}
          displayUnitRef={this.displayUnitRef}
          captOrFo={this.props.captOrFo}
          avncsOrFltOps={this.avncsOrFltOps}
        />
      </OitDisplayUnit>
    );
  }
}
