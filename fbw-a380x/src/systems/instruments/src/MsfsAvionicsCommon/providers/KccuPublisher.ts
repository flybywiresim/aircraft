// Copyright (c) 2027 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { ConsumerSubject, EventBus, HEvent, SimVarPublisher, SimVarValueType } from '@microsoft/msfs-sdk';
import { EfisSide } from '@flybywiresim/fbw-sdk';
import { Key } from '../KeyEvents';

export type KccuEvents = Record<`kccu_key_pressed_${EfisSide}`, string> &
  Record<`kccu_${'kbd' | 'ccd'}_available_${EfisSide}`, boolean>;

// H-events arrive as spelled-out names; ESC2 is the CCD's own escape.
const KEY_NAMES: Partial<Record<string, string>> = { SP: ' ', SLASH: '/', DOT: '.' };
const CCD_KEYS: Partial<Record<string, string>> = {
  ESC2: Key.Esc,
  VALIDATION: Key.Ent,
  KBD: Key.Kbd,
  REWIND: Key.Rewind,
  FORWARD: Key.Forward,
  WHEEL_UP: Key.WheelUp,
  WHEEL_DOWN: Key.WheelDown,
};

export class KccuPublisher extends SimVarPublisher<KccuEvents> {
  constructor(bus: EventBus, side: EfisSide) {
    super(
      [
        [`kccu_kbd_available_${side}`, { name: `L:A32NX_CDS_KCCU_KBD_${side}_AVAIL`, type: SimVarValueType.Bool }],
        [`kccu_ccd_available_${side}`, { name: `L:A32NX_CDS_KCCU_CCD_${side}_AVAIL`, type: SimVarValueType.Bool }],
      ],
      bus,
    );

    const sub = bus.getSubscriber<KccuEvents & HEvent>();
    const kbdOn = ConsumerSubject.create(sub.on(`kccu_kbd_available_${side}`), false);
    const ccdOn = ConsumerSubject.create(sub.on(`kccu_ccd_available_${side}`), false);
    const prefix = `A32NX_KCCU_${side}_`;
    sub.on('hEvent').handle((event) => {
      if (event.startsWith(prefix)) {
        const key = event.substring(prefix.length);
        const ccdKey = CCD_KEYS[key];
        if ((ccdKey === undefined ? kbdOn : ccdOn).get()) {
          this.publisher.pub(`kccu_key_pressed_${side}`, ccdKey ?? KEY_NAMES[key] ?? key, false, false);
        }
      }
    });
  }
}
