// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { EventBus } from '@microsoft/msfs-sdk';
import { Key, KeySource, publishKey } from '../KeyEvents';
import { DisplayFocus } from '../DisplayFocus';

export class PcKeyboardPublisher {
  // KeyCode is a simulator global absent in tests; field initialisers defer evaluation.
  private readonly keydownKeys: Partial<Record<number, string>> = {
    [KeyCode.KEY_BACK_SPACE]: Key.Backspace,
    // INOP: Arrow and TAB inputs not currently supported by simulator.
    [KeyCode.KEY_TAB]: Key.Tab,
    [KeyCode.KEY_LEFT]: Key.Left,
    [KeyCode.KEY_UP]: Key.Up,
    [KeyCode.KEY_RIGHT]: Key.Right,
    [KeyCode.KEY_DOWN]: Key.Down,
  };

  private readonly keypressKeys: Partial<Record<number, string>> = {
    [KeyCode.KEY_ENTER]: Key.Ent,
  };

  constructor(private readonly bus: EventBus) {
    document.addEventListener('keydown', this.onKeyDown);
    document.addEventListener('keypress', this.onKeyPress);
  }

  public destroy(): void {
    document.removeEventListener('keydown', this.onKeyDown);
    document.removeEventListener('keypress', this.onKeyPress);
  }

  // The simulator provides no KeyboardEvent.key; Backspace arrives only as keydown.
  private readonly onKeyDown = (e: KeyboardEvent): void => this.publish(e, this.keydownKeys[e.keyCode]);

  private readonly onKeyPress = (e: KeyboardEvent): void => {
    const typed = String.fromCharCode(e.keyCode);
    // Many keyboard layouts produce a comma from the numeric keypad's decimal key.
    const character = typed === ',' ? '.' : typed.toUpperCase();
    const printable = e.keyCode >= 32 && e.keyCode < 127;
    this.publish(e, this.keypressKeys[e.keyCode] ?? (printable ? character : undefined));
  };

  // The simulator still handles an ignored key, as it is not cancelled.
  private publish(e: KeyboardEvent, key: string | undefined): void {
    // A CTRL or ALT chord belongs to the simulator, though AltGr sets both.
    const chord = e.metaKey || e.ctrlKey !== e.altKey;
    const target = e.target;
    if (key === undefined || chord || !(target instanceof Element)) {
      return;
    }

    const display = DisplayFocus.of(target);
    if (display?.takeKey(target, key)) {
      e.preventDefault();
      publishKey(this.bus, display.side, key, KeySource.PcKeyboard);
    }
  }
}
