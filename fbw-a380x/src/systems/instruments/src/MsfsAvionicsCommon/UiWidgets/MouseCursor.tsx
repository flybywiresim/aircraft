// @ts-strict-ignore
//  Copyright (c) 2024-2026 FlyByWire Simulations
//  SPDX-License-Identifier: GPL-3.0

import {
  Animator,
  ComponentProps,
  DisplayComponent,
  FSComponent,
  MappedSubject,
  Subscribable,
  SubscribableUtils,
  Subscription,
  VNode,
} from '@microsoft/msfs-sdk';

export enum MouseCursorColor {
  Yellow,
  Magenta,
}

interface MouseCursorProps extends ComponentProps {
  side: Subscribable<'CAPT' | 'FO'>;
  isDoubleScreenMfd?: boolean;
  color?: Subscribable<MouseCursorColor> | MouseCursorColor;
  /** Whether the cursor shows as active. Only the SD mailbox shows a cursor that is not active. */
  active?: Subscribable<boolean>;
}

interface CcdOffOverlayProps extends ComponentProps {
  /** Whether a KCCU's CCD can use the display */
  ccdOn: Subscribable<boolean>;
}

// The circle's size, line width and step time come from footage of the aircraft
const LOCATOR_RADII = [60, 50, 39, 18];
const LOCATOR_STEP_MS = 150;
const LOCATOR_LINE_WIDTH = 5;

// The half-size is a whole number, so that the drawing aligns with the screen pixels
const HALF_SIZE = Math.ceil(LOCATOR_RADII[0] + LOCATOR_LINE_WIDTH / 2);

// The overlay cancels a press, so that the press does not move the focus or close lists and menus
function ignorePress(e: MouseEvent): void {
  e.preventDefault();
  e.stopPropagation();
}

/** Covers a display whilst no KCCU's CCD can use it, so that the display ignores the mouse */
export class CcdOffOverlay extends DisplayComponent<CcdOffOverlayProps> {
  private readonly ref = FSComponent.createRef<HTMLDivElement>();

  onAfterRender(node: VNode): void {
    super.onAfterRender(node);

    this.ref.instance.addEventListener('mousedown', ignorePress);
    this.ref.instance.addEventListener('click', ignorePress);
  }

  render(): VNode {
    return <div ref={this.ref} class={{ 'mfd-ccd-off-overlay': true, hidden: this.props.ccdOn }} />;
  }
}

export class MouseCursor extends DisplayComponent<MouseCursorProps> {
  private readonly subs: Subscription[] = [];

  private readonly divRef = FSComponent.createRef<HTMLSpanElement>();

  private readonly color: Subscribable<MouseCursorColor> = SubscribableUtils.toSubscribable(
    this.props.color ?? MouseCursorColor.Yellow,
    true,
  );

  private readonly active: Subscribable<boolean> = SubscribableUtils.toSubscribable(this.props.active ?? true, true);

  // A cursor whose KCCU does not operate the display is amber, with a red sign at its centre
  private readonly fillColor = MappedSubject.create(
    ([color, active]) => {
      if (!active) {
        return '#e68000';
      }
      return color === MouseCursorColor.Magenta ? '#ff94ff' : '#ffff00';
    },
    this.color,
    this.active,
  );

  // The value 'inherit' lets the parent group hide the whole symbol whilst the circle shows where the cursor is
  private readonly activeVisibility = this.active.map((active) => (active ? 'inherit' : 'hidden'));

  private readonly inactiveVisibility = this.active.map((active) => (active ? 'hidden' : 'inherit'));

  private readonly rotation = this.props.side.map((side) => `rotate(${side === 'FO' ? 90 : 0})`);

  private readonly locatorRadius = new Animator();

  private readonly symbolVisibility = this.locatorRadius.value.map((r) => (r > 0 ? 'hidden' : 'inherit'));

  private readonly locatorVisibility = this.locatorRadius.value.map((r) => (r > 0 ? 'visible' : 'hidden'));

  /** Shows the cursor at a client position */
  moveTo(x: number, y: number) {
    if (this.divRef.instance.style.display !== 'block') {
      this.divRef.instance.style.display = 'block';
    }

    const xOffset =
      this.props.side.get() === 'FO' && this.props.isDoubleScreenMfd ? x - HALF_SIZE - 878 : x - HALF_SIZE;
    this.divRef.instance.style.left = `${xOffset}px`;
    this.divRef.instance.style.top = `${y - HALF_SIZE}px`;
  }

  hide() {
    this.locatorRadius.set(0);
    this.divRef.instance.style.display = 'none';
  }

  /** Shows a circle that shrinks onto the cursor, which then appears in its place */
  locate() {
    this.locatorRadius.set(LOCATOR_RADII[0]);
    this.locatorRadius.start(
      0,
      LOCATOR_RADII.length * LOCATOR_STEP_MS,
      (_start, _stop, progress) => LOCATOR_RADII[Math.floor(progress * LOCATOR_RADII.length)],
    );
  }

  onAfterRender(node: VNode): void {
    super.onAfterRender(node);

    this.subs.push(
      this.fillColor,
      this.activeVisibility,
      this.inactiveVisibility,
      this.rotation,
      this.symbolVisibility,
      this.locatorVisibility,
    );
  }

  render(): VNode {
    return (
      <div ref={this.divRef} class="mfd-mouse-cursor" style="display: none">
        <svg
          width={2 * HALF_SIZE}
          height={2 * HALF_SIZE}
          viewBox={`${-HALF_SIZE} ${-HALF_SIZE} ${2 * HALF_SIZE} ${2 * HALF_SIZE}`}
          xmlns="http://www.w3.org/2000/svg"
          style={{ fill: 'none', stroke: this.fillColor }}
        >
          <g visibility={this.symbolVisibility}>
            {/* The shape and size are measured from images of the aircraft's cursor */}
            <g transform={this.rotation} style="stroke-width: 3; stroke-linejoin: round;">
              <polyline points="-42,-54 0,-12 42,-54" />
              <g visibility={this.activeVisibility} style="stroke-width: 1;">
                <line x1="-3" y1="0" x2="3" y2="0" />
                <line x1="0" y1="-3" x2="0" y2="3" />
              </g>
              <polyline points="-42,54 0,12 42,54" />
            </g>
            {/* This group does not rotate, so that the slash leans the same way for both pilots */}
            <g visibility={this.inactiveVisibility} style="stroke: #ff0000; stroke-width: 3;">
              <circle cx="0" cy="0" r="15" />
              <line x1="-10.5" y1="10.5" x2="10.5" y2="-10.5" />
            </g>
          </g>
          <circle
            cx="0"
            cy="0"
            r={this.locatorRadius.value}
            visibility={this.locatorVisibility}
            style={`stroke-width: ${LOCATOR_LINE_WIDTH};`}
          />
        </svg>
      </div>
    );
  }

  destroy(): void {
    this.locatorRadius.stop();

    for (const s of this.subs) {
      s.destroy();
    }

    super.destroy();
  }
}
