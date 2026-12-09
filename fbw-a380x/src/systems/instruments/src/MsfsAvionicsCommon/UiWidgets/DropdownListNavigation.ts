//  Copyright (c) 2026 FlyByWire Simulations
//  SPDX-License-Identifier: GPL-3.0

import { MutableSubscribable, SetSubject, Subscribable, Subscription } from '@microsoft/msfs-sdk';

export class DropdownListNavigation {
  private static readonly openLists = SetSubject.create<DropdownListNavigation>();

  /** Whether any list in this instrument is open */
  public static readonly anyOpen: Subscribable<boolean> = DropdownListNavigation.openLists.map(
    (lists) => lists.size > 0,
  );

  /** Whether a list within `root` is open */
  public static isOpenWithin(root: Node): boolean {
    for (const list of DropdownListNavigation.openLists.get()) {
      if (root.contains(list.container)) {
        return true;
      }
    }
    return false;
  }

  /** Passes a key to the focused open list within `root`. Returns true if the list handled it. */
  public static handleFocusedKey(root: Node, key: string): boolean {
    for (const list of DropdownListNavigation.openLists.get()) {
      if (list.container === document.activeElement && root.contains(list.container)) {
        return list.handleKey(key);
      }
    }
    return false;
  }

  private readonly openSub: Subscription;

  private readonly optionElements: HTMLCollectionOf<HTMLElement>;

  private readonly highlightedElements: HTMLCollectionOf<Element>;

  constructor(
    private readonly isOpen: MutableSubscribable<boolean>,
    private readonly container: HTMLElement,
    private readonly list: HTMLElement,
    private readonly select: (index: number) => void,
    private readonly config: {
      /** The list holds focus whilst open and receives keys from the display; otherwise, its owner calls handleKey */
      takesFocus?: boolean;
      /** Closes the list whilst retaining any typed text, unlike ESC */
      close?: () => void;
      highlightOnOpen?: () => number;
      /** Whether the list can open, so that one press on a widget that opens on focus does not open and then close it */
      canOpen?: () => boolean;
    } = {},
  ) {
    this.optionElements = list.getElementsByClassName('mfd-dropdown-menu-element') as HTMLCollectionOf<HTMLElement>;
    this.highlightedElements = list.getElementsByClassName('highlighted');
    container.addEventListener('mousedown', this.onContainerMouseDown);
    this.openSub = isOpen.sub((open) => (open ? this.onOpened() : this.onClosed()));
  }

  public handleKey(key: string): boolean {
    if (!this.isOpen.get()) {
      return false;
    }

    // A list removed with its page but not destroyed is closed, rather than continuing to receive keys
    if (!document.body.contains(this.container)) {
      this.isOpen.set(false);
      return false;
    }

    switch (key) {
      case 'UP':
        this.move(-1);
        return true;
      case 'DOWN':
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
      this.container.tabIndex = -1;
      this.container.focus();
      this.container.addEventListener('blur', this.onBlur);
    }
    document.addEventListener('mousedown', this.onDocumentMouseDown);
    this.list.addEventListener('click', this.onListClick);
    this.highlight(this.optionElements.item(this.config.highlightOnOpen?.() ?? -1));
  }

  private onClosed(): void {
    DropdownListNavigation.openLists.delete(this);
    if (this.config.takesFocus) {
      this.container.removeEventListener('blur', this.onBlur);
      this.container.blur();
      this.container.removeAttribute('tabindex');
    }
    document.removeEventListener('mousedown', this.onDocumentMouseDown);
    this.list.removeEventListener('click', this.onListClick);
    this.highlight(null);
  }

  private close(): void {
    if (this.config.close) {
      this.config.close();
    } else {
      this.isOpen.set(false);
    }
  }

  private readonly onBlur = (): void => this.close();

  // A press on the widget retains focus, so that the list does not close before the click; other presses move focus as usual
  private readonly onContainerMouseDown = (e: MouseEvent): void => {
    if (this.isOpen.get() || this.config.canOpen?.()) {
      e.preventDefault();
    }
  };

  // Presses that have already been handled, such as on-screen keyboard keys, leave the list open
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
        return;
      }
    }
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
    this.highlightedElements.item(0)?.classList.remove('highlighted');
    if (!option) {
      return;
    }

    option.classList.add('highlighted');
    if (option.offsetTop < this.list.scrollTop) {
      this.list.scrollTop = option.offsetTop;
    } else if (option.offsetTop + option.offsetHeight > this.list.scrollTop + this.list.clientHeight) {
      this.list.scrollTop = option.offsetTop + option.offsetHeight - this.list.clientHeight;
    }
  }
}
