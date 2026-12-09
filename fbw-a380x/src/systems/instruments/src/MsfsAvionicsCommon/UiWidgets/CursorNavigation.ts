//  Copyright (c) 2026 FlyByWire Simulations
//  SPDX-License-Identifier: GPL-3.0

import { Key } from '../providers/KeyBus';
import { DisplayFocus, focusedWithin } from '../providers/DisplayFocus';

// Widgets mark the elements that the cursor uses with these classes, so that the navigator names no widget
const TARGET = '.kccu-target';

// The text of an entry field or of an option list's field
const FIELD = '.kccu-field';

// The box around an entry field, which frames it because the text is only as wide as its content
const FIELD_FRAME = '.kccu-frame';

const OPTION_LIST = '.kccu-list';

// The cursor moves on after these items. It stays on others, such as scroll arrows, for repeated presses.
const BUTTON = '.kccu-button';

// A dialog covers the page beneath it, so the cursor remains within the topmost one
const DIALOG_SELECTOR = '.kccu-dialog';

const USABLE = ':not(.disabled):not(.inactive)';

const FIELD_SELECTOR = `${FIELD}${USABLE}`;

const TARGET_SELECTOR = `${TARGET}${USABLE}`;

// Pages put this class on the item, or on an element that contains only that item
const INITIAL_FOCUS = '.kccu-initial-focus';

/** A field or option list sends this event after ENT validates its entry */
export const ENTRY_VALIDATED = 'entryvalidated';

type Box = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>;

type Gap = (from: Box, to: Box) => number;

const left: Gap = (from, to) => from.left - to.right;
const right: Gap = (from, to) => to.left - from.right;
const up: Gap = (from, to) => from.top - to.bottom;
const down: Gap = (from, to) => to.top - from.bottom;

// Items off the line of travel count as further away, more so off a row, because rows align more closely than columns
const offRow: Gap = (from, to) => 10 * Math.max(0, up(from, to), down(from, to));
const offColumn: Gap = (from, to) => 2 * Math.max(0, left(from, to), right(from, to));

const ARROWS: Partial<Record<string, [Gap, Gap]>> = {
  [Key.LEFT]: [left, offRow],
  [Key.RIGHT]: [right, offRow],
  [Key.UP]: [up, offColumn],
  [Key.DOWN]: [down, offColumn],
};

export function isArrow(key: string): boolean {
  return ARROWS[key] !== undefined;
}

const SCROLL_BUTTONS: Partial<Record<string, string>> = {
  [Key.WHEEL_UP]: '[data-page-scroll="up"]',
  [Key.WHEEL_DOWN]: '[data-page-scroll="down"]',
};

export function isWheel(key: string): boolean {
  return SCROLL_BUTTONS[key] !== undefined;
}

export function centreOf(box: Box): { x: number; y: number } {
  return { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
}

function isVisible(element: HTMLElement): boolean {
  // Some pages hide items with visibility instead of display
  return element.offsetParent !== null && getComputedStyle(element).visibility === 'visible';
}

function navigationRoot(display: HTMLElement): HTMLElement {
  const dialogs = Array.from(display.querySelectorAll<HTMLElement>(DIALOG_SELECTOR)).filter(isVisible);
  return dialogs[dialogs.length - 1] ?? display;
}

// The search tests one item at a time, because a test can read slow styles
function nextAfter(items: HTMLElement[], index: number, test: (item: HTMLElement) => boolean): HTMLElement | undefined {
  for (let step = 1; step <= items.length; step++) {
    const item = items[(index + step) % items.length];
    if (test(item)) {
      return item;
    }
  }
  return undefined;
}

export function hasOpenDialog(display: HTMLElement): boolean {
  return navigationRoot(display) !== display;
}

/** The item at `element`. Any part of a field's frame gives the field. */
export function targetAt(element: Element): HTMLElement | null {
  const field = element.closest(`${OPTION_LIST}, ${FIELD_FRAME}`)?.querySelector(FIELD);
  return (field ?? element).closest<HTMLElement>(TARGET_SELECTOR);
}

/** Whether `item` can have the cursor. An item beneath an open dialog cannot. */
export function isTarget(item: HTMLElement, display: HTMLElement): boolean {
  return item.matches(TARGET_SELECTOR) && navigationRoot(display).contains(item) && isVisible(item);
}

/** Whether the cursor moves on from `item` after ENT presses it */
export function isButton(item: HTMLElement): boolean {
  return item.matches(BUTTON);
}

export function frameOf(item: HTMLElement): HTMLElement {
  if (!item.matches(FIELD)) {
    return item;
  }

  return item.closest<HTMLElement>(OPTION_LIST) ?? item.closest<HTMLElement>(FIELD_FRAME) ?? item;
}

function isOptionList(item: HTMLElement): boolean {
  return item.closest(OPTION_LIST) !== null;
}

/** Whether `item` is an entry field. The field of an option list is not. */
export function isEntryField(item: HTMLElement): boolean {
  return item.matches(FIELD_SELECTOR) && !isOptionList(item);
}

/** Items in line with `from` count as nearer */
export function nearestInDirection(display: HTMLElement, from: Box, key: string): HTMLElement | undefined {
  const arrow = ARROWS[key];
  if (!arrow) {
    return undefined;
  }

  const [ahead, aside] = arrow;
  let nearest: HTMLElement | undefined;
  let nearestDistance = Infinity;
  for (const item of Array.from(navigationRoot(display).querySelectorAll<HTMLElement>(TARGET_SELECTOR))) {
    const to = frameOf(item).getBoundingClientRect();
    const gap = ahead(from, to);
    const distance = gap + aside(from, to);
    // Styles are slow to read, so the search checks them only for a new nearest item
    if (gap >= 0 && distance < nearestDistance && isVisible(item)) {
      nearest = item;
      nearestDistance = distance;
    }
  }
  return nearest;
}

/** The CCD wheel presses the nearest page scroll button in its direction */
export function scrollPage(display: HTMLElement, key: string, from: { x: number; y: number }): void {
  const selector = SCROLL_BUTTONS[key];
  if (!selector) {
    return;
  }

  let nearest: HTMLElement | undefined;
  let nearestDistance = Infinity;
  for (const button of Array.from(navigationRoot(display).querySelectorAll<HTMLElement>(selector))) {
    const { x, y } = centreOf(button.getBoundingClientRect());
    const distance = Math.hypot(x - from.x, y - from.y);
    if (distance < nearestDistance && isVisible(button)) {
      nearest = button;
      nearestDistance = distance;
    }
  }
  // A disabled button ignores the click, so that the wheel does not scroll a list further from the cursor
  nearest?.click();
}

function itemNext(display: HTMLElement, item: HTMLElement): HTMLElement | undefined {
  const items = Array.from(navigationRoot(display).querySelectorAll<HTMLElement>(TARGET_SELECTOR));
  const index = items.indexOf(item);
  return index === -1 || !isVisible(item) ? undefined : nextAfter(items, index, isVisible);
}

function initialFocus(display: HTMLElement): HTMLElement | undefined {
  // Each tab of a page can mark an item, but only the item on the displayed tab can have the cursor
  for (const marked of Array.from(display.querySelectorAll<HTMLElement>(INITIAL_FOCUS))) {
    const item = marked.matches(TARGET_SELECTOR) ? marked : marked.querySelector<HTMLElement>(TARGET_SELECTOR);
    if (item && isTarget(item, display)) {
      return item;
    }
  }
  return undefined;
}

/** The item most likely to be used next */
export function nextFocus(display: HTMLElement, from?: HTMLElement): HTMLElement | undefined {
  return from ? itemNext(display, from) : initialFocus(display);
}

export function focusedField(root: Node): HTMLElement | null {
  const field = focusedWithin(root);
  return field?.matches(FIELD_SELECTOR) ? field : null;
}

export function focusLater(item: HTMLElement | undefined): void {
  // The focus moves after all widgets receive the key, so that the new focused widget does not also act on it
  setTimeout(() => item && DisplayFocus.focus(item));
}

export function focusNextField(root: ParentNode & Node): void {
  const current = focusedField(root);
  if (current) {
    const fields = Array.from(root.querySelectorAll<HTMLElement>(FIELD_SELECTOR));
    focusLater(nextAfter(fields, fields.indexOf(current), isVisible));
  }
}

/** Edits a field or presses any other item, as the KCCU's ENT key does */
export function activate(item: HTMLElement): void {
  if (item.matches(FIELD_SELECTOR)) {
    focusLater(item);
  } else {
    item.click();
  }
}

/** Tells the KCCU that the system accepted an entry made with ENT, so that its cursor moves on */
export async function announceValidated(element: HTMLElement, accepted: Promise<boolean> | boolean): Promise<void> {
  if (await accepted) {
    element.dispatchEvent(new Event(ENTRY_VALIDATED, { bubbles: true }));
  }
}
