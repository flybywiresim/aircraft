// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { EventBus, SetSubject, Subscribable, SubscribableSet, Subscription } from '@microsoft/msfs-sdk';
import { EfisSide } from '@flybywiresim/fbw-sdk';
import { Key, keyEvents, KeySource, publishKey } from '../MsfsAvionicsCommon/KeyEvents';
import { DisplayFocus, InteractionMode } from '../MsfsAvionicsCommon/DisplayFocus';
import { focusNextField } from '../MsfsAvionicsCommon/CursorNavigation';
import { DropdownListNavigation } from '../MsfsAvionicsCommon/DropdownListNavigation';

const MODIFIERS: readonly string[] = ['CTRL', 'ALT', 'SHIFT'];

/** Handles the relevant pilot side's keys on one OIT, from any keyboard. */
export class OitKeyboard {
  private readonly latch = SetSubject.create<string>(); // On-screen keys cannot be clicked simultaneously.

  public readonly latchedModifiers: SubscribableSet<string> = this.latch;

  private readonly displayFocus: DisplayFocus;

  private readonly keys: Subscription;

  constructor(
    private readonly bus: EventBus,
    private readonly side: EfisSide,
    root: HTMLElement,
    private readonly interactionMode: Subscribable<InteractionMode>,
  ) {
    this.displayFocus = new DisplayFocus(bus, 'OIT', side, root, interactionMode);
    this.keys = keyEvents(bus, side).handle((key) => {
      if (!DropdownListNavigation.handleFocusedKey(root, key) && key === Key.Tab) {
        focusNextField(root);
      }
    });
  }

  public press(key: string, source: KeySource): void {
    if (this.interactionMode.get() !== InteractionMode.KeyboardOn) {
      return;
    }

    if (MODIFIERS.includes(key)) {
      this.latch.toggle(key);
      return;
    }

    // The keyboard already shifts a character typed under SHIFT alone (e.g. !, not SHIFT+!).
    const shiftedCharacter = key.length === 1 && this.latch.get().size === 1 && this.latch.has('SHIFT');
    const modifiers = shiftedCharacter ? [] : MODIFIERS.filter((modifier) => this.latch.has(modifier));
    this.latch.clear();
    publishKey(this.bus, this.side, [...modifiers, key].join('+'), source);
  }

  public destroy(): void {
    this.keys.destroy();
    this.displayFocus.destroy();
  }
}
