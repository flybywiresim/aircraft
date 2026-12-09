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
