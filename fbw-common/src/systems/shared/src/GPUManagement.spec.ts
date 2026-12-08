// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { EventBus, GameStateProvider, SimVarValueType } from '@microsoft/msfs-sdk';
import { GPUControlEvents, GPUManagement } from './GPUManagement';

const A32NX_GPU_DOOR_INDEX = 8;

/**
 * Creates a single-GPU management at a stand without MSFS ground power and waits until it accepts GPU toggles.
 * @param isExtPowerAlwaysAvailable whether external power is always available
 * @returns the event bus of the GPU management, and a spy on the simvar writes made after the setup
 */
async function setupAtUnpoweredStand(isExtPowerAlwaysAvailable: boolean) {
  vi.spyOn(SimVar, 'GetSimVarValue').mockImplementation((name: string) => (name === 'E:IS AIRCRAFT' ? 1 : 0));
  const setSimVarValue = vi.spyOn(SimVar, 'SetSimVarValue').mockResolvedValue(undefined);

  const bus = new EventBus();
  const gpuManagement = new GPUManagement(bus, A32NX_GPU_DOOR_INDEX, 1, () => isExtPowerAlwaysAvailable);

  gpuManagement.init();
  gpuManagement.onUpdate();
  await vi.waitUntil(() => GameStateProvider.get().get() === GameState.ingame);
  await new Promise((resolve) => setTimeout(resolve));
  gpuManagement.onUpdate();
  setSimVarValue.mockClear();

  return { bus, setSimVarValue };
}

describe('GPUManagement', () => {
  beforeAll(() => {
    (globalThis as any).GameState = { mainmenu: 0, loading: 1, briefing: 2, ingame: 3 };
    document.body.setAttribute('gamestate', 'ingame');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('connects external power immediately at an unpowered stand when external power is always available', async () => {
    const { bus, setSimVarValue } = await setupAtUnpoweredStand(true);

    bus.getPublisher<GPUControlEvents>().pub('gpu_toggle', true);

    expect(setSimVarValue).toHaveBeenCalledWith('L:A32NX_EXT_PWR_AVAIL:1', SimVarValueType.Bool, true);
    expect(setSimVarValue).not.toHaveBeenCalledWith('K:REQUEST_POWER_SUPPLY', expect.anything(), expect.anything());
  });

  it('requests the MSFS GPU at an unpowered stand when external power is not always available', async () => {
    const { bus, setSimVarValue } = await setupAtUnpoweredStand(false);

    bus.getPublisher<GPUControlEvents>().pub('gpu_toggle', true);

    expect(setSimVarValue).toHaveBeenCalledWith('K:REQUEST_POWER_SUPPLY', 'Bool', true);
    expect(setSimVarValue).not.toHaveBeenCalledWith('L:A32NX_EXT_PWR_AVAIL:1', expect.anything(), true);
  });
});
