//  Copyright (c) 2026 FlyByWire Simulations
//  SPDX-License-Identifier: GPL-3.0

import { Key } from './KeyEvents';
import { DisplayFocus, focusedWithin } from './DisplayFocus';

const TARGET = '[data-cursor-target]';

const FIELD = '[data-cursor-field]';

// The frame of an entry field, as its text can be narrow.
const FIELD_FRAME = '[data-cursor-frame]';

const OPTION_LIST = '[data-cursor-list]';

// The cursor advances to the next item after ENT. Remains on scroll arrows.
const BUTTON = '[data-cursor-button]';

const DIALOG = '[data-cursor-dialog]';

const USABLE = ':not(.disabled):not(.inactive)';

const FIELD_SELECTOR = `${FIELD}${USABLE}`;

const TARGET_SELECTOR = `${TARGET}${USABLE}`;

// Placed on the initial item itself, or on its container.
const INITIAL_FOCUS = '[data-cursor-initial-focus]';

type Box = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>;

type Gap = (from: Box, to: Box) => number;

const left: Gap = (from, to) => from.left - to.right;
const right: Gap = (from, to) => to.left - from.right;
const up: Gap = (from, to) => from.top - to.bottom;
const down: Gap = (from, to) => to.top - from.bottom;

// Off-line items count as further away; rows align more closely than columns.
const offRow: Gap = (from, to) => 10 * Math.max(0, up(from, to), down(from, to));
const offColumn: Gap = (from, to) => 2 * Math.max(0, left(from, to), right(from, to));

const ARROWS: Partial<Record<string, [Gap, Gap]>> = {
  [Key.Left]: [left, offRow],
  [Key.Right]: [right, offRow],
  [Key.Up]: [up, offColumn],
  [Key.Down]: [down, offColumn],
};

export function isArrow(key: string): boolean {
  return ARROWS[key] !== undefined;
}

export function centreOf(box: Box): { x: number; y: number } {
  return { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
}

function isVisible(element: HTMLElement): boolean {
  // Some pages hide items with visibility rather than display.
  return element.offsetParent !== null && getComputedStyle(element).visibility === 'visible';
}

// Dialogs are drawn in z-index order, then in document order.
function navigationRoot(display: HTMLElement): HTMLElement {
  let root = display;
  let rootLayer = -Infinity;
  for (const dialog of Array.from(display.querySelectorAll<HTMLElement>(DIALOG)).filter(isVisible)) {
    const layer = Number(getComputedStyle(dialog).zIndex) || 0;
    if (layer >= rootLayer) {
      root = dialog;
      rootLayer = layer;
    }
  }
  return root;
}

// nearestVisible resolves ties by document order.
function after(from: Node): (item: Node) => number {
  return (item) => (from.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING ? 0 : Infinity);
}

export function hasOpenDialog(display: HTMLElement): boolean {
  return navigationRoot(display) !== display;
}

export function targetAt(element: Element, display: HTMLElement): HTMLElement | null {
  const field = element.closest(`${OPTION_LIST}, ${FIELD_FRAME}`)?.querySelector(FIELD);
  const item = (field ?? element).closest<HTMLElement>(TARGET_SELECTOR);
  return item && isTarget(item, display) ? item : null;
}

/** An item beneath an open dialog cannot be a target. */
export function isTarget(item: HTMLElement, display: HTMLElement): boolean {
  return item.matches(TARGET_SELECTOR) && navigationRoot(display).contains(item) && isVisible(item);
}

/** Determines whether the cursor advances past this item after an ENT press. */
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

function isField(item: HTMLElement): boolean {
  return item.matches(FIELD_SELECTOR);
}

/** Whether `item` is an entry field. The field of an option list is not. */
export function isEntryField(item: HTMLElement): boolean {
  return item.matches(FIELD_SELECTOR) && !isOptionList(item);
}

export function nearestVisible(
  display: HTMLElement,
  selector: string,
  distanceTo: (element: HTMLElement) => number,
): HTMLElement | undefined {
  let nearest: HTMLElement | undefined;
  let nearestDistance = Infinity;
  for (const element of Array.from(navigationRoot(display).querySelectorAll<HTMLElement>(selector))) {
    const distance = distanceTo(element);
    // Only a new nearest element is checked, as styles are slow to read.
    if (distance < nearestDistance && isVisible(element)) {
      nearest = element;
      nearestDistance = distance;
    }
  }
  return nearest;
}

export function nearestInDirection(display: HTMLElement, from: Box, key: string): HTMLElement | undefined {
  const arrow = ARROWS[key];
  if (!arrow) {
    return undefined;
  }

  const [ahead, aside] = arrow;
  return nearestVisible(display, TARGET_SELECTOR, (item) => {
    const to = frameOf(item).getBoundingClientRect();
    const gap = ahead(from, to);
    return gap >= 0 ? gap + aside(from, to) : Infinity;
  });
}

export function targetAtPoint(display: HTMLElement, { x, y }: { x: number; y: number }): HTMLElement | undefined {
  return nearestVisible(display, TARGET_SELECTOR, (item) => {
    const { left, right, top, bottom } = frameOf(item).getBoundingClientRect();
    return left <= x && x <= right && top <= y && y <= bottom ? 0 : Infinity;
  });
}

function itemNext(display: HTMLElement, item: HTMLElement): HTMLElement | undefined {
  const root = navigationRoot(display);
  // If a dialog overlays the focused item, advance focus into the dialog.
  if (root !== display && !root.contains(item)) {
    return nearestVisible(display, TARGET_SELECTOR, () => 0);
  }

  return isTarget(item, display) ? nearestVisible(display, TARGET_SELECTOR, after(item)) : undefined;
}

function initialFocus(display: HTMLElement): HTMLElement | undefined {
  // Multiple tabs may mark an initial item; only the visible one is used.
  for (const marked of Array.from(display.querySelectorAll<HTMLElement>(INITIAL_FOCUS))) {
    const item = marked.matches(TARGET_SELECTOR) ? marked : marked.querySelector<HTMLElement>(TARGET_SELECTOR);
    if (item && isTarget(item, display)) {
      return item;
    }
  }
  return undefined;
}

export function nextFocus(display: HTMLElement, from?: HTMLElement): HTMLElement | undefined {
  return from ? itemNext(display, from) : initialFocus(display);
}

export function focusedField(root: Node): HTMLElement | null {
  const field = focusedWithin(root);
  return field?.matches(FIELD_SELECTOR) ? field : null;
}

function focusLater(item: HTMLElement | undefined): void {
  setTimeout(() => item && DisplayFocus.focus(item)); // Synchronous focus would forward the key to the widget.
}

export function activate(item: HTMLElement): void {
  if (isField(item)) {
    focusLater(item);
  } else {
    item.click();
  }
}

export function focusNextField(root: HTMLElement): void {
  const current = focusedField(root);
  if (current) {
    focusLater(nearestVisible(root, FIELD_SELECTOR, after(current)));
  }
}
