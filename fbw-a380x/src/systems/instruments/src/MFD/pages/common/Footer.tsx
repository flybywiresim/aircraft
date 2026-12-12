// Copyright (c) 2024-2026 FlyByWire Simulations
//
// SPDX-License-Identifier: GPL-3.0
import { FSComponent, Subscription, Subject, VNode, LifecycleComponent, Value } from '@microsoft/msfs-sdk';
import { AbstractMfdPageProps } from '../../MFD';
import { Button } from '../../../MsfsAvionicsCommon/UiWidgets/Button';

export interface FooterProps extends AbstractMfdPageProps {
  /** Whether to enforce a fixed position on the MFD, default false.
   * Kept for legacy pages compability, all new pages should enforce it true. */
  positionFixed?: boolean;
}

export class Footer extends LifecycleComponent<FooterProps> {
  // Make sure to collect all subscriptions here, otherwise page navigation doesn't work.
  protected readonly subs = [] as Subscription[];

  private readonly buttonText = Subject.create('MSG\nLIST');

  private readonly messageText = Subject.create<string | null>(null);

  private readonly messageToBeCleared = Value.create(false);

  private readonly messageWhite = Subject.create(false);

  private readonly messageAmber = Subject.create(false);

  public onAfterRender(node: VNode): void {
    super.onAfterRender(node);

    if (this.props.fmcService.master) {
      this.subs.push(
        this.props.fmcService.master.fmsErrors.sub((_, __, ___, arr) => {
          const msg = arr.find((el) => !el.cleared);
          this.messageToBeCleared.set(true);
          this.messageText.set(msg?.messageText ?? null);
          this.messageWhite.set(!msg?.backgroundAmber);
          this.messageAmber.set(msg?.backgroundAmber ?? false);
          this.buttonText.set(msg ? 'CLEAR\nINFO' : 'MSG\nLIST');
          this.messageToBeCleared.set(msg !== undefined);
        }, true),
      );
    }
  }

  public destroy(): void {
    // Destroy all subscriptions to remove all references to this instance.
    this.subs.forEach((x) => x.destroy());

    super.destroy();
  }

  render(): VNode {
    return (
      <div class={{ 'mfd-footer': true, fixed: this.props.positionFixed ?? false, legacy: !this.props.positionFixed }}>
        <Button
          buttonStyle={`width: 100px; ${
            this.props.positionFixed ? 'height= 60px; position:absolute; left: 4.5px; top: 1px;' : ''
          }`}
          label={<span style="white-space: pre">{this.buttonText}</span>}
          onClick={() => {
            if (this.messageToBeCleared.get()) {
              this.props.fmcService.master.clearLatestFmsErrorMessage();
            } else {
              this.props.mfd.openMessageList();
            }
          }}
        />
        <div
          class={{
            'mfd-footer-message-area': true,
            white: this.messageWhite,
            amber: this.messageAmber,
            legacy: !this.props.positionFixed,
            fixed: this.props.positionFixed ?? false,
          }}
          style={{
            visibility: this.messageText
              .map((v) => (v !== null ? 'inherit' : 'hidden'))
              .withLifecycle(this.defaultLifecycle),
          }}
        >
          <span>{this.messageText}</span>
        </div>
      </div>
    );
  }
}
