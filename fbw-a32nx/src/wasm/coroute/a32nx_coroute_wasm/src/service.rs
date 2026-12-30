// Copyright (c) 2021-2026 FlyByWire Simulations
//
// SPDX-License-Identifier: GPL-3.0

//! Ports SimBridge's `coroute.service.ts`: `getForRteNum`, `getRoutesForIcao`,
//! `getNumOfRoutes`, reading from this module's own `\work/coroutes/` instead of SimBridge's
//! `resources/coroutes/`.
//!
//! The leading `\work` (backslash) matches this sandbox's preopen name exactly; everything below
//! it has to be forward-slash-separated or `path_open` fails to resolve it (confirmed in sim:
//! `\work\coroutes\...` and `/work/coroutes/...` both fail, `\work/coroutes/...` works). This
//! mixed-separator requirement is specific to this aircraft's WASM sandbox (registered under
//! MSFS's legacy "MSFS2020" compatibility tier, unlike GroundOps' MSFS2024-native one, where
//! all-backslash paths were already proven to work against a real running session).
//!
//! One deliberate difference from the original: a single malformed `.xml` file found while
//! scanning the whole directory (`get_routes_for_icao`, `get_num_of_routes`) is skipped rather
//! than aborting the whole request — the original's `convertJsonToDto` throws synchronously on a
//! structurally broken file before `isCoRouteValid` ever gets a chance to filter it out. That's
//! worth not reproducing: it isn't part of the DTO/validation contract callers rely on.

use a32nx_coroute::{
    is_coroute_xml_valid, matches_origin_destination, parse_coroute_xml, CoRouteDto,
};

use crate::ffi;

const COROUTE_DIR: &str = "\\work/coroutes";

fn is_xml(name: &str) -> bool {
    name.to_ascii_lowercase().ends_with(".xml")
}

/// Mirrors `CoRouteService.getForRteNum`.
pub fn get_for_rte_num(rte_number: &str) -> Result<CoRouteDto, String> {
    let path = format!("{COROUTE_DIR}/{rte_number}.xml");
    let bytes = ffi::read_file(&path)?;
    let xml = String::from_utf8_lossy(&bytes);
    parse_coroute_xml(&xml, rte_number)
}

/// Mirrors `CoRouteService.getNumOfRoutes`.
pub fn get_num_of_routes() -> Result<usize, String> {
    Ok(ffi::list_dir(COROUTE_DIR)?
        .iter()
        .filter(|n| is_xml(n))
        .count())
}

/// Mirrors `CoRouteService.getRoutesForIcao` + `isRequestedOrigDest`.
pub fn get_routes_for_icao(
    origin_icao: &str,
    destination_icao: &str,
) -> Result<Vec<CoRouteDto>, String> {
    let names = ffi::list_dir(COROUTE_DIR)?;
    let mut found = Vec::new();

    for name in names.iter().filter(|n| is_xml(n)) {
        let path = format!("{COROUTE_DIR}/{name}");
        let bytes = match ffi::read_file(&path) {
            Ok(bytes) => bytes,
            Err(_) => continue,
        };
        let xml = String::from_utf8_lossy(&bytes);
        if !is_coroute_xml_valid(&xml) {
            continue;
        }
        if let Ok(coroute) = parse_coroute_xml(&xml, name) {
            if matches_origin_destination(&coroute, origin_icao, destination_icao) {
                found.push(coroute);
            }
        }
    }

    Ok(found)
}
