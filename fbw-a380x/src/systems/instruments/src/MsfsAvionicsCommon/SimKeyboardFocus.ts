// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { DebounceTimer } from '@microsoft/msfs-sdk';

/** Each FOCUS_INPUT_FIELD requires one UNFOCUS_INPUT_FIELD, or MSFS may retain the keyboard. */
export class SimKeyboardFocus {
  private static focusedId: string | null = null;

  private static defaultValue: unknown;

  private static owner: Element | null = null;

  private static captured = false;

  private static readonly handBackTimer = new DebounceTimer();

  public static focus(id: string, defaultValue: unknown, owner: Element): void {
    SimKeyboardFocus.giveBack();
    SimKeyboardFocus.focusedId = id;
    SimKeyboardFocus.defaultValue = defaultValue;
    SimKeyboardFocus.owner = owner;
    SimKeyboardFocus.capture();
  }

  public static extend(display: Element): void {
    if (SimKeyboardFocus.owner !== null && display.contains(SimKeyboardFocus.owner)) {
      SimKeyboardFocus.capture();
    }
  }

  public static unfocus(id: string): void {
    if (id !== SimKeyboardFocus.focusedId) {
      return;
    }

    SimKeyboardFocus.giveBack();
  }

  private static capture(): void {
    const id = SimKeyboardFocus.focusedId;
    if (id !== null) {
      if (!SimKeyboardFocus.captured) {
        Coherent.trigger('FOCUS_INPUT_FIELD', id, '', '', SimKeyboardFocus.defaultValue, false);
        SimKeyboardFocus.captured = true;
      }
      SimKeyboardFocus.handBackTimer.schedule(SimKeyboardFocus.release, 20_000); // Hands the keyboard back when idle.
    }
  }

  private static giveBack(): void {
    SimKeyboardFocus.handBackTimer.clear();
    SimKeyboardFocus.release();
    SimKeyboardFocus.focusedId = null;
    SimKeyboardFocus.owner = null;
  }

  private static release(): void {
    if (SimKeyboardFocus.captured) {
      Coherent.trigger('UNFOCUS_INPUT_FIELD', SimKeyboardFocus.focusedId);
      SimKeyboardFocus.captured = false;
    }
  }
}
