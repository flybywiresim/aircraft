// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import {
  Consumer,
  ConsumerSubject,
  DebounceTimer,
  EventBus,
  HEvent,
  MappedSubscribable,
  NodeReference,
  Subscription,
} from '@microsoft/msfs-sdk';
import { EfisSide } from '@flybywiresim/fbw-sdk';
import { KccuSimVars } from '../SimVarTypes';

export type KccuDisplay = 'MFD' | 'ND';

export type KeyBusEvents = Record<`keyEvent${EfisSide}`, string> &
  Record<`kccuFocus${EfisSide}`, KccuDisplay> &
  Record<`ndListOpen${EfisSide}`, boolean>;

/** Uncached, so that a field opened later cannot receive a stale key */
export function publishKey(bus: EventBus, side: EfisSide, key: string): void {
  bus.getPublisher<KeyBusEvents>().pub(`keyEvent${side}`, key, false, false);
}

export function keyEvents(bus: EventBus, side: EfisSide): Consumer<string> {
  return bus.getSubscriber<KeyBusEvents>().on(`keyEvent${side}`);
}

// H-event names cannot contain these characters, and ESC2 is the cursor control device's ESC key
const H_EVENT_KEYS: Partial<Record<string, string>> = { SP: ' ', SLASH: '/', DOT: '.', ESC2: 'ESC' };

const CCD_KEYS = new Set(['ESC2', 'KBD', 'REWIND', 'FORWARD']);

export class HEventKeyPublisher {
  private readonly sub: Subscription;

  constructor(bus: EventBus, prefix: string, side: EfisSide, accepts?: (key: string) => boolean) {
    const sidePrefix = `${prefix}_${side}_`;

    this.sub = bus
      .getSubscriber<HEvent>()
      .on('hEvent')
      .handle((eventName) => {
        if (!eventName.startsWith(sidePrefix)) {
          return;
        }

        const key = eventName.substring(sidePrefix.length);
        if (accepts?.(key) ?? true) {
          publishKey(bus, side, H_EVENT_KEYS[key] ?? key);
        }
      });
  }

  public destroy(): void {
    this.sub.destroy();
  }
}

// MSFS provides no KeyboardEvent.key, and sends Backspace only as keydown and Enter, Escape and characters as keypress
const KEYDOWN_KEYS: Partial<Record<number, string>> = {
  [KeyCode.KEY_BACK_SPACE]: 'BACKSPACE',
  // MSFS 2024 does not send Tab or the arrow keys to cockpit screens, but may do so in future
  [KeyCode.KEY_TAB]: 'TAB',
  [KeyCode.KEY_LEFT]: 'LEFT',
  [KeyCode.KEY_UP]: 'UP',
  [KeyCode.KEY_RIGHT]: 'RIGHT',
  [KeyCode.KEY_DOWN]: 'DOWN',
};

const KEYPRESS_KEYS: Partial<Record<number, string>> = {
  [KeyCode.KEY_ENTER]: 'ENT',
  [KeyCode.KEY_ESCAPE]: 'ESC',
};

export class PcKeyboardPublisher {
  constructor(
    private readonly display: HTMLElement,
    private readonly bus: EventBus,
    private readonly side: EfisSide,
    private readonly accepts?: (key: string) => boolean,
  ) {
    display.addEventListener('keydown', this.onKeyDown);
    display.addEventListener('keypress', this.onKeyPress);
  }

  public destroy(): void {
    this.display.removeEventListener('keydown', this.onKeyDown);
    this.display.removeEventListener('keypress', this.onKeyPress);
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => this.publish(e, KEYDOWN_KEYS[e.keyCode]);

  private readonly onKeyPress = (e: KeyboardEvent): void => {
    const typed = String.fromCharCode(e.keyCode);
    // Many keyboard layouts produce a comma from the numeric keypad's decimal key
    const character = typed === ',' ? '.' : typed.toUpperCase();
    const printable = e.keyCode >= 32 && e.keyCode < 127;
    this.publish(e, KEYPRESS_KEYS[e.keyCode] ?? (printable ? character : undefined));
  };

  // Ignored keys are not cancelled, so MSFS still handles them
  private publish(e: KeyboardEvent, key: string | undefined): void {
    if (key !== undefined && (this.accepts?.(key) ?? true)) {
      e.preventDefault();
      publishKey(this.bus, this.side, key);
    }
  }
}

// Whether fields capture the PC keyboard from MSFS whilst being edited
export enum InteractionMode {
  KeyboardOn,
  KeyboardOff,
}

export class Kccu {
  public readonly kbdOn: ConsumerSubject<boolean>;

  public readonly interactionMode: MappedSubscribable<InteractionMode>;

  public readonly ccdOn: ConsumerSubject<boolean>;

  private readonly topic: `kccuFocus${EfisSide}`;

  private readonly kccuKeys: HEventKeyPublisher;

  private readonly focusSub: Subscription;

  private pcKeys?: PcKeyboardPublisher;

  private focusedDisplay: KccuDisplay | null = null;

  constructor(
    private readonly bus: EventBus,
    private readonly side: EfisSide,
    private readonly name: KccuDisplay,
    private readonly display: NodeReference<HTMLElement>,
  ) {
    const sub = bus.getSubscriber<KccuSimVars & KeyBusEvents>();
    this.kbdOn = ConsumerSubject.create(sub.on(`kccuKbdOn${side}`).whenChanged(), true);
    this.interactionMode = this.kbdOn.map((on) => (on ? InteractionMode.KeyboardOn : InteractionMode.KeyboardOff));
    this.ccdOn = ConsumerSubject.create(sub.on(`kccuCcdOn${side}`).whenChanged(), true);
    this.topic = `kccuFocus${side}`;
    this.kccuKeys = new HEventKeyPublisher(bus, 'A32NX_KCCU', side, this.accepts);
    // A side's KCCU keys reach both its MFD and ND, so focusing one ends any edit or open list on the other
    this.focusSub = sub.on(this.topic).handle((focused) => {
      this.focusedDisplay = focused;
      if (focused !== name) {
        this.blur();
      }
    });
  }

  /** Call once the display has rendered */
  public init(): void {
    const display = this.display.instance;
    this.pcKeys = new PcKeyboardPublisher(display, this.bus, this.side, this.accepts);
    display.addEventListener('focus', this.onFocus, true);
    display.addEventListener('mousedown', this.onPress, true);
  }

  public destroy(): void {
    this.kccuKeys.destroy();
    this.pcKeys?.destroy();
    this.focusSub.destroy();
    this.display.getOrDefault()?.removeEventListener('focus', this.onFocus, true);
    this.display.getOrDefault()?.removeEventListener('mousedown', this.onPress, true);
    this.interactionMode.destroy();
    this.kbdOn.destroy();
    this.ccdOn.destroy();
  }

  private readonly accepts = (key: string): boolean => (CCD_KEYS.has(key) ? this.ccdOn : this.kbdOn).get();

  // Synchronised events reach every instrument, so one is sent only when focus moves from the other display
  private readonly onFocus = (): void => {
    if (this.focusedDisplay !== this.name) {
      this.bus.getPublisher<KeyBusEvents>().pub(this.topic, this.name, true, false);
    }
  };

  // Both MFDs share one document, so a press on one does not move focus from the other, except to a field or list
  private readonly onPress = (e: MouseEvent): void => {
    const focused = document.activeElement;
    if (focused !== null && focused !== document.body && !this.display.instance.contains(focused)) {
      e.preventDefault();
    }
  };

  private blur(): void {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && this.display.getOrDefault()?.contains(focused)) {
      focused.blur();
    }
  }
}

/** Each FOCUS_INPUT_FIELD requires exactly one UNFOCUS_INPUT_FIELD, or MSFS may retain the keyboard indefinitely */
export class SimKeyboardFocus {
  private static focusedId: string | null = null;

  private static escapePressed = false;

  private static awaitingEscapeRelease = false;

  private static readonly handBackTimer = new DebounceTimer();

  public static focus(id: string, defaultValue: unknown): void {
    // Registered on the window, so Escape is seen before it ends the edit and keys still arrive after the field blurs
    window.addEventListener('keypress', SimKeyboardFocus.onKeyPress, true);

    SimKeyboardFocus.giveBack();
    Coherent.trigger('FOCUS_INPUT_FIELD', id, '', '', defaultValue, false);
    SimKeyboardFocus.focusedId = id;
    // Fallback in case the field never ends its edit
    SimKeyboardFocus.handBackTimer.schedule(SimKeyboardFocus.giveBack, 20_000);
  }

  public static unfocus(id: string): void {
    if (id !== SimKeyboardFocus.focusedId) {
      return;
    }

    if (SimKeyboardFocus.escapePressed) {
      // MSFS opens its pause menu on Escape release, which instruments cannot detect, so the hand-back waits for it
      SimKeyboardFocus.awaitingEscapeRelease = true;
      SimKeyboardFocus.handBackTimer.schedule(SimKeyboardFocus.giveBack, 250);
    } else {
      SimKeyboardFocus.giveBack();
    }
  }

  private static giveBack(): void {
    SimKeyboardFocus.handBackTimer.clear();
    SimKeyboardFocus.awaitingEscapeRelease = false;
    if (SimKeyboardFocus.focusedId !== null) {
      Coherent.trigger('UNFOCUS_INPUT_FIELD', SimKeyboardFocus.focusedId);
      SimKeyboardFocus.focusedId = null;
    }
  }

  private static onKeyPress(e: KeyboardEvent): void {
    // A new key press indicates that Escape has been released
    if (SimKeyboardFocus.awaitingEscapeRelease) {
      SimKeyboardFocus.giveBack();
    }

    if (e.keyCode === KeyCode.KEY_ESCAPE) {
      SimKeyboardFocus.escapePressed = true;
      setTimeout(() => {
        SimKeyboardFocus.escapePressed = false;
      });
    }
  }
}
