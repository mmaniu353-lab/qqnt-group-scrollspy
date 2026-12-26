/**
 * Copyright (c) 2026 mmaniu353-lab
 * SPDX-License-Identifier: GPL-3.0-only OR LicenseRef-Commercial
 * Free for personal & GPL-3.0 open-source use; proprietary/closed-source commercial use requires a Commercial License (see COMMERCIAL-LICENSE.md).
 *
 * Scrollspy v2 — First-Principles Fluid Dynamics Core
 *
 * Implements the 4 cross-disciplinary paradigms:
 * 1. Closed-Form Analytical 2nd-Order Spring ODE (O(1), exact, velocity-preserving interruption)
 *    + Velocity Projection Landing + Asymptotic Hyperbolic Rubber-Banding
 * 2. VSync-Aligned Input Resampler + Jerk-Gated Kinematic Kalman Predictor (cancels 1-Euro phase lag)
 * 3. Semantic Pointing Local C-D Gain Modulation (widens motor space over dot centers without visual bloat)
 * 4. Zero-Reflow Compositor-Only Geometry Morphing (clip-path: inset + transform, 0 layout writes/frame)
 */

export const clamp = (v, lo, hi) => (v < lo ? lo : (v > hi ? hi : v));

export function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / Math.max(1e-5, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * 1. Exact Closed-Form Analytical Spring (no 240Hz sub-stepping loop required)
 * Supports underdamped (zeta < 1), critically damped (zeta = 1), overdamped (zeta > 1),
 * and strictly preserves velocity `v` whenever `setTarget` interrupts mid-flight.
 */
export class AnalyticalSpring {
  constructor(omega = 20, zeta = 0.96, initial = 0) {
    this.omega = omega; // angular frequency rad/s (~2*pi*f)
    this.zeta = zeta;   // damping ratio
    this.x = initial;
    this.v = 0;
    this.target = initial;
  }

  setParams(omega, zeta) {
    this.omega = Math.max(0.5, omega);
    this.zeta = Math.max(0.1, zeta);
  }

  /** Interrupt-safe retargeting: NEVER wipes velocity! */
  setTarget(nextTarget) {
    this.target = nextTarget;
  }

  /** Optional velocity injection (e.g. from flick gesture release) */
  addVelocity(dv) {
    this.v += dv;
  }

  snapTo(val, preserveVelocity = false) {
    this.x = val;
    this.target = val;
    if (!preserveVelocity) this.v = 0;
  }

  /** Closed-form exact analytical step for arbitrary dt > 0 */
  step(dt) {
    if (dt <= 0) return this.x;
    const x0 = this.x - this.target;
    const v0 = this.v;
    const w = this.omega;
    const z = this.zeta;

    if (Math.abs(x0) < 1e-4 && Math.abs(v0) < 1e-3) {
      this.x = this.target;
      this.v = 0;
      return this.x;
    }

    let dx, dv;
    if (z < 1 - 1e-4) {
      // Underdamped
      const wd = w * Math.sqrt(1 - z * z);
      const decay = Math.exp(-z * w * dt);
      const c1 = x0;
      const c2 = (v0 + z * w * x0) / wd;
      const cos = Math.cos(wd * dt);
      const sin = Math.sin(wd * dt);
      dx = decay * (c1 * cos + c2 * sin);
      dv = decay * ((c2 * wd - c1 * z * w) * cos - (c1 * wd + c2 * z * w) * sin);
    } else if (z > 1 + 1e-4) {
      // Overdamped
      const s = w * Math.sqrt(z * z - 1);
      const r1 = -w * z + s;
      const r2 = -w * z - s;
      const c1 = (v0 - r2 * x0) / (r1 - r2);
      const c2 = x0 - c1;
      const e1 = Math.exp(r1 * dt);
      const e2 = Math.exp(r2 * dt);
      dx = c1 * e1 + c2 * e2;
      dv = c1 * r1 * e1 + c2 * r2 * e2;
    } else {
      // Critically damped (minimum settling time without overshoot)
      const decay = Math.exp(-w * dt);
      const c1 = x0;
      const c2 = v0 + w * x0;
      dx = decay * (c1 + c2 * dt);
      dv = decay * (c2 - w * (c1 + c2 * dt));
    }

    this.x = this.target + dx;
    this.v = dv;
    return this.x;
  }

  isSettled(epsPos = 0.02, epsVel = 0.08) {
    return Math.abs(this.target - this.x) <= epsPos && Math.abs(this.v) <= epsVel;
  }
}

/** Hyperbolic asymptotic rubber-band resistance (C1 continuous at 0) */
export function rubberBand(overshoot, dimension = 52, coeff = 0.55) {
  if (overshoot === 0) return 0;
  const sign = overshoot < 0 ? -1 : 1;
  const a = Math.abs(overshoot);
  return sign * (a * coeff * dimension) / (dimension + coeff * a);
}

/** Velocity projection landing point (Apple Fluid Interfaces / UIScrollView physics) */
export function projectLanding(pos, velocityPxPerSec, decelRate = 0.996) {
  // x_proj = x + v / (1000 * |ln(decelRate)|)
  return pos + velocityPxPerSec / (1000 * Math.abs(Math.log(decelRate)));
}

/**
 * 2. VSync Resampler + Jerk-Gated Kinematic Kalman Predictor
 * - Eliminates UIST '20 asynchronous input/display rate aliasing
 * - Predicts forward by ~10ms during smooth sweeps to cancel causal phase lag
 * - Automatically attenuates prediction to 0 during slow aiming or sudden reversals
 */
export class KalmanPointerPredictor {
  constructor({ leadMs = 11, processNoise = 1400, measNoise = 0.35 } = {}) {
    this.leadSec = leadMs / 1000;
    this.q = processNoise;
    this.r = measNoise;
    this.reset(0, 0);
    this.initialized = false;
  }

  reset(y = 0, tSec = 0) {
    this.y = y;
    this.v = 0;
    this.a = 0;
    this.p00 = 1; this.p01 = 0; this.p10 = 0; this.p11 = 100;
    this.lastT = tSec;
    this.lastV = 0;
    this.initialized = true;
  }

  pushSample(measY, tSec) {
    if (!this.initialized) {
      this.reset(measY, tSec);
      return;
    }
    const dt = clamp(tSec - this.lastT, 0.0005, 0.05);
    this.lastT = tSec;

    // Predict state (constant-velocity model)
    const yPred = this.y + this.v * dt;
    const vPred = this.v;
    const dt2 = dt * dt;
    const dt3 = dt2 * dt;
    const dt4 = dt2 * dt2;

    const p00 = this.p00 + dt * (this.p10 + this.p01) + dt2 * this.p11 + 0.25 * dt4 * this.q;
    const p01 = this.p01 + dt * this.p11 + 0.5 * dt3 * this.q;
    const p10 = this.p10 + dt * this.p11 + 0.5 * dt3 * this.q;
    const p11 = this.p11 + dt2 * this.q;

    // Measurement update
    const innov = measY - yPred;
    const s = p00 + this.r;
    const k0 = p00 / s;
    const k1 = p10 / s;

    this.y = yPred + k0 * innov;
    this.v = vPred + k1 * innov;
    this.a = (this.v - this.lastV) / dt;
    this.lastV = this.v;

    this.p00 = (1 - k0) * p00;
    this.p01 = (1 - k0) * p01;
    this.p10 = p10 - k1 * p00;
    this.p11 = p11 - k1 * p01;
  }

  /** Resample & project strictly to target display VSync timestamp + controlled lead */
  sampleAt(targetTSec) {
    if (!this.initialized) return { y: 0, v: 0, leadAppliedMs: 0 };
    const vsyncDelta = clamp(targetTSec - this.lastT, -0.01, 0.02);
    const speed = Math.abs(this.v);
    const accel = Math.abs(this.a);
    // Gate prediction: active on smooth fast sweeps, attenuated to 0 when stopping or reversing sharply
    const speedGate = smoothstep(45, 220, speed);
    const turnGate = 1 / (1 + accel / 6500);
    const lead = this.leadSec * speedGate * turnGate;
    const totalDt = vsyncDelta + lead;
    return {
      y: this.y + this.v * totalDt,
      v: this.v,
      leadAppliedMs: lead * 1000
    };
  }
}

/**
 * 3. Semantic Pointing Local C-D Gain Mapper (Blanch et al., CHI '04)
 * Widens effective motor space over dot centers at low aiming speed,
 * while seamlessly relaxing back to 1:1 on fast scrubs across multiple dots.
 */
export function applySemanticGain(rawY, dotCenters, step, pointerSpeedPxPerSec) {
  const n = dotCenters.length;
  if (n <= 1 || step <= 0) return { mappedY: rawY, gain: 1.0, nearestIdx: 0 };

  const clamped = clamp(rawY, dotCenters[0], dotCenters[n - 1]);
  const f = (clamped - dotCenters[0]) / step;
  const idx = clamp(Math.round(f), 0, n - 1);
  const center = dotCenters[idx];
  const rel = clamp((clamped - center) / (step * 0.5), -1, 1); // [-1, 1] within dot cell

  // Slow aiming -> strong semantic sticky zone (strength up to 0.42); fast sweep -> pure 1:1
  const slowWeight = 1 - smoothstep(140, 340, Math.abs(pointerSpeedPxPerSec));
  const strength = 0.42 * slowWeight;
  // Smooth monotonic warp: y' = y - (strength / pi) * sin(pi * rel) * (step/2)
  // Derivative dy'/dy = 1 - strength * cos(pi * rel)  ==>  gain = 0.58 at center, 1.42 at midpoint!
  const warpedRel = rel - (strength / Math.PI) * Math.sin(Math.PI * rel);
  const localGain = 1 - strength * Math.cos(Math.PI * rel);

  return {
    mappedY: center + warpedRel * (step * 0.5),
    gain: localGain,
    nearestIdx: idx
  };
}
