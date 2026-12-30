// Copyright (c) 2021-2026 FlyByWire Simulations
//
// SPDX-License-Identifier: GPL-3.0

//! Ports SimBridge's `coroute.converter.ts` (`convertJsonToDto` / `validateCoRoute` /
//! `isCoRouteValid`). The original read an XML OFP, converted it to JSON via `xml2js`
//! (`mergeAttrs: true, explicitChildren: true, explicitArray: false`), then mapped it onto the
//! DTOs with `class-transformer` and checked it with `class-validator`.
//!
//! Here XML -> DTO happens in one step via `quick-xml`'s serde support. Deserialization failure
//! (a required element such as `<origin>`, `<general>` or `<navlog>` missing or malformed) plays
//! the role the original's `IsDefined`/`ValidateNested`/`IsString` decorators played: reject
//! anything that isn't a well-formed OFP.

use serde::Deserialize;

use crate::dto::{Airport, CoRouteDto, Fix, General, Navlog};

/// The `<OFP>` root element itself: quick-xml binds a document's root element straight onto
/// whatever struct it's asked to deserialize into, so this doesn't need an outer wrapper struct.
#[derive(Debug, Deserialize)]
struct OfpBody {
    origin: Airport,
    destination: Airport,
    #[serde(default)]
    alternate: Option<Airport>,
    general: General,
    navlog: NavlogXml,
}

#[derive(Debug, Default, Deserialize)]
struct NavlogXml {
    #[serde(rename = "fix", default)]
    fix: Vec<Fix>,
}

/// Mirrors `CoRouteConverter.convertJsonToDto` + `validateCoRoute`: parses the raw OFP XML for
/// route `route_number` straight into a validated [`CoRouteDto`], or an error describing why it
/// was rejected.
///
/// `route_number` is used as the DTO's `name`, with a trailing `.xml` stripped, exactly like the
/// original (`routeNumber.replace('.xml', '')`).
pub fn parse_coroute_xml(xml: &str, route_number: &str) -> Result<CoRouteDto, String> {
    let ofp: OfpBody =
        quick_xml::de::from_str(xml).map_err(|e| format!("Failed to instantiate DTO: {e}"))?;

    Ok(CoRouteDto {
        name: route_number.replace(".xml", ""),
        origin: ofp.origin,
        destination: ofp.destination,
        alternate: ofp.alternate,
        general: ofp.general,
        navlog: Navlog {
            fix: ofp.navlog.fix,
        },
    })
}

/// Mirrors `CoRouteConverter.isCoRouteValid`: used while scanning a whole directory of routes, to
/// skip (rather than fail outright on) any file that isn't a valid OFP.
pub fn is_coroute_xml_valid(xml: &str) -> bool {
    quick_xml::de::from_str::<OfpBody>(xml).is_ok()
}

/// Mirrors `CoRouteService.isRequestedOrigDest`.
pub fn matches_origin_destination(
    coroute: &CoRouteDto,
    origin_icao: &str,
    destination_icao: &str,
) -> bool {
    coroute.origin.icao_code == origin_icao && coroute.destination.icao_code == destination_icao
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_OFP: &str = r#"
        <OFP>
            <origin><icao_code>KJFK</icao_code></origin>
            <destination><icao_code>KLAX</icao_code></destination>
            <alternate><icao_code>KLAS</icao_code></alternate>
            <general><route>DCT MERIT DCT</route></general>
            <navlog>
                <fix>
                    <ident>MERIT</ident>
                    <name>MERIT</name>
                    <type>wpt</type>
                    <via_airway>DCT</via_airway>
                    <is_sid_star>0</is_sid_star>
                    <pos_lat>41.381950</pos_lat>
                    <pos_long>-73.137431</pos_long>
                </fix>
                <fix>
                    <ident>KLAX</ident>
                    <name>LOS ANGELES INTL</name>
                    <type>apt</type>
                    <via_airway>DCT</via_airway>
                    <is_sid_star>0</is_sid_star>
                    <pos_lat>33.942501</pos_lat>
                    <pos_long>-118.407997</pos_long>
                </fix>
            </navlog>
        </OFP>
    "#;

    #[test]
    fn parses_a_well_formed_ofp() {
        let coroute = parse_coroute_xml(SAMPLE_OFP, "1234.xml").expect("should parse");
        assert_eq!(coroute.name, "1234");
        assert_eq!(coroute.origin.icao_code, "KJFK");
        assert_eq!(coroute.destination.icao_code, "KLAX");
        assert_eq!(
            coroute.alternate.as_ref().map(|a| a.icao_code.as_str()),
            Some("KLAS")
        );
        assert_eq!(coroute.general.route, "DCT MERIT DCT");
        assert_eq!(coroute.navlog.fix.len(), 2);
        assert_eq!(coroute.navlog.fix[0].ident, "MERIT");
    }

    #[test]
    fn strips_dot_xml_from_the_name_only() {
        let coroute = parse_coroute_xml(SAMPLE_OFP, "1234.xml").unwrap();
        assert_eq!(coroute.name, "1234");
    }

    #[test]
    fn tolerates_a_missing_optional_alternate() {
        let xml = SAMPLE_OFP.replace("<alternate><icao_code>KLAS</icao_code></alternate>", "");
        let coroute =
            parse_coroute_xml(&xml, "1234.xml").expect("should parse without an alternate");
        assert!(coroute.alternate.is_none());
    }

    #[test]
    fn rejects_malformed_xml() {
        assert!(parse_coroute_xml("<not-an-ofp/>", "1234.xml").is_err());
        assert!(!is_coroute_xml_valid("<not-an-ofp/>"));
    }

    #[test]
    fn matches_origin_and_destination() {
        let coroute = parse_coroute_xml(SAMPLE_OFP, "1234.xml").unwrap();
        assert!(matches_origin_destination(&coroute, "KJFK", "KLAX"));
        assert!(!matches_origin_destination(&coroute, "KJFK", "KSFO"));
    }
}
