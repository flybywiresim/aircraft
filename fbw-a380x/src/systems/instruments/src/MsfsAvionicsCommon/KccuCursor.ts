//  Copyright (c) 2027 FlyByWire Simulations
//  SPDX-License-Identifier: GPL-3.0

import {
  ConsumerSubject,
  EventBus,
  MappedSubject,
  MappedSubscribable,
  NodeReference,
  Subject,
  Subscribable,
  SubscribableMapFunctions,
  Subscription,
} from '@microsoft/msfs-sdk';
import { EfisSide, NXDataStore } from '@flybywiresim/fbw-sdk';
import { Key, KeyEvents, keyEvents, KeySource, publishKey } from './KeyEvents';
import { KccuEvents } from './providers/KccuPublisher';
import { DisplayFocus, DisplayName, focusedWithin, InteractionMode } from './DisplayFocus';
import { DropdownListNavigation, HIGHLIGHT_MOVED } from './DropdownListNavigation';
import { ENTRY_VALIDATED } from './UiWidgets/InputField';
import { MouseCursor } from './UiWidgets/MouseCursor';
import {
  activate,
  centreOf,
  focusedField,
  frameOf,
  hasOpenDialog,
  initialFocus,
  isArrow,
  isBeneathDialog,
  isEntryField,
  isField,
  isTarget,
  liesAt,
  nearestInDirection,
  nearestVisible,
  targetAt,
  targetAtPoint,
  widgetNext,
} from './CursorNavigation';

export type CursorDisplay = Exclude<DisplayName, 'OIT'>;

export type KccuCursorEvents = Record<`kccu_cursor_${EfisSide}`, CursorDisplay> & {
  /** The PC mouse acts for the last-used KCCU. */
  kccu_mouse: EfisSide;
};

export interface KccuCursorOptions {
  readonly displayUnitOn: Subscribable<boolean>;
  readonly pageKeys?: ReadonlySet<string>;
  readonly actionKeys?: ReadonlySet<string>;
  /** Lets a page (e.g. F-PLN) claim the KCCU arrow keys and wheel; true prevents the KCCU's own move or scroll. */
  readonly kccuNavigationHandler?: (key: Key) => boolean;
  readonly dual?: MailboxKccus;
  readonly panning?: () => boolean;
}

const DISPLAYS_LEFT_TO_RIGHT: Record<EfisSide, readonly CursorDisplay[]> = {
  L: ['ND', 'MFD', 'MAILBOX'],
  R: ['MAILBOX', 'MFD', 'ND'],
};
const NAVIGATION_STEPS: Partial<Record<string, number>> = { [Key.Rewind]: -1, [Key.Forward]: 1 };

const OTHER_SIDE: Record<EfisSide, EfisSide> = { L: 'R', R: 'L' };

const CURSOR_CLASS = 'has-cursor';

function isWheel(key: string): key is Key.WheelUp | Key.WheelDown {
  return key === Key.WheelUp || key === Key.WheelDown;
}

// FIXME Use a shared scroll controller, rather than a DOM lookup and click of the page's scroll buttons.
function scrollPage(display: HTMLElement, direction: 'up' | 'down', from: { x: number; y: number }): void {
  const button = nearestVisible(display, `[data-page-scroll="${direction}"]`, (candidate) => {
    const { x, y } = centreOf(candidate.getBoundingClientRect());
    return Math.hypot(x - from.x, y - from.y);
  });
  button?.dispatchEvent(new Event('click'));
}

/** Renders and handles the relevant pilot side's KCCU cursor and keys on one display. */
export class KccuCursor {
  private readonly interactionMode: MappedSubscribable<InteractionMode>;

  // Power
  public readonly ccdOn: ConsumerSubject<boolean>;
  private readonly kbdOn: ConsumerSubject<boolean>;

  // Cursor location
  public readonly hasCursor: MappedSubscribable<boolean>;
  private readonly shown: MappedSubscribable<boolean>;
  private readonly cursorDisplay: ConsumerSubject<CursorDisplay>;
  private readonly autoCursorSwitching = NXDataStore.getSetting('CONFIG_A380X_AUTO_CURSOR_SWITCHING');

  // Input sources
  private readonly keySource: ConsumerSubject<KeySource | null>;
  public readonly lastMouseKccu: ConsumerSubject<EfisSide>;
  private mouseKccu?: Subscribable<EfisSide | null>; // Null whilst every CCD that reaches this display is off.
  private displayFocus?: DisplayFocus;
  private readonly subs: Subscription[] = [];

  // Cursor state
  private cursorWidget: HTMLElement | null = null;
  private cursorPosition: { x: number; y: number };
  private highlighted: HTMLElement | null = null;
  // The F-PLN page may replace its lines beneath the cursor.
  private readonly removalWatch = new MutationObserver(() => {
    if (!this.highlighted?.isConnected) {
      this.draw();
    }
  });

  // State between events
  private widgetBeingValidated: HTMLElement | null = null;
  private followsMouse = false;
  private mousePosition: { x: number; y: number } | null = null;
  private redrawTimer?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly bus: EventBus,
    private readonly side: EfisSide,
    private readonly displayName: CursorDisplay,
    private readonly display: NodeReference<HTMLElement>,
    private readonly cursor: NodeReference<MouseCursor>,
    private readonly options: KccuCursorOptions,
  ) {
    const sub = bus.getSubscriber<KccuEvents & KccuCursorEvents & KeyEvents>();
    this.kbdOn = ConsumerSubject.create(sub.on(`kccu_kbd_available_${side}`).whenChanged(), true);
    this.ccdOn = ConsumerSubject.create(sub.on(`kccu_ccd_available_${side}`).whenChanged(), true);
    this.cursorDisplay = ConsumerSubject.create(sub.on(`kccu_cursor_${side}`), 'MFD');
    this.keySource = ConsumerSubject.create(sub.on(`key_source_${side}`), null);
    this.lastMouseKccu = ConsumerSubject.create<EfisSide>(sub.on('kccu_mouse'), 'L');
    const displayCentres = {
      MFD: { L: { x: 384, y: 512 }, R: { x: 1262, y: 512 } }[side],
      ND: { x: 384, y: 512 },
      MAILBOX: { x: 384, y: 896 },
    };
    this.cursorPosition = displayCentres[displayName];
    this.hasCursor = this.cursorDisplay.map((display) => display === displayName);
    this.shown = MappedSubject.create(SubscribableMapFunctions.and(), this.hasCursor, options.displayUnitOn);
    this.interactionMode = MappedSubject.create(
      ([kbdOn, hasCursor, displayUnitOn]) =>
        kbdOn && hasCursor && displayUnitOn ? InteractionMode.KeyboardOn : InteractionMode.KeyboardOff,
      this.kbdOn,
      this.hasCursor,
      options.displayUnitOn,
    );
    this.subs.push(this.kbdOn, this.ccdOn, this.cursorDisplay, this.keySource, this.lastMouseKccu);
    this.subs.push(this.hasCursor, this.shown, this.interactionMode);
    this.subs.push(keyEvents(bus, side).handle(this.onKey)); // The KCCU must receive each key before any widget.
    this.subs.push(sub.on(`kccu_key_pressed_${side}`).handle(this.onKccuKey));
  }

  public init(): void {
    const display = this.display.instance;
    this.displayFocus = new DisplayFocus(
      this.bus,
      this.displayName,
      this.side,
      display,
      this.interactionMode,
      this.mouseActs,
      this.isActive,
    );
    display.addEventListener('mousedown', this.onMouse, true);
    display.addEventListener('mousemove', this.onMouse);
    display.addEventListener(ENTRY_VALIDATED, this.onEntryValidated, true);
    display.addEventListener(HIGHLIGHT_MOVED, this.onHighlightMoved, true);
    display.addEventListener('focus', this.draw, true);
    display.addEventListener('blur', this.onBlur, true);
    this.mouseKccu = this.options.dual?.mouseKccu ?? this.ccdOn.map((on) => (on ? this.side : null));
    this.subs.push(
      this.mouseKccu.sub((kccu) => display.classList.toggle('ccd-off', kccu === null), true),
      this.shown.sub(this.draw),
      this.hasCursor.sub((hasCursor) => {
        if (!hasCursor) {
          this.displayFocus?.release();
        }
      }),
    );
  }

  public onPageShown(): void {
    const display = this.display.getOrDefault();
    // The FMC opens the first officer's DUPLICATE NAMES on the captain's MFD.
    if (display && this.hasCursor.get() && (!hasOpenDialog(display) || display.querySelector('.validating'))) {
      this.moveCursorTo(display, initialFocus(display));
      this.draw();
    }
  }

  public onMapLabelsMoved(): void {
    const display = this.display.instance;
    if (this.isDrawn(display) && !DropdownListNavigation.isOpenWithin(display)) {
      if (this.cursorWidget && !liesAt(this.cursorWidget, this.cursorPosition)) {
        this.cursorWidget = null;
      }
      this.highlight(this.target(display));
    }
  }

  public destroy(): void {
    clearTimeout(this.redrawTimer);
    this.removalWatch.disconnect();
    this.subs.forEach((sub) => sub.destroy());
    this.displayFocus?.destroy();
    const display = this.display.getOrDefault();
    display?.removeEventListener('mousedown', this.onMouse, true);
    display?.removeEventListener('mousemove', this.onMouse);
    display?.removeEventListener(ENTRY_VALIDATED, this.onEntryValidated, true);
    display?.removeEventListener(HIGHLIGHT_MOVED, this.onHighlightMoved, true);
    display?.removeEventListener('focus', this.draw, true);
    display?.removeEventListener('blur', this.onBlur, true);
  }

  private readonly accepts = (key: string): boolean =>
    this.options.displayUnitOn.get() &&
    (this.hasCursor.get() || this.options.actionKeys?.has(key) || this.destination(key) === this.displayName);

  private readonly mouseActs = (): boolean => this.options.displayUnitOn.get() && this.mouseKccu?.get() === this.side;

  private readonly isActive = (): boolean => (this.options.dual?.activeKccu.get() ?? this.side) === this.side;

  private use(): void {
    this.options.dual?.use(this.side);
  }

  private destination(key: string): CursorDisplay | undefined {
    const step = NAVIGATION_STEPS[key];
    if (step === undefined) {
      return this.options.pageKeys?.has(key) ? this.displayName : undefined;
    }

    const displays = DISPLAYS_LEFT_TO_RIGHT[this.side];
    return displays[displays.indexOf(this.cursorDisplay.get()) + step];
  }

  private takeCursor(): void {
    if (!this.hasCursor.get()) {
      this.bus.getPublisher<KccuCursorEvents>().pub(`kccu_cursor_${this.side}`, this.displayName, true, true);
      this.cursor.getOrDefault()?.locate();
    }
  }

  private takeMouse(): void {
    if (this.lastMouseKccu.get() !== this.side) {
      this.bus.getPublisher<KccuCursorEvents>().pub('kccu_mouse', this.side, true, true);
    }
  }

  private target(display: HTMLElement): HTMLElement | null {
    if (!this.cursorWidget || !isTarget(this.cursorWidget, display)) {
      this.cursorWidget = targetAtPoint(display, this.cursorPosition) ?? null;
    }
    return this.cursorWidget;
  }

  private readonly onKccuKey = (key: string): void => {
    if (this.accepts(key)) {
      this.takeMouse();
      publishKey(this.bus, this.side, key, KeySource.Kccu);
    }
  };

  private readonly onKey = (key: string): void => {
    const fromPilot = this.keySource.get() !== null;
    if (fromPilot) {
      this.use();
      this.followsMouse = false;
    }
    const display = this.display.getOrDefault();
    if (display) {
      this.actOnKey(display, key);
      if (fromPilot) {
        this.draw();
      }
    }
  };

  private actOnKey(display: HTMLElement, key: string): void {
    if (this.destination(key) === this.displayName) {
      this.takeCursor();
      return;
    }

    if (!this.hasCursor.get()) {
      return;
    }

    if (key === Key.Ent) {
      this.widgetBeingValidated = focusedWithin(display) ?? this.widgetBeingValidated;
    }

    if (DropdownListNavigation.handleFocusedKey(display, key)) {
      return;
    }

    if (key === Key.Ent) {
      const widget = this.target(display);
      if (widget && !focusedField(display)) {
        const opener = this.entryBeneathDialog(display);
        this.displayFocus?.press();
        DropdownListNavigation.startsOnFirstOption = true;
        activate(widget);
        if (!isField(widget) && !DropdownListNavigation.isOpenWithin(display)) {
          this.widgetBeingValidated = opener ?? widget;
          // Closing a dialog returns the cursor to the widget that opened it.
          this.moveCursorTo(display, widgetNext(display, widget) ?? opener);
        }
      }
    } else if (isArrow(key) || isWheel(key)) {
      if (this.displayFocus?.focusedWidgetUses(key)) {
        return;
      }

      if (!focusedField(display) && !hasOpenDialog(display) && this.options.kccuNavigationHandler?.(key)) {
        return;
      }

      if (isWheel(key)) {
        scrollPage(display, key === Key.WheelUp ? 'up' : 'down', this.cursorPosition);
      } else {
        this.move(display, key);
      }
    }
  }

  private readonly onMouse = (e: MouseEvent): void => {
    if (this.mouseKccu?.get() === null) {
      e.preventDefault(); // With the CCD off, a press must neither move the focus nor close a list.
    }
    const repeated =
      e.type === 'mousemove' && e.clientX === this.mousePosition?.x && e.clientY === this.mousePosition.y;
    this.mousePosition = { x: e.clientX, y: e.clientY };
    const bringsCursor = e.type === 'mousedown' || this.autoCursorSwitching.get();
    if (this.mouseActs() && !repeated && (this.hasCursor.get() || bringsCursor)) {
      this.use();
      this.takeMouse();
      this.takeCursor();
      this.followsMouse = true;
      DropdownListNavigation.startsOnFirstOption = false;
      this.widgetBeingValidated = this.entryBeneathDialog(this.display.instance);
      this.cursorWidget = e.target instanceof Element ? targetAt(e.target, this.display.instance) : null;
      const cursorMoved = e.clientX !== this.cursorPosition.x || e.clientY !== this.cursorPosition.y;
      this.cursorPosition = { x: e.clientX, y: e.clientY };
      this.highlight(this.cursorWidget);
      const cursor = this.cursor.getOrDefault();
      if (this.options.panning?.()) {
        cursor?.hide();
      } else if (cursorMoved) {
        cursor?.moveTo(e.clientX, e.clientY);
      }
    }
  };

  private readonly onEntryValidated = (e: Event): void => {
    const widget = this.widgetBeingValidated;
    if (widget?.contains(e.target as Node) && this.hasCursor.get()) {
      this.moveCursorTo(this.display.instance, widgetNext(this.display.instance, widget));
    }
  };

  private readonly onHighlightMoved = (): void => {
    const option = DropdownListNavigation.highlightedWithin(this.display.instance);
    if (option && !this.followsMouse) {
      this.cursorWidget = null;
      this.cursorPosition = centreOf(option.getBoundingClientRect());
    }
    this.draw();
  };

  private readonly onBlur = (): void => {
    this.redrawTimer = setTimeout(this.draw);
  };

  private move(display: HTMLElement, key: string): void {
    const widget = this.target(display);
    const { x, y } = this.cursorPosition;
    const from = widget ? frameOf(widget).getBoundingClientRect() : { left: x, right: x, top: y, bottom: y };
    this.moveCursorTo(display, nearestInDirection(display, from, key));
  }

  // The choice in a dialog completes the entry beneath it.
  private entryBeneathDialog(display: HTMLElement): HTMLElement | null {
    const entry = this.widgetBeingValidated;
    return entry && isBeneathDialog(entry, display) ? entry : null;
  }

  private moveCursorTo(display: HTMLElement, widget: HTMLElement | null | undefined): void {
    if (!widget || !isTarget(widget, display) || this.followsMouse) {
      return;
    }

    this.cursorWidget = widget;
    this.cursorPosition = centreOf(frameOf(widget).getBoundingClientRect());
    if (widget !== this.widgetBeingValidated) {
      this.widgetBeingValidated = this.entryBeneathDialog(display);
    }
    this.displayFocus?.release();
    this.draw();
  }

  private isDrawn(display: HTMLElement): boolean {
    const field = focusedField(display);
    return this.shown.get() && !(field && isEntryField(field)); // On the aircraft, an edit hides the cursor.
  }

  public readonly draw = (): void => {
    const display = this.display.instance;
    if (this.isDrawn(display)) {
      // FIXME Cursor should not appear on dropdown lists with a scrollbar.
      this.cursor.getOrDefault()?.moveTo(this.cursorPosition.x, this.cursorPosition.y);
      const listOpen = DropdownListNavigation.isOpenWithin(display);
      this.highlight(this.isActive() && !listOpen ? this.target(display) : null);
    } else {
      this.highlight(null);
      this.cursor.getOrDefault()?.hide();
    }
  };

  private highlight(widget: HTMLElement | null): void {
    const frame = widget && frameOf(widget);
    if (frame !== this.highlighted) {
      this.highlighted?.classList.remove(CURSOR_CLASS);
      this.highlighted = frame;
      this.highlighted?.classList.add(CURSOR_CLASS);
      this.removalWatch.disconnect();
      for (let node = frame?.parentElement; node; node = node.parentElement) {
        this.removalWatch.observe(node, { childList: true });
      }
    }
  }
}

/** The SD's mailbox may share either KCCU's cursor, however only the last-used one is active. */
export class MailboxKccus {
  private readonly lastUsedKccu = Subject.create<EfisSide>('L');
  public readonly activeKccu: MappedSubscribable<EfisSide>;
  public readonly cursorActive: Record<EfisSide, MappedSubscribable<boolean>>;
  public readonly mouseKccu: MappedSubscribable<EfisSide | null>;
  private readonly kccus: Record<EfisSide, KccuCursor>;
  private activeKccuSub?: Subscription;

  constructor(
    bus: EventBus,
    display: NodeReference<HTMLElement>,
    cursors: Record<EfisSide, NodeReference<MouseCursor>>,
    displayUnitOn: Subscribable<boolean>,
  ) {
    const options = { dual: this, displayUnitOn, pageKeys: new Set([Key.Mailbox]) };
    this.kccus = {
      L: new KccuCursor(bus, 'L', 'MAILBOX', display, cursors.L, options),
      R: new KccuCursor(bus, 'R', 'MAILBOX', display, cursors.R, options),
    };
    this.activeKccu = MappedSubject.create(
      ([lastUsed, hasCursorL, hasCursorR]) => (hasCursorL === hasCursorR ? lastUsed : hasCursorL ? 'L' : 'R'),
      this.lastUsedKccu,
      this.kccus.L.hasCursor,
      this.kccus.R.hasCursor,
    );
    this.cursorActive = {
      L: this.activeKccu.map((active) => active === 'L'),
      R: this.activeKccu.map((active) => active === 'R'),
    };
    this.mouseKccu = MappedSubject.create(
      ([lastMouse, ccdOnL, ccdOnR]) => {
        const ccdOn: Record<EfisSide, boolean> = { L: ccdOnL, R: ccdOnR };
        return [lastMouse, OTHER_SIDE[lastMouse]].find((side) => ccdOn[side]) ?? null;
      },
      this.kccus.L.lastMouseKccu,
      this.kccus.L.ccdOn,
      this.kccus.R.ccdOn,
    );
  }

  public use(side: EfisSide): void {
    this.lastUsedKccu.set(side);
  }

  public init(): void {
    this.kccus.L.init();
    this.kccus.R.init();
    // Remove the inactive cursor's highlight first, as both cursors may be positioned over the same widget.
    this.activeKccuSub = this.activeKccu.sub((active) => {
      this.kccus[OTHER_SIDE[active]].draw();
      this.kccus[active].draw();
    });
  }

  public destroy(): void {
    this.activeKccuSub?.destroy();
    this.mouseKccu.destroy();
    this.cursorActive.L.destroy();
    this.cursorActive.R.destroy();
    this.activeKccu.destroy();
    this.kccus.L.destroy();
    this.kccus.R.destroy();
  }
}
