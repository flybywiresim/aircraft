//  Copyright (c) 2027 FlyByWire Simulations
//  SPDX-License-Identifier: GPL-3.0

import { MutableSubscribable, Subscribable, SubscribableUtils, Subscription } from '@microsoft/msfs-sdk';
import { Key, KeyUse, listStep } from './KeyEvents';
import { DisplayFocus } from './DisplayFocus';

export const HIGHLIGHT_MOVED = 'highlightmoved';

const LIST_KEYS: Subscribable<readonly KeyUse[]> = SubscribableUtils.toSubscribable([KeyUse.List], true);

export class DropdownListNavigation {
  private static readonly openLists = new Set<DropdownListNavigation>();

  public static startsOnFirstOption = false;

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

  public static handleFocusedKey(root: Node, key: string): boolean {
    const list = DropdownListNavigation.openWithin(root);
    return list !== undefined && list.container === document.activeElement && list.handleKey(key);
  }

  private readonly openSub: Subscription;

  private readonly optionElements: HTMLCollectionOf<HTMLElement>;

  private readonly highlightedElements: HTMLCollectionOf<HTMLElement>;

  private lastHighlighted: { index: number; label: string | null } = { index: -1, label: null };

  constructor(
    private readonly isOpen: MutableSubscribable<boolean>,
    private readonly container: HTMLElement,
    private readonly list: HTMLElement,
    private readonly select: (index: number) => void,
    private readonly config: {
      /** If false, the owner calls handleKey instead. */
      takesFocus?: boolean;
      /** Closes the list and retains any typed text, which ESC discards. */
      close?: () => void;
      highlightOnOpen?: () => number;
      /** The option highlighted when ENT opens the list, if not the first. */
      initialOption?: () => number;
      /** Prevents one press from opening and immediately closing the list. */
      canOpen?: () => boolean;
      /** The class that identifies each option, if not the dropdown menu's. */
      optionClass?: string;
    } = {},
  ) {
    const optionClass = config.optionClass ?? 'mfd-dropdown-menu-element';
    this.optionElements = list.getElementsByClassName(optionClass) as HTMLCollectionOf<HTMLElement>;
    this.highlightedElements = list.getElementsByClassName('highlighted') as HTMLCollectionOf<HTMLElement>;
    if (config.takesFocus) {
      DisplayFocus.setKeyUses(container, LIST_KEYS);
    }
    container.addEventListener('mousedown', this.onContainerMouseDown);
    this.openSub = isOpen.sub((open) => (open ? this.onOpened() : this.onClosed()));
  }

  public handleKey(key: string): boolean {
    if (!this.isOpen.get()) {
      return false;
    }

    // A page can remove a list without destroying it.
    if (!this.container.isConnected) {
      this.isOpen.set(false);
      return false;
    }

    const step = listStep(key);
    if (step !== undefined) {
      this.move(step);
      return true;
    }

    switch (key) {
      case Key.Ent: {
        const highlighted = this.highlightedIndex();
        if (highlighted !== -1) {
          this.pick(highlighted);
        } else {
          this.close();
        }
        return true;
      }
      case Key.Esc:
        this.isOpen.set(false);
        return true;
      default:
        return false;
    }
  }

  public restoreHighlight(): void {
    if (this.isOpen.get()) {
      const { index, label } = this.lastHighlighted;
      const labels: (string | null)[] = Array.from(this.optionElements, (option) => option.textContent);
      const atOrBefore = labels.lastIndexOf(label, index); // A flight plan can contain the same waypoint twice.
      this.move(1, atOrBefore !== -1 ? atOrBefore : labels.indexOf(label));
    }
  }

  public destroy(): void {
    this.openSub.destroy();
    this.onClosed();
    this.container.removeEventListener('mousedown', this.onContainerMouseDown);
    DisplayFocus.forget(this.container);
  }

  private onOpened(): void {
    DropdownListNavigation.openLists.add(this);
    if (this.config.takesFocus) {
      DisplayFocus.focus(this.container);
      this.container.addEventListener('blur', this.onBlur);
    }
    document.addEventListener('mousedown', this.onDocumentMouseDown);
    this.list.addEventListener('click', this.onListClick);
    this.list.addEventListener('mouseover', this.onListMouseOver);

    if (DropdownListNavigation.startsOnFirstOption) {
      this.move(1, this.config.initialOption?.() ?? 0);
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

  // The press retains the focus, or the list would close before the click.
  private readonly onContainerMouseDown = (e: MouseEvent): void => {
    if (this.isOpen.get() || this.config.canOpen?.()) {
      e.preventDefault();
    }
  };

  // A press cancelled elsewhere, such as on the other MFD, leaves it open.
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

  private move(step: -1 | 1, from?: number): void {
    const highlighted = this.highlightedIndex();
    const start = from ?? (highlighted !== -1 ? highlighted + step : this.edgeOfView(step));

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
    const edge = step > 0 ? 0 : count - 1;

    for (let i = edge; i >= 0 && i < count; i += step) {
      const option = this.optionElements[i];
      if (option.offsetTop >= top && option.offsetTop + option.offsetHeight <= bottom) {
        return i;
      }
    }
    return edge;
  }

  public highlight(option: HTMLElement | null): void {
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
    this.lastHighlighted = { index: this.highlightedIndex(), label: option?.textContent ?? null };
  }
}
