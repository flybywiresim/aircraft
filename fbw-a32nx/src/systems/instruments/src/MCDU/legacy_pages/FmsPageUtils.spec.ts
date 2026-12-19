// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { describe, it, expect, vi } from 'vitest';
import { setNotAllowedSlewKeyActions } from './FmsPageUtils';
import { LegacyFmsPageInterface } from '../legacy/LegacyFmsPageInterface';
import { NXSystemMessages } from '../messages/NXSystemMessages';

describe('setNotAllowedSlewKeyActions', () => {
  it('assigns NOT ALLOWED handlers to all four slew keys', () => {
    const setScratchpadMessage = vi.fn();
    const mcdu = {
      onPrevPage: vi.fn(),
      onNextPage: vi.fn(),
      onUp: vi.fn(),
      onDown: vi.fn(),
      setScratchpadMessage,
    } as unknown as LegacyFmsPageInterface;

    setNotAllowedSlewKeyActions(mcdu);

    mcdu.onPrevPage();
    mcdu.onNextPage();
    mcdu.onUp();
    mcdu.onDown();

    expect(setScratchpadMessage).toHaveBeenCalledTimes(4);
    expect(setScratchpadMessage).toHaveBeenNthCalledWith(1, NXSystemMessages.notAllowed);
    expect(setScratchpadMessage).toHaveBeenNthCalledWith(2, NXSystemMessages.notAllowed);
    expect(setScratchpadMessage).toHaveBeenNthCalledWith(3, NXSystemMessages.notAllowed);
    expect(setScratchpadMessage).toHaveBeenNthCalledWith(4, NXSystemMessages.notAllowed);
  });
});
