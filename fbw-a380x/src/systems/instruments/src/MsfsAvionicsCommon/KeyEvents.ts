// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { Consumer, EventBus } from '@microsoft/msfs-sdk';
import { EfisSide } from '@flybywiresim/fbw-sdk';

export enum Key {
  Ent = 'ENT',
  Esc = 'ESC',
  Backspace = 'BACKSPACE',
  Tab = 'TAB',
  PlusMinus = 'PLUSMINUS',
  ClrInfo = 'CLRINFO',
  Up = 'UP',
  Down = 'DOWN',
  Left = 'LEFT',
  Right = 'RIGHT',
  WheelUp = 'WHEEL_UP',
  WheelDown = 'WHEEL_DOWN',
  Kbd = 'KBD',
  Rewind = 'REWIND',
  Forward = 'FORWARD',
  Nd = 'ND',
  Mailbox = 'MAILBOX',
  Dir = 'DIR',
  Perf = 'PERF',
  Init = 'INIT',
  Navaid = 'NAVAID',
  Fpln = 'FPLN',
  Dest = 'DEST',
  SecIndex = 'SECINDEX',
  Surv = 'SURV',
  Atccom = 'ATCCOM',
}

export enum KeySource {
  Kccu = 'KCCU',
  PcKeyboard = 'PC_KEYBOARD',
}

export enum KeyUse {
  Entry = 'ENTRY',
  List = 'LIST',
}

const USED_KEYS: Record<KeyUse, ReadonlySet<string>> = {
  [KeyUse.Entry]: new Set<string>([Key.Ent, Key.Esc, Key.Backspace, Key.PlusMinus, Key.WheelUp, Key.WheelDown]),
  [KeyUse.List]: new Set<string>([Key.Up, Key.Down, Key.Ent, Key.Esc, Key.WheelUp, Key.WheelDown]),
};

export function isEntryCharacter(key: string): boolean {
  return /^[A-Za-z0-9 ./+-]$/.test(key);
}

export function usesKey(uses: readonly KeyUse[], key: string): boolean {
  return uses.some((use) => USED_KEYS[use].has(key) || (use === KeyUse.Entry && isEntryCharacter(key)));
}

export function listStep(key: string): -1 | 1 | undefined {
  return key === Key.Up || key === Key.WheelUp ? -1 : key === Key.Down || key === Key.WheelDown ? 1 : undefined;
}

// A key's source is null when a display ends an edit itself.
export type KeyEvents = Record<`key_event_${EfisSide}`, string> & Record<`key_source_${EfisSide}`, KeySource | null>;

/** Publishes a key uncached, as the bus replays cached events to new subscribers. */
export function publishKey(bus: EventBus, side: EfisSide, key: string, source: KeySource | null): void {
  const publisher = bus.getPublisher<KeyEvents>();
  publisher.pub(`key_source_${side}`, source, false, false); // Before the key, as its handlers read the source.
  publisher.pub(`key_event_${side}`, key, false, false);
}

export function cancelEdit(bus: EventBus, side: EfisSide): void {
  publishKey(bus, side, Key.Esc, null);
}

export function keyEvents(bus: EventBus, side: EfisSide): Consumer<string> {
  return bus.getSubscriber<KeyEvents>().on(`key_event_${side}`);
}
