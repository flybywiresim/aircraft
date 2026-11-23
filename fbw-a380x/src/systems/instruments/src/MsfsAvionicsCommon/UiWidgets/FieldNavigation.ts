//  Copyright (c) 2026 FlyByWire Simulations
//  SPDX-License-Identifier: GPL-3.0

import { InputField } from './InputField';

type Gap = (from: DOMRect, to: DOMRect) => number;

const left: Gap = (from, to) => from.left - to.right;
const right: Gap = (from, to) => to.left - from.right;
const up: Gap = (from, to) => from.top - to.bottom;
const down: Gap = (from, to) => to.top - from.bottom;

const ARROWS: Partial<Record<string, [Gap, Gap, Gap]>> = {
  LEFT: [left, up, down],
  RIGHT: [right, up, down],
  UP: [up, left, right],
  DOWN: [down, left, right],
};

function box(field: HTMLElement): DOMRect {
  // The text is only as wide as its content, so the surrounding box is measured instead
  return (field.parentElement ?? field).getBoundingClientRect();
}

export function focusedField(root: ParentNode & Node): HTMLElement | null {
  const field = document.activeElement;
  return field instanceof HTMLElement && root.contains(field) && field.matches(InputField.FOCUSABLE_SELECTOR)
    ? field
    : null;
}

function visibleFields(root: ParentNode): HTMLElement[] {
  // Some pages hide fields using visibility rather than display
  return Array.from(root.querySelectorAll<HTMLElement>(InputField.FOCUSABLE_SELECTOR)).filter(
    (field) => field.offsetParent !== null && getComputedStyle(field).visibility === 'visible',
  );
}

export function hasFocusedField(root: ParentNode & Node): boolean {
  return focusedField(root) !== null;
}

function focusLater(field: HTMLElement | undefined): void {
  // Focus moves after every field has received the key, so that the new field does not act on it too
  setTimeout(() => field?.focus());
}

export function focusNextField(root: ParentNode & Node): void {
  const current = focusedField(root);
  if (current) {
    const fields = visibleFields(root);
    focusLater(fields[(fields.indexOf(current) + 1) % fields.length]);
  }
}

export function focusFieldInDirection(root: ParentNode & Node, key: string): void {
  const arrow = ARROWS[key];
  const current = arrow ? focusedField(root) : null;
  if (!arrow || !current) {
    return;
  }

  const [ahead, oneSide, otherSide] = arrow;
  const from = box(current);
  let nearest: HTMLElement | undefined;
  let nearestDistance = Infinity;
  for (const field of visibleFields(root)) {
    const to = box(field);
    const gap = ahead(from, to);
    // Sideways distance is weighted double, so that fields in line with the current one are preferred
    const distance = gap + 2 * Math.max(0, oneSide(from, to), otherSide(from, to));
    if (gap >= 0 && distance < nearestDistance) {
      nearest = field;
      nearestDistance = distance;
    }
  }
  focusLater(nearest);
}
