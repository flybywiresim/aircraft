//  Copyright (c) 2026 FlyByWire Simulations
//  SPDX-License-Identifier: GPL-3.0

import {
  ConsumerSubject,
  EventBus,
  MappedSubject,
  MappedSubscribable,
  NodeReference,
  Subject,
  Subscribable,
  Subscription,
} from '@microsoft/msfs-sdk';
import { EfisSide } from '@flybywiresim/fbw-sdk';
import { KccuSimVars } from '../SimVarTypes';
import { HEventKeyPublisher, Key, keyEvents, PcKeyboardPublisher } from './KeyBus';
import { DisplayFocus, InteractionMode, KccuDisplay } from './DisplayFocus';
import { DropdownListNavigation, HIGHLIGHT_MOVED } from '../UiWidgets/DropdownListNavigation';
import { MouseCursor } from '../UiWidgets/MouseCursor';
import {
  activate,
  centreOf,
  ENTRY_VALIDATED,
  focusedField,
  frameOf,
  hasOpenDialog,
  isArrow,
  isButton,
  isEntryField,
  isTarget,
  isWheel,
  nearestInDirection,
  nextFocus,
  scrollPage,
  targetAt,
} from '../UiWidgets/CursorNavigation';

export type KccuEvents = Record<`kccuCursor${EfisSide}`, KccuDisplay>;

export interface KccuOptions {
  /** Whether the display unit is on, because a display unit that is off receives neither the cursor nor keys */
  readonly displayUnitOn: Subscribable<boolean>;
  /** Keys that act on this display wherever the cursor is, such as the MFD's page keys */
  readonly shortcutKeys?: ReadonlySet<string>;
  /** The displayed page receives the arrow and wheel keys first if it has no edit, and returns true if it used the key */
  readonly kccuNavigationHandler?: (key: string) => boolean;
  /** Both KCCUs, on a display that both reach */
  readonly pair?: KccuPair;
  /** Whether the mouse pans the display's map, such as the OANS map, which hides the cursor */
  readonly panning?: () => boolean;
}

// The CCD's keys as the device names them: ESC2 is its ESC before the bus translates it
const CCD_KEYS = new Set(['ESC2', Key.KBD, Key.REWIND, Key.FORWARD, Key.WHEEL_UP, Key.WHEEL_DOWN]);

// Each KCCU's displays from left to right
const DISPLAYS: Record<EfisSide, readonly KccuDisplay[]> = { L: ['ND', 'MFD', 'MAILBOX'], R: ['MAILBOX', 'MFD', 'ND'] };

// REWIND and FORWARD move the cursor to the display on the left or right
const NAVIGATION_STEPS: Partial<Record<string, number>> = { [Key.REWIND]: -1, [Key.FORWARD]: 1 };

const DISPLAY_KEYS: Partial<Record<string, KccuDisplay>> = { [Key.ND]: 'ND', [Key.MAILBOX]: 'MAILBOX' };

const OTHER_SIDE: Record<EfisSide, EfisSide> = { L: 'R', R: 'L' };

const CURSOR_CLASS = 'kccu-cursor';

/** One side's KCCU on one of the displays that it reaches */
export class Kccu {
  /** Whether this display's fields and lists receive keyboard keys. This needs the keyboard, the display unit and the cursor here. */
  public readonly interactionMode: MappedSubscribable<InteractionMode>;

  /** Whether the cursor control device is switched on and powered */
  public readonly ccdOn: ConsumerSubject<boolean>;

  /** Whether the keyboard is switched on and powered */
  private readonly kbdOn: ConsumerSubject<boolean>;

  /** Whether the side's cursor is on this display, without which an edit or open list here receives no keys */
  public readonly hasCursor: MappedSubscribable<boolean>;

  private readonly cursorDisplay: ConsumerSubject<KccuDisplay>;

  private readonly kccuKeys: HEventKeyPublisher;

  private readonly subs: Subscription[] = [];

  private pcKeys?: PcKeyboardPublisher;

  private displayFocus?: DisplayFocus;

  private item: HTMLElement | null = null;

  private point: { x: number; y: number } | null = null;

  private highlighted: HTMLElement | null = null;

  // The field that ENT validates, from which the cursor moves on if the pilot does not move it first
  private validating: HTMLElement | null = null;

  // Whether the current key came from the PC keyboard, whose ESC alone passes over an item
  private fromPcKeyboard = false;

  constructor(
    private readonly bus: EventBus,
    private readonly side: EfisSide,
    private readonly name: KccuDisplay,
    private readonly display: NodeReference<HTMLElement>,
    private readonly cursor: NodeReference<MouseCursor>,
    private readonly options: KccuOptions,
  ) {
    const sub = bus.getSubscriber<KccuSimVars & KccuEvents>();
    this.kbdOn = ConsumerSubject.create(sub.on(`kccuKbdAvail${side}`).whenChanged(), true);
    this.ccdOn = ConsumerSubject.create(sub.on(`kccuCcdAvail${side}`).whenChanged(), true);
    this.cursorDisplay = ConsumerSubject.create(sub.on(`kccuCursor${side}`), 'MFD');
    this.hasCursor = this.cursorDisplay.map((display) => display === name);
    this.interactionMode = MappedSubject.create(
      ([kbdOn, hasCursor, displayUnitOn]) =>
        kbdOn && hasCursor && displayUnitOn ? InteractionMode.KeyboardOn : InteractionMode.KeyboardOff,
      this.kbdOn,
      this.hasCursor,
      options.displayUnitOn,
    );
    this.subs.push(this.kbdOn, this.ccdOn, this.cursorDisplay, this.hasCursor, this.interactionMode);
    this.kccuKeys = new HEventKeyPublisher(bus, 'A32NX_KCCU', side, this.onDeviceKey);
    // The KCCU subscribes before any widget exists, so that it receives each key before a field or list acts on it
    this.subs.push(keyEvents(bus, side).handle(this.onKey));
  }

  /** Call this after the display renders */
  public init(): void {
    const display = this.display.instance;
    this.pcKeys = new PcKeyboardPublisher(display, this.bus, this.side, this.onPcKey);
    this.displayFocus = new DisplayFocus(
      this.bus,
      this.name,
      this.side,
      display,
      this.interactionMode,
      this.mouseActs,
      this.isActive,
    );
    // A press puts the cursor where it occurs, as the CCD's validation key does
    display.addEventListener('mousedown', this.onMouse, true);
    display.addEventListener('mousemove', this.onMouse);
    display.addEventListener(ENTRY_VALIDATED, this.onEntryValidated, true);
    display.addEventListener(HIGHLIGHT_MOVED, this.onHighlightMoved, true);
    display.addEventListener('focus', this.onFieldFocus, true);
    this.subs.push(
      this.hasCursor.sub((hasCursor) => {
        if (hasCursor) {
          this.cursor.getOrDefault()?.locate();
        } else {
          this.highlight(null);
          this.cursor.getOrDefault()?.hide();
        }
      }),
    );

    if (this.options.pair) {
      this.subs.push(
        this.options.pair.activeSide.sub(() => {
          if (!this.isActive()) {
            this.highlight(null);
          }
        }),
      );
    }
  }

  /** Moves the side's cursor to this display, as the page keys do to the MFD */
  public takeCursor(): void {
    this.moveCursorHere();
    this.show(this.display.instance);
  }

  /** Call this after the display shows a new page */
  public onPageShown(): void {
    const display = this.display.getOrDefault();
    if (display && this.hasCursor.get()) {
      this.moveOn(display);
    }
  }

  public destroy(): void {
    this.subs.forEach((sub) => sub.destroy());
    this.kccuKeys.destroy();
    this.pcKeys?.destroy();
    this.displayFocus?.destroy();
    const display = this.display.getOrDefault();
    display?.removeEventListener('mousedown', this.onMouse, true);
    display?.removeEventListener('mousemove', this.onMouse);
    display?.removeEventListener(ENTRY_VALIDATED, this.onEntryValidated, true);
    display?.removeEventListener(HIGHLIGHT_MOVED, this.onHighlightMoved, true);
    display?.removeEventListener('focus', this.onFieldFocus, true);
  }

  // The KCCU acts only on the display that has its cursor, except for keys such as the page keys
  private readonly accepts = (key: string): boolean =>
    this.options.displayUnitOn.get() &&
    (this.hasCursor.get() || this.options.shortcutKeys?.has(key) || this.destination(key) === this.name) &&
    (CCD_KEYS.has(key) ? this.ccdOn : this.kbdOn).get();

  // The mouse replaces the trackball of the KCCU that operates the display, whilst the KCCU's CCD is on
  private readonly mouseActs = (): boolean =>
    this.options.displayUnitOn.get() &&
    (this.options.pair ? this.options.pair.mouseSide.get() === this.side : this.ccdOn.get());

  // Only the active KCCU operates a display that both reach
  private readonly isActive = (): boolean => (this.options.pair?.activeSide.get() ?? this.side) === this.side;

  private use(): void {
    this.options.pair?.lastUsedSide.set(this.side);
  }

  private destination(key: string): KccuDisplay | undefined {
    const step = NAVIGATION_STEPS[key];
    if (step === undefined) {
      return DISPLAY_KEYS[key];
    }

    const displays = DISPLAYS[this.side];
    return displays[displays.indexOf(this.cursorDisplay.get()) + step];
  }

  private moveCursorHere(): void {
    // The KCCU publishes only on arrival, so that a mouse move does not send a synchronised event
    if (!this.hasCursor.get()) {
      this.bus.getPublisher<KccuEvents>().pub(`kccuCursor${this.side}`, this.name, true, true);
    }
  }

  private target(display: HTMLElement): HTMLElement | null {
    return this.item && isTarget(this.item, display) ? this.item : null;
  }

  // The cursor reappears when the pilot uses a key, but not for an ESC sent to cancel an edit
  private readonly onDeviceKey = (key: string): boolean => {
    if (!this.accepts(key)) {
      return false;
    }

    this.use();
    const display = this.display.getOrDefault();
    // A key that moves the cursor to another display shows it there instead
    if (display && this.hasCursor.get() && this.destination(key) === undefined) {
      this.show(display);
    }
    return true;
  };

  private readonly onPcKey = (key: string): boolean => {
    this.fromPcKeyboard = this.isActive() && this.onDeviceKey(key);
    return this.fromPcKeyboard;
  };

  private readonly onKey = (key: string): void => {
    const fromPcKeyboard = this.fromPcKeyboard;
    this.fromPcKeyboard = false;
    const display = this.display.getOrDefault();
    if (!display) {
      return;
    }

    if (this.destination(key) === this.name) {
      this.takeCursor();
      return;
    }

    if (!this.hasCursor.get()) {
      return;
    }

    if (DropdownListNavigation.handleFocusedKey(display, key)) {
      return;
    }

    if (key === Key.ENT) {
      // ENT edits or presses the item under the cursor, but during an edit, the field validates its own entry
      const field = focusedField(display);
      const item = this.target(display);
      if (field) {
        this.validating = field;
      } else if (item) {
        DropdownListNavigation.startOnFirstOption(item);
        activate(item);
        // After a press, a button moves the cursor on, as a confirmed entry does, if the press opens no list
        if (isButton(item) && !DropdownListNavigation.isOpenWithin(display)) {
          this.moveOn(display, item);
        }
      }
    } else if (key === Key.ESC) {
      // Any ESC ends the hold, also an ESC that a page change sends to cancel edits
      this.releaseKeyboard();
      // The PC's ESC passes over an item that has no edit, because MSFS does not send PC arrow keys to the display
      if (fromPcKeyboard && !focusedField(display) && this.item) {
        this.moveOn(display, this.item);
      }
    } else if (isArrow(key) || isWheel(key)) {
      // An open option list uses UP, DOWN and the wheel itself
      if ((key === Key.UP || key === Key.DOWN || isWheel(key)) && DropdownListNavigation.isOpenWithin(display)) {
        return;
      }

      const field = focusedField(display);
      const handler = this.options.kccuNavigationHandler;
      if (handler !== undefined && !field && !hasOpenDialog(display) && handler(key)) {
        return;
      }

      if (isArrow(key)) {
        this.move(display, key);
      } else if (!field) {
        scrollPage(display, key, this.position(display));
      }
    }
  };

  // The mouse moves the cursor as the trackball does
  private readonly onMouse = (e: MouseEvent): void => {
    if (this.mouseActs()) {
      this.use();
      // MSFS also sends the display the PC keys that the pilot types elsewhere, so the hold ends when the mouse moves
      this.releaseKeyboard();
      this.validating = null;
      this.item = e.target instanceof Element ? targetAt(e.target) : null;
      this.point = { x: e.clientX, y: e.clientY };
      this.moveCursorHere();
      this.highlight(this.item);
      const cursor = this.cursor.getOrDefault();
      if (this.options.panning?.()) {
        cursor?.hide();
      } else {
        cursor?.moveTo(e.clientX, e.clientY);
      }
    }
  };

  private readonly onEntryValidated = (e: Event): void => {
    const field = this.validating;
    if (field && e.target === field && this.hasCursor.get()) {
      this.moveOn(this.display.instance, field);
    }
  };

  private readonly onHighlightMoved = (): void => {
    if (this.hasCursor.get() && this.isActive()) {
      this.show(this.display.instance);
    }
  };

  // A field receives the focus only when ENT or a click starts an edit, so the cursor disappears then
  private readonly onFieldFocus = (): void => {
    if (this.isActive() && this.editingText(this.display.instance)) {
      this.cursor.getOrDefault()?.hide();
    }
  };

  private moveOn(display: HTMLElement, from?: HTMLElement): void {
    const next = nextFocus(display, from);
    if (next) {
      this.enter(display, next);
    }
  }

  private move(display: HTMLElement, key: string): void {
    const item = this.target(display);
    const { x, y } = this.position(display);
    const from = item ? frameOf(item).getBoundingClientRect() : { left: x, right: x, top: y, bottom: y };
    const target = nearestInDirection(display, from, key);
    if (target) {
      this.enter(display, target);
    }
  }

  private enter(display: HTMLElement, item: HTMLElement): void {
    this.item = item;
    this.point = centreOf(frameOf(item).getBoundingClientRect());
    this.validating = null;
    // The cursor discards any edit or open list that it leaves, so that a field it passes retains its value
    this.displayFocus?.release();
    this.show(display);
    // The display holds the focus, so that PC ENT and ESC reach the item
    this.displayFocus?.hold(display);
  }

  private releaseKeyboard(): void {
    const display = this.display.getOrDefault();
    if (display) {
      this.displayFocus?.unhold(display);
    }
  }

  private position(display: HTMLElement): { x: number; y: number } {
    return this.point ?? centreOf(display.getBoundingClientRect());
  }

  private show(display: HTMLElement): void {
    // The KCCU drops an item that left with its page, so that the garbage collector can free the page
    if (this.item && !this.item.isConnected) {
      this.item = null;
    }

    // The KCCU reads the layout before the cursor moves, because a read after the move causes a new layout
    const option = DropdownListNavigation.highlightedWithin(display);
    const target = option ? null : this.target(display);
    const { x, y } = option ? centreOf(option.getBoundingClientRect()) : this.position(display);
    this.highlight(this.isActive() ? target : null);
    if (this.editingText(display)) {
      this.cursor.getOrDefault()?.hide();
    } else {
      this.cursor.getOrDefault()?.moveTo(x, y);
    }
  }

  // The cursor disappears during an edit in an entry field, as on the aircraft. An open option list retains the cursor.
  private editingText(display: HTMLElement): boolean {
    const field = focusedField(display);
    return field !== null && isEntryField(field);
  }

  private highlight(item: HTMLElement | null): void {
    const frame = item && frameOf(item);
    if (frame !== this.highlighted) {
      this.highlighted?.classList.remove(CURSOR_CLASS);
      this.highlighted = frame;
      this.highlighted?.classList.add(CURSOR_CLASS);
    }
  }
}

/** Both KCCUs on the display that both reach, the SD mailbox, which one KCCU operates at a time */
export class KccuPair {
  public readonly lastUsedSide = Subject.create<EfisSide>('L');

  /** The active side, which is the only side with its cursor on the display, or if not, the last side to use it */
  public readonly activeSide: MappedSubscribable<EfisSide>;

  public readonly cursorActive: Record<EfisSide, MappedSubscribable<boolean>>;

  /** The side for which the mouse acts: the active side, or the other whilst the active side's CCD is off */
  public readonly mouseSide: MappedSubscribable<EfisSide | null>;

  private readonly kccus: Record<EfisSide, Kccu>;

  constructor(
    bus: EventBus,
    display: NodeReference<HTMLElement>,
    cursors: Record<EfisSide, NodeReference<MouseCursor>>,
    displayUnitOn: Subscribable<boolean>,
  ) {
    this.kccus = {
      L: new Kccu(bus, 'L', 'MAILBOX', display, cursors.L, { pair: this, displayUnitOn }),
      R: new Kccu(bus, 'R', 'MAILBOX', display, cursors.R, { pair: this, displayUnitOn }),
    };
    this.activeSide = MappedSubject.create(
      ([lastUsed, hasCursorL, hasCursorR]) => (hasCursorL === hasCursorR ? lastUsed : hasCursorL ? 'L' : 'R'),
      this.lastUsedSide,
      this.kccus.L.hasCursor,
      this.kccus.R.hasCursor,
    );
    this.cursorActive = {
      L: this.activeSide.map((active) => active === 'L'),
      R: this.activeSide.map((active) => active === 'R'),
    };
    this.mouseSide = MappedSubject.create(
      ([active, ccdOnL, ccdOnR]) => {
        const ccdOn: Record<EfisSide, boolean> = { L: ccdOnL, R: ccdOnR };
        return [active, OTHER_SIDE[active]].find((side) => ccdOn[side]) ?? null;
      },
      this.activeSide,
      this.kccus.L.ccdOn,
      this.kccus.R.ccdOn,
    );
  }

  /** Call this after the display renders */
  public init(): void {
    this.kccus.L.init();
    this.kccus.R.init();
  }

  public destroy(): void {
    this.mouseSide.destroy();
    this.cursorActive.L.destroy();
    this.cursorActive.R.destroy();
    this.activeSide.destroy();
    this.kccus.L.destroy();
    this.kccus.R.destroy();
  }
}
