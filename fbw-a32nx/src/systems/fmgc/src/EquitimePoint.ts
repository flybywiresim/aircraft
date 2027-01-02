// Copyright (c) 2026 FlyByWire Simulations
//
// SPDX-License-Identifier: GPL-3.0
import { Airport, Fix, MagVar, MathUtils } from '@flybywiresim/fbw-sdk';
import { Accessible, AeroMath, ClockEvents, ConsumerValue, EventBus, UnitType, Value } from '@microsoft/msfs-sdk';
import { FlightPlanInterface } from './flightplanning/FlightPlanInterface';
import { bearingTo, Coordinates, distanceTo } from 'msfs-geo';
import { Geometry } from './guidance/Geometry';
import { FlightPhaseManagerEvents } from './flightphase/FlightPhaseManager';
import { FmgcFlightPhase } from '@shared/flightphase';
import { GuidanceController } from './guidance/GuidanceController';
import { NavigationProvider } from './navigation/NavigationProvider';
import { WindMeasurement } from './guidance/vnav/wind/WindObserver';
import { WindUtils } from './guidance/vnav/wind/WindUtils';
import { areWindVectorsTheSame, cloneWindVector, WindVector } from './flightplanning/data/wind';
import { FmsError, FmsErrorType } from './FmsError';
import { GuidanceToFmsEvents } from './events/GuidanceToFmsEvents';

interface EquitimePointInterface {
  etpTimeToRef1: number;
  etpTimeToRef2: number;
  pposTimeToRef1: number;
  pposTimeToRef2: number;
  pposDistanceToEtp: number;
  pposTimeToEtp: number;
  etp: ReturnType<Geometry['pointFromEndOfPath']>;
}

export enum NoEtpReason {
  NO_DATA,
  RECOMPUTING,
  NO_ETP,
  SEQUENCED,
}

export class EquitimePoint {
  /**
   * In miliseconds.
   */
  private static readonly MINIMUM_RECOMPUTE_INTERVAL = 4000;

  private static readonly DefaultWind: WindVector = { magnitude: 0, direction: 0 };

  private static readonly AbsoluteToleranceSeconds = 10;

  private static readonly WindVectorCache = { direction: 0, magnitude: 0 };

  private static readonly WindMeasurementCache: WindMeasurement = {
    altitude: undefined,
    vector: cloneWindVector(WindUtils.undefinedWindVector),
  };

  private geometry: Geometry | undefined = undefined;

  private pilotEnteredReferenceFix1: Fix | undefined;
  private pilotEnteredReferenceFix2: Fix | undefined;

  private originAirport: Airport | undefined;
  private destinationAirport: Airport | undefined;

  private readonly isWindVectorToFix1Entered = Value.create(false);
  private readonly pilotEnteredWindToReferenceFix1: WindVector = cloneWindVector(WindUtils.undefinedWindVector);
  private readonly isWindVectorToFix2Entered = Value.create(false);
  private readonly pilotEnteredWindToReferenceFix2: WindVector = cloneWindVector(WindUtils.undefinedWindVector);

  private readonly result: Partial<EquitimePointInterface> = {};

  private readonly flightPhase = ConsumerValue.create(
    this.bus.getSubscriber<FlightPhaseManagerEvents>().on('fmgc_flight_phase'),
    FmgcFlightPhase.Preflight,
  );

  private readonly clock = ConsumerValue.create(this.bus.getSubscriber<ClockEvents>().on('realTime'), 0);

  private readonly selectedSpeed = ConsumerValue.create(
    this.bus.getSubscriber<GuidanceToFmsEvents>().on('fg_selected_speed'),
    null,
  );

  /**
   * The last time which the ETP was recomputed in miliseconds since epoch.
   */
  private lastEtpRecomputeTime: number = this.clock.get();

  private readonly isEtpRecomputingDueToInputChange = Value.create(false);

  private readonly noEtpReason = Value.create<NoEtpReason | null>(null);

  private readonly trueRefSelected = ConsumerValue.create(
    this.bus.getSubscriber<GuidanceToFmsEvents>().on('true_heading_selected'),
    false,
  );

  constructor(
    private readonly bus: EventBus,
    private readonly flightPlanService: FlightPlanInterface,
    private readonly navigation: NavigationProvider,
    private readonly guidanceController: GuidanceController,
  ) {}

  acceptMultipleLegGeometry(geometry: Geometry): void {
    this.geometry = geometry;
    this.updateEtp();
  }

  private updateEtp() {
    const plan = this.flightPlanService.hasActive ? this.flightPlanService.active : null;
    const origin = plan?.originAirport;
    const dest = plan?.destinationAirport;
    const ref1 = this.referenceFix1;
    const ref2 = this.referenceFix2;
    const ppos = this.navigation.getPpos();
    const cruiseLevel = plan?.performanceData.cruiseFlightLevel.get() ?? null;
    const predictions = this.guidanceController.vnavDriver.mcduProfile;
    const { managedCruiseSpeed, managedCruiseSpeedMach } =
      this.guidanceController.verticalProfileComputationParametersObserver.get();
    const time = this.clock.get();
    // Reset FIX data and ETP if the airport has changed. e.g. flpln revisions.
    const originChanged = this.originAirport != origin;
    const destChanged = this.destinationAirport != dest;
    if (originChanged) {
      this.onFixChange(1);
    }
    if (destChanged) {
      this.onFixChange(2);
    }
    if (!originChanged && !destChanged) {
      if (!ref1 || !ref2 || !ppos || !plan || !this.geometry || !cruiseLevel || !predictions?.isReadyToDisplay) {
        this.reset(false, time, NoEtpReason.NO_DATA);
        this.resetPposTimeToRef(undefined);
        return;
      }

      if (time - this.lastEtpRecomputeTime >= EquitimePoint.MINIMUM_RECOMPUTE_INTERVAL + Math.random() * 1000) {
        const cruisePhase = this.flightPhase.get() === FmgcFlightPhase.Cruise;
        const etpSequenced = this.noEtpReason.get() === NoEtpReason.SEQUENCED;
        const cruiseAltitude = cruiseLevel * 100;
        let tas: number | null = null;
        if (!etpSequenced || cruisePhase) {
          const managedCruiseCas = Math.min(
            AeroMath.casToTasIsa(
              UnitType.KNOT.convertTo(managedCruiseSpeed, UnitType.MPS),
              UnitType.FOOT.convertTo(cruiseAltitude, UnitType.METER),
            ),
            AeroMath.machToTasIsa(managedCruiseSpeedMach, UnitType.FOOT.convertTo(cruiseAltitude, UnitType.METER)),
          );

          const cas = cruisePhase ? this.selectedSpeed.get() ?? managedCruiseCas : managedCruiseCas;
          tas = UnitType.MPS.convertTo(
            AeroMath.casToTasIsa(
              UnitType.KNOT.convertTo(cas, UnitType.MPS),
              UnitType.FOOT.convertTo(cruiseAltitude, UnitType.METER),
            ),
            UnitType.KNOT,
          );
        }
        if (cruisePhase) {
          const pposWind =
            predictions.winds.getCurrentWindMeasurement(EquitimePoint.WindMeasurementCache)?.vector ??
            EquitimePoint.DefaultWind;
          // Time to reference waypoints is only computed in cruise phase
          this.result.pposTimeToRef1 = EquitimePoint.timeTo(
            ppos,
            ref1.location,
            pposWind,
            this.pilotEnteredWindToReferenceFix1,
            tas!,
          );
          this.result.pposTimeToRef2 = EquitimePoint.timeTo(
            ppos,
            ref2.location,
            pposWind,
            this.pilotEnteredWindToReferenceFix2,
            tas!,
          );
        } else {
          this.result.pposTimeToRef1 = undefined;
          this.result.pposTimeToRef2 = undefined;
        }

        // Do not compute ETP anymore after it has been sequenced. Only after a change in the input shall it be recomputed.
        if (!etpSequenced) {
          let numIterations = 0;
          let etpAlongTrackDistanceGuess = MathUtils.clamp(
            distanceTo(ref1.location, ref2.location) / 2,
            0,
            this.geometry.legs.get(plan.activeLegIndex - 1)?.calculated?.cumulativeDistanceToEndWithTransitions ??
              Infinity,
          );

          do {
            this.result.etp = this.geometry.pointFromEndOfPath(
              plan.activeLegIndex,
              plan.firstMissedApproachLegIndex,
              etpAlongTrackDistanceGuess,
              false,
              'ETP',
            );

            if (!this.result.etp) {
              this.reset(false, time, NoEtpReason.NO_ETP);
              return undefined;
            }

            const [etpLla, _] = this.result.etp;

            const windAtEtp = predictions.winds.getCruiseWind(
              etpAlongTrackDistanceGuess,
              0,
              cruiseAltitude,
              EquitimePoint.WindVectorCache,
            );

            this.result.etpTimeToRef1 = EquitimePoint.timeTo(
              etpLla,
              ref1.location,
              windAtEtp,
              this.pilotEnteredWindToReferenceFix1,
              tas!,
            );
            this.result.etpTimeToRef2 = EquitimePoint.timeTo(
              etpLla,
              ref2.location,
              windAtEtp,
              this.pilotEnteredWindToReferenceFix2,
              tas!,
            );

            etpAlongTrackDistanceGuess -= ((this.result.etpTimeToRef2 - this.result.etpTimeToRef1) * tas!) / 2;
          } while (
            numIterations++ < 10 &&
            3600 * Math.abs(this.result.etpTimeToRef2 - this.result.etpTimeToRef1) >
              EquitimePoint.AbsoluteToleranceSeconds
          );

          if (numIterations >= 10) {
            this.reset(false, time, NoEtpReason.NO_ETP);
            return undefined;
          }

          const [_, distanceFromLegTermination, legIndex] = this.result.etp;
          const legPredictions = predictions.waypointPredictions.get(legIndex);

          if (!legPredictions) {
            this.reset(false, time, NoEtpReason.NO_DATA);
            return;
          }

          const distanceToComputedEtp = legPredictions.distanceFromAircraft - distanceFromLegTermination;
          const sequenced = distanceToComputedEtp < 0;
          this.result.pposDistanceToEtp = sequenced ? undefined : distanceToComputedEtp;
          this.result.pposTimeToEtp = sequenced
            ? undefined
            : predictions.interpolateTimeAtDistance(distanceToComputedEtp) / 3600;
          this.noEtpReason.set(sequenced ? NoEtpReason.SEQUENCED : null);
          this.isEtpRecomputingDueToInputChange.set(false);
        }
        this.lastEtpRecomputeTime = time;
      }
    }
    this.originAirport = origin;
    this.destinationAirport = dest;
  }

  private reset(cleanRecompute = true, reason: NoEtpReason, at = this.clock.get()): void {
    this.result.etp = undefined;
    this.result.etpTimeToRef1 = undefined;
    this.result.etpTimeToRef2 = undefined;
    this.result.pposDistanceToEtp = undefined;
    this.result.pposTimeToEtp = undefined;
    this.noEtpReason.set(reason);
    this.lastEtpRecomputeTime = at;
    this.isEtpRecomputingDueToInputChange.set(cleanRecompute);
  }

  private resetPposTimeToRef(fix: 1 | 2 | undefined) {
    if (fix === undefined) {
      this.result.pposTimeToRef1 = undefined;
      this.result.pposTimeToRef2 = undefined;
    } else if (fix === 1) {
      this.result.pposTimeToRef1 = undefined;
    } else {
      this.result.pposTimeToRef2 = undefined;
    }
  }

  get(): ReturnType<Geometry['pointFromEndOfPath']> | undefined {
    return this.noEtpReason.get() ? undefined : this.result.etp;
  }

  /**
   * Sets the first reference fix as entered by the pilot. If the fix is the same as the second fix or, if the fix is undefined and has not been entered yet by the pilot, the promise is rejected.
   * @param fix the fix to set, undefined to clear it.
   * @returns the promise that resolves when the fix has been set and rejects if not allowed.
   */
  async setPilotEnteredReferenceFix1(fix: Fix | undefined): Promise<void> {
    if ((!fix && !this.isReferenceFix1PilotEntered) || (fix && fix.databaseId === this.referenceFix2?.databaseId)) {
      return Promise.reject(new FmsError(FmsErrorType.NotAllowed));
    }
    if (fix !== this.pilotEnteredReferenceFix1) {
      this.pilotEnteredReferenceFix1 = fix;
      this.onFixChange(1);
    }
  }

  /**
   * Sets the second reference fix as entered by the pilot. If the fix is the same as the first fix or, if the fix is undefined and has not been entered yet by the pilot, the promise is rejected.
   * @param fix the fix to set, undefined to clear it.
   * @returns the promise that resolves when the fix has been set and rejects if not allowed.
   */
  async setPilotEnteredReferenceFix2(fix: Fix | undefined): Promise<void> {
    if ((!fix && !this.isReferenceFix2PilotEntered) || (fix && fix.databaseId === this.referenceFix1?.databaseId)) {
      return Promise.reject(new FmsError(FmsErrorType.NotAllowed));
    }
    if (fix !== this.pilotEnteredReferenceFix2) {
      this.pilotEnteredReferenceFix2 = fix;
      this.onFixChange(2);
    }
  }

  /**
   * Sets the wind vector on the first reference fix. If the fix is undefined,  nothing occurs.
   * @param windVector the wind vector to set, undefined to clear it.
   */
  async setPilotEnteredWindToReferenceFix1(windVector: WindVector | undefined): Promise<void> {
    if (this.referenceFix1 !== undefined && !areWindVectorsTheSame(this.pilotEnteredWindToReferenceFix1, windVector)) {
      this.setFixWindVector(1, windVector);
      this.resetPposTimeToRef(1);
      this.reset(true, NoEtpReason.RECOMPUTING);
    }
  }

  /**
   * Sets the wind vector on the second reference fix. If the fix is undefined,  nothing occurs.
   * @param windVector the wind vector to set, undefined to clear it.
   */
  async setPilotEnteredWindToReferenceFix2(windVector: WindVector | undefined): Promise<void> {
    if (this.referenceFix2 !== undefined && !areWindVectorsTheSame(this.pilotEnteredWindToReferenceFix2, windVector)) {
      this.setFixWindVector(2, windVector);
      this.resetPposTimeToRef(2);
      this.reset(true, NoEtpReason.RECOMPUTING);
    }
  }

  get referenceFix1(): Fix | undefined {
    return this.pilotEnteredReferenceFix1 ?? this.originAirport;
  }

  get isReferenceFix1PilotEntered(): boolean {
    return this.pilotEnteredReferenceFix1 !== undefined;
  }

  get referenceFix2(): Fix | undefined {
    return this.pilotEnteredReferenceFix2 ?? this.destinationAirport;
  }

  get isReferenceFix2PilotEntered(): boolean {
    return this.pilotEnteredReferenceFix2 !== undefined;
  }

  /** Bearing from the current A/C position to reference fix 1, in degrees true or magentic, or undefined */
  get pposBearingToReferenceFix1(): number | undefined {
    const ppos = this.navigation.getPpos();

    if (!ppos || !this.referenceFix1) {
      return undefined;
    }
    return this.calculateMagneticOrTrue(ppos, this.referenceFix1.location);
  }

  /** Bearing from the current A/C position to reference fix 2, in degrees true or magentic, or undefined */
  get pposBearingToReferenceFix2(): number | undefined {
    const ppos = this.navigation.getPpos();

    if (!ppos || !this.referenceFix2) {
      return undefined;
    }

    return this.calculateMagneticOrTrue(ppos, this.referenceFix2.location);
  }

  /** Distance from the current A/C position to reference fix 1, in nautical miles, or undefined */
  get pposDistanceToReferenceFix1(): number | undefined {
    const ppos = this.navigation.getPpos();

    if (!ppos || !this.referenceFix1) {
      return undefined;
    }

    return distanceTo(ppos, this.referenceFix1.location);
  }

  /** Distance from the current A/C position to reference fix 2, in nautical miles, or undefined */
  get pposDistanceToReferenceFix2(): number | undefined {
    const ppos = this.navigation.getPpos();

    if (!ppos || !this.referenceFix2) {
      return undefined;
    }

    return distanceTo(ppos, this.referenceFix2.location);
  }

  /** Time in hours to reach reference fix 1 from the current A/C position, or undefined */
  get pposTimeToReferenceFix1(): number | undefined {
    return this.result.pposTimeToRef1;
  }

  /** Time in hours to reach reference fix 2 from the current A/C position, or undefined */
  get pposTimeToReferenceFix2(): number | undefined {
    return this.result.pposTimeToRef2;
  }

  /** Bearing from the ETP to reference fix 1, in degrees true or magentic, or undefined */
  get etpBearingToReferenceFix1(): number | undefined {
    if (!this.result.etp || !this.referenceFix1) {
      return undefined;
    }

    return this.calculateMagneticOrTrue(this.result.etp[0], this.referenceFix1.location);
  }

  /** Bearing from the ETP to reference fix 2, in degrees true or magentic, or undefined */
  get etpBearingToReferenceFix2(): number | undefined {
    if (!this.result.etp || !this.referenceFix2) {
      return undefined;
    }
    return this.calculateMagneticOrTrue(this.result.etp[0], this.referenceFix2.location);
  }

  /** Distance from the ETP to reference fix 1, in nautical miles, or undefined */
  get etpDistanceToReferenceFix1(): number | undefined {
    if (!this.result.etp || !this.referenceFix1) {
      return undefined;
    }

    return distanceTo(this.result.etp[0], this.referenceFix1.location);
  }

  /** Distance from the ETP to reference fix 2, in nautical miles, or undefined */
  get etpDistanceToReferenceFix2(): number | undefined {
    if (!this.result.etp || !this.referenceFix2) {
      return undefined;
    }

    return distanceTo(this.result.etp[0], this.referenceFix2.location);
  }

  /** Time from the ETP to reference fix 2, in hours, or undefined */
  get etpTimeToReferenceFix1(): number | undefined {
    return this.result.etpTimeToRef1;
  }

  /** Time from the ETP to reference fix 2, in hours, or undefined */
  get etpTimeToReferenceFix2(): number | undefined {
    return this.result.etpTimeToRef2;
  }

  getWindToReferenceFix1(): WindVector {
    return this.pilotEnteredWindToReferenceFix1;
  }

  getWindToReferenceFix2(): WindVector {
    return this.pilotEnteredWindToReferenceFix2;
  }

  getIsWindVectorToFix1Entered(): Accessible<boolean> {
    return this.isWindVectorToFix1Entered;
  }

  getIsWindVectorToFix2Entered(): Accessible<boolean> {
    return this.isWindVectorToFix2Entered;
  }

  /** Distance along the flight plan from the present position to the ETP, or undefined */
  get pposDistanceToEtp(): number | undefined {
    return this.result.pposDistanceToEtp;
  }

  /** Time in hours to reach the ETP from the current A/C position following the flight plan, or undefined */
  get pposTimeToEtp(): number | undefined {
    return this.result.pposTimeToEtp;
  }

  /**
   * Gets the reason why no ETP is available.
   */
  getNoEtpReason(): Accessible<NoEtpReason | null> {
    return this.noEtpReason;
  }

  /**
   * Gets whetther the bearing and tracks are true north referenced instead of magentic heading.
   */
  bearingAndTrackTrue(): boolean {
    return this.trueRefSelected.get();
  }

  /**
   * Computes the time to fly from one coordinate to another, taking into account the wind and true airspeed.
   * @param from the starting coordinates
   * @param to the destination coordinates
   * @param toWind the wind vector
   * @param tas the true airspeed in knots
   * @returns the time in hours to fly from `from` to `to`
   */
  private static timeTo(
    from: Coordinates,
    to: Coordinates,
    fromWind: WindVector,
    toWind: WindVector,
    tas: number,
  ): number {
    const distance = distanceTo(from, to);
    const bearing = bearingTo(from, to);

    const fromTailwindComponent = WindUtils.computeTailwindComponent(fromWind, bearing);
    const toTailwindComponent = WindUtils.computeTailwindComponent(toWind, bearing);

    if (fromTailwindComponent === toTailwindComponent) {
      return distance / (tas + fromTailwindComponent);
    } else {
      return (
        (distance / (toTailwindComponent - fromTailwindComponent)) *
        Math.log((tas + toTailwindComponent) / (tas + fromTailwindComponent))
      );
    }
  }

  private setFixWindVector(fix: 1 | 2, windVector: WindVector | undefined) {
    const fix1 = fix === 1;
    const pilotWind = fix1 ? this.pilotEnteredWindToReferenceFix1 : this.pilotEnteredWindToReferenceFix2;
    const windEntered = fix1 ? this.isWindVectorToFix1Entered : this.isWindVectorToFix2Entered;
    pilotWind.direction = windVector?.direction;
    pilotWind.magnitude = windVector?.magnitude;
    windEntered.set(windVector !== undefined);
  }

  private onFixChange(fix: 1 | 2) {
    this.setFixWindVector(fix, undefined);
    this.reset(true, NoEtpReason.RECOMPUTING);
    this.resetPposTimeToRef(fix);
  }

  private calculateMagneticOrTrue(origin: Coordinates, destination: Coordinates) {
    const isTrue = this.trueRefSelected.get();
    const trueBearing = bearingTo(origin, destination);
    return isTrue ? trueBearing : MagVar.trueToMagnetic(trueBearing, MagVar.get(origin) ?? 0);
  }
}
