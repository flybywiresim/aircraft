// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { LegacyFmsPageInterface } from '../legacy/LegacyFmsPageInterface';
import { NXSystemMessages } from '../messages/NXSystemMessages';

/**
 * Assigns a "NOT ALLOWED" scratchpad message handler to all slew keys (prev/next page, up/down).
 * Should be called right after `mcdu.clearDisplay()` before setting any page-specific slew key handlers.
 * @param mcdu page to assign the default slew key actions to
 */
export function setNotAllowedSlewKeyActions(mcdu: LegacyFmsPageInterface): void {
  const notAllowed = () => mcdu.setScratchpadMessage(NXSystemMessages.notAllowed);
  mcdu.onPrevPage = notAllowed;
  mcdu.onNextPage = notAllowed;
  mcdu.onUp = notAllowed;
  mcdu.onDown = notAllowed;
}
