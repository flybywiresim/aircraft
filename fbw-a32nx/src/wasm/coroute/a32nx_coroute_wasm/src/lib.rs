// Copyright (c) 2021-2026 FlyByWire Simulations
//
// SPDX-License-Identifier: GPL-3.0

//! Standalone WASM gauge replacing SimBridge's CoRoute HTTP API (`GET /api/v1/coroute`,
//! `/api/v1/coroute/list`, `/api/v1/coroute/length`) with the MSFS Commbus, the same mechanism
//! `systems_wasm`'s failures orchestrator already uses for JS <-> WASM traffic (see
//! `FBW_FAILURE_REQUEST`/`FBW_FAILURE_UPDATE` in `fbw-common/src/wasm/systems/systems_wasm`).
//!
//! JS calls in on `A32NX_COROUTE_REQUEST` via `Coherent.call('COMM_BUS_WASM_CALLBACK', ...)`,
//! this gauge replies on `A32NX_COROUTE_RESPONSE`; both payloads are JSON, correlated by a
//! `requestId` the caller picks. The JS-side client lives at
//! `fbw-a32nx/src/systems/simbridge-client/src/components/Coroute.ts`.

mod ffi;
mod service;

use std::error::Error;

use a32nx_coroute::CoRouteDto;
use msfs::commbus::{CommBus, CommBusBroadcastFlags};
use serde::{Deserialize, Serialize};

const REQUEST_EVENT: &str = "A32NX_COROUTE_REQUEST";
const RESPONSE_EVENT: &str = "A32NX_COROUTE_RESPONSE";

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
// The shared `Get` prefix mirrors the three `CoRouteService` methods being ported
// (`getForRteNum`/`getRouteList`/`getNumOfRoutes`); it's intentional, not an oversight.
#[allow(clippy::enum_variant_names)]
enum Request {
    GetForRteNum {
        request_id: String,
        rte_num: String,
    },
    GetRouteList {
        request_id: String,
        origin: String,
        destination: String,
    },
    GetNumOfRoutes {
        request_id: String,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ResponseEnvelope {
    request_id: String,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    route: Option<CoRouteDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    routes: Option<Vec<CoRouteDto>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

impl ResponseEnvelope {
    fn ok_route(request_id: String, route: CoRouteDto) -> Self {
        Self {
            request_id,
            ok: true,
            route: Some(route),
            routes: None,
            count: None,
            error: None,
        }
    }

    fn ok_routes(request_id: String, routes: Vec<CoRouteDto>) -> Self {
        Self {
            request_id,
            ok: true,
            route: None,
            routes: Some(routes),
            count: None,
            error: None,
        }
    }

    fn ok_count(request_id: String, count: usize) -> Self {
        Self {
            request_id,
            ok: true,
            route: None,
            routes: None,
            count: Some(count),
            error: None,
        }
    }

    fn err(request_id: String, error: String) -> Self {
        Self {
            request_id,
            ok: false,
            route: None,
            routes: None,
            count: None,
            error: Some(error),
        }
    }
}

fn handle_request(payload: &str) {
    ffi::debug_log(&format!("handle_request received: {payload}"));
    // CommBus payloads come with trailing bytes after the JSON value (observed in sim: "trailing
    // characters" at the position right after the closing brace). `serde_json::from_str` checks
    // for EOF after the value and rejects that; using a `Deserializer` directly and not calling
    // `.end()` mirrors how `systems_wasm`'s own `FailureIdVisitor` reads `FBW_FAILURE_UPDATE`.
    let mut de = serde_json::Deserializer::from_str(payload);
    let request: Request = match Deserialize::deserialize(&mut de) {
        Ok(request) => request,
        Err(e) => {
            // No requestId recoverable from an unparsable payload, so there is nothing to
            // correlate a reply with.
            ffi::debug_log(&format!("failed to parse request: {e}"));
            return;
        }
    };

    let response = match request {
        Request::GetForRteNum {
            request_id,
            rte_num,
        } => match service::get_for_rte_num(&rte_num) {
            Ok(route) => ResponseEnvelope::ok_route(request_id, route),
            Err(e) => ResponseEnvelope::err(request_id, e),
        },
        Request::GetRouteList {
            request_id,
            origin,
            destination,
        } => match service::get_routes_for_icao(&origin, &destination) {
            Ok(routes) => ResponseEnvelope::ok_routes(request_id, routes),
            Err(e) => ResponseEnvelope::err(request_id, e),
        },
        Request::GetNumOfRoutes { request_id } => match service::get_num_of_routes() {
            Ok(count) => ResponseEnvelope::ok_count(request_id, count),
            Err(e) => ResponseEnvelope::err(request_id, e),
        },
    };

    match serde_json::to_string(&response) {
        Ok(json) => {
            let sent = CommBus::call(RESPONSE_EVENT, &json, CommBusBroadcastFlags::JS);
            ffi::debug_log(&format!("replied (CommBus::call returned {sent}): {json}"));
        }
        Err(e) => ffi::debug_log(&format!("failed to serialize response: {e}")),
    }
}

#[msfs::gauge(name=coroute)]
async fn coroute(mut gauge: msfs::Gauge) -> Result<(), Box<dyn Error>> {
    std::panic::set_hook(Box::new(|panic_info| {
        ffi::debug_log(&format!("PANIC: {panic_info}"));
    }));

    ffi::debug_log("gauge started, registering CommBus handler");

    // Kept alive for the whole lifetime of this gauge: dropping it would unregister the handler.
    let mut commbus = CommBus::default();
    let registered = commbus.register(REQUEST_EVENT, handle_request);
    ffi::debug_log(&format!(
        "CommBus::register returned is_some={}",
        registered.is_some()
    ));

    while gauge.next_event().await.is_some() {}

    ffi::debug_log("gauge event loop ended");

    Ok(())
}
