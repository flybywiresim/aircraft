import { describe, expect, it, vi } from 'vitest';
import { A320_Neo_CDU_MainDisplay } from './A320_Neo_CDU_MainDisplay';
import { NXSystemMessages } from '../messages/NXSystemMessages';

describe('MCDU page keys', () => {
  it('reports inactive ATSU page keys while allowing assigned actions', () => {
    const mcdu = {
      activeSystem: 'ATSU',
      onUnload: vi.fn(),
      setTitle: vi.fn(),
      setPageCurrent: vi.fn(),
      setPageCount: vi.fn(),
      setLabel: vi.fn(),
      setLine: vi.fn(),
      setScratchpadMessage: vi.fn(),
      page: { Current: 1, MenuPage: 2, Clear: 0 },
      setArrows: vi.fn(),
      tryDeleteTimeout: vi.fn(),
    } as unknown as A320_Neo_CDU_MainDisplay;

    mcdu.clearDisplay = A320_Neo_CDU_MainDisplay.prototype.clearDisplay;
    mcdu.clearDisplay();
    mcdu.onPrevPage();
    mcdu.onNextPage();
    expect(mcdu.setScratchpadMessage).toHaveBeenCalledTimes(2);
    expect(mcdu.setScratchpadMessage).toHaveBeenCalledWith(NXSystemMessages.keyNotActive);

    const action = vi.fn();
    mcdu.onNextPage = action;
    mcdu.onNextPage();
    expect(action).toHaveBeenCalledOnce();
    expect(mcdu.setScratchpadMessage).toHaveBeenCalledTimes(2);
  });
});
