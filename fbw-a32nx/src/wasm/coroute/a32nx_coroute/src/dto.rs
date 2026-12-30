// Copyright (c) 2021-2026 FlyByWire Simulations
//
// SPDX-License-Identifier: GPL-3.0

//! Data shapes mirroring SimBridge's `apps/server/src/coRoute/dto/*.dto.ts`, field for field,
//! so the existing JS consumers (`CoRouteUplinkAdapter`, `A32NX_FMCMainDisplay`) see the exact
//! same JSON shape they already parse from `GET /api/v1/coroute` today.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Airport {
    pub icao_code: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct General {
    pub route: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Fix {
    pub ident: String,
    pub name: String,
    #[serde(rename = "type")]
    pub r#type: String,
    pub via_airway: String,
    pub is_sid_star: String,
    pub pos_lat: String,
    pub pos_long: String,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Navlog {
    pub fix: Vec<Fix>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CoRouteDto {
    pub name: String,
    pub origin: Airport,
    pub destination: Airport,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alternate: Option<Airport>,
    pub general: General,
    pub navlog: Navlog,
}
