import { describe, expect, it } from "vitest";
import {
  GEL_OMEGA,
  gelTailYieldPx,
  IDLE_GEL_SPRING,
  retargetGelSpring,
  stepGelSpring,
  stopGelSpring,
} from "./gel-spring.ts";

describe("Gel scroll spring (ω = 18/s)", () => {
  it("converges monotonically with zero overshoot and hits 95% around 264 ms", () => {
    const start = 100;
    const target = 272; // +172 px chart arrival from spec
    const started = retargetGelSpring(IDLE_GEL_SPRING, target, start);
    expect(started.snapped).toBe(false);
    expect(started.state.active).toBe(true);
    expect(started.state.position).toBe(start);
    expect(started.state.velocity).toBe(0);

    let state = started.state;
    const dt = 1 / 120; // 120 Hz step
    let prevPos = state.position;
    let posAt50ms = 0;
    let posAt100ms = 0;
    let posAt264ms = 0;
    let settled = false;

    for (let i = 1; i <= 120; i += 1) {
      const res = stepGelSpring(state, dt);
      state = res.state;
      // Strict monotonicity and zero overshoot.
      expect(state.position).toBeGreaterThanOrEqual(prevPos);
      expect(state.position).toBeLessThanOrEqual(target);
      prevPos = state.position;

      const tMs = i * dt * 1000;
      if (Math.abs(tMs - 50) < 4.5) posAt50ms = state.position - start;
      if (Math.abs(tMs - 100) < 4.5) posAt100ms = state.position - start;
      if (Math.abs(tMs - 264) < 4.5) posAt264ms = state.position - start;
      if (res.settled) {
        settled = true;
        break;
      }
    }

    // Spec benchmarks for a 172 px chart arrival: ~39 px at 50 ms, ~92 px at 100 ms, ~163 px at 264 ms.
    expect(posAt50ms).toBeGreaterThan(36);
    expect(posAt50ms).toBeLessThan(43);
    expect(posAt100ms).toBeGreaterThan(88);
    expect(posAt100ms).toBeLessThan(96);
    expect(posAt264ms / 172).toBeGreaterThan(0.94);
    expect(posAt264ms / 172).toBeLessThan(0.965);
    expect(settled).toBe(true);
    expect(state.active).toBe(false);
    expect(state.position).toBe(target);
    expect(state.velocity).toBe(0);
  });

  it("preserves velocity across rapid growing bursts and clamps velocity on nearer targets", () => {
    let state = retargetGelSpring(IDLE_GEL_SPRING, 500, 0).state;
    // Build strong upward velocity over 80 ms.
    for (let i = 0; i < 10; i += 1) {
      state = stepGelSpring(state, 1 / 120).state;
    }
    const velocityBefore = state.velocity;
    expect(velocityBefore).toBeGreaterThan(100);

    // Growing burst preserves valid upward velocity intact.
    const grown = retargetGelSpring(state, 700, state.position);
    expect(grown.snapped).toBe(false);
    expect(grown.state.velocity).toBe(velocityBefore);
    expect(grown.state.target).toBe(700);

    // Nearer target clamps velocity to -ω * d so the spring never overshoots.
    const nearerTarget = state.position + 10;
    const nearer = retargetGelSpring(state, nearerTarget, state.position);
    expect(nearer.snapped).toBe(false);
    expect(nearer.state.velocity).toBeLessThanOrEqual(GEL_OMEGA * 10 + 1e-9);

    let chasing = nearer.state;
    for (let i = 0; i < 120; i += 1) {
      const step = stepGelSpring(chasing, 1 / 120);
      chasing = step.state;
      expect(chasing.position).toBeLessThanOrEqual(nearerTarget);
      if (step.settled) break;
    }
    expect(chasing.position).toBe(nearerTarget);
    expect(chasing.active).toBe(false);
  });

  it("accepts shrinks below current position immediately with zero reverse spring", () => {
    let state = retargetGelSpring(IDLE_GEL_SPRING, 400, 100).state;
    for (let i = 0; i < 12; i += 1) {
      state = stepGelSpring(state, 1 / 120).state;
    }
    expect(state.position).toBeGreaterThan(150);

    const shrunk = retargetGelSpring(state, 120, state.position);
    expect(shrunk.snapped).toBe(true);
    expect(shrunk.state.active).toBe(false);
    expect(shrunk.state.position).toBe(120);
    expect(shrunk.state.velocity).toBe(0);
  });

  it("clamps large dt after suspension and bounds tail yield to [0, 3] px", () => {
    const started = retargetGelSpring(IDLE_GEL_SPRING, 500, 0).state;
    // Simulate a 5-second background tab pause: clamped to 1/20 s (50 ms).
    const stepped = stepGelSpring(started, 5.0);
    expect(stepped.settled).toBe(false);
    expect(stepped.state.position).toBeLessThan(150);

    const yieldDuringChase = gelTailYieldPx(stepped.state);
    expect(yieldDuringChase).toBeGreaterThan(0);
    expect(yieldDuringChase).toBeLessThanOrEqual(3);

    const stopped = stopGelSpring(stepped.state);
    expect(stopped.active).toBe(false);
    expect(stopped.velocity).toBe(0);
    expect(gelTailYieldPx(stopped)).toBe(0);
  });
});
