#[cfg(not(target_arch = "wasm32"))]
use crate::msfs::legacy::{trigger_key_event, trigger_key_event_ex1};

#[cfg(target_arch = "wasm32")]
use msfs::legacy::{trigger_key_event, trigger_key_event_ex1};

use crate::{
    aspects::{ExecuteOn, MsfsAspectBuilder},
    Variable,
};
use msfs::sys::{KEY_ELECTRICAL_CIRCUIT_TOGGLE, KEY_FUELSYSTEM_PUMP_SET, KEY_FUELSYSTEM_VALVE_SET};
use std::error::Error;

pub(super) fn fuel_pumps(
    pump_indexes: impl IntoIterator<Item = u32>,
    enable_commands: bool,
) -> impl FnOnce(&mut MsfsAspectBuilder) -> Result<(), Box<dyn Error>> {
    move |builder| {
        for pump_index in pump_indexes {
            builder.copy(
                Variable::aircraft("FUELSYSTEM PUMP ACTIVE", "Bool", pump_index as _),
                Variable::aspect(&format!("FUEL_PUMP_{pump_index}_ACTIVE")),
            );

            if enable_commands {
                // TODO: this event expects 2 parameters:
                // 0: pump index
                // 1: status (0 = off, 1 = on, 2 = auto)
                //
                // The NaN starting value forces the command to be sent once
                // after startup, so that a pump the simulator restored as
                // active is reconciled with the FQMS command even when that
                // command never changes from its initial OFF value.
                builder.on_change_with_starting_values(
                    ExecuteOn::PostTick,
                    vec![Variable::Aspect(format!(
                        "FUEL_PUMP_{pump_index}_ACTIVE_COMMAND"
                    ))],
                    vec![f64::NAN],
                    Box::new(move |_, new_values| {
                        let pump_state = new_values[0] as _;
                        trigger_key_event_ex1(
                            KEY_FUELSYSTEM_PUMP_SET,
                            pump_index,
                            pump_state,
                            0,
                            0,
                            0,
                        );
                    }),
                );
            }
        }
        Ok(())
    }
}

pub(super) fn fuel_valves(
    valve_indexes: impl IntoIterator<Item = u32>,
    pump_circuit_ids: impl IntoIterator<Item = u32>,
    enable_commands: bool,
) -> impl FnOnce(&mut MsfsAspectBuilder) -> Result<(), Box<dyn Error>> {
    move |builder| {
        for (valve_index, circuit_id) in valve_indexes.into_iter().zip(pump_circuit_ids) {
            builder.copy(
                Variable::aircraft(
                    "FUELSYSTEM VALVE OPEN",
                    "Percent Over 100",
                    valve_index as _,
                ),
                Variable::aspect(&format!("FUEL_VALVE_{valve_index}_OPEN")),
            );

            if enable_commands {
                // This event expects 2 parameters:
                // 0: valve index
                // 1: status (0 = closed, 1 = open)
                //
                // The NaN starting value forces the command to be sent once
                // after startup, so that a valve the simulator restored as
                // open is reconciled with the FQMS command even when that
                // command never changes from its initial CLOSED value.
                builder.on_change_with_starting_values(
                    ExecuteOn::PostTick,
                    vec![Variable::Aspect(format!(
                        "FUEL_VALVE_{valve_index}_OPEN_COMMAND"
                    ))],
                    vec![f64::NAN],
                    Box::new(move |_, new_values| {
                        let valve_state = new_values[0] as _;
                        trigger_key_event_ex1(
                            KEY_FUELSYSTEM_VALVE_SET,
                            valve_index,
                            valve_state,
                            0,
                            0,
                            0,
                        );
                    }),
                );

                let valve_powered_variable =
                    Variable::Aspect(format!("FUEL_VALVE_{valve_index}_IS_POWERED"));

                // Mirror the actual simulator circuit switch state so the
                // toggle event below only corrects mismatches instead of
                // blindly flipping the switch, which would invert the state
                // when a flight is restored with the circuit already off.
                let circuit_switch_on_variable =
                    Variable::aspect(&format!("FUEL_VALVE_{valve_index}_CIRCUIT_SWITCH_ON"));
                builder.copy(
                    Variable::aircraft("CIRCUIT SWITCH ON", "Bool", circuit_id as _),
                    circuit_switch_on_variable.clone(),
                );

                // The NaN starting value forces an initial comparison once
                // the actual circuit state has become available.
                builder.on_change_with_starting_values(
                    ExecuteOn::PostTick,
                    vec![valve_powered_variable, circuit_switch_on_variable],
                    vec![1., f64::NAN],
                    Box::new(move |_, values| {
                        // Both values are booleans; an exact comparison is intended.
                        #[allow(clippy::float_cmp)]
                        let state_mismatch = values[0] != values[1];
                        if state_mismatch {
                            trigger_key_event(KEY_ELECTRICAL_CIRCUIT_TOGGLE, circuit_id);
                        }
                    }),
                );
            }
        }
        Ok(())
    }
}
