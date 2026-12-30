// Copyright (c) 2021-2026 FlyByWire Simulations
//
// SPDX-License-Identifier: GPL-3.0

//! Platform-independent core of the CoRoute port: the DTOs and the XML -> DTO conversion that
//! SimBridge's `apps/server/src/coRoute` module implements today. No file I/O and no MSFS/WASM
//! dependency here, so it builds and tests like any other native crate (`cargo test -p
//! a32nx_coroute`); reading `\work/coroutes/*.xml` out of the sandboxed WASM module folder is the
//! job of the sibling `a32nx_coroute_wasm` crate, which calls into this one for every file it
//! reads.

pub mod converter;
pub mod dto;

pub use converter::{is_coroute_xml_valid, matches_origin_destination, parse_coroute_xml};
pub use dto::{Airport, CoRouteDto, Fix, General, Navlog};
