//  Copyright (c) 2026-2027 FlyByWire Simulations
//  SPDX-License-Identifier: GPL-3.0
import {
  FSComponent,
  LifecycleComponent,
  MappedSubject,
  SimVarValueType,
  Subject,
  SubscribableMapFunctions,
  Subscription,
  VNode,
} from '@microsoft/msfs-sdk';
import { AbstractMfdPageProps } from '../../MFD';
import { dataStatusUri, flightPlanUriPage, fuelAndLoadPage, lateralRevisionHoldPage } from '../../shared/utils';
import { ActivePageTitleBar } from './ActivePageTitleBar';
import { Key } from '../../../MsfsAvionicsCommon/KeyEvents';

export abstract class FmsPage<T extends AbstractMfdPageProps = AbstractMfdPageProps> extends LifecycleComponent<T> {
  // Make sure to collect all subscriptions here, otherwise page navigation doesn't work.
  protected readonly subs = [] as Subscription[];

  protected readonly activePageTitle = Subject.create<string>('');

  protected readonly eoActive = Subject.create<boolean>(false);

  private readonly penaltyActive = Subject.create<boolean>(false);

  /** Penalty is only displayed in DATA STATUS, FUEL & LOAD, F-PLN, HOLD, ALTERNATE & WHAT IF Pages */
  private readonly penaltyUri = this.props.mfd.uiService.activeUri.map(
    (uri) =>
      uri.uri.startsWith(dataStatusUri) ||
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
        // Whilst the FMS is failed, FMS PAGE NOT AVAIL hides the page.
        if (!SimVar.GetSimVarValue(`L:A32NX_FMS_${this.props.mfd.side}_FAILED`, SimVarValueType.Bool)) {
          this.props.fmcService.master.fmgc.data.openedPageUris.add(`${val.sys}/${val.category}/${val.page}`);
        }
      }, true),
      this.props.fmcService.masterFmcChanged.sub(() => {
        // Check if master FMC exists, re-route subjects
        this.register(this.props.fmcService.master.fmgc.data.engineOut.pipe(this.eoActive));
        this.register(this.props.fmcService.master.fmgc.data.fuelPenaltyActive.pipe(this.penaltyActive));
      }, true),
    );
  }

  public destroy(): void {
    // Destroy all subscriptions to remove all references to this instance.
    for (const s of this.subs) {
      s.destroy();
    }

    super.destroy();
  }

  /** Lets a page (e.g. F-PLN) claim the KCCU arrow keys and wheel; true prevents the KCCU's own move or scroll. */
  public onKccuNavigation(_key: Key): boolean {
    return false;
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
