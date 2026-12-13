// Critically damped scalar scroll spring (ω = 18/s, 264 ms to 95%, zero bounce)
// for Gel Flow live streaming motion on Mac and web. Matches iOS GelScrollSpring.

export const GEL_OMEGA = 18;
const GEL_SETTLE_DISTANCE = 0.25;
const GEL_SETTLE_VELOCITY = 5;
const GEL_MIN_DT = 1 / 240;
const GEL_MAX_DT = 1 / 20;

export interface GelSpringState {
  readonly position: number;
  readonly velocity: number;
  readonly target: number;
  readonly active: boolean;
}

export const IDLE_GEL_SPRING: GelSpringState = {
  position: 0,
  velocity: 0,
  target: 0,
  active: false,
};

export interface GelRetargetResult {
  readonly state: GelSpringState;
  readonly snapped: boolean;
}

export interface GelStepResult {
  readonly state: GelSpringState;
  readonly settled: boolean;
}

/**
 * Starts or retargets the Gel spring toward `newTarget` (absolute bottom scrollTop).
 * Returns `snapped: true` when content did not grow, shrank below current position,
 * or is already within settle thresholds.
 */
export function retargetGelSpring(
  state: GelSpringState,
  newTarget: number,
  currentOffset: number,
  omega = GEL_OMEGA,
): GelRetargetResult {
  if (!state.active) {
    if (
      newTarget <= currentOffset ||
      Math.abs(newTarget - currentOffset) < GEL_SETTLE_DISTANCE
    ) {
      return {
        state: {
          position: newTarget,
          velocity: 0,
          target: newTarget,
          active: false,
        },
        snapped: true,
      };
    }
    return {
      state: {
        position: currentOffset,
        velocity: 0,
        target: newTarget,
        active: true,
      },
      snapped: false,
    };
  }

  // Content shrank below current spring position: accept legal clamped offset immediately.
  if (newTarget <= state.position) {
    return {
      state: {
        position: newTarget,
        velocity: 0,
        target: newTarget,
        active: false,
      },
      snapped: true,
    };
  }

  const d = state.position - newTarget;
  const clampedV = Math.min(Math.max(state.velocity, 0), -omega * d);
  if (
    Math.abs(newTarget - state.position) < GEL_SETTLE_DISTANCE &&
    Math.abs(clampedV) < GEL_SETTLE_VELOCITY
  ) {
    return {
      state: {
        position: newTarget,
        velocity: 0,
        target: newTarget,
        active: false,
      },
      snapped: true,
    };
  }

  return {
    state: {
      position: state.position,
      velocity: clampedV,
      target: newTarget,
      active: true,
    },
    snapped: false,
  };
}

/**
 * Advances an active Gel spring by `rawDt` seconds (clamped to `[1/240, 1/20]`
 * so background tab suspension never replays a giant jump).
 */
export function stepGelSpring(
  state: GelSpringState,
  rawDt: number,
  omega = GEL_OMEGA,
): GelStepResult {
  if (!state.active) {
    return { state, settled: true };
  }

  const dt = Math.min(Math.max(rawDt, GEL_MIN_DT), GEL_MAX_DT);
  const d = state.position - state.target;
  if (d >= 0) {
    return {
      state: {
        position: state.target,
        velocity: 0,
        target: state.target,
        active: false,
      },
      settled: true,
    };
  }

  const v = Math.min(Math.max(state.velocity, 0), -omega * d);
  const b = v + omega * d;
  const e = Math.exp(-omega * dt);
  const nextX = Math.min(state.target, state.target + (d + b * dt) * e);
  const nextV = Math.max(0, (v - omega * b * dt) * e);

  if (
    Math.abs(state.target - nextX) < GEL_SETTLE_DISTANCE &&
    Math.abs(nextV) < GEL_SETTLE_VELOCITY
  ) {
    return {
      state: {
        position: state.target,
        velocity: 0,
        target: state.target,
        active: false,
      },
      settled: true,
    };
  }

  return {
    state: {
      position: nextX,
      velocity: nextV,
      target: state.target,
      active: true,
    },
    settled: false,
  };
}

/** Stops any active chase immediately while keeping current position. */
export function stopGelSpring(state: GelSpringState): GelSpringState {
  if (!state.active && state.velocity === 0) return state;
  return {
    position: state.position,
    velocity: 0,
    target: state.position,
    active: false,
  };
}

/** Subtle downward yield (`min(3, 0.003 * v) px`) for the inner sticky tail span. */
export function gelTailYieldPx(state: GelSpringState): number {
  if (!state.active) return 0;
  return Math.min(3, Math.max(0, 0.003 * state.velocity));
}
