// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { EventBus, Subscribable, Subscription } from '@microsoft/msfs-sdk';
import { EfisSide } from '@flybywiresim/fbw-sdk';
import { cancelEdit } from './KeyBus';
import { SimKeyboardFocus } from './SimKeyboardFocus';

export type KccuDisplay = 'MFD' | 'ND' | 'MAILBOX';

export type FocusDisplay = `${KccuDisplay | 'OIT'}${EfisSide}`;

// Synchronised across instruments, because MSFS sends each PC key to every display
export type DisplayFocusEvents = Record<'displayFocus' | 'displayPress', FocusDisplay>;

// Whether fields capture the PC keyboard from MSFS during an edit
export enum InteractionMode {
  KeyboardOn,
  KeyboardOff,
}

export function focusedWithin(root: Node): HTMLElement | null {
  const focused = document.activeElement;
  return focused instanceof HTMLElement && root.contains(focused) ? focused : null;
}

/** Ends any edit or open list within `root` and discards its entry */
export function releaseWithin(bus: EventBus, side: EfisSide, root: Node): void {
  const focused = focusedWithin(root);
  // The root itself holds the PC keyboard between items, which is not an edit
  if (focused && focused !== root) {
    // ESC discards the entry, but a blur validates it
    cancelEdit(bus, side);
    // An element that ignores ESC must still lose the focus, so that it receives no more keys
    focused.blur();
  }
}

/** Restricts edits and open lists to one display, and ends them when the pilot presses another of their displays */
export class DisplayFocus {
  // Both MFDs share one document, so a widget finds its display by containment
  private static readonly displays: DisplayFocus[] = [];

  /** The operating display that contains `element`, if any, because both KCCUs have one for the SD mailbox */
  public static of(element: Element): DisplayFocus | undefined {
    return DisplayFocus.displays.find((display) => display.element.contains(element) && display.operates());
  }

  /** Ends any edit or open list on another display, then focuses `element` */
  public static focus(element: HTMLElement): void {
    // Both MFDs share one document, so the claim ends the other MFD's edit before a blur can validate it
    DisplayFocus.of(element)?.claim();
    element.focus();
  }

  private readonly name: FocusDisplay;

  private focusedDisplay: FocusDisplay | null = null;

  private held: HTMLElement | null = null;

  private readonly subs: Subscription[];

  constructor(
    private readonly bus: EventBus,
    display: KccuDisplay | 'OIT',
    private readonly side: EfisSide,
    private readonly element: HTMLElement,
    /** Whether the display's fields and lists receive keyboard keys */
    private readonly interactionMode: Subscribable<InteractionMode>,
    /** Whether a press on the display is this pilot's, because both pilots reach the SD mailbox */
    private readonly ownsPress: () => boolean = () => true,
    /** Whether this pilot operates the display, because one pilot at a time operates the SD mailbox */
    private readonly operates: () => boolean = () => true,
  ) {
    this.name = `${display}${side}`;

    const sub = bus.getSubscriber<DisplayFocusEvents>();
    this.subs = [
      // MSFS sends each PC key to every display, so only one display at a time can have an edit
      sub.on('displayFocus').handle((focused) => {
        this.focusedDisplay = focused;
        if (focused !== this.name) {
          this.release();
        }
      }),
      // A press on another display of the same pilot is a click outside. The other pilot's displays are independent.
      sub.on('displayPress').handle((pressed) => {
        if (pressed !== this.name && pressed.endsWith(this.side)) {
          this.release();
        }
      }),
    ];

    // The bubble phase skips a press that the display ignores, such as whilst its CCD is off
    element.addEventListener('mousedown', this.onPress);
    DisplayFocus.displays.push(this);
  }

  /** Ends any edit or open list on the other displays, because one starts on this display */
  public claim(): void {
    // Synchronised events reach every instrument, so the claim sends one only for an edit from another display
    if (this.focusedDisplay !== this.name) {
      this.bus.getPublisher<DisplayFocusEvents>().pub('displayFocus', this.name, true, false);
    }
  }

  /** Ends this pilot's edit or open list on this display and discards its entry */
  public release(): void {
    if (this.operates()) {
      releaseWithin(this.bus, this.side, this.element);
    }
  }

  /** Focuses `element` with this display's PC keyboard until it loses focus, if no other display has focus */
  public hold(element: HTMLElement): void {
    if (this.held === element || this.otherHasFocus()) {
      return;
    }

    element.tabIndex = -1;
    element.focus();
    if (document.activeElement !== element) {
      element.removeAttribute('tabindex');
      return;
    }
    this.held = element;

    // The element receives its display's PC keys, as a field does, so MSFS must not also act on them
    const id = `DisplayFocus-${Utils.generateGUID()}`;
    const keyboard = this.interactionMode.sub((mode) => {
      if (mode === InteractionMode.KeyboardOn) {
        SimKeyboardFocus.focus(id, '');
      } else {
        SimKeyboardFocus.unfocus(id);
      }
    }, true);
    const onBlur = (): void => {
      element.removeEventListener('blur', onBlur);
      element.removeAttribute('tabindex');
      keyboard.destroy();
      SimKeyboardFocus.unfocus(id);
      if (this.held === element) {
        this.held = null;
      }
    };
    element.addEventListener('blur', onBlur);
  }

  public unhold(element: HTMLElement): void {
    if (this.held === element) {
      element.blur();
    }
  }

  public destroy(): void {
    this.held?.blur();
    this.subs.forEach((sub) => sub.destroy());
    this.element.removeEventListener('mousedown', this.onPress);
    DisplayFocus.displays.splice(DisplayFocus.displays.indexOf(this), 1);
  }

  private readonly onPress = (e: MouseEvent): void => {
    if (!this.ownsPress()) {
      return;
    }

    if (this.otherHasFocus()) {
      e.preventDefault();
    }

    this.bus.getPublisher<DisplayFocusEvents>().pub('displayPress', this.name, true, false);
  };

  // Both MFDs share one document, so focus on one MFD ends an edit on the other
  private otherHasFocus(): boolean {
    const focused = document.activeElement;
    return focused !== null && focused !== document.body && !this.element.contains(focused);
  }
}
