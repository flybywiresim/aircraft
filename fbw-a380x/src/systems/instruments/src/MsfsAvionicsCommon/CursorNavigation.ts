//  Copyright (c) 2026 FlyByWire Simulations
//  SPDX-License-Identifier: GPL-3.0

import { Key } from './KeyEvents';
import { DisplayFocus, focusedWithin } from './DisplayFocus';

const TARGET = '[data-cursor-target="true"]';

const FIELD = '[data-cursor-field]';

// The frame of an entry field, as its text can be narrow.
const FIELD_FRAME = '[data-cursor-frame]';

const OPTION_LIST = '[data-cursor-list]';

// The cursor advances to the next widget after ENT. Remains on scroll arrows.
const BUTTON = '[data-cursor-button]';

const DIALOG = '[data-cursor-dialog]';

const USABLE = ':not(.disabled):not(.inactive)';

const FIELD_SELECTOR = `${FIELD}${USABLE}`;

const TARGET_SELECTOR = `${TARGET}${USABLE}`;

// Placed on the initial widget itself, or on its container.
const INITIAL_FOCUS = '[data-cursor-initial-focus]';

type Box = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>;

type Gap = (from: Box, to: Box) => number;

const left: Gap = (from, to) => from.left - to.right;
const right: Gap = (from, to) => to.left - from.right;
const up: Gap = (from, to) => from.top - to.bottom;
const down: Gap = (from, to) => to.top - from.bottom;

// Off-line widgets count as further away; rows align more closely than columns.
const offRow: Gap = (from, to) => 10 * Math.max(0, up(from, to), down(from, to));
const offColumn: Gap = (from, to) => 2 * Math.max(0, left(from, to), right(from, to));

const ARROWS: Partial<Record<string, [Gap, Gap]>> = {
  [Key.Left]: [left, offRow],
  [Key.Right]: [right, offRow],
  [Key.Up]: [up, offColumn],
  [Key.Down]: [down, offColumn],
};

export function isArrow(key: string): key is Key.Up | Key.Down | Key.Left | Key.Right {
  return ARROWS[key] !== undefined;
}

export function centreOf(box: Box): { x: number; y: number } {
  return { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
}

function isVisible(element: HTMLElement): boolean {
  // Some pages hide widgets with visibility rather than display.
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
function after(from: Node): (widget: Node) => number {
  return (widget) => (from.compareDocumentPosition(widget) & Node.DOCUMENT_POSITION_FOLLOWING ? 0 : Infinity);
}

export function hasOpenDialog(display: HTMLElement): boolean {
  return navigationRoot(display) !== display;
}

export function targetAt(element: Element, display: HTMLElement): HTMLElement | null {
  const field = element.closest(`${OPTION_LIST}, ${FIELD_FRAME}`)?.querySelector(FIELD);
  const widget = (field ?? element).closest<HTMLElement>(TARGET_SELECTOR);
  return widget && isTarget(widget, display) ? widget : null;
}

/** A widget beneath an open dialog cannot be a target. */
export function isTarget(widget: HTMLElement, display: HTMLElement): boolean {
  return widget.matches(TARGET_SELECTOR) && navigationRoot(display).contains(widget) && isVisible(widget);
}

/** Determines whether the cursor advances past this widget after an ENT press. */
export function isButton(widget: HTMLElement): boolean {
  return widget.matches(BUTTON);
}

export function frameOf(widget: HTMLElement): HTMLElement {
  if (!widget.matches(FIELD)) {
    return widget;
  }

  return widget.closest<HTMLElement>(OPTION_LIST) ?? widget.closest<HTMLElement>(FIELD_FRAME) ?? widget;
}

function isOptionList(widget: HTMLElement): boolean {
  return widget.closest(OPTION_LIST) !== null;
}

function isField(widget: HTMLElement): boolean {
  return widget.matches(FIELD_SELECTOR);
}

/** Whether `widget` is an entry field. The field of an option list is not. */
export function isEntryField(widget: HTMLElement): boolean {
  return widget.matches(FIELD_SELECTOR) && !isOptionList(widget);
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
  return nearestVisible(display, TARGET_SELECTOR, (widget) => {
    const to = frameOf(widget).getBoundingClientRect();
    const gap = ahead(from, to);
    return gap >= 0 ? gap + aside(from, to) : Infinity;
  });
}

export function liesAt(widget: HTMLElement, { x, y }: { x: number; y: number }): boolean {
  const { left, right, top, bottom } = frameOf(widget).getBoundingClientRect();
  return left <= x && x <= right && top <= y && y <= bottom;
}

export function targetAtPoint(display: HTMLElement, point: { x: number; y: number }): HTMLElement | undefined {
  return nearestVisible(display, TARGET_SELECTOR, (widget) => (liesAt(widget, point) ? 0 : Infinity));
}

function widgetNext(display: HTMLElement, widget: HTMLElement): HTMLElement | undefined {
  const root = navigationRoot(display);
  // If a dialog overlays the focused widget, advance focus into the dialog.
  if (root !== display && !root.contains(widget)) {
    return nearestVisible(display, TARGET_SELECTOR, () => 0);
  }

  return isTarget(widget, display) ? nearestVisible(display, TARGET_SELECTOR, after(widget)) : undefined;
}

function initialFocus(display: HTMLElement): HTMLElement | undefined {
  // Multiple tabs may mark an initial widget; only the visible one is used.
  for (const marked of Array.from(display.querySelectorAll<HTMLElement>(INITIAL_FOCUS))) {
    const widget = marked.matches(TARGET_SELECTOR) ? marked : marked.querySelector<HTMLElement>(TARGET_SELECTOR);
    if (widget && isTarget(widget, display)) {
      return widget;
    }
  }
  return undefined;
}

export function nextFocus(display: HTMLElement, from?: HTMLElement): HTMLElement | undefined {
  return from ? widgetNext(display, from) : initialFocus(display);
}

export function focusedField(root: Node): HTMLElement | null {
  const field = focusedWithin(root);
  return field?.matches(FIELD_SELECTOR) ? field : null;
}

function focusLater(widget: HTMLElement | undefined): void {
  setTimeout(() => widget && DisplayFocus.focus(widget)); // Synchronous focus would forward the key to the widget.
}

export function activate(widget: HTMLElement): void {
  if (isField(widget)) {
    focusLater(widget);
  } else {
    widget.click();
  }
}

export function focusNextField(root: HTMLElement): void {
  const current = focusedField(root);
  if (current) {
    focusLater(nearestVisible(root, FIELD_SELECTOR, after(current)));
  }
}
