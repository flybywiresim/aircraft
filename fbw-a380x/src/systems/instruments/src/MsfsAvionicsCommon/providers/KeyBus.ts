// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { Consumer, EventBus, HEvent, Subscription } from '@microsoft/msfs-sdk';
import { EfisSide } from '@flybywiresim/fbw-sdk';
import { SimKeyboardFocus } from './SimKeyboardFocus';

const MODIFIERS = ['CTRL', 'ALT'] as const;

export type KeyModifier = (typeof MODIFIERS)[number];

/** Key names on the bus. A typed character is its upper-case character, and a combination is `${KeyModifier}+${name}`. */
export const Key = {
  ENT: 'ENT',
  ESC: 'ESC',
  BACKSPACE: 'BACKSPACE',
  TAB: 'TAB',
  PLUSMINUS: 'PLUSMINUS',
  CLRINFO: 'CLRINFO',
  UP: 'UP',
  DOWN: 'DOWN',
  LEFT: 'LEFT',
  RIGHT: 'RIGHT',
  WHEEL_UP: 'WHEEL_UP',
  WHEEL_DOWN: 'WHEEL_DOWN',
  KBD: 'KBD',
  REWIND: 'REWIND',
  FORWARD: 'FORWARD',
  ND: 'ND',
  MAILBOX: 'MAILBOX',
  DIR: 'DIR',
  PERF: 'PERF',
  INIT: 'INIT',
  NAVAID: 'NAVAID',
  FPLN: 'FPLN',
  DEST: 'DEST',
  SECINDEX: 'SECINDEX',
  SURV: 'SURV',
  ATCCOM: 'ATCCOM',
} as const;

export type ControlKey = (typeof Key)[keyof typeof Key];

export type KeyBusEvents = Record<`keyEvent${EfisSide}`, string> &
  Record<`keyModifiers${EfisSide}`, readonly KeyModifier[]>;

// A keyboard that cannot press two keys at once latches CTRL and ALT for its next key, such as ALT then F4 for ALT+F4
const latches: Record<EfisSide, Set<KeyModifier>> = { L: new Set(), R: new Set() };

function isModifier(key: string): key is KeyModifier {
  return (MODIFIERS as readonly string[]).includes(key);
}

// Keys are uncached, so that a field that opens later cannot receive an old key
function publish(bus: EventBus, side: EfisSide, key: string): void {
  SimKeyboardFocus.extend();
  bus.getPublisher<KeyBusEvents>().pub(`keyEvent${side}`, key, false, false);
}

/** Publishes a key from a keyboard. CTRL or ALT toggles a latch, and the next key carries the latched modifiers. */
export function publishKey(bus: EventBus, side: EfisSide, key: string): void {
  const latch = latches[side];
  if (isModifier(key)) {
    if (latch.has(key)) {
      latch.delete(key);
    } else {
      latch.add(key);
    }
  } else if (latch.size > 0) {
    publish(bus, side, [...MODIFIERS.filter((modifier) => latch.has(modifier)), key].join('+'));
    latch.clear();
  } else {
    publish(bus, side, key);
    return;
  }

  const modifiers = MODIFIERS.filter((modifier) => latch.has(modifier));
  bus.getPublisher<KeyBusEvents>().pub(`keyModifiers${side}`, modifiers, false, true);
}

/** Sends ESC to cancel an edit or open list, without any modifier that a keyboard has latched */
export function cancelEdit(bus: EventBus, side: EfisSide): void {
  publish(bus, side, Key.ESC);
}

export function keyEvents(bus: EventBus, side: EfisSide): Consumer<string> {
  return bus.getSubscriber<KeyBusEvents>().on(`keyEvent${side}`);
}

// H-event names cannot contain these characters. ESC2 is the ESC key of the cursor control device.
const H_EVENT_KEYS: Partial<Record<string, string>> = { SP: ' ', SLASH: '/', DOT: '.', ESC2: Key.ESC };

/** Publishes the keys of a device whose H-events are named `${prefix}_${side}_${key}` */
export class HEventKeyPublisher {
  private readonly sub: Subscription;

  /** `accepts` runs once per key before publication, with the key as the device names it, such as ESC2 for the CCD's ESC */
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

/** Publishes the PC keys that MSFS sends to `display`. `accepts` runs once per key before publication, with the bus name. */
export class PcKeyboardPublisher {
  // MSFS gives no KeyboardEvent.key. It sends Backspace only as keydown, and Enter, Escape and characters as keypress.
  // The maps are instance fields, because KeyCode is a sim global that a test environment lacks at module load.
  private readonly keydownKeys: Partial<Record<number, string>> = {
    [KeyCode.KEY_BACK_SPACE]: Key.BACKSPACE,
    // MSFS 2024 does not send Tab or the arrow keys to cockpit screens, but a later version can
    [KeyCode.KEY_TAB]: Key.TAB,
    [KeyCode.KEY_LEFT]: Key.LEFT,
    [KeyCode.KEY_UP]: Key.UP,
    [KeyCode.KEY_RIGHT]: Key.RIGHT,
    [KeyCode.KEY_DOWN]: Key.DOWN,
  };

  private readonly keypressKeys: Partial<Record<number, string>> = {
    [KeyCode.KEY_ENTER]: Key.ENT,
    [KeyCode.KEY_ESCAPE]: Key.ESC,
  };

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

  private readonly onKeyDown = (e: KeyboardEvent): void => this.publish(e, this.keydownKeys[e.keyCode]);

  private readonly onKeyPress = (e: KeyboardEvent): void => {
    const typed = String.fromCharCode(e.keyCode);
    // Many keyboard layouts produce a comma from the numeric keypad's decimal key
    const character = typed === ',' ? '.' : typed.toUpperCase();
    const printable = e.keyCode >= 32 && e.keyCode < 127;
    this.publish(e, this.keypressKeys[e.keyCode] ?? (printable ? character : undefined));
  };

  // The publisher does not cancel a key that it ignores, so MSFS still handles the key
  private publish(e: KeyboardEvent, key: string | undefined): void {
    if (key !== undefined && (this.accepts?.(key) ?? true)) {
      e.preventDefault();
      publishKey(this.bus, this.side, key);
    }
  }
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

