//  Copyright (c) 2024-2026 FlyByWire Simulations
//  SPDX-License-Identifier: GPL-3.0

import {
  ComponentProps,
  DisplayComponent,
  FSComponent,
  Subject,
  Subscribable,
  Subscription,
  VNode,
} from '@microsoft/msfs-sdk';
import { DropdownListNavigation } from '../DropdownListNavigation';

export interface ContextMenuElement {
  name: string;
  disabled: boolean | Subscribable<boolean>;
  onPressed: () => void;
}

interface ContextMenuProps extends ComponentProps {
  values: Subscribable<ContextMenuElement[]>;
  idPrefix: string;
  opened: Subject<boolean>;
}

/*
 * Context menu, which can be opened e.g. by clicking on F-PLN waypoints
 */
export class ContextMenu extends DisplayComponent<ContextMenuProps> {
  // Make sure to collect all subscriptions here, otherwise page navigation doesn't work.
  private readonly subs = [] as Subscription[];

  private readonly contextMenuRef = FSComponent.createRef<HTMLDivElement>();

  private listNavigation?: DropdownListNavigation;

  public display(x: number, y: number) {
    this.contextMenuRef.instance.style.left = `${x}px`;
    this.contextMenuRef.instance.style.top = `${y}px`;
    this.props.opened.set(true);
  }

  public hideMenu() {
    this.props.opened.set(false);
  }

  onAfterRender(node: VNode): void {
    super.onAfterRender(node);

    if (!this.props.idPrefix) {
      console.error('ContextMenu: No idPrefix set.');
    }

    // Subscribed before DropdownListNavigation, which needs the menu to be visible.
    this.subs.push(
      this.props.opened.sub((opened) => {
        this.contextMenuRef.instance.style.display = opened ? 'block' : 'none';
      }, true),
    );

    this.subs.push(
      this.props.values.sub((items) => {
        // Delete contextMenuRef's children
        while (this.contextMenuRef.instance.firstChild) {
          this.contextMenuRef.instance.removeChild(this.contextMenuRef.instance.firstChild);
        }

        // Render contextMenuRef's children
        const itemNodes: VNode = (
          <div>
            {items?.map<VNode>(
              (el, idx) => (
                <span
                  class={`mfd-context-menu-element${el.disabled === true ? ' disabled' : ''}`}
                  id={`${this.props.idPrefix}_${idx}`}
                >
                  {el.name}
                </span>
              ),
              this,
            )}
          </div>
        );
        FSComponent.render(itemNodes, this.contextMenuRef.instance);
      }, true),
    );

    this.listNavigation = new DropdownListNavigation(
      this.props.opened,
      this.contextMenuRef.instance,
      this.contextMenuRef.instance,
      (index) => this.props.values.get()[index].onPressed(),
      { takesFocus: true, optionClass: 'mfd-context-menu-element' },
    );
  }

  render(): VNode {
    return <div ref={this.contextMenuRef} class="mfd-context-menu" />;
  }

  destroy(): void {
    for (const s of this.subs) {
      s.destroy();
    }
    this.listNavigation?.destroy();

    super.destroy();
  }
}
