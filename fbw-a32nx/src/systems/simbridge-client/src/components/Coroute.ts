// @ts-strict-ignore
// Copyright (c) 2022-2026 FlyByWire Simulations
// SPDX-License-Identifier: GPL-3.0

import { NXDataStore, ViewListenerUtils } from '@flybywiresim/fbw-sdk';
import { fetchWithTimeout, getSimBridgeUrl } from '../common';
import { CoRouteDto } from '../Coroute/coroute';
import { ClientState } from './ClientState';

type coRouteCall<T extends CoRouteDto | CoRouteDto[]> = {
  success: boolean;
  data: T;
};

// Must match `REQUEST_EVENT`/`RESPONSE_EVENT` in
// fbw-a32nx/src/wasm/coroute/a32nx_coroute_wasm/src/lib.rs.
const REQUEST_EVENT = 'A32NX_COROUTE_REQUEST';
const RESPONSE_EVENT = 'A32NX_COROUTE_RESPONSE';
const RESPONSE_TIMEOUT = 2000;

interface CoRouteWasmResponse {
  requestId: string;
  ok: boolean;
  route?: CoRouteDto;
  routes?: CoRouteDto[];
  count?: number;
  error?: string;
}

type PendingRequest = {
  resolve: (response: CoRouteWasmResponse) => void;
  reject: (error: Error) => void;
};

let nextRequestId = 0;
const pendingRequests = new Map<string, PendingRequest>();
let listenerReady: Promise<void> | null = null;

/**
 * Whether to read CoRoutes from this aircraft's own WASM module (see `fbw-a32nx/src/wasm/coroute`)
 * instead of from SimBridge. Toggled in the EFB under Settings -> Sim Options -> "Use Native
 * Company Route Loading". Off by default while this is experimental: existing SimBridge users see
 * no behaviour change unless they opt in.
 */
function isNativeCoRouteEnabled(): boolean {
  return NXDataStore.getLegacy('CONFIG_COROUTE_USE_NATIVE', '0') === '1';
}

/**
 * Lazily subscribes, once per session, to the CoRoute WASM module's response event on the MSFS
 * Commbus (the same bus `FailuresOrchestrator` already uses for `FBW_FAILURE_UPDATE`).
 */
function ensureListener(): Promise<void> {
  if (!listenerReady) {
    listenerReady = ViewListenerUtils.getListener('JS_LISTENER_COMM_BUS').then((commBusListener) => {
      commBusListener.on(RESPONSE_EVENT, (payload: string) => {
        let response: CoRouteWasmResponse;
        try {
          response = JSON.parse(payload);
        } catch {
          return;
        }
        const pending = pendingRequests.get(response.requestId);
        if (pending) {
          pendingRequests.delete(response.requestId);
          pending.resolve(response);
        }
      });
    });
  }
  return listenerReady;
}

/**
 * Sends a request to the CoRoute WASM module and resolves with its matching response, correlated
 * by `requestId`. Rejects if the module doesn't answer within `RESPONSE_TIMEOUT`, e.g. because the
 * aircraft hasn't finished loading yet.
 */
function callCoRouteWasmModule(payload: Record<string, unknown>): Promise<CoRouteWasmResponse> {
  const requestId = `${Date.now()}-${nextRequestId++}`;

  return ensureListener().then(
    () =>
      new Promise<CoRouteWasmResponse>((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingRequests.delete(requestId);
          reject(new Error('Timed out waiting for the CoRoute WASM module.'));
        }, RESPONSE_TIMEOUT);

        pendingRequests.set(requestId, {
          resolve: (response) => {
            clearTimeout(timer);
            resolve(response);
          },
          reject,
        });

        Coherent.call('COMM_BUS_WASM_CALLBACK', REQUEST_EVENT, JSON.stringify({ ...payload, requestId }));
      }),
  );
}

/**
 * Class responsible for retrieving data related to company routes.
 *
 * Reads either from SimBridge (`apps/server/src/coRoute`), as it always has, or from this
 * aircraft's own WASM module (`fbw-a32nx/src/wasm/coroute`, ported from that same SimBridge
 * module) when "Use Native Company Route Loading" is enabled in the EFB.
 */
export class CompanyRoute {
  /**
   * Used to retrieve a given company route
   * @param route The routename in question
   * @returns Returns the CoRoute DTO
   */
  public static async getCoRoute(route: String): Promise<coRouteCall<CoRouteDto>> {
    if (!route) {
      throw new Error('No Company route provided');
    }

    if (isNativeCoRouteEnabled()) {
      const response = await callCoRouteWasmModule({ kind: 'getForRteNum', rteNum: route });
      if (response.ok && response.route) {
        return {
          success: true,
          data: response.route,
        };
      }
      return {
        success: false,
        data: null,
      };
    }

    if (!ClientState.getInstance().isConnected()) {
      throw new Error('SimBridge is not connected.');
    }

    const response = await fetchWithTimeout(`${getSimBridgeUrl()}/api/v1/coroute?rteNum=${route}`);
    if (response.ok) {
      return {
        success: true,
        data: (await response.json()) as CoRouteDto,
      };
    }

    return {
      success: false,
      data: null,
    };
  }

  /**
   * Used to retrieve a list of company routes for a given origin and dest
   * @param origin the origin
   * @param dest the destination
   * @returns Returns a list of CoRoute DTOs
   */
  public static async getRouteList(origin: String, dest: String): Promise<coRouteCall<CoRouteDto[]>> {
    if (!origin || !dest) {
      throw new Error('Origin or Destination missing');
    }

    if (isNativeCoRouteEnabled()) {
      const response = await callCoRouteWasmModule({ kind: 'getRouteList', origin, destination: dest });
      if (response.ok && response.routes) {
        const filteredData = response.routes.filter((value) => value.name.length < 10);
        return {
          success: true,
          data: filteredData,
        };
      }
      return {
        success: false,
        data: null,
      };
    }

    if (!ClientState.getInstance().isConnected()) {
      throw new Error('SimBridge is not connected.');
    }

    const response = await fetchWithTimeout(
      `${getSimBridgeUrl()}/api/v1/coroute/list?origin=${origin}&destination=${dest}`,
    );
    if (response.ok) {
      const filteredData = ((await response.json()) as CoRouteDto[]).filter((value) => value.name.length < 10);
      return {
        success: true,
        data: filteredData,
      };
    }

    return {
      success: false,
      data: null,
    };
  }
}
