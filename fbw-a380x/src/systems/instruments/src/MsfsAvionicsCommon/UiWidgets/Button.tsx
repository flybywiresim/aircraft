//  Copyright (c) 2024-2026 FlyByWire Simulations
//  SPDX-License-Identifier: GPL-3.0

import {
  ComponentProps,
  DisplayComponent,
  FSComponent,
  MappedSubject,
  MappedSubscribable,
  Subject,
  Subscribable,
  SubscribableMapFunctions,
  SubscribableUtils,
  Subscription,
  VNode,
} from '@microsoft/msfs-sdk';
import { DropdownListNavigation } from './DropdownListNavigation';
import { TriangleDown, TriangleUp } from './shapes';

export type ButtonMenuItem = {
  label: string | Subscribable<string>;
  disabled?: boolean | Subscribable<boolean>;
  action(): void;
};

// FIXME these should all be immutable
export interface ButtonProps extends ComponentProps {
  readonly label: string | VNode | Subscribable<string>;
  // FIXME should be SubscribableArray<ButtonMenuItem>... ButtonMenu should really be a separate component...
  readonly menuItems?: Subscribable<ButtonMenuItem[]>;
  /** Whether to show an arrow after the label for buttons with menu items. Defaults to true. */
  readonly showArrow?: boolean;
  idPrefix?: string;
  disabled?: boolean | Subscribable<boolean>;
  visible?: boolean | Subscribable<boolean>;
  selected?: Subscribable<boolean>; // Renders with lighter grey if selected (e.g. for segmented controls)
  highlighted?: Subscribable<boolean>;
  buttonStyle?: string | Subscribable<string>;
  containerStyle?: string;
  onClick: () => void;
  scrollToMenuItem?: Subscribable<number>;
  dropdownMenuRightAligned?: boolean;
}

/*
 * Button for MFD pages. If menuItems is set, a dropdown menu will be displayed when button is clicked
 */
export class Button extends DisplayComponent<ButtonProps> {
  // Make sure to collect all subscriptions here, otherwise page navigation doesn't work.
  private readonly subs = [] as Subscription[];

  private readonly topRef = FSComponent.createRef<HTMLDivElement>();

  private readonly buttonRef = FSComponent.createRef<HTMLSpanElement>();

  private readonly dropdownMenuRef = FSComponent.createRef<HTMLDivElement>();

  private readonly dropdownIsOpened = Subject.create(false);

  private readonly menuOpensUpwards = Subject.create(false);

  private listNavigation?: DropdownListNavigation;

  private readonly disabled: Subscribable<boolean> = SubscribableUtils.toSubscribable(
    this.props.disabled ?? false,
    true,
  );

  private readonly arrowColour = this.disabled.map((v) => (v ? 'grey' : 'white'));

  private readonly visible = SubscribableUtils.toSubscribable(this.props.visible ?? Subject.create(true), true);

  private menuAvailable?: MappedSubscribable<boolean>;

  private onClick() {
    if (!this.disabled.get()) {
      const menuItems = this.props.menuItems?.get();
      if (menuItems === undefined || menuItems.length === 0) {
        this.props.onClick();
      }
    }
  }

  private onClickHandler = this.onClick.bind(this);

  private scrollMenuTo(elementIndex: number) {
    // Assume 36px height for each menu item div
    this.dropdownMenuRef.instance.scrollTo({ behavior: 'instant', left: 0, top: elementIndex * 36 });
  }

  private showMenu(show: boolean) {
    this.dropdownMenuRef.instance.style.display = show ? 'block' : 'none';
    this.buttonRef.instance.classList.toggle('opened', show);
  }

  public onAfterRender(node: VNode): void {
    super.onAfterRender(node);

    if (this.props.disabled === undefined) {
      this.props.disabled = Subject.create(false);
    }
    if (this.props.selected === undefined) {
      this.props.selected = Subject.create(false);
    }
    if (this.props.highlighted === undefined) {
      this.props.highlighted = Subject.create(false);
    }
    if (this.props.idPrefix === undefined) {
      this.props.idPrefix = '';
    }
    this.buttonRef.instance.addEventListener('click', this.onClickHandler);

    this.subs.push(
      this.disabled.sub((val) => {
        this.buttonRef.getOrDefault()?.classList.toggle('disabled', val);
      }, true),
    );

    this.subs.push(
      this.visible.sub((val) => {
        this.topRef.instance.style.visibility = val ? 'inherit' : 'hidden';
      }, true),
    );

    this.subs.push(
      this.props.selected.sub((val) => {
        this.buttonRef.getOrDefault()?.classList.toggle('selected', val);
      }, true),
    );

    this.subs.push(
      this.props.highlighted.sub((val) => {
        this.buttonRef.getOrDefault()?.classList.toggle('highlighted', val);
      }, true),
    );

    // This subscription comes first, so that the list shows and scrolls before a key highlights its first option
    this.subs.push(
      this.dropdownIsOpened.sub((val) => {
        this.showMenu(val);

        if (this.props.scrollToMenuItem !== undefined) {
          this.scrollMenuTo(this.props.scrollToMenuItem.get());
        }

        if (this.props.dropdownMenuRightAligned) this.dropdownMenuRef.instance.style.right = '0px';
      }),
    );

    // Menu handling
    if (this.props.menuItems !== undefined) {
      const menuItems = this.props.menuItems;

      this.menuAvailable = MappedSubject.create(
        ([items, disabled, visible]) => items.length > 0 && !disabled && visible,
        menuItems,
        this.disabled,
        this.visible,
      );
      this.subs.push(
        this.menuAvailable,
        this.menuAvailable.sub((available) => {
          if (!available) {
            this.dropdownIsOpened.set(false);
          }
        }),
      );

      this.subs.push(
        menuItems.sub((items) => {
          // Delete dropdownMenuRef's children
          while (this.dropdownMenuRef.instance.firstChild) {
            this.dropdownMenuRef.instance.removeChild(this.dropdownMenuRef.instance.firstChild);
          }

          // Render dropdownMenuRef's children
          const itemNodes: VNode = (
            <div>
              {items?.map<VNode>(
                (el, idx) => (
                  <span
                    id={`${this.props.idPrefix}_${idx}`}
                    class={{
                      'mfd-dropdown-menu-element': true,
                      disabled: el.disabled ?? false,
                    }}
                  >
                    {el.label}
                  </span>
                ),
                this,
              )}
            </div>
          );
          FSComponent.render(itemNodes, this.dropdownMenuRef.instance);

          // Check if menu would overflow vertically (i.e. leave screen at the bottom). If so, open menu upwards
          // Open menu for a split second to measure size
          this.showMenu(true);

          // Check if menu leaves screen at the bottom, reposition if needed
          const boundingRect = this.dropdownMenuRef.instance.getBoundingClientRect();
          const overflowsVertically = boundingRect.top + boundingRect.height > 1024;
          this.menuOpensUpwards.set(overflowsVertically);

          if (overflowsVertically) {
            this.dropdownMenuRef.instance.style.top = `${Math.round(-boundingRect.height)}px`;
          }

          // The items can change whilst the menu is open, so the menu returns to its previous state
          this.showMenu(this.dropdownIsOpened.get());
        }, true),
      );

      this.listNavigation = new DropdownListNavigation(
        this.dropdownIsOpened,
        this.topRef.instance,
        this.dropdownMenuRef.instance,
        (index) => menuItems.get()[index].action(),
        { takesFocus: true },
      );
    }

    this.buttonRef.instance.addEventListener('click', this.onButtonClickHandler);

    if (this.props.scrollToMenuItem !== undefined) {
      this.subs.push(
        this.props.scrollToMenuItem.sub((val) => {
          if (this.dropdownIsOpened.get()) {
            this.scrollMenuTo(val);
          }
        }),
      );
    }
  }

  private onButtonClick() {
    if (this.menuAvailable?.get()) {
      this.dropdownIsOpened.set(!this.dropdownIsOpened.get());
    }
  }

  private onButtonClickHandler = this.onButtonClick.bind(this);

  public destroy(): void {
    // Destroy all subscriptions to remove all references to this instance.
    this.subs.forEach((x) => x.destroy());
    this.listNavigation?.destroy();

    this.buttonRef.instance.removeEventListener('click', this.onClickHandler);
    this.buttonRef.instance.removeEventListener('click', this.onButtonClickHandler);

    super.destroy();
  }

  public render(): VNode {
    return (
      <div
        class="mfd-dropdown-container"
        ref={this.topRef}
        style={this.props.containerStyle ? this.props.containerStyle : ''}
      >
        <span
          ref={this.buttonRef}
          class="mfd-button kccu-target kccu-button"
          style={`${this.props.buttonStyle} ${this.props.menuItems && this.props.menuItems.get().length > 0 ? 'padding-right: 5px;' : ''}`}
        >
          {this.props.menuItems !== undefined && this.props.showArrow !== false ? (
            <div class="mfd-fms-fpln-button-dropdown">
              <span class="mfd-fms-fpln-button-dropdown-label">{this.props.label}</span>
              <span class="mfd-fms-fpln-button-dropdown-arrow">
                <TriangleUp
                  class={{ hidden: this.menuOpensUpwards.map(SubscribableMapFunctions.not()) }}
                  color={this.arrowColour}
                />
                <TriangleDown class={{ hidden: this.menuOpensUpwards }} color={this.arrowColour} />
              </span>
            </div>
          ) : (
            <span>{this.props.label}</span>
          )}
        </span>
        <div
          ref={this.dropdownMenuRef}
          class="mfd-dropdown-menu"
          style={`display: ${this.dropdownIsOpened.get() ? 'block' : 'none'}`}
        />
      </div>
    );
  }
}
