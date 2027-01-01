//  Copyright (c) 2027 FlyByWire Simulations
//  SPDX-License-Identifier: GPL-3.0

import { Key } from './KeyEvents';
import { DisplayFocus, focusedWithin } from './DisplayFocus';

const TARGET = '[data-cursor-target="true"]';

const FIELD = '[data-cursor-field]';

// The frame of an entry field, as its text can be narrow.
const FIELD_FRAME = '[data-cursor-frame]';

const OPTION_LIST = '[data-cursor-list]';

const DIALOG = '[data-cursor-dialog]';

const USABLE = ':not(.disabled):not(.inactive)';

const FIELD_SELECTOR = `${FIELD}${USABLE}`;

const TARGET_SELECTOR = `${TARGET}${USABLE}`;

const INITIAL_FOCUS = '[data-cursor-initial-focus="true"]';

// ARINC 661's `WidgetIdent`. It must be unique on the page, hidden tabs included.
const WIDGET_IDENT = 'data-cursor-widget-ident';

// ARINC 661's `NextFocusedWidget`. Without it, validation does not move the cursor.
const NEXT_FOCUSED_WIDGET = 'data-cursor-next-focused-widget';

const VALIDATED = '[data-cursor-widget-validated="true"]'; // Entry fields set this themselves once they hold a value.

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

export function isBeneathDialog(widget: HTMLElement, display: HTMLElement): boolean {
  const root = navigationRoot(display);
  return root !== display && !root.contains(widget);
}

export function targetAt(element: Element, display: HTMLElement): HTMLElement | null {
  const field = element.closest(`${OPTION_LIST}, ${FIELD_FRAME}`)?.querySelector(FIELD);
  const widget = (field ?? element).closest<HTMLElement>(TARGET_SELECTOR);
  return widget && isTarget(widget, display) ? widget : null;
}

export function isTarget(widget: HTMLElement, display: HTMLElement): boolean {
  return widget.matches(TARGET_SELECTOR) && !isBeneathDialog(widget, display) && isVisible(widget);
}

export function frameOf(widget: HTMLElement): HTMLElement {
  if (!widget.matches(FIELD)) {
    return widget;
  }

  return widget.closest<HTMLElement>(OPTION_LIST) ?? widget.closest<HTMLElement>(FIELD_FRAME) ?? widget;
}

export function isField(widget: HTMLElement): boolean {
  return widget.matches(FIELD_SELECTOR);
}

export function isEntryField(widget: HTMLElement): boolean {
  return isField(widget) && !widget.closest(OPTION_LIST);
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

function nextFocusedWidgetOf(display: HTMLElement, widget: HTMLElement): HTMLElement | null {
  const next = widget.closest(`[${NEXT_FOCUSED_WIDGET}]`)?.getAttribute(NEXT_FOCUSED_WIDGET);
  return next ? display.querySelector<HTMLElement>(`[${WIDGET_IDENT}="${next}"]`) : null;
}

function firstUsableOnPath(
  display: HTMLElement,
  start: HTMLElement | null | undefined,
  isPassed: (target: HTMLElement) => boolean = () => false,
): HTMLElement | undefined {
  const visited = new Set<HTMLElement>();
  let target: HTMLElement | undefined;
  for (let next = start; next && !visited.has(next); next = nextFocusedWidgetOf(display, next)) {
    const widget = next;
    visited.add(widget);
    // ENT must retain the selected radio button.
    target = nearestVisible(display, TARGET_SELECTOR, (candidate) =>
      widget.contains(candidate) ? Number(!candidate.querySelector(':checked')) : Infinity,
    );
    if (target && !isPassed(target)) {
      break;
    }
  }
  return target;
}

export function widgetNext(display: HTMLElement, widget: HTMLElement): HTMLElement | undefined {
  if (isBeneathDialog(widget, display)) {
    return initialFocus(display) ?? nearestVisible(display, TARGET_SELECTOR, () => 0);
  }

  // The page may have changed since the ENT press.
  return display.contains(widget) ? firstUsableOnPath(display, nextFocusedWidgetOf(display, widget)) : undefined;
}

export function initialFocus(display: HTMLElement): HTMLElement | undefined {
  const firstVisibleMark = nearestVisible(display, INITIAL_FOCUS, () => 0);
  return firstUsableOnPath(display, firstVisibleMark, (target) => target.closest(VALIDATED) !== null);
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
