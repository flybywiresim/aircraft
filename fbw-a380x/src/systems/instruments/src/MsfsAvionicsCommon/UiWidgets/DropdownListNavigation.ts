//  Copyright (c) 2026 FlyByWire Simulations
//  SPDX-License-Identifier: GPL-3.0

import { MutableSubscribable, Subscription } from '@microsoft/msfs-sdk';
import { Key } from '../providers/KeyBus';
import { DisplayFocus } from '../providers/DisplayFocus';

/** A list sends this event when a key moves its highlight or the list closes, so that the KCCU cursor can follow */
export const HIGHLIGHT_MOVED = 'highlightmoved';

export class DropdownListNavigation {
  private static readonly openLists = new Set<DropdownListNavigation>();

  private static openingByKey: Element | null = null;

  /** Makes the list that `item` opens next start on its first option in view */
  public static startOnFirstOption(item: Element): void {
    DropdownListNavigation.openingByKey = item;
  }

  public static isOpenWithin(root: Node): boolean {
    return DropdownListNavigation.openWithin(root) !== undefined;
  }

  public static highlightedWithin(root: Node): HTMLElement | null {
    return DropdownListNavigation.openWithin(root)?.highlightedElements.item(0) ?? null;
  }

  private static openWithin(root: Node): DropdownListNavigation | undefined {
    for (const list of DropdownListNavigation.openLists) {
      if (root.contains(list.container)) {
        return list;
      }
    }
    return undefined;
  }

  /** Returns true if an open list within `root` holds the focus and used the key */
  public static handleFocusedKey(root: Node, key: string): boolean {
    const list = DropdownListNavigation.openWithin(root);
    return list !== undefined && list.container === document.activeElement && list.handleKey(key);
  }

  private readonly openSub: Subscription;

  private readonly optionElements: HTMLCollectionOf<HTMLElement>;

  private readonly highlightedElements: HTMLCollectionOf<HTMLElement>;

  constructor(
    private readonly isOpen: MutableSubscribable<boolean>,
    private readonly container: HTMLElement,
    private readonly list: HTMLElement,
    private readonly select: (index: number) => void,
    private readonly config: {
      /** The open list holds the focus and receives keys from its display. If false, its owner calls handleKey. */
      takesFocus?: boolean;
      /** Closes the list and retains any typed text, which ESC discards */
      close?: () => void;
      /** The index of the rendered option to highlight when the list opens, or -1 for none */
      highlightOnOpen?: () => number;
      /** Whether the list can open, so that one press on a widget that opens on focus does not open and close it */
      canOpen?: () => boolean;
    } = {},
  ) {
    this.optionElements = list.getElementsByClassName('mfd-dropdown-menu-element') as HTMLCollectionOf<HTMLElement>;
    this.highlightedElements = list.getElementsByClassName('highlighted') as HTMLCollectionOf<HTMLElement>;
    container.addEventListener('mousedown', this.onContainerMouseDown);
    this.openSub = isOpen.sub((open) => (open ? this.onOpened() : this.onClosed()));
  }

  public handleKey(key: string): boolean {
    if (!this.isOpen.get()) {
      return false;
    }

    // A page can remove a list but not destroy it, so the list closes and receives no more keys
    if (!document.body.contains(this.container)) {
      this.isOpen.set(false);
      return false;
    }

    switch (key) {
      case Key.UP:
      case Key.WHEEL_UP:
        this.move(-1);
        return true;
      case Key.DOWN:
      case Key.WHEEL_DOWN:
        this.move(1);
        return true;
      case Key.ENT: {
        const highlighted = this.highlightedIndex();
        if (highlighted !== -1) {
          this.pick(highlighted);
        } else {
          this.close();
        }
        return true;
      }
      case Key.ESC:
        this.isOpen.set(false);
        return true;
      default:
        return false;
    }
  }

  public destroy(): void {
    this.openSub.destroy();
    this.onClosed();
    this.container.removeEventListener('mousedown', this.onContainerMouseDown);
  }

  private onOpened(): void {
    DropdownListNavigation.openLists.add(this);
    if (this.config.takesFocus) {
      const display = DisplayFocus.of(this.container);
      display?.claim();
      display?.hold(this.container);
      this.container.addEventListener('blur', this.onBlur);
    }
    document.addEventListener('mousedown', this.onDocumentMouseDown);
    this.list.addEventListener('click', this.onListClick);
    this.list.addEventListener('mouseover', this.onListMouseOver);

    // A list that a key opens starts on its first option in view
    const openingByKey = DropdownListNavigation.openingByKey;
    DropdownListNavigation.openingByKey = null;
    if (openingByKey && this.container.contains(openingByKey)) {
      this.move(1);
    } else {
      this.highlight(this.optionElements.item(this.config.highlightOnOpen?.() ?? -1));
    }
  }

  private onClosed(): void {
    DropdownListNavigation.openLists.delete(this);
    if (this.config.takesFocus) {
      this.container.removeEventListener('blur', this.onBlur);
      this.container.blur();
    }
    document.removeEventListener('mousedown', this.onDocumentMouseDown);
    this.list.removeEventListener('click', this.onListClick);
    this.list.removeEventListener('mouseover', this.onListMouseOver);
    this.highlight(null);
    this.container.dispatchEvent(new Event(HIGHLIGHT_MOVED, { bubbles: true }));
  }

  private close(): void {
    if (this.config.close) {
      this.config.close();
    } else {
      this.isOpen.set(false);
    }
  }

  private readonly onBlur = (): void => this.close();

  // A press on the widget retains the focus, so that the list does not close before the click
  private readonly onContainerMouseDown = (e: MouseEvent): void => {
    // A list that the mouse opens retains its usual start, even after an ENT that opened none
    DropdownListNavigation.openingByKey = null;
    if (this.isOpen.get() || this.config.canOpen?.()) {
      e.preventDefault();
    }
  };

  // Presses that another handler has cancelled, such as on the other MFD, leave the list open
  private readonly onDocumentMouseDown = (e: MouseEvent): void => {
    if (!e.defaultPrevented && !this.container.contains(e.target as Node)) {
      this.close();
    }
  };

  private readonly onListClick = (e: MouseEvent): void => {
    const option = Array.prototype.indexOf.call(this.optionElements, e.target);
    if (option !== -1) {
      this.pick(option);
    }
  };

  // The mouse moves the highlight, so that ENT selects the option under the cursor
  private readonly onListMouseOver = (e: MouseEvent): void => {
    if (Array.prototype.indexOf.call(this.optionElements, e.target) !== -1) {
      this.mark(e.target as HTMLElement);
    }
  };

  private pick(index: number): void {
    if (!this.optionElements[index].classList.contains('disabled')) {
      this.select(index);
      this.isOpen.set(false);
    }
  }

  private highlightedIndex(): number {
    return Array.prototype.indexOf.call(this.optionElements, this.highlightedElements.item(0));
  }

  private move(step: -1 | 1): void {
    const highlighted = this.highlightedIndex();
    const start = highlighted !== -1 ? highlighted + step : this.edgeOfView(step);

    for (let i = start; i >= 0 && i < this.optionElements.length; i += step) {
      if (!this.optionElements[i].classList.contains('disabled')) {
        this.highlight(this.optionElements[i]);
        break;
      }
    }
    this.container.dispatchEvent(new Event(HIGHLIGHT_MOVED, { bubbles: true }));
  }

  private edgeOfView(step: -1 | 1): number {
    const top = Math.floor(this.list.scrollTop);
    const bottom = Math.ceil(this.list.scrollTop) + this.list.clientHeight;
    const count = this.optionElements.length;

    for (let i = step > 0 ? 0 : count - 1; i >= 0 && i < count; i += step) {
      const option = this.optionElements[i];
      if (option.offsetTop >= top && option.offsetTop + option.offsetHeight <= bottom) {
        return i;
      }
    }
    return 0;
  }

  private highlight(option: HTMLElement | null): void {
    this.mark(option);
    if (!option) {
      return;
    }

    if (option.offsetTop < this.list.scrollTop) {
      this.list.scrollTop = option.offsetTop;
    } else if (option.offsetTop + option.offsetHeight > this.list.scrollTop + this.list.clientHeight) {
      this.list.scrollTop = option.offsetTop + option.offsetHeight - this.list.clientHeight;
    }
  }

  private mark(option: HTMLElement | null): void {
    this.highlightedElements.item(0)?.classList.remove('highlighted');
    option?.classList.add('highlighted');
  }
}
