// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { DebounceTimer } from '@microsoft/msfs-sdk';

/** Each FOCUS_INPUT_FIELD needs exactly one UNFOCUS_INPUT_FIELD, or MSFS can retain the keyboard indefinitely */
export class SimKeyboardFocus {
  private static focusedId: string | null = null;

  private static defaultValue: unknown;

  private static captured = false;

  private static escapePressed = false;

  private static awaitingEscapeRelease = false;

  private static readonly handBackTimer = new DebounceTimer();

  public static focus(id: string, defaultValue: unknown): void {
    // A listener on the window sees Escape before the edit ends, and sees keys after the field blurs
    window.addEventListener('keypress', SimKeyboardFocus.onKeyPress, true);

    SimKeyboardFocus.giveBack();
    SimKeyboardFocus.focusedId = id;
    SimKeyboardFocus.defaultValue = defaultValue;
    SimKeyboardFocus.extend();
  }

  /** Captures the keyboard on each key, and returns it to MSFS after 20 s without a key, for an abandoned edit */
  public static extend(): void {
    const id = SimKeyboardFocus.focusedId;
    if (id !== null && !SimKeyboardFocus.awaitingEscapeRelease) {
      if (!SimKeyboardFocus.captured) {
        Coherent.trigger('FOCUS_INPUT_FIELD', id, '', '', SimKeyboardFocus.defaultValue, false);
        SimKeyboardFocus.captured = true;
      }
      SimKeyboardFocus.handBackTimer.schedule(SimKeyboardFocus.release, 20_000);
    }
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
    SimKeyboardFocus.release();
    SimKeyboardFocus.focusedId = null;
  }

  private static release(): void {
    if (SimKeyboardFocus.captured) {
      Coherent.trigger('UNFOCUS_INPUT_FIELD', SimKeyboardFocus.focusedId);
      SimKeyboardFocus.captured = false;
    }
  }

  private static onKeyPress(e: KeyboardEvent): void {
    // A new key press shows that the pilot released Escape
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
