// Copyright (c) 2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { EventBus, GameStateProvider, SimVarValueType } from '@microsoft/msfs-sdk';
import { GPUControlEvents, GPUManagement } from './GPUManagement';
import { NXDataStore } from './persistence';

/**
 * Sets up GPU management at a stand without MSFS ground power and waits until it accepts GPU toggles.
 * @param gpuDoorIndex the aircraft's GPU interaction point
 * @param numberOfGPUs the number of external power connections on the aircraft
 * @param isExtPowerAlwaysAvailable whether external power is always available
 * @returns the event bus of the GPU management, and a spy on the simvar writes made after the setup
 */
async function setupAtUnpoweredStand(gpuDoorIndex: number, numberOfGPUs: number, isExtPowerAlwaysAvailable: boolean) {
  vi.spyOn(SimVar, 'GetSimVarValue').mockImplementation((name: string) => (name === 'E:IS AIRCRAFT' ? 1 : 0));
  const setSimVarValue = vi.spyOn(SimVar, 'SetSimVarValue').mockResolvedValue(undefined);

  const bus = new EventBus();
  const gpuManagement = new GPUManagement(bus, gpuDoorIndex, numberOfGPUs);

  gpuManagement.init();
  gpuManagement.onUpdate();
  await vi.waitUntil(() => GameStateProvider.get().get() === GameState.ingame);
  await new Promise((resolve) => setTimeout(resolve));
  gpuManagement.onUpdate();
  NXDataStore.getSetting('CONFIG_EXT_PWR_ALWAYS_AVAILABLE').set(isExtPowerAlwaysAvailable);
  setSimVarValue.mockClear();

  return { bus, setSimVarValue };
}

describe.each([
  { aircraft: 'A32NX', gpuDoorIndex: 8, numberOfGPUs: 1 },
  { aircraft: 'A380X', gpuDoorIndex: 19, numberOfGPUs: 4 },
])('GPUManagement ($aircraft)', ({ gpuDoorIndex, numberOfGPUs }) => {
  beforeAll(() => {
    (globalThis as any).GameState = { mainmenu: 0, loading: 1, briefing: 2, ingame: 3 };
    document.body.setAttribute('gamestate', 'ingame');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('connects external power immediately at an unpowered stand when external power is always available', async () => {
    const { bus, setSimVarValue } = await setupAtUnpoweredStand(gpuDoorIndex, numberOfGPUs, true);

    bus.getPublisher<GPUControlEvents>().pub('gpu_toggle', true);

    for (let index = 1; index <= numberOfGPUs; index++) {
      expect(setSimVarValue).toHaveBeenCalledWith(`L:A32NX_EXT_PWR_AVAIL:${index}`, SimVarValueType.Bool, true);
    }
    expect(setSimVarValue).not.toHaveBeenCalledWith('K:REQUEST_POWER_SUPPLY', expect.anything(), expect.anything());
  });

  it('requests the MSFS GPU at an unpowered stand when external power is not always available', async () => {
    const { bus, setSimVarValue } = await setupAtUnpoweredStand(gpuDoorIndex, numberOfGPUs, false);

    bus.getPublisher<GPUControlEvents>().pub('gpu_toggle', true);

    expect(setSimVarValue).toHaveBeenCalledTimes(1);
    expect(setSimVarValue).toHaveBeenCalledWith('K:REQUEST_POWER_SUPPLY', 'Bool', true);
  });
});
