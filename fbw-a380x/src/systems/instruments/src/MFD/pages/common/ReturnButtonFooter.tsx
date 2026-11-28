//  Copyright (c) 2026 FlyByWire Simulations
//  SPDX-License-Identifier: GPL-3.0
import { LifecycleComponent, Subscribable, VNode, FSComponent, SubscribableUtils } from '@microsoft/msfs-sdk';
import { Button } from '../../../MsfsAvionicsCommon/UiWidgets/Button';

export interface FlightPlanFooterProps {
  visible: Subscribable<boolean> | boolean;
  onReturnClicked: () => void;
}

export class ReturnButtonFooter extends LifecycleComponent<FlightPlanFooterProps> {
  public render(): VNode | null {
    return (
      <div
        style={{
          visibility: SubscribableUtils.toSubscribable(this.props.visible, false)
            .map((v) => (v ? 'visible' : 'hidden'))
            .withLifecycle(this.defaultLifecycle),
        }}
      >
        <Button
          buttonStyle={'position: absolute; top:772px; left: 3.5px; height: 45px; width: 132px'}
          label="RETURN"
          onClick={() => {
            this.props.onReturnClicked();
          }}
        />
      </div>
    );
  }
}
