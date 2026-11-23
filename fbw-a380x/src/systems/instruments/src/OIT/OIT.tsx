//  Copyright (c) 2025-2026 FlyByWire Simulations
//  SPDX-License-Identifier: GPL-3.0

import {
  ComponentProps,
  ConsumerSubject,
  DisplayComponent,
  EventBus,
  FSComponent,
  MappedSubject,
  MappedSubscribable,
  Subject,
  Subscription,
  VNode,
} from '@microsoft/msfs-sdk';

import './style.scss';
import { OitDisplayUnit, OitDisplayUnitID } from './OitDisplayUnit';
import { FailuresConsumer, NXDataStore } from '@flybywiresim/fbw-sdk';
import { OnScreenKeyboard, OSK_OIT_LAYOUT } from '@flybywiresim/msfs-avionics-common';
import { OisLaptop } from './OisLaptop';
import { OitFltOpsContainer } from './OitFltOpsContainer';
import { OitUiService } from './OitUiService';
import { OitAvncsContainer } from './OitAvncsContainer';
import { OitSimvars } from './OitSimvarPublisher';
import { AnsuOps } from './System/AnsuOps';
import { focusedField, focusNextField } from '../MsfsAvionicsCommon/UiWidgets/FieldNavigation';
import { DropdownListNavigation } from '../MsfsAvionicsCommon/UiWidgets/DropdownListNavigation';
import { keyEvents, publishKey } from '../MsfsAvionicsCommon/providers/KeyBus';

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

  private readonly contentRef = FSComponent.createRef<HTMLDivElement>();

  private readonly oskRef = FSComponent.createRef<OnScreenKeyboard>();

  private readonly editedField = Subject.create<HTMLElement | null>(null);

  private readonly autoOsk = Subject.create(false);

  private readonly displayFailed = Subject.create(false);

  private readonly oskField = MappedSubject.create(
    ([field, autoOsk, failed]) => (autoOsk && !failed ? field : null),
    this.editedField,
    this.autoOsk,
    this.displayFailed,
  );

  private readonly oskVisible = this.oskField.map((field) => field !== null);

  private readonly contentTransform = Subject.create('');

  private cancelAutoOskSub: (() => void) | undefined;

  private readonly onFocusIn = () => this.editedField.set(focusedField(this.contentRef.instance));

  private readonly onFocusOut = () => this.editedField.set(null);

  public onAfterRender(node: VNode): void {
    super.onAfterRender(node);

    this.contentRef.instance.addEventListener('focusin', this.onFocusIn);
    this.contentRef.instance.addEventListener('focusout', this.onFocusOut);

    this.subscriptions.push(
      this.oisDomainSwitch,
      this.avncsOrFltOps,
      this.oskField,
      this.oskVisible,
      this.displayUnitRef.instance.failed.pipe(this.displayFailed),
      // Switching domain hides the page being edited, so ESC cancels the edit
      this.avncsOrFltOps.sub(() => publishKey(this.props.bus, this.side, 'ESC')),
      this.oskField.sub((field) => {
        // Measured unshifted, as moving between fields with the keyboard up would otherwise include the old shift
        this.contentTransform.set('');
        // The text is centred within the field's box, so the whole box is kept clear of the keyboard
        const box = field?.closest('.mfd-input-field-container') ?? field;
        const offset = box ? this.oskRef.instance.coveredHeight(box) : 0;
        this.contentTransform.set(offset > 0 ? `translateY(-${offset}px)` : '');
      }),
      keyEvents(this.props.bus, this.side).handle((key) => {
        if (!DropdownListNavigation.handleFocusedKey(document, key) && key === 'TAB') {
          focusNextField(document);
        }
      }),
    );

    this.cancelAutoOskSub = NXDataStore.getAndSubscribeLegacy(
      'EFB_AUTO_OSK',
      (_, value) => this.autoOsk.set(value === '1'),
      '0',
    );
  }

  // Treat dismiss as Enter so the typed value is kept (ESC would discard)
  private readonly onOskKey = (key: string, text: string) =>
    publishKey(this.props.bus, this.side, key === 'DISMISS' ? 'ENT' : text);

  destroy(): void {
    this.contentRef.getOrDefault()?.removeEventListener('focusin', this.onFocusIn);
    this.contentRef.getOrDefault()?.removeEventListener('focusout', this.onFocusOut);

    for (const s of this.subscriptions) {
      s.destroy();
    }
    this.cancelAutoOskSub?.();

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
        <div ref={this.contentRef} style={{ transform: this.contentTransform }}>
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
        </div>
        <OnScreenKeyboard ref={this.oskRef} layout={OSK_OIT_LAYOUT} visible={this.oskVisible} onKey={this.onOskKey} />
      </OitDisplayUnit>
    );
  }
}
