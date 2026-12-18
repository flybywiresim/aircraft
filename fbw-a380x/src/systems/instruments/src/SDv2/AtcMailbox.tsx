//  Copyright (c) 2024-2026 FlyByWire Simulations
//  SPDX-License-Identifier: GPL-3.0

import {
  DisplayComponent,
  EventBus,
  FSComponent,
  NodeReference,
  Subject,
  Subscribable,
  VNode,
} from '@microsoft/msfs-sdk';
import { EfisSide } from '@flybywiresim/fbw-sdk';
import { Button } from '../MsfsAvionicsCommon/UiWidgets/Button';
import { CcdOffOverlay, MouseCursor } from '../MsfsAvionicsCommon/UiWidgets/MouseCursor';
import { MailboxKccus } from '../MsfsAvionicsCommon/KccuCursor';

import './style.scss';

export interface AtcMailboxProps {
  readonly bus: EventBus;
  readonly displayUnitOn: Subscribable<boolean>;
}

export class AtcMailbox extends DisplayComponent<AtcMailboxProps> {
  private readonly topRef = FSComponent.createRef<HTMLDivElement>();

  private readonly cursorRefs: Record<EfisSide, NodeReference<MouseCursor>> = {
    L: FSComponent.createRef<MouseCursor>(),
    R: FSComponent.createRef<MouseCursor>(),
  };

  private readonly dual = new MailboxKccus(this.props.bus, this.topRef, this.cursorRefs, this.props.displayUnitOn);

  private readonly mouseUsable = this.dual.mouseKccu.map((kccu) => kccu !== null);

  public onAfterRender(node: VNode): void {
    super.onAfterRender(node);

    this.dual.init();
  }

  destroy(): void {
    this.mouseUsable.destroy();
    this.dual.destroy();
    this.cursorRefs.L.getOrDefault()?.destroy();
    this.cursorRefs.R.getOrDefault()?.destroy();

    super.destroy();
  }

  render(): VNode | null {
    return (
      <>
        <div ref={this.topRef} class="atc-mailbox-top-layout">
          <div class="atc-mailbox-left-layout">
            <Button label="RECALL" onClick={() => {}} buttonStyle="height: 50px;"></Button>
          </div>
          <div class="atc-mailbox-center-layout">
            <div class="atc-mailbox-center-top"></div>
            <div class="atc-mailbox-center-bottom">
              <div class="atc-mailbox-cb-1" />
              <div class="atc-mailbox-cb-2" />
            </div>
          </div>
          <div class="atc-mailbox-right-layout">
            <Button label="CLOSE" onClick={() => {}} buttonStyle="height: 50px; justify-content: flex-end;"></Button>
            <Button label="PRINT" onClick={() => {}} buttonStyle="height: 50px; justify-content: flex-end;"></Button>
          </div>
          <CcdOffOverlay mouseUsable={this.mouseUsable} />
        </div>
        <MouseCursor side={Subject.create('CAPT')} ref={this.cursorRefs.L} active={this.dual.cursorActive.L} />
        <MouseCursor side={Subject.create('FO')} ref={this.cursorRefs.R} active={this.dual.cursorActive.R} />
      </>
    );
  }
}
