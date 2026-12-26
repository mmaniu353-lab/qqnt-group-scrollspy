/**
 * Copyright (c) 2026 mmaniu353-lab
 * SPDX-License-Identifier: GPL-3.0-only OR LicenseRef-Commercial
 * 个人使用与 GPL-3.0 兼容开源项目免费；闭源商业集成需另行获取商业授权（见 COMMERCIAL-LICENSE.md）。
 *
 * 容器级 Scrollspy 侧边栏锚点导航物理引擎 v2（第一性原理流体内核 · Shadow DOM 隔离版）
 *
 * 四大跨学科第一性原理全面落地：
 * 1. 闭式解析二阶弹簧 ODE（AnalyticalSpring）：O(1) 精确解析解，彻底消除 240Hz 子步积分开销；
 *    打断手势严禁速度清零（C¹ 动量守恒）+ 甩手速度投影惯性落点（projectLanding）+ 双曲渐近橡皮筋越界阻尼（rubberBand）
 * 2. VSync 重采样 + 加加速度门控运动学卡尔曼预测器（KalmanPointerPredictor）：
 *    吞入全部 getCoalescedEvents() 高刷子采样并严格重采样到显示 VSync 时刻，快速滑扫时前瞻预测抵消相位滞后，慢速瞄准/急停自动归零
 * 3. 语义指向局部 C-D 增益调制（applySemanticGain, Blanch CHI '04）：
 *    慢速停靠时在 4px 锚点中心平滑降低 C-D 增益至 ~0.58× 放大运动热区，高速滑扫无缝回归 1:1
 * 4. 零回流纯合成胶囊气泡（clip-path: inset() + WAAPI 槽位切换）：
 *    彻底消灭每帧写入 style.width 与强制同步回流 offsetWidth，实现动画期间 0 Layout Reflow
 *
 * 完整保留全部 QQNT 生产特性：
 * - column-reverse 负 scrollTop 坐标归一化、右侧贴边 ResizeObserver、亮/暗双主题隔离
 * - 轨道顶部 24px 自动上滑扫描开关按钮、650ms 拖拽防弹回保护窗、密集轨道边缘自动平移
 * - 默认不受 Windows MinAnimate=0 (prefers-reduced-motion) 静默禁用流体物理，并支持配置开关
 */

const clamp = (v, lo, hi) => (v < lo ? lo : (v > hi ? hi : v));

function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / Math.max(1e-5, e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/* =========================================================================
 * 1. 第一性原理数学原语（闭式解析 ODE + 橡皮筋 + 速度投影 + 卡尔曼 + 语义 C-D）
 * ========================================================================= */

/**
 * 闭式解析二阶弹簧 ODE：直接求解欠阻尼 / 临界阻尼 / 过阻尼解析表达式，
 * O(1) 零子步误差，支持任意帧率（60/120/144/240Hz），改目标永不清零速度。
 */
export class AnalyticalSpring {
  constructor(omega = 20, zeta = 0.96, initial = 0) {
    this.omega = Math.max(0.5, omega);
    this.zeta = Math.max(0.1, zeta);
    this.x = initial;
    this.v = 0;
    this.target = initial;
  }

  setParams(omega, zeta) {
    this.omega = Math.max(0.5, omega);
    this.zeta = Math.max(0.1, zeta);
  }

  /** 安全改目标：严格保留当前速度 v，保证打断手势时速度 C¹ 连续 */
  setTarget(nextTarget) {
    this.target = nextTarget;
  }

  addVelocity(dv) {
    this.v += dv;
  }

  snapTo(val, preserveVelocity = false) {
    this.x = val;
    this.target = val;
    if (!preserveVelocity) this.v = 0;
  }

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

    let dx;
    let dv;
    if (z < 1 - 1e-4) {
      const wd = w * Math.sqrt(1 - z * z);
      const decay = Math.exp(-z * w * dt);
      const c1 = x0;
      const c2 = (v0 + z * w * x0) / wd;
      const cos = Math.cos(wd * dt);
      const sin = Math.sin(wd * dt);
      dx = decay * (c1 * cos + c2 * sin);
      dv = decay * ((c2 * wd - c1 * z * w) * cos - (c1 * wd + c2 * z * w) * sin);
    } else if (z > 1 + 1e-4) {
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

/** 渐近双曲橡皮筋阻尼（在 0 点一阶导数连续，彻底取代硬 clamp 撞墙） */
export function rubberBand(overshoot, dimension = 46, coeff = 0.55) {
  if (!overshoot) return 0;
  const sign = overshoot < 0 ? -1 : 1;
  const a = Math.abs(overshoot);
  return sign * (a * coeff * dimension) / (dimension + coeff * a);
}

/** 速度投影惯性落点：x_proj = x + v / (1000 * |ln d|) */
export function projectLanding(pos, velocityPxPerSec, decelRate = 0.992) {
  return pos + velocityPxPerSec / (1000 * Math.abs(Math.log(decelRate)));
}

/**
 * VSync 对齐输入重采样器 + 加加速度门控运动学卡尔曼预测器
 * - 消除 1000Hz 鼠标与 60/120/144Hz 屏幕间的异步采样拍频抖动
 * - 快速平滑滑扫时前瞻预测 ~18ms 抵消渲染与滤波相位滞后
 * - 慢速精准瞄准或突然转向时自动将前瞻衰减归零，绝不产生过冲飘移
 */
export class KalmanPointerPredictor {
  constructor({ leadMs = 18, processNoise = 2200, measNoise = 0.28 } = {}) {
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
    this.p00 = 1;
    this.p01 = 0;
    this.p10 = 0;
    this.p11 = 100;
    this.lastT = tSec;
    this.lastV = 0;
    this.initialized = true;
  }

  pushSample(measY, tSec) {
    if (!this.initialized) {
      this.reset(measY, tSec);
      return;
    }
    const rawDt = tSec - this.lastT;
    if (rawDt <= 0.0001) {
      // 同一时间戳多次采样：直接融合观测值而不除零
      const s = this.p00 + this.r;
      const k0 = this.p00 / s;
      this.y += k0 * (measY - this.y);
      this.p00 *= (1 - k0);
      return;
    }
    const dt = clamp(rawDt, 0.0005, 0.05);
    this.lastT = tSec;

    const yPred = this.y + this.v * dt;
    const vPred = this.v;
    const dt2 = dt * dt;
    const dt3 = dt2 * dt;
    const dt4 = dt2 * dt2;

    const p00 = this.p00 + dt * (this.p10 + this.p01) + dt2 * this.p11 + 0.25 * dt4 * this.q;
    const p01 = this.p01 + dt * this.p11 + 0.5 * dt3 * this.q;
    const p10 = this.p10 + dt * this.p11 + 0.5 * dt3 * this.q;
    const p11 = this.p11 + dt2 * this.q;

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

  sampleAt(targetTSec) {
    if (!this.initialized) return { y: 0, v: 0, leadAppliedMs: 0 };
    const vsyncDelta = clamp(targetTSec - this.lastT, -0.008, 0.02);
    const speed = Math.abs(this.v);
    const accel = Math.abs(this.a);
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
 * 语义指向局部 C-D 增益映射（Blanch et al., CHI '04）
 * 慢速瞄准圆点中心时局部降低增益（~0.58×），不改变 4px 视觉外观却显著放宽运动热区；
 * 高速跨段滑扫或超密集像素带（step < 10px）下平滑回归纯 1:1 直通。
 */
export function applySemanticGain(rawY, dotCenters, step, pointerSpeedPxPerSec) {
  const n = dotCenters ? dotCenters.length : 0;
  if (n <= 1 || step < 10) {
    const lo = n > 0 ? dotCenters[0] : rawY;
    const hi = n > 0 ? dotCenters[n - 1] : rawY;
    const clamped = clamp(rawY, lo, hi);
    const idx = n > 1 && step > 0 ? clamp(Math.round((clamped - lo) / step), 0, n - 1) : 0;
    return { mappedY: clamped, gain: 1.0, nearestIdx: idx };
  }

  const clamped = clamp(rawY, dotCenters[0], dotCenters[n - 1]);
  const f = (clamped - dotCenters[0]) / step;
  const idx = clamp(Math.round(f), 0, n - 1);
  const center = dotCenters[idx];
  const halfStep = step * 0.5;
  const rel = clamp((clamped - center) / halfStep, -1, 1);

  const slowWeight = 1 - smoothstep(140, 340, Math.abs(pointerSpeedPxPerSec));
  const strength = 0.42 * slowWeight;
  const warpedRel = rel - (strength / Math.PI) * Math.sin(Math.PI * rel);
  const localGain = 1 - strength * Math.cos(Math.PI * rel);

  return {
    mappedY: center + warpedRel * halfStep,
    gain: localGain,
    nearestIdx: idx
  };
}

/* 向后兼容导出：保留 SecondOrderDynamics 与 OneEuroFilter，确保旧单测与外部调用不断裂 */
export class SecondOrderDynamics {
  constructor(f = 3.2, z = 0.98, r = 0.0, x0 = 0) {
    this.xp = x0;
    this.y = x0;
    this.yd = 0;
    this.prevY = x0;
    this.prevYd = 0;
    this.target = x0;
    this.setParams(f, z, r);
  }

  setParams(f, z, r) {
    const pi = Math.PI;
    this.f = f;
    this.z = z;
    this.r = r;
    this._w = 2 * pi * f;
    this._z = z;
    this._d = this._w * Math.sqrt(Math.abs(z * z - 1));
    this.k1 = z / (pi * f);
    this.k2 = 1 / (this._w * this._w);
    this.k3 = (r * z) / (2 * pi * f);
  }

  snapTo(val) {
    this.xp = val;
    this.y = val;
    this.prevY = val;
    this.yd = 0;
    this.prevYd = 0;
    this.target = val;
  }

  snapshot() {
    this.prevY = this.y;
    this.prevYd = this.yd;
  }

  update(dt, x) {
    this.target = x;
    if (dt <= 0) return this.y;
    const xd = (x - this.xp) / dt;
    this.xp = x;

    let k1Stable;
    let k2Stable;
    if (this._w * dt < this._z) {
      k1Stable = this.k1;
      k2Stable = Math.max(this.k2, (dt * dt) / 2 + (dt * this.k1) / 2, dt * this.k1);
    } else {
      const t1 = Math.exp(-this._z * this._w * dt);
      const alpha = 2 * t1 * (this._z <= 1 ? Math.cos(dt * this._d) : Math.cosh(dt * this._d));
      const beta = t1 * t1;
      const t2 = dt / (1 + beta - alpha);
      k1Stable = (1 - beta) * t2;
      k2Stable = dt * t2;
    }

    this.y += dt * this.yd;
    this.yd += (dt * (x + this.k3 * xd - this.y - k1Stable * this.yd)) / k2Stable;
    return this.y;
  }

  getHermite(alpha, dt) {
    const t2 = alpha * alpha;
    const t3 = t2 * alpha;
    return (2 * t3 - 3 * t2 + 1) * this.prevY
      + (t3 - 2 * t2 + alpha) * dt * this.prevYd
      + (-2 * t3 + 3 * t2) * this.y
      + (t3 - t2) * dt * this.yd;
  }

  getVel(alpha) {
    return this.prevYd + (this.yd - this.prevYd) * alpha;
  }

  isSettled(epsPos = 0.02, epsVel = 0.08) {
    return Math.abs(this.target - this.y) <= epsPos && Math.abs(this.yd) <= epsVel;
  }
}

export class OneEuroFilter {
  constructor(minCutoff = 2.6, beta = 0.06, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.xPrev = 0;
    this.dxPrev = 0;
    this.initialized = false;
  }

  reset(val = 0) {
    this.xPrev = val;
    this.dxPrev = 0;
    this.initialized = true;
  }

  _alpha(cutoff, dt) {
    const tau = 1.0 / (2.0 * Math.PI * cutoff);
    return 1.0 / (1.0 + tau / Math.max(dt, 1e-4));
  }

  filter(x, dt) {
    if (!this.initialized) {
      this.reset(x);
      return x;
    }
    const safeDt = Math.max(dt, 1e-4);
    const dx = (x - this.xPrev) / safeDt;
    const dxHat = this.dxPrev + this._alpha(this.dCutoff, safeDt) * (dx - this.dxPrev);
    const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
    const xHat = this.xPrev + this._alpha(cutoff, safeDt) * (x - this.xPrev);
    this.xPrev = xHat;
    this.dxPrev = dxHat;
    return xHat;
  }
}

/**
 * 将任意锚点目标位置规范为 [0, maxScroll] 内严格递增的序列。
 * 底部之外不可达的末尾锚点会平滑压缩到 maxScroll 附近，避免点击越界。
 */
export function normalizeAnchorStops(values, maxScroll) {
  const n = values ? values.length : 0;
  const stops = new Float32Array(n);
  if (n === 0) return stops;
  const max = Math.max(0, Number(maxScroll) || 0);
  for (let i = 0; i < n; i++) {
    const raw = Number(values[i]);
    stops[i] = Math.max(0, Number.isFinite(raw) ? raw : (i === 0 ? 0 : stops[i - 1] + 1));
  }
  if (n === 1) {
    if (max > 0) stops[0] = Math.min(stops[0], max);
    return stops;
  }
  for (let i = 1; i < n; i++) {
    if (stops[i] <= stops[i - 1]) stops[i] = stops[i - 1] + 1;
  }
  if (max > 0 && stops[0] >= max - 1) {
    const minVal = stops[0];
    const span = Math.max(1, stops[n - 1] - minVal);
    for (let i = 0; i < n; i++) {
      stops[i] = ((stops[i] - minVal) / span) * max;
    }
    return stops;
  }
  if (max > 0 && stops[n - 1] > max) {
    let startIdx = n - 1;
    for (let i = 1; i < n; i++) {
      if (stops[i] > max - 40) {
        startIdx = i;
        break;
      }
    }
    const rawBase = stops[startIdx - 1];
    const base = Math.min(rawBase, Math.max(0, max - 32));
    const span = Math.max(1, max - base);
    const rawSpan = Math.max(1, stops[n - 1] - rawBase);
    for (let i = startIdx; i < n; i++) {
      stops[i] = base + span * ((stops[i] - rawBase) / rawSpan);
    }
  }
  if (max > 0) {
    for (let i = 0; i < n; i++) {
      if (stops[i] > max) stops[i] = max;
    }
  }
  return stops;
}

/* =========================================================================
 * 2. Shadow DOM 隔离样式（零回流 clip-path 胶囊 + 亮/暗双主题无缝切换）
 * ========================================================================= */
const SHADOW_STYLES = `
:host {
  all: initial;
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 99980;
  --rail-right: 14px;
  --rail-top: 50vh;
  --rail-max-h: calc(100vh - 80px);
  --rail-width: 24px;
  --rail-ring-size: 24px;
  --rail-pad-y: 8px;
  --dot-step: 20px;

  --dot-color: #ffffff;
  --dot-idle-opacity: 0.32;
  --ring-active-bg: rgba(38, 38, 42, 0.72);
  --ring-active-border: rgba(255, 255, 255, 0.20);
  --ring-hover-bg: rgba(255, 255, 255, 0.06);
  --ring-hover-border: rgba(255, 255, 255, 0.16);
  --ring-focus-border: rgba(255, 255, 255, 0.38);
  --ring-focus-shadow: rgba(255, 255, 255, 0.22);

  --tooltip-bg: rgba(30, 30, 34, 0.96);
  --tooltip-border: rgba(255, 255, 255, 0.14);
  --tooltip-border-stroke: rgba(255, 255, 255, 0.22);
  --tooltip-color: rgba(255, 255, 255, 0.94);
  --tooltip-shadow: 0 4px 16px rgba(0, 0, 0, 0.42);
  --tooltip-drop-shadow: 0 4px 14px rgba(0, 0, 0, 0.44);
  --tooltip-gap: 10px;
  --tooltip-height: 29px;
  --tooltip-max-w: 300px;
  --tooltip-font: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
}

:host([data-theme="light"]) {
  --dot-color: #1f2329;
  --dot-idle-opacity: 0.34;
  --ring-active-bg: rgba(31, 35, 41, 0.11);
  --ring-active-border: rgba(31, 35, 41, 0.24);
  --ring-hover-bg: rgba(31, 35, 41, 0.05);
  --ring-hover-border: rgba(31, 35, 41, 0.18);
  --ring-focus-border: rgba(0, 153, 255, 0.55);
  --ring-focus-shadow: rgba(0, 153, 255, 0.24);

  --tooltip-bg: rgba(255, 255, 255, 0.97);
  --tooltip-border: rgba(15, 23, 42, 0.12);
  --tooltip-border-stroke: rgba(15, 23, 42, 0.18);
  --tooltip-color: #1f2329;
  --tooltip-shadow: 0 4px 16px rgba(15, 23, 42, 0.16);
  --tooltip-drop-shadow: 0 4px 14px rgba(15, 23, 42, 0.16);
}

:host([hidden]) {
  display: none !important;
}

*, *::before, *::after {
  box-sizing: border-box;
}

.scrollspy-dock {
  position: fixed;
  right: var(--rail-right);
  top: var(--rail-top);
  transform: translateY(-50%);
  z-index: 100;
  width: var(--rail-width);
  max-height: var(--rail-max-h);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  pointer-events: none;
}

.scrollspy-scan-btn {
  position: relative;
  flex: 0 0 auto;
  width: var(--rail-width);
  height: var(--rail-width);
  padding: 0;
  margin: 0;
  border-radius: 9999px;
  border: 1px solid var(--ring-hover-border);
  background: var(--ring-active-bg);
  color: var(--dot-color);
  opacity: 0.62;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: auto;
  cursor: pointer;
  outline: none;
  transition: opacity 150ms ease, border-color 150ms ease, background-color 150ms ease, transform 150ms ease, color 150ms ease;
}

.scrollspy-scan-btn:hover,
.scrollspy-scan-btn:focus-visible {
  opacity: 1;
  border-color: var(--ring-active-border);
  transform: scale(1.06);
}

.scrollspy-scan-btn[data-state="on"] {
  opacity: 0.94;
  color: #38bdf8;
  border-color: rgba(56, 189, 248, 0.5);
  background: rgba(56, 189, 248, 0.14);
}

:host([data-theme="light"]) .scrollspy-scan-btn[data-state="on"] {
  color: #0284c7;
  border-color: rgba(2, 132, 199, 0.45);
  background: rgba(2, 132, 199, 0.12);
}

.scrollspy-scan-btn[data-state="scanning"] {
  opacity: 1;
  color: #38bdf8;
  border-color: rgba(56, 189, 248, 0.78);
  background: rgba(56, 189, 248, 0.2);
  box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.18);
}

:host([data-theme="light"]) .scrollspy-scan-btn[data-state="scanning"] {
  color: #0284c7;
  border-color: rgba(2, 132, 199, 0.68);
  background: rgba(2, 132, 199, 0.16);
}

.scrollspy-scan-btn[data-state="scanning"] .scan-arrow {
  animation: scrollspy-scan-float 900ms ease-in-out infinite;
}

@keyframes scrollspy-scan-float {
  0%, 100% { transform: translateY(1px); }
  50% { transform: translateY(-1.8px); }
}

.scrollspy-btn-tip {
  position: fixed;
  top: 0;
  right: calc(var(--rail-right) + var(--rail-width) + var(--tooltip-gap));
  z-index: 102;
  height: var(--tooltip-height);
  padding: 6px 12px;
  background-color: var(--tooltip-bg);
  border: 1px solid var(--tooltip-border);
  border-radius: 9999px;
  color: var(--tooltip-color);
  font-family: var(--tooltip-font);
  font-size: 12px;
  line-height: 1.25;
  white-space: nowrap;
  display: flex;
  align-items: center;
  box-shadow: var(--tooltip-shadow);
  pointer-events: none;
  opacity: 0;
  transform: translate3d(6px, -9999px, 0) scale(0.96);
  transition: opacity 130ms ease, transform 130ms ease;
}

.scrollspy-btn-tip.is-visible {
  opacity: 1;
}

.scrollspy-rail {
  position: relative;
  flex: 0 1 auto;
  min-height: 0;
  width: var(--rail-width);
  max-height: calc(var(--rail-max-h) - 32px);
  padding: var(--rail-pad-y) 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-width: none;
  user-select: none;
  touch-action: none;
  pointer-events: auto;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}

.scrollspy-rail::-webkit-scrollbar {
  display: none;
}

.scrollspy-rail.is-scrubbing,
.scrollspy-rail.is-scrubbing .scrollspy-dot-btn {
  cursor: ns-resize;
}

.scrollspy-track {
  position: relative;
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  will-change: transform;
}

.scrollspy-ring {
  position: absolute;
  left: 50%;
  top: 0;
  width: var(--rail-ring-size);
  height: var(--rail-ring-size);
  margin-left: calc(var(--rail-ring-size) * -0.5);
  margin-top: calc(var(--rail-ring-size) * -0.5);
  border-radius: 9999px;
  pointer-events: none;
  will-change: transform, opacity;
  transform: translate3d(0, 0, 0) scale(1);
  opacity: 0;
}

.scrollspy-ring--active {
  z-index: 1;
  background-color: var(--ring-active-bg);
  border: 1px solid var(--ring-active-border);
}

.scrollspy-ring--hover {
  z-index: 2;
  background-color: var(--ring-hover-bg);
  border: 1px solid var(--ring-hover-border);
}

.scrollspy-ring--hover.is-focus-ring {
  border-color: var(--ring-focus-border);
  box-shadow: 0 0 0 1px var(--ring-focus-shadow);
}

.scrollspy-dot-btn {
  position: relative;
  z-index: 3;
  flex: 0 0 auto;
  width: var(--rail-width);
  height: var(--dot-step);
  padding: 0;
  margin: 0;
  border: 0;
  background: transparent;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  outline: none;
  touch-action: none;
}

.scrollspy-dot-btn:focus-visible {
  outline: none;
}

.scrollspy-dot {
  display: block;
  width: 4px;
  height: 4px;
  border-radius: 9999px;
  background-color: var(--dot-color);
  opacity: var(--dot-idle-opacity);
  pointer-events: none;
  will-change: transform, opacity;
  transform: translate3d(0, 0, 0) scale(1);
}

:host([data-dense]) {
  --rail-width: 20px;
  --rail-ring-size: 22px;
  --dot-step: 2px;
}

:host([data-dense]) .scrollspy-dot {
  width: 1px;
  height: 1px;
  min-width: 1px;
  min-height: 1px;
  border-radius: 0;
}

/* v2 零回流纯合成胶囊：固定外宽，仅更新 clip-path: inset() + transform（0 Layout Writes） */
.scrollspy-tooltip {
  position: fixed;
  top: 0;
  right: calc(var(--rail-right) + var(--rail-width) + var(--tooltip-gap));
  z-index: 101;
  width: var(--tooltip-max-w, 300px);
  height: var(--tooltip-height);
  pointer-events: none;
  opacity: 0;
  transform: translate3d(8px, -9999px, 0) scale(0.96);
  transform-origin: right center;
  will-change: transform, opacity;
  filter: drop-shadow(0 0 0.75px var(--tooltip-border-stroke)) drop-shadow(var(--tooltip-drop-shadow));
}

.scrollspy-tooltip-bg {
  position: absolute;
  inset: 0;
  border-radius: 9999px;
  background-color: var(--tooltip-bg);
  padding: 6px 13px;
  display: flex;
  align-items: center;
  will-change: clip-path;
  clip-path: inset(0px 0px 0px 180px round 9999px);
}

.scrollspy-tooltip-inner {
  position: relative;
  width: 100%;
  height: 17px;
  overflow: hidden;
  color: var(--tooltip-color);
  font-family: var(--tooltip-font);
  font-size: 12.5px;
  font-weight: 400;
  line-height: 17px;
}

.scrollspy-tooltip-text {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 17px;
  line-height: 17px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  text-align: right;
  opacity: 0;
  transform: translate3d(0, 5px, 0);
  will-change: transform, opacity;
}

.scrollspy-tooltip-text.is-current {
  opacity: 1;
  transform: translate3d(0, 0, 0);
}

.scrollspy-tooltip-probe {
  position: fixed;
  top: -9999px;
  left: -9999px;
  visibility: hidden;
  pointer-events: none;
  padding: 6px 13px;
  border: 1px solid transparent;
  font-family: var(--tooltip-font);
  font-size: 12.5px;
  font-weight: 400;
  line-height: 1.25;
  white-space: nowrap;
  max-width: var(--tooltip-max-w, 300px);
}

:host([data-reduced-motion="true"]) .scrollspy-tooltip-text,
:host([data-reduced-motion="true"]) .scrollspy-scan-btn,
:host([data-reduced-motion="true"]) .scrollspy-btn-tip {
  transition: none !important;
}
`;

/* =========================================================================
 * 3. 容器级 Scrollspy 实例 v2（闭式解析 + 卡尔曼预测 + 零回流 + 语义 C-D）
 * ========================================================================= */
export class ContainerScrollspyRail {
  constructor(options = {}) {
    this.options = {
      insetRight: 12,
      theme: 'dark',
      respectReducedMotion: false,
      ...options
    };

    this.scrollContainer = null;
    this.hostEl = null;
    this.shadowRoot = null;
    this.railEl = null;
    this.tooltipEl = null;
    this.tooltipBgEl = null;
    this.tooltipA = null;
    this.tooltipB = null;
    this.tooltipProbe = null;

    this.trackEl = null;
    this.activeRingEl = null;
    this.hoverRingEl = null;

    this.anchorItems = [];
    this.anchorSignature = '';
    this.dotButtons = [];
    this.dotNodes = [];

    this.anchorStops = new Float32Array(0);
    this.dotCenters = new Float32Array(0);
    this.dotLastScale = new Float32Array(0);
    this.dotLastOp = new Float32Array(0);
    this.dotLastPull = new Float32Array(0);

    this.cachedStep = 20;
    this.cachedTrackOriginY = 0;
    this.cachedRailTop = 0;
    this.cachedRailBottom = 0;
    this.cachedMaxScroll = 0;
    this.cachedContainerH = 0;
    this.cachedContainerTop = 0;
    this.cachedContainerBottom = 0;
    this.cachedViewportW = typeof window !== 'undefined' ? window.innerWidth : 1280;
    this.tooltipMaxW = Math.min(300, Math.max(120, this.cachedViewportW - 88));
    this.isRailScrollable = false;

    this.widthCache = new Map();
    this.intersectionObserver = null;
    this.resizeObserver = null;
    this.visibleAnchors = new Set();
    this.activeIndex = 0;
    this.observerActiveIndex = -1;

    this.MAX_FRAME_DT = 0.05;
    this.rafId = null;
    this.lastRafTime = 0;
    this.resizeRafId = null;
    this.destroyed = false;

    /* 闭式解析二阶弹簧（O(1) 单步求解，无 240Hz 子步循环） */
    this.activeYSpring = new AnalyticalSpring(19.5, 0.92, 0);
    this.activeOpSpring = new AnalyticalSpring(24.0, 1.0, 0);
    this.hoverYSpring = new AnalyticalSpring(26.0, 0.94, 0);
    this.hoverOpSpring = new AnalyticalSpring(26.0, 1.0, 0);
    this.hoverScaleSpring = new AnalyticalSpring(25.0, 0.92, 0.64);

    this.tipYSpring = new AnalyticalSpring(26.0, 0.96, 0);
    this.tipXSpring = new AnalyticalSpring(25.0, 0.96, 8);
    this.tipOpSpring = new AnalyticalSpring(26.0, 1.0, 0);
    this.tipWSpring = new AnalyticalSpring(22.0, 0.96, 120);

    this.scrollSpring = new AnalyticalSpring(13.0, 0.98, 0);
    this.railScrollSpring = new AnalyticalSpring(19.0, 1.0, 0);
    this.rubberSpring = new AnalyticalSpring(20.0, 0.78, 0);

    /* VSync 重采样 + 卡尔曼预测指针管线 */
    this.ptrPredictor = new KalmanPointerPredictor({ leadMs: 18, processNoise: 2200, measNoise: 0.28 });
    this.lastPointerRawTrackY = 0;
    this.pointerTrackY = 0;
    this.currentSemanticGain = 1.0;
    this.lastKalmanLeadMs = 0;
    this.tooltipLayoutWrites = 0;
    this.lastClipInset = -1;

    this.isHoveringRail = false;
    this.isPointerDown = false;
    this.isScrubbing = false;
    this.activePointerId = null;
    this.pointerDownType = 'mouse';
    this.pointerDownClientY = 0;
    this.hoverIndex = -1;
    this.focusedIndex = -1;
    this.hoverTargetLocalY = 0;
    this.hoverRingVisible = false;

    this.scrollSpringActive = false;
    this.scrollSpringStartTime = 0;
    this.lastWrittenScrollY = 0;
    this.lastScrollEventTime = -9999;
    this.lastScrubClientY = 0;
    this.lastScrubFracIdx = 0;
    this.programmaticScrollUntil = 0;
    this.pendingRebuild = null;

    this.tipActiveSlot = 0;
    this.tipCurrentTitle = '';
    this.tipCurrentIndex = -1;
    this.tipWantVisible = false;
    this.tipWasVisible = false;
    this.touchPeekTimer = null;

    this._bindHandlers();
    this._mountShadowDom();
  }

  _normalizeTimestampSec(rawTimeStamp) {
    const nowMs = performance.now();
    const tsMs = (Number.isFinite(rawTimeStamp) && rawTimeStamp > 0 && Math.abs(rawTimeStamp - nowMs) < 5000)
      ? rawTimeStamp
      : nowMs;
    return tsMs * 0.001;
  }

  _bindHandlers() {
    this._onContainerScroll = () => {
      if (!this.scrollContainer) return;
      const now = performance.now();
      const y = this._readScrollPosition();
      if (
        this.scrollSpringActive &&
        !this.isScrubbing &&
        now > this.programmaticScrollUntil &&
        Math.abs(y - this.lastWrittenScrollY) > 16 &&
        now - this.scrollSpringStartTime > 260
      ) {
        this.cancelSpringScroll();
      }
      if (!this.scrollSpringActive) {
        this.lastScrollEventTime = now;
      }
      this._resolveObserverActive();
      this.wakeLoop();
    };

    this._onCancelSpring = () => {
      this.programmaticScrollUntil = 0;
      this.cancelSpringScroll();
    };

    this._onContainerPointerDown = (ev) => {
      if (this.dockEl && this.dockEl.contains(ev.target)) return;
      this.programmaticScrollUntil = 0;
      this.cancelSpringScroll();
    };

    this._onTouchStart = (ev) => {
      if (this.railEl && !this.railEl.contains(ev.target)) {
        this.cancelSpringScroll();
      }
    };

    this._onWindowResize = () => {
      if (this.resizeRafId !== null) return;
      this.resizeRafId = requestAnimationFrame(() => {
        this.resizeRafId = null;
        this.widthCache.clear();
        this.syncContainerLayout();
        this.updateRailDensity();
        this.measureGeometry();
        this.wakeLoop();
      });
    };

    this._onKeyDown = (ev) => {
      if (!this.hostEl || this.hostEl.hidden) return;
      const n = this.dotButtons.length;
      if (n === 0) return;

      const activeInShadow = this.shadowRoot && this.shadowRoot.activeElement;
      const inRail = Boolean(activeInShadow && this.railEl && this.railEl.contains(activeInShadow));

      if (!inRail) {
        if (!ev.altKey) return;
        const tag = ev.target && ev.target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (ev.target && ev.target.isContentEditable)) {
          return;
        }
      }

      const curIdx = inRail && activeInShadow.dataset.index !== undefined
        ? Number(activeInShadow.dataset.index)
        : this.activeIndex;

      let next = null;
      if (ev.key === 'ArrowDown') next = Math.min(n - 1, curIdx + 1);
      else if (ev.key === 'ArrowUp') next = Math.max(0, curIdx - 1);
      else if (ev.key === 'Home') next = 0;
      else if (ev.key === 'End') next = n - 1;

      if (next !== null) {
        ev.preventDefault();
        if (inRail) {
          this.dotButtons[next].focus();
        } else {
          this.scrollToIndex(next, 'keyboard');
        }
      }
    };

    this._tick = (now) => this.tick(now);
  }

  _mountShadowDom() {
    const existing = document.querySelector('[data-qqnt-scrollspy-host]');
    if (existing) existing.remove();

    const host = document.createElement('div');
    host.setAttribute('data-qqnt-scrollspy-host', 'true');
    host.setAttribute('data-theme', this.options.theme || 'dark');
    host.setAttribute('data-engine', 'v2-first-principles');
    host.hidden = true;

    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>${SHADOW_STYLES}</style>
      <div class="scrollspy-dock">
        <button type="button" class="scrollspy-scan-btn" data-state="off" aria-pressed="false" aria-label="自动上滑扫描开关">
          <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path class="scan-arrow" d="M8 12.2V3.8M4.6 7.1 8 3.7l3.4 3.4" />
          </svg>
        </button>
        <nav class="scrollspy-rail" aria-label="群聊记录锚点导航"></nav>
      </div>
      <div class="scrollspy-btn-tip" role="tooltip" aria-hidden="true"></div>
      <div class="scrollspy-tooltip" role="tooltip" aria-hidden="true">
        <div class="scrollspy-tooltip-bg">
          <div class="scrollspy-tooltip-inner">
            <span class="scrollspy-tooltip-text is-current" data-slot="a"></span>
            <span class="scrollspy-tooltip-text" data-slot="b" aria-hidden="true"></span>
          </div>
        </div>
      </div>
      <span class="scrollspy-tooltip-probe" aria-hidden="true"></span>
    `;

    (document.body || document.documentElement).appendChild(host);

    this.hostEl = host;
    this.shadowRoot = shadow;
    this.dockEl = shadow.querySelector('.scrollspy-dock');
    this.scanBtnEl = shadow.querySelector('.scrollspy-scan-btn');
    this.scanBtnTipEl = shadow.querySelector('.scrollspy-btn-tip');
    this.scanToggleHandler = null;
    this.scanBtnLabel = '自动上滑扫描：关（点击开启）';
    this.railEl = shadow.querySelector('.scrollspy-rail');
    this.tooltipEl = shadow.querySelector('.scrollspy-tooltip');
    this.tooltipBgEl = shadow.querySelector('.scrollspy-tooltip-bg');
    this.tooltipA = shadow.querySelector('[data-slot="a"]');
    this.tooltipB = shadow.querySelector('[data-slot="b"]');
    this.tooltipProbe = shadow.querySelector('.scrollspy-tooltip-probe');

    this._syncTooltipMaxWidth();
    this._syncReducedAttr();
    this._bindScanButtonEvents();
    this._bindRailPointerEvents();
    window.addEventListener('resize', this._onWindowResize, { passive: true });
    window.addEventListener('keydown', this._onKeyDown);
  }

  _syncTooltipMaxWidth() {
    this.tooltipMaxW = Math.min(300, Math.max(120, this.cachedViewportW - 88));
    if (this.hostEl) {
      this.hostEl.style.setProperty('--tooltip-max-w', `${this.tooltipMaxW}px`);
    }
  }

  _syncReducedAttr() {
    if (!this.hostEl) return;
    if (this._prefersReducedMotion()) {
      this.hostEl.setAttribute('data-reduced-motion', 'true');
    } else {
      this.hostEl.removeAttribute('data-reduced-motion');
    }
  }

  setRespectReducedMotion(flag) {
    this.options.respectReducedMotion = Boolean(flag);
    this._syncReducedAttr();
  }

  _bindScanButtonEvents() {
    if (!this.scanBtnEl) return;
    const showBtnTip = () => {
      if (!this.scanBtnTipEl || !this.scanBtnEl) return;
      const r = this.scanBtnEl.getBoundingClientRect();
      const y = clamp(r.top + r.height * 0.5 - 14.5, 8, Math.max(8, window.innerHeight - 38));
      this.scanBtnTipEl.textContent = this.scanBtnLabel;
      this.scanBtnTipEl.style.transform = `translate3d(0, ${y.toFixed(1)}px, 0) scale(1)`;
      this.scanBtnTipEl.classList.add('is-visible');
      this.scanBtnTipEl.setAttribute('aria-hidden', 'false');
    };
    const hideBtnTip = () => {
      if (!this.scanBtnTipEl) return;
      this.scanBtnTipEl.classList.remove('is-visible');
      this.scanBtnTipEl.setAttribute('aria-hidden', 'true');
      this.scanBtnTipEl.style.transform = 'translate3d(6px, -9999px, 0) scale(0.96)';
    };

    this.scanBtnEl.addEventListener('pointerenter', () => {
      this._isHoveringScanBtn = true;
      showBtnTip();
    });
    this.scanBtnEl.addEventListener('focus', () => {
      this._isHoveringScanBtn = true;
      showBtnTip();
    });
    this.scanBtnEl.addEventListener('pointerleave', () => {
      this._isHoveringScanBtn = false;
      hideBtnTip();
    });
    this.scanBtnEl.addEventListener('blur', () => {
      this._isHoveringScanBtn = false;
      hideBtnTip();
    });
    this.scanBtnEl.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    this.scanBtnEl.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (typeof this.scanToggleHandler === 'function') {
        this.scanToggleHandler();
      }
      if (this._isHoveringScanBtn) {
        setTimeout(showBtnTip, 20);
      }
    });
  }

  setScanToggleHandler(handler) {
    this.scanToggleHandler = typeof handler === 'function' ? handler : null;
  }

  setScanButtonState({ enabled = false, scanning = false, count = 0, complete = false, visible = true } = {}) {
    if (!this.scanBtnEl) return;
    this.scanBtnEl.hidden = !visible;
    const state = scanning ? 'scanning' : (enabled ? 'on' : 'off');
    this.scanBtnEl.setAttribute('data-state', state);
    this.scanBtnEl.setAttribute('aria-pressed', String(Boolean(enabled || scanning)));

    const c = Number(count) || 0;
    if (scanning) {
      this.scanBtnLabel = `自动上滑扫描中 · 已收 ${c} 条（点击停止）`;
    } else if (enabled) {
      this.scanBtnLabel = complete && c > 0
        ? `自动上滑：开 · 已缓存 ${c} 条（点击关闭）`
        : `自动上滑：开（点击关闭）`;
    } else {
      this.scanBtnLabel = c > 0
        ? `自动上滑：关 · 已缓存 ${c} 条（点击开启扫描）`
        : `自动上滑：关（点击开启扫描历史）`;
    }
    this.scanBtnEl.setAttribute('aria-label', this.scanBtnLabel);
    if (this.scanBtnTipEl?.classList.contains('is-visible')) {
      this.scanBtnTipEl.textContent = this.scanBtnLabel;
    }
  }

  _bindRailPointerEvents() {
    const rail = this.railEl;

    rail.addEventListener('pointerenter', (ev) => {
      if (ev.pointerType === 'touch' || this.dotButtons.length === 0) return;
      this.isHoveringRail = true;
      this.focusedIndex = -1;
      this.syncContainerLayout();
      this.measureGeometry();
      this._processPointerY(ev.clientY, ev.timeStamp, true);
    });

    rail.addEventListener('pointerdown', (ev) => {
      if (this.dotButtons.length === 0 || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
      ev.stopPropagation();
      this.isPointerDown = true;
      this.isScrubbing = false;
      this.activePointerId = ev.pointerId;
      this.pointerDownType = ev.pointerType || 'mouse';
      this.pointerDownClientY = ev.clientY;
      this.focusedIndex = -1;
      if (this.pointerDownType !== 'touch') this.isHoveringRail = true;
      this.measureGeometry();
      const rawTrackY = this._clientYToTrackY(ev.clientY);
      this.lastPointerRawTrackY = rawTrackY;
      this.ptrPredictor.reset(rawTrackY, this._normalizeTimestampSec(ev.timeStamp));
    });

    rail.addEventListener('pointermove', (ev) => {
      if (this.dotButtons.length === 0) return;
      if (this.isPointerDown && ev.pointerId === this.activePointerId && !this.isScrubbing) {
        if (Math.abs(ev.clientY - this.pointerDownClientY) > 4) {
          this.isScrubbing = true;
          rail.classList.add('is-scrubbing');
          try {
            rail.setPointerCapture(ev.pointerId);
          } catch (_) {
            // 忽略捕获失败
          }
        }
      }
      if (!this.isHoveringRail && !this.isScrubbing) return;

      const coalesced = typeof ev.getCoalescedEvents === 'function' ? ev.getCoalescedEvents() : null;
      if (coalesced && coalesced.length > 0) {
        for (let i = 0; i < coalesced.length; i++) {
          this._processPointerY(coalesced[i].clientY, coalesced[i].timeStamp, false);
        }
      } else {
        this._processPointerY(ev.clientY, ev.timeStamp, false);
      }
    });

    const finishPointer = (ev) => {
      if (!this.isPointerDown || ev.pointerId !== this.activePointerId) return;
      const wasScrubbing = this.isScrubbing;
      this.isPointerDown = false;
      this.isScrubbing = false;
      this.activePointerId = null;
      rail.classList.remove('is-scrubbing');
      this.rubberSpring.setTarget(0);

      try {
        if (rail.hasPointerCapture(ev.pointerId)) {
          rail.releasePointerCapture(ev.pointerId);
        }
      } catch (_) {
        // 忽略释放异常
      }

      const n = this.dotButtons.length;
      if (n === 0) return;

      const rawTrackY = this._clientYToTrackY(ev.clientY);
      const minC = this.dotCenters[0];
      const maxC = this.dotCenters[n - 1];
      const clampedY = clamp(rawTrackY, minC, maxC);

      // 速度投影惯性落点：仅在用户有明确高速甩手意图且未越界时平滑外推（最大 ±2.5 个点），
      // 慢速瞄准松手严格停在当前手指对应坐标，绝不偏移
      let landingTrackY = clampedY;
      const releaseVel = this.ptrPredictor.v;
      const inBounds = rawTrackY > minC + 1 && rawTrackY < maxC - 1;
      if (wasScrubbing && inBounds && Math.abs(releaseVel) > 180 && this.cachedStep >= 10) {
        const projected = projectLanding(clampedY, releaseVel, 0.992);
        const maxCoast = this.cachedStep * 2.5;
        landingTrackY = clamp(
          clampedY + clamp(projected - clampedY, -maxCoast, maxCoast),
          minC,
          maxC
        );
      }

      const finalFracIdx = this._evalIndexFromDotY(landingTrackY);
      const nearestIdx = clamp(Math.round(finalFracIdx), 0, n - 1);

      if (!wasScrubbing) {
        this.scrollToIndex(nearestIdx, this.pointerDownType);
      } else {
        this.measureGeometry();
        const destY = this._evalScrollFromIndex(finalFracIdx);
        const now = performance.now();
        this.scrollSpringStartTime = now;
        this.programmaticScrollUntil = now + 650;

        if (this._prefersReducedMotion()) {
          this.scrollSpring.snapTo(destY);
          this.scrollSpringActive = true;
          this.lastWrittenScrollY = destY;
          this._writeScrollPosition(destY);
          this._syncActiveIndex(nearestIdx);
          this.activeYSpring.snapTo(this.dotCenters[nearestIdx]);
        } else {
          // 速度守恒交接：保留当前弹簧速度，丝滑落位并消除 snapTo 速度归零顿挫
          this.scrollSpring.setParams(21.0, 0.98);
          if (!this.scrollSpringActive) {
            this.scrollSpring.snapTo(this._readScrollPosition());
          }
          this.scrollSpring.setTarget(destY);
          this.scrollSpringActive = true;
          this._syncActiveIndex(nearestIdx);
          this.activeYSpring.setParams(19.5, 0.90);
          this.activeYSpring.setTarget(this.dotCenters[nearestIdx]);
        }
        if (this.isRailScrollable && this.railEl) {
          this.railScrollSpring.snapTo(this.railEl.scrollTop);
        }
        this.lastScrollEventTime = now;
        if (this.pointerDownType === 'touch') {
          this.isHoveringRail = false;
          this.hoverIndex = -1;
          this.showTooltip(nearestIdx, landingTrackY, 650);
        } else {
          const rect = rail.getBoundingClientRect();
          const inside = ev.clientX >= rect.left && ev.clientX <= rect.right
            && ev.clientY >= rect.top && ev.clientY <= rect.bottom;
          this.isHoveringRail = inside;
          if (!inside) {
            this.hoverIndex = -1;
            this.hideTooltip();
          } else {
            // 悬停环从当前活动环坐标无缝接管，不瞬移
            if (!this.hoverRingVisible) {
              this.hoverYSpring.snapTo(this.activeYSpring.x, true);
            }
            this.hoverYSpring.setTarget(this.dotCenters[nearestIdx]);
            this.hoverRingVisible = true;
          }
        }
      }
      if (this.pendingRebuild) {
        const pending = this.pendingRebuild;
        this.pendingRebuild = null;
        setTimeout(() => {
          if (!this.isScrubbing && !this.isPointerDown) {
            this.rebuildAnchors(pending.items, pending.opts);
          }
        }, 120);
      }
      this.wakeLoop();
    };

    rail.addEventListener('pointerup', finishPointer);
    rail.addEventListener('pointercancel', finishPointer);

    rail.addEventListener('pointerleave', () => {
      if (this.isScrubbing) return;
      this.isHoveringRail = false;
      this.currentSemanticGain = 1.0;
      if (this.focusedIndex < 0) {
        this.hoverIndex = -1;
        this.hideTooltip();
      }
      this.wakeLoop();
    });

    rail.addEventListener('scroll', () => {
      this.railScrollSpring.setTarget(rail.scrollTop);
      if (this.tipWantVisible) this.wakeLoop();
    }, { passive: true });
  }

  setTheme(theme) {
    const norm = theme === 'light' ? 'light' : 'dark';
    this.options.theme = norm;
    if (this.hostEl) {
      this.hostEl.setAttribute('data-theme', norm);
    }
  }

  setInsetRight(px) {
    const val = clamp(Number(px) || 12, 4, 48);
    this.options.insetRight = val;
    this.syncContainerLayout();
  }

  attachContainer(el) {
    if (this.scrollContainer === el) {
      this.syncContainerLayout();
      return;
    }
    this.detachContainer();
    if (!el) return;

    this.scrollContainer = el;
    el.addEventListener('scroll', this._onContainerScroll, { passive: true });
    el.addEventListener('wheel', this._onCancelSpring, { passive: true });
    el.addEventListener('pointerdown', this._onContainerPointerDown, { passive: true });
    el.addEventListener('touchstart', this._onTouchStart, { passive: true });

    if (typeof ResizeObserver === 'function') {
      this.resizeObserver = new ResizeObserver(() => {
        this.syncContainerLayout();
        this.updateRailDensity();
        this.measureGeometry();
        this.wakeLoop();
      });
      this.resizeObserver.observe(el);
    }

    this.syncContainerLayout();
  }

  detachContainer() {
    this.cancelSpringScroll();
    this._stopLoop();
    if (this.intersectionObserver) {
      try {
        this.intersectionObserver.disconnect();
      } catch (_) {}
      this.intersectionObserver = null;
    }
    if (this.resizeObserver) {
      try {
        this.resizeObserver.disconnect();
      } catch (_) {}
      this.resizeObserver = null;
    }
    if (this.scrollContainer) {
      this.scrollContainer.removeEventListener('scroll', this._onContainerScroll);
      this.scrollContainer.removeEventListener('wheel', this._onCancelSpring);
      this.scrollContainer.removeEventListener('pointerdown', this._onContainerPointerDown);
      this.scrollContainer.removeEventListener('touchstart', this._onTouchStart);
      this.scrollContainer = null;
    }
    this.visibleAnchors.clear();
  }

  show() {
    if (this.hostEl && this.dotButtons.length > 0) {
      this.hostEl.hidden = false;
      this.syncContainerLayout();
      this.measureGeometry();
      this.wakeLoop();
    }
  }

  hide() {
    this._isHoveringScanBtn = false;
    this.cancelSpringScroll();
    this.hideTooltip();
    this._stopLoop();
    this.isHoveringRail = false;
    this.isPointerDown = false;
    this.isScrubbing = false;
    this.hoverIndex = -1;
    this.focusedIndex = -1;
    this.rubberSpring.snapTo(0);
    if (this.railEl) this.railEl.style.transform = '';
    if (this.scanBtnEl) this.scanBtnEl.style.transform = '';
    if (this.trackEl) this.trackEl.style.transform = '';
    if (this.hostEl) {
      this.hostEl.hidden = true;
    }
  }

  _prefersReducedMotion() {
    if (!this.options.respectReducedMotion) return false;
    return typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  _isReverseScroll() {
    if (!this.scrollContainer) return false;
    if ((this.scrollContainer.scrollTop || 0) < 0) return true;
    try {
      return getComputedStyle(this.scrollContainer).flexDirection === 'column-reverse';
    } catch (_) {
      return false;
    }
  }

  _readScrollPosition() {
    if (!this.scrollContainer) return 0;
    const raw = this.scrollContainer.scrollTop || 0;
    const max = Math.max(0, (this.scrollContainer.scrollHeight || 0) - (this.scrollContainer.clientHeight || 0));
    const normalized = this._isReverseScroll() ? raw + max : raw;
    return clamp(normalized, 0, max);
  }

  _writeScrollPosition(position) {
    if (!this.scrollContainer) return;
    const max = Math.max(0, (this.scrollContainer.scrollHeight || 0) - (this.scrollContainer.clientHeight || 0));
    const normalized = clamp(position, 0, max);
    this.scrollContainer.scrollTop = this._isReverseScroll() ? normalized - max : normalized;
  }

  syncContainerLayout() {
    if (!this.hostEl || !this.scrollContainer) return;
    const rect = this.scrollContainer.getBoundingClientRect();
    this.cachedViewportW = window.innerWidth;
    this.cachedContainerTop = rect.top;
    this.cachedContainerBottom = rect.bottom;
    this.cachedContainerH = Math.max(0, rect.height);
    this._syncTooltipMaxWidth();

    if (rect.width < 120 || rect.height < 120) {
      this.hostEl.hidden = true;
      return;
    }

    const insetRight = this.options.insetRight ?? 12;
    const scrollbarW = Math.max(0, (this.scrollContainer.offsetWidth || 0) - (this.scrollContainer.clientWidth || 0));
    const rightFromViewport = clamp(window.innerWidth - rect.right + scrollbarW + insetRight, 6, Math.max(6, window.innerWidth - 36));
    const centerY = rect.top + rect.height * 0.5;
    const maxRailH = Math.max(72, rect.height - 44);

    this.hostEl.style.setProperty('--rail-right', `${rightFromViewport.toFixed(1)}px`);
    this.hostEl.style.setProperty('--rail-top', `${centerY.toFixed(1)}px`);
    this.hostEl.style.setProperty('--rail-max-h', `${maxRailH.toFixed(1)}px`);
  }

  measureGeometry() {
    if (!this.scrollContainer) return;
    const n = this.anchorItems.length;
    const containerRect = this.scrollContainer.getBoundingClientRect();
    const curScrollTop = this._readScrollPosition();

    this.cachedViewportW = window.innerWidth;
    this.cachedContainerTop = containerRect.top;
    this.cachedContainerBottom = containerRect.bottom;
    this.cachedContainerH = Math.max(1, this.scrollContainer.clientHeight || containerRect.height);
    this.cachedMaxScroll = Math.max(0, this.scrollContainer.scrollHeight - this.cachedContainerH);
    this._syncTooltipMaxWidth();

    if (n === 0) return;

    if (this.anchorStops.length !== n) {
      this.anchorStops = new Float32Array(n);
      this.dotCenters = new Float32Array(n);
      this.dotLastScale = new Float32Array(n).fill(-1);
      this.dotLastOp = new Float32Array(n).fill(-1);
      this.dotLastPull = new Float32Array(n).fill(-999);
    }

    const rawStops = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const item = this.anchorItems[i];
      const el = item.element;
      const cachedStop = Number(item.stop);
      if (Number.isFinite(cachedStop)) {
        rawStops[i] = cachedStop;
      } else if (el && el.isConnected) {
        const elRect = el.getBoundingClientRect();
        rawStops[i] = (elRect.top - containerRect.top) + curScrollTop - 16;
      } else {
        rawStops[i] = i === 0 ? 0 : rawStops[i - 1] + 1;
      }
    }
    this.anchorStops = normalizeAnchorStops(rawStops, this.cachedMaxScroll);

    for (let i = 0; i < this.dotButtons.length; i++) {
      const btn = this.dotButtons[i];
      this.dotCenters[i] = btn.offsetTop + btn.offsetHeight * 0.5;
    }

    if (this.trackEl && this.railEl) {
      // 扣除当前橡皮筋 transform 偏移，确保几何基准坐标始终无漂移
      const rbRailOffset = this.rubberSpring ? this.rubberSpring.x * 0.52 : 0;
      const railRect = this.railEl.getBoundingClientRect();
      this.cachedRailTop = railRect.top - rbRailOffset;
      this.cachedRailBottom = railRect.bottom - rbRailOffset;
      this.cachedTrackOriginY = (this.trackEl.getBoundingClientRect().top - rbRailOffset) + this.railEl.scrollTop;
    }
  }

  _computeContinuousIndex(scrollTop) {
    const n = this.anchorItems.length;
    if (n <= 1 || scrollTop <= this.anchorStops[0]) return 0;
    if (this.cachedMaxScroll > 0 && scrollTop >= this.cachedMaxScroll - 1) return n - 1;

    for (let i = 0; i < n - 1; i++) {
      if (scrollTop <= this.anchorStops[i + 1]) {
        const span = Math.max(1, this.anchorStops[i + 1] - this.anchorStops[i]);
        return i + (scrollTop - this.anchorStops[i]) / span;
      }
    }
    return n - 1;
  }

  _evalDotY(cIdx) {
    const n = this.dotButtons.length;
    if (n === 0) return 0;
    if (n === 1) return this.dotCenters[0];
    const c = clamp(cIdx, 0, n - 1);
    const i0 = Math.floor(c);
    const i1 = Math.min(n - 1, i0 + 1);
    return this.dotCenters[i0] + (this.dotCenters[i1] - this.dotCenters[i0]) * (c - i0);
  }

  _evalIndexFromDotY(localY) {
    const n = this.dotButtons.length;
    if (n <= 1 || localY <= this.dotCenters[0]) return 0;
    if (localY >= this.dotCenters[n - 1]) return n - 1;
    for (let i = 0; i < n - 1; i++) {
      if (localY <= this.dotCenters[i + 1]) {
        const span = Math.max(0.001, this.dotCenters[i + 1] - this.dotCenters[i]);
        return i + (localY - this.dotCenters[i]) / span;
      }
    }
    return n - 1;
  }

  _evalScrollFromIndex(cIdx) {
    const n = this.anchorItems.length;
    if (n <= 1) return 0;
    const c = clamp(cIdx, 0, n - 1);
    const i0 = Math.floor(c);
    const i1 = Math.min(n - 1, i0 + 1);
    return clamp(
      this.anchorStops[i0] + (this.anchorStops[i1] - this.anchorStops[i0]) * (c - i0),
      0,
      this.cachedMaxScroll
    );
  }

  _clientYToTrackY(clientY) {
    return clientY - this.cachedTrackOriginY + (this.railEl ? this.railEl.scrollTop : 0);
  }

  _trackYToViewportY(trackY) {
    return this.cachedTrackOriginY - (this.railEl ? this.railEl.scrollTop : 0) + trackY;
  }

  _getTooltipWidth(text) {
    const cacheKey = `${this.tooltipMaxW}:${text}`;
    const cached = this.widthCache.get(cacheKey);
    if (cached !== undefined) return cached;

    this.tooltipProbe.textContent = text;
    const measured = clamp(Math.ceil(this.tooltipProbe.getBoundingClientRect().width) + 6, 48, this.tooltipMaxW);
    this.widthCache.set(cacheKey, measured);
    return measured;
  }

  showTooltip(index, trackY, autoHideMs = 0) {
    const btn = this.dotButtons[index];
    if (!btn) return;

    if (this.touchPeekTimer) {
      clearTimeout(this.touchPeekTimer);
      this.touchPeekTimer = null;
    }

    const title = btn.dataset.title || '';
    const halfH = 14.5;
    const minY = Math.max(halfH + 8, this.cachedContainerTop + halfH + 6);
    const maxY = Math.min(window.innerHeight - halfH - 8, (this.cachedContainerBottom || window.innerHeight) - halfH - 6);
    const vpY = clamp(this._trackYToViewportY(trackY), minY, Math.max(minY, maxY));
    const dir = this.tipCurrentIndex >= 0 ? (index >= this.tipCurrentIndex ? 1 : -1) : 1;

    if (title !== this.tipCurrentTitle) {
      const targetW = this._getTooltipWidth(title);
      if (!this.tipWasVisible || this._prefersReducedMotion()) {
        this.tipWSpring.snapTo(targetW);
        const cur = this.tipActiveSlot === 0 ? this.tooltipA : this.tooltipB;
        const oth = this.tipActiveSlot === 0 ? this.tooltipB : this.tooltipA;
        cur.getAnimations?.().forEach((a) => a.cancel());
        oth.getAnimations?.().forEach((a) => a.cancel());
        cur.textContent = title;
        cur.classList.add('is-current');
        cur.style.transform = '';
        cur.style.opacity = '';
        cur.setAttribute('aria-hidden', 'false');
        oth.classList.remove('is-current');
        oth.setAttribute('aria-hidden', 'true');
      } else {
        this.tipWSpring.setTarget(targetW);
        const outgoing = this.tipActiveSlot === 0 ? this.tooltipA : this.tooltipB;
        const incoming = this.tipActiveSlot === 0 ? this.tooltipB : this.tooltipA;
        this.tipActiveSlot = 1 - this.tipActiveSlot;

        // 纯合成线程 WAAPI 交叉切换，彻底消灭旧版 void incoming.offsetWidth 强制同步回流！
        outgoing.classList.remove('is-current');
        outgoing.setAttribute('aria-hidden', 'true');
        if (typeof outgoing.animate === 'function') {
          outgoing.getAnimations?.().forEach((a) => a.cancel());
          outgoing.animate(
            [
              { opacity: 1, transform: 'translate3d(0, 0, 0)' },
              { opacity: 0, transform: `translate3d(0, ${dir > 0 ? -5 : 5}px, 0)` }
            ],
            { duration: 120, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' }
          );
        }

        incoming.textContent = title;
        incoming.classList.add('is-current');
        incoming.setAttribute('aria-hidden', 'false');
        if (typeof incoming.animate === 'function') {
          incoming.getAnimations?.().forEach((a) => a.cancel());
          incoming.animate(
            [
              { opacity: 0, transform: `translate3d(0, ${dir > 0 ? 5 : -5}px, 0)` },
              { opacity: 1, transform: 'translate3d(0, 0, 0)' }
            ],
            { duration: 150, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' }
          );
        }
      }
      this.tipCurrentTitle = title;
    }

    this.tipCurrentIndex = index;
    if (!this.tipWasVisible || this._prefersReducedMotion()) {
      this.tipYSpring.snapTo(vpY);
    } else {
      this.tipYSpring.setTarget(vpY);
    }

    this.tipWantVisible = true;
    this.tipWasVisible = true;
    this.tipOpSpring.setTarget(1);
    this.tipXSpring.setTarget(0);
    this.tooltipEl.setAttribute('aria-hidden', 'false');

    if (autoHideMs > 0) {
      this.touchPeekTimer = setTimeout(() => {
        if (!this.isHoveringRail && !this.isScrubbing && this.focusedIndex < 0) {
          this.hideTooltip();
        }
      }, autoHideMs);
    }

    this.wakeLoop();
  }

  hideTooltip() {
    if (this.touchPeekTimer) {
      clearTimeout(this.touchPeekTimer);
      this.touchPeekTimer = null;
    }
    this.tipWantVisible = false;
    this.tipOpSpring.setTarget(0);
    this.tipXSpring.setTarget(8);
    if (this.tooltipEl) this.tooltipEl.setAttribute('aria-hidden', 'true');
    if (this.scanBtnTipEl && !this._isHoveringScanBtn) {
      this.scanBtnTipEl.classList.remove('is-visible');
      this.scanBtnTipEl.setAttribute('aria-hidden', 'true');
      this.scanBtnTipEl.style.transform = 'translate3d(6px, -9999px, 0) scale(0.96)';
    }
    this.wakeLoop();
  }

  updateRailDensity() {
    const count = this.dotButtons.length;
    if (count === 0 || !this.railEl) return;

    const dense = count > 400;
    if (this.hostEl) this.hostEl.toggleAttribute('data-dense', dense);
    const maxStep = dense ? 4 : 20;
    const minStep = dense ? 2 : 13;
    const padY = 8;
    const btnReserve = this.scanBtnEl && !this.scanBtnEl.hidden ? 32 : 0;
    const maxRailH = Math.max(72, (this.cachedContainerH || window.innerHeight) - 44 - btnReserve);
    const available = maxRailH - padY * 2;

    this.cachedStep = clamp(Math.floor(available / count), minStep, maxStep);
    this.railEl.style.setProperty('--dot-step', `${this.cachedStep}px`);
    this.isRailScrollable = count * this.cachedStep > available;
  }

  _syncActiveIndex(nextIndex) {
    const n = this.dotButtons.length;
    if (n === 0) return;
    const clamped = clamp(nextIndex, 0, n - 1);
    if (clamped === this.activeIndex) return;

    if (this.dotButtons[this.activeIndex]) {
      this.dotButtons[this.activeIndex].removeAttribute('aria-current');
    }
    this.activeIndex = clamped;
    this.dotButtons[this.activeIndex].setAttribute('aria-current', 'true');

    if (this.isRailScrollable && !this.isHoveringRail && !this.isScrubbing && this.railEl) {
      const center = this.dotCenters[this.activeIndex];
      const viewH = this.railEl.clientHeight;
      const curTop = this.railEl.scrollTop;
      if (center < curTop + viewH * 0.28 || center > curTop + viewH * 0.72) {
        this.railScrollSpring.setTarget(clamp(
          center - viewH * 0.5,
          0,
          Math.max(0, this.railEl.scrollHeight - viewH)
        ));
      }
    }
  }

  _resolveObserverActive() {
    if (!this.scrollContainer || this.visibleAnchors.size === 0) {
      this.observerActiveIndex = -1;
      return;
    }
    const scrollTop = this._readScrollPosition();
    if (scrollTop <= 1) {
      this.observerActiveIndex = 0;
      return;
    }
    if (this.cachedMaxScroll > 0 && scrollTop >= this.cachedMaxScroll - 1) {
      this.observerActiveIndex = this.anchorItems.length - 1;
      return;
    }
    const anchorLine = scrollTop + this.cachedContainerH * 0.25;
    let bestIdx = -1;
    let bestDist = Infinity;
    this.visibleAnchors.forEach((el) => {
      const idx = Number(el.dataset.qqScrollspyIdx);
      if (Number.isNaN(idx)) return;
      const dist = Math.abs(this.anchorStops[idx] - anchorLine);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = idx;
      }
    });
    this.observerActiveIndex = bestIdx;
  }

  scrollToIndex(index, triggerType = 'programmatic') {
    const n = this.anchorItems.length;
    if (n === 0 || !this.scrollContainer) return;
    const clamped = clamp(index, 0, n - 1);
    const targetItem = this.anchorItems[clamped];
    if (!targetItem) return;

    this.measureGeometry();
    const destY = this._evalScrollFromIndex(clamped);

    if (triggerType === 'touch') {
      this.showTooltip(clamped, this.dotCenters[clamped], 1000);
    }

    if (this._prefersReducedMotion()) {
      this.scrollSpringActive = false;
      this._writeScrollPosition(destY);
      this._syncActiveIndex(clamped);
      this.wakeLoop();
      return;
    }

    // 动量守恒跳转：若上一次跳转尚未停稳，严禁 snapTo 清零速度，直接改目标丝滑拐弯！
    const curY = this.scrollSpringActive ? this.scrollSpring.x : this._readScrollPosition();
    const dist = Math.abs(destY - curY);
    const omega = clamp(14.8 - (Math.min(dist, 5200) / 5200) * 5.2, 9.2, 14.8);
    this.scrollSpring.setParams(omega, 0.98);

    if (!this.scrollSpringActive) {
      this.scrollSpring.snapTo(curY);
    }
    this.scrollSpring.setTarget(destY);
    this.scrollSpringActive = true;
    this.scrollSpringStartTime = performance.now();
    this.programmaticScrollUntil = this.scrollSpringStartTime + 420;
    this.lastWrittenScrollY = curY;
    this.wakeLoop();
  }

  cancelSpringScroll() {
    this.scrollSpringActive = false;
  }

  wakeLoop() {
    if (this.destroyed || this.rafId !== null || !this.hostEl || this.hostEl.hidden) return;
    this.lastRafTime = performance.now();
    this.rafId = requestAnimationFrame(this._tick);
  }

  _stopLoop() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  _applyRingTransform(el, y, vel, baseScale, opacity, reduced) {
    if (!el) return;
    const stretch = reduced ? 0 : Math.min(0.28, Math.abs(vel) * 0.00032);
    const sy = baseScale * (1 + stretch);
    const sx = baseScale / Math.sqrt(1 + stretch);
    el.style.transform = `translate3d(0, ${y.toFixed(2)}px, 0) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;
    el.style.opacity = clamp(opacity, 0, 1).toFixed(3);
  }

  _computeRubberOvershoot(trackY) {
    const n = this.dotButtons.length;
    if (!this.isScrubbing || n === 0) return 0;
    const minC = this.dotCenters[0];
    const maxC = this.dotCenters[n - 1];
    const railTop = this.railEl ? this.railEl.scrollTop : 0;
    const maxRailScroll = this.railEl ? Math.max(0, this.railEl.scrollHeight - this.railEl.clientHeight) : 0;
    const atTop = !this.isRailScrollable || railTop <= 0.5;
    const atBot = !this.isRailScrollable || railTop >= maxRailScroll - 0.5;

    if (trackY < minC && atTop) return trackY - minC;
    if (trackY > maxC && atBot) return trackY - maxC;
    return 0;
  }

  getFluidStats() {
    return {
      engine: 'v2-first-principles',
      reducedMotionActive: this._prefersReducedMotion(),
      tooltipLayoutWrites: this.tooltipLayoutWrites,
      semanticGain: Number(this.currentSemanticGain.toFixed(3)),
      rubberOffsetPx: Number(this.rubberSpring.x.toFixed(2)),
      kalmanVelPxPerSec: Number(this.ptrPredictor.v.toFixed(1)),
      kalmanLeadMs: Number(this.lastKalmanLeadMs.toFixed(2)),
      activeVelocity: Number(this.activeYSpring.v.toFixed(1)),
      scrollVelocity: Number(this.scrollSpring.v.toFixed(1))
    };
  }

  tick(now) {
    this.rafId = null;
    if (this.destroyed || !this.scrollContainer || !this.hostEl || this.hostEl.hidden) return;

    const frameDt = Math.min(Math.max((now - this.lastRafTime) * 0.001, 0), this.MAX_FRAME_DT);
    this.lastRafTime = now;

    const n = this.dotButtons.length;
    if (n === 0) return;

    this.cachedContainerH = Math.max(1, this.scrollContainer.clientHeight || this.cachedContainerH);
    this.cachedMaxScroll = Math.max(0, (this.scrollContainer.scrollHeight || 0) - this.cachedContainerH);

    // 0. 活跃拖拽期间在 VSync 精确时刻重采样卡尔曼预测状态（彻底消除输入-刷新拍频）
    if (this.isScrubbing && this.ptrPredictor.initialized) {
      const pred = this.ptrPredictor.sampleAt(now * 0.001);
      this.lastKalmanLeadMs = pred.leadAppliedMs;
      const overshoot = this._computeRubberOvershoot(pred.y);
      this.rubberSpring.setTarget(rubberBand(overshoot, 46, 0.55));

      const sem = applySemanticGain(pred.y, this.dotCenters, this.cachedStep, pred.v);
      this.currentSemanticGain = sem.gain;
      const mappedY = sem.mappedY;
      this.pointerTrackY = mappedY;
      this.hoverTargetLocalY = mappedY;

      const fracIdx = this._evalIndexFromDotY(mappedY);
      const nearestIdx = clamp(Math.round(fracIdx), 0, n - 1);
      this.hoverIndex = nearestIdx;
      this.lastScrubFracIdx = fracIdx;
      const targetScroll = this._evalScrollFromIndex(fracIdx);
      this.scrollSpring.setTarget(targetScroll);
      if (nearestIdx !== this.tipCurrentIndex) {
        this.showTooltip(nearestIdx, mappedY);
      }
    } else {
      this.rubberSpring.setTarget(0);
    }

    const reduced = this._prefersReducedMotion();
    if (reduced && this.scrollSpringActive) {
      this.scrollSpring.snapTo(this.scrollSpring.target);
      const targetY = clamp(this.scrollSpring.target, 0, this.cachedMaxScroll);
      if (Math.abs(targetY - this._readScrollPosition()) >= 0.4) {
        this.lastWrittenScrollY = targetY;
        this._writeScrollPosition(targetY);
      }
      if (!this.isScrubbing) {
        const settledInDom = Math.abs(this._readScrollPosition() - targetY) < 2;
        if (settledInDom || now > this.programmaticScrollUntil) {
          this.scrollSpringActive = false;
        }
      }
    }

    const scrollTop = this.scrollSpringActive ? this.scrollSpring.x : this._readScrollPosition();
    const cIdx = this._computeContinuousIndex(scrollTop);

    let discreteIdx;
    if (scrollTop <= 1) {
      discreteIdx = 0;
    } else if (this.cachedMaxScroll > 0 && scrollTop >= this.cachedMaxScroll - 1) {
      discreteIdx = n - 1;
    } else {
      discreteIdx = clamp(Math.floor(cIdx + 0.45), 0, n - 1);
    }
    this._syncActiveIndex(discreteIdx);

    const isScrolling = (now - this.lastScrollEventTime) < 140;
    const isMoving = isScrolling || this.scrollSpringActive || this.isScrubbing;

    // 拖拽直驱高刚度紧贴（配合卡尔曼前瞻显著消除滞后）；松手/点击平滑回到温润二阶弹簧
    if (this.isScrubbing) {
      this.activeYSpring.setParams(85.0, 1.0);
      this.tipYSpring.setParams(54.0, 1.0);
    } else {
      this.activeYSpring.setParams(19.5, 0.92);
      this.tipYSpring.setParams(26.0, 0.96);
    }

    this.activeYSpring.setTarget(this.isScrubbing
      ? clamp(this.hoverTargetLocalY, this.dotCenters[0], this.dotCenters[n - 1])
      : (isMoving ? this._evalDotY(cIdx) : this.dotCenters[this.activeIndex]));
    this.activeOpSpring.setTarget(1.0);

    const wantHoverRing = (this.isHoveringRail || this.focusedIndex >= 0) && !this.isScrubbing;
    this.hoverOpSpring.setTarget(wantHoverRing ? 1.0 : 0.0);
    this.hoverScaleSpring.setTarget(wantHoverRing ? 1.0 : 0.64);

    if (this.tipWantVisible && this.tipCurrentIndex >= 0) {
      const halfH = 14.5;
      const minY = Math.max(halfH + 8, this.cachedContainerTop + halfH + 6);
      const maxY = Math.min(window.innerHeight - halfH - 8, (this.cachedContainerBottom || window.innerHeight) - halfH - 6);
      const baseTrackY = this.isScrubbing
        ? this.activeYSpring.target + this.rubberSpring.x * 0.65
        : (wantHoverRing ? this.hoverYSpring.target : this.dotCenters[this.tipCurrentIndex]);
      this.tipYSpring.setTarget(clamp(this._trackYToViewportY(baseTrackY), minY, Math.max(minY, maxY)));
    }

    // 闭式解析 ODE 单步精确推进（0 子步循环，跨帧率完全解析等价）
    if (reduced) {
      this.activeYSpring.snapTo(this.activeYSpring.target);
      this.activeOpSpring.snapTo(this.activeOpSpring.target);
      this.hoverYSpring.snapTo(this.hoverYSpring.target);
      this.hoverOpSpring.snapTo(this.hoverOpSpring.target);
      this.hoverScaleSpring.snapTo(this.hoverScaleSpring.target);
      this.tipYSpring.snapTo(this.tipYSpring.target);
      this.tipXSpring.snapTo(this.tipXSpring.target);
      this.tipOpSpring.snapTo(this.tipOpSpring.target);
      this.tipWSpring.snapTo(this.tipWSpring.target);
      this.railScrollSpring.snapTo(this.railScrollSpring.target);
      this.rubberSpring.snapTo(0);
    } else if (frameDt > 0) {
      if (this.scrollSpringActive) {
        this.scrollSpring.step(frameDt);
        if (!this.isScrubbing && this.scrollSpring.isSettled(0.6, 2.0)) {
          this.scrollSpring.snapTo(this.scrollSpring.target);
          const settledInDom = Math.abs(this._readScrollPosition() - this.scrollSpring.target) < 2;
          if (settledInDom || now > this.programmaticScrollUntil) {
            this.scrollSpringActive = false;
          }
        }
      }

      this.activeYSpring.step(frameDt);
      this.activeOpSpring.step(frameDt);
      this.hoverYSpring.step(frameDt);
      this.hoverOpSpring.step(frameDt);
      this.hoverScaleSpring.step(frameDt);
      this.tipYSpring.step(frameDt);
      this.tipXSpring.step(frameDt);
      this.tipOpSpring.step(frameDt);
      this.tipWSpring.step(frameDt);
      this.rubberSpring.step(frameDt);

      if (this.isRailScrollable) {
        this.railScrollSpring.step(frameDt);
      }
    }

    // 1. 写入弹簧驱动的局部容器滚动位置
    if (this.scrollSpringActive) {
      const nextY = clamp(this.scrollSpring.x, 0, this.cachedMaxScroll);
      if (Math.abs(nextY - this._readScrollPosition()) >= 0.4) {
        this.lastWrittenScrollY = nextY;
        this._writeScrollPosition(nextY);
      }
    } else if (Math.abs(this.scrollSpring.x - this.scrollSpring.target) < 1 && this.lastWrittenScrollY !== this.scrollSpring.target) {
      const finalY = clamp(this.scrollSpring.target, 0, this.cachedMaxScroll);
      if (now - this.scrollSpringStartTime < 1500 && Math.abs(finalY - this._readScrollPosition()) < 1.2) {
        this.lastWrittenScrollY = finalY;
        this._writeScrollPosition(finalY);
      }
    }

    // 2. 超长轨道内部平滑跟随（使用缓存轨道边界，避免帧内强制读取 getBoundingClientRect）
    if (this.isScrubbing && this.isRailScrollable && this.railEl) {
      const edgeZone = 34;
      let edgeDelta = 0;
      if (this.lastScrubClientY < this.cachedRailTop + edgeZone) {
        const ratio = clamp((this.cachedRailTop + edgeZone - this.lastScrubClientY) / edgeZone, 0, 1.5);
        edgeDelta = -ratio * 260 * frameDt;
      } else if (this.lastScrubClientY > this.cachedRailBottom - edgeZone) {
        const ratio = clamp((this.lastScrubClientY - (this.cachedRailBottom - edgeZone)) / edgeZone, 0, 1.5);
        edgeDelta = ratio * 260 * frameDt;
      }
      if (edgeDelta !== 0) {
        const maxRailScroll = Math.max(0, this.railEl.scrollHeight - this.railEl.clientHeight);
        const nextTop = clamp(this.railEl.scrollTop + edgeDelta, 0, maxRailScroll);
        if (Math.abs(nextTop - this.railEl.scrollTop) >= 0.2) {
          this.railEl.scrollTop = nextTop;
          this.railScrollSpring.snapTo(nextTop);
          const trackY = clamp(this._clientYToTrackY(this.lastScrubClientY), this.dotCenters[0], this.dotCenters[n - 1]);
          const fracIdx = this._evalIndexFromDotY(trackY);
          const nearestIdx = clamp(Math.round(fracIdx), 0, n - 1);
          this.pointerTrackY = trackY;
          this.hoverTargetLocalY = trackY;
          this.hoverIndex = nearestIdx;
          this.lastScrubFracIdx = fracIdx;
          const destY = this._evalScrollFromIndex(fracIdx);
          this.scrollSpring.setTarget(destY);
          this.scrollSpringActive = true;
          this.programmaticScrollUntil = now + 650;
          this.showTooltip(nearestIdx, trackY);
        }
      }
    } else if (this.isRailScrollable && !this.isHoveringRail && !this.isScrubbing && this.railEl) {
      const nextRailTop = this.railScrollSpring.x;
      if (Math.abs(nextRailTop - this.railEl.scrollTop) >= 0.4) {
        this.railEl.scrollTop = nextRailTop;
      }
    }

    // 3. 渐近橡皮筋整轨位移动画 + 双共享浮动外环（平移 rail 本身，彻底避免顶部/底部圆环被 overflow 裁切）
    const rbX = reduced ? 0 : this.rubberSpring.x;
    const rbRailShift = rbX * 0.52;
    const rbInnerRingShift = clamp(rbX * 0.14, -4, 4);
    if (this.railEl) {
      if (Math.abs(rbRailShift) > 0.04) {
        this.railEl.style.transform = `translate3d(0, ${rbRailShift.toFixed(2)}px, 0)`;
      } else if (this.railEl.style.transform) {
        this.railEl.style.transform = '';
      }
    }
    if (this.scanBtnEl) {
      if (rbRailShift < -0.04) {
        this.scanBtnEl.style.transform = `translate3d(0, ${(rbRailShift * 0.92).toFixed(2)}px, 0)`;
      } else if (this.scanBtnEl.style.transform) {
        this.scanBtnEl.style.transform = '';
      }
    }

    const activeY = this.activeYSpring.x;
    const activeVel = this.activeYSpring.v;
    const activeOp = this.activeOpSpring.x;

    const hoverY = this.hoverYSpring.x;
    const hoverVel = this.hoverYSpring.v;
    const hoverVis = this.hoverOpSpring.x;
    const hoverScale = this.hoverScaleSpring.x;

    const sepFactor = smoothstep(2.0, Math.max(10, this.cachedStep * 0.72), Math.abs(hoverY - activeY));
    const finalHoverOp = hoverVis * (this.focusedIndex >= 0 ? Math.max(sepFactor, 0.85) : sepFactor);

    this._applyRingTransform(this.activeRingEl, activeY + rbInnerRingShift, activeVel, 1.0, activeOp, reduced);
    this._applyRingTransform(this.hoverRingEl, hoverY, hoverVel, hoverScale, finalHoverOp, reduced);
    if (this.hoverRingEl) {
      this.hoverRingEl.classList.toggle('is-focus-ring', this.focusedIndex >= 0 && !this.isHoveringRail);
    }

    // 4. 高斯邻近光波 + 悬停微磁吸（带中心死区，纯 GPU transform + opacity）
    const stepSafe = Math.max(8, this.cachedStep);
    const activeK = 1.65 / (1 + Math.min(0.65, Math.abs(activeVel) * 0.00034));
    const hoverK = 1.85 / (1 + Math.min(0.55, Math.abs(hoverVel) * 0.00032));
    const magActive = !reduced && this.isHoveringRail && !this.isScrubbing && hoverVis > 0.02;
    const magRadius = stepSafe * 2.2;

    for (let i = 0; i < n; i++) {
      const cy = this.dotCenters[i];
      const dA = (cy - activeY) / stepSafe;
      const gA = Math.exp(-dA * dA * activeK);
      let gH = 0;
      if (hoverVis > 0.01) {
        const dH = (cy - hoverY) / stepSafe;
        gH = Math.exp(-dH * dH * hoverK) * hoverVis;
      }
      const energy = Math.min(1.0, Math.max(gA, gH, i === this.focusedIndex ? 1.0 : 0.0));
      const sc = 1.0 + 0.25 * energy;
      const op = 0.32 + 0.68 * energy;

      let pullY = 0;
      if (magActive) {
        const delta = this.pointerTrackY - cy;
        const absD = Math.abs(delta);
        const deadzone = 1.6;
        if (absD > deadzone && absD < magRadius) {
          const falloff = 1 - absD / magRadius;
          pullY = Math.sign(delta) * Math.min(2.0, (absD - deadzone) * 0.22 * falloff * falloff) * hoverVis;
        }
      }

      if (
        Math.abs(sc - this.dotLastScale[i]) > 0.0018 ||
        Math.abs(op - this.dotLastOp[i]) > 0.0025 ||
        Math.abs(pullY - this.dotLastPull[i]) > 0.04
      ) {
        this.dotLastScale[i] = sc;
        this.dotLastOp[i] = op;
        this.dotLastPull[i] = pullY;
        const node = this.dotNodes[i];
        node.style.transform = `translate3d(0, ${pullY.toFixed(2)}px, 0) scale(${sc.toFixed(3)})`;
        node.style.opacity = op.toFixed(3);
      }
    }

    // 5. 零回流胶囊形变（严禁写 style.width，仅更新 clip-path: inset() + transform）
    const tipOp = this.tipOpSpring.x;
    if (tipOp > 0.004 || this.tipWantVisible) {
      const tipY = this.tipYSpring.x;
      const tipX = this.tipXSpring.x;
      const tipW = this.tipWSpring.x;
      const tipScale = 0.96 + 0.04 * clamp(tipOp, 0, 1);
      const leftInset = Math.max(0, this.tooltipMaxW - tipW);
      if (this.tooltipBgEl && Math.abs(leftInset - this.lastClipInset) > 0.08) {
        this.lastClipInset = leftInset;
        this.tooltipBgEl.style.clipPath = `inset(0px 0px 0px ${leftInset.toFixed(1)}px round 9999px)`;
      }
      this.tooltipEl.style.transform = `translate3d(${tipX.toFixed(2)}px, ${(tipY - 14.5).toFixed(2)}px, 0) scale(${tipScale.toFixed(3)})`;
      this.tooltipEl.style.opacity = clamp(tipOp, 0, 1).toFixed(3);
    } else if (this.tipWasVisible) {
      this.tipWasVisible = false;
      this.tooltipEl.style.opacity = '0';
      this.tooltipEl.style.transform = 'translate3d(8px, -9999px, 0) scale(0.96)';
    }

    if (hoverVis <= 0.004 && !wantHoverRing) {
      this.hoverRingVisible = false;
    }

    // 6. 全部弹簧收敛后自动休眠，零静息 CPU 开销
    const keepAlive = isScrolling
      || this.scrollSpringActive
      || this.isScrubbing
      || !this.activeYSpring.isSettled(0.02, 0.08)
      || !this.activeOpSpring.isSettled(0.003, 0.01)
      || !this.hoverYSpring.isSettled(0.02, 0.08)
      || !this.hoverOpSpring.isSettled(0.003, 0.01)
      || !this.hoverScaleSpring.isSettled(0.002, 0.01)
      || !this.tipYSpring.isSettled(0.02, 0.08)
      || !this.tipXSpring.isSettled(0.02, 0.08)
      || !this.tipOpSpring.isSettled(0.003, 0.01)
      || !this.tipWSpring.isSettled(0.08, 0.2)
      || !this.rubberSpring.isSettled(0.04, 0.15)
      || (this.isRailScrollable && !this.isHoveringRail && !this.railScrollSpring.isSettled(0.2, 0.5));

    if (keepAlive) {
      this.rafId = requestAnimationFrame(this._tick);
    }
  }

  _processPointerY(clientY, timeStamp, snapIfNew) {
    const n = this.dotButtons.length;
    if (n === 0 || !this.scrollContainer) return;

    const rawTrackY = this._clientYToTrackY(clientY);
    const tSec = this._normalizeTimestampSec(timeStamp);
    this.lastPointerRawTrackY = rawTrackY;

    if (snapIfNew) {
      this.ptrPredictor.reset(rawTrackY, tSec);
    } else {
      this.ptrPredictor.pushSample(rawTrackY, tSec);
    }

    const pred = this.ptrPredictor.sampleAt(tSec);
    this.lastKalmanLeadMs = pred.leadAppliedMs;

    const sem = applySemanticGain(pred.y, this.dotCenters, this.cachedStep, pred.v);
    this.currentSemanticGain = sem.gain;
    const mappedY = sem.mappedY;
    this.pointerTrackY = mappedY;

    const fracIdx = this._evalIndexFromDotY(mappedY);
    const nearestIdx = clamp(Math.round(fracIdx), 0, n - 1);

    if (this.isScrubbing) {
      this.lastScrubClientY = clientY;
      this.lastScrubFracIdx = fracIdx;
      this.hoverIndex = nearestIdx;
      this.hoverTargetLocalY = mappedY;

      const overshoot = this._computeRubberOvershoot(pred.y);
      this.rubberSpring.setTarget(rubberBand(overshoot, 46, 0.55));

      const targetScroll = this._evalScrollFromIndex(fracIdx);
      const now = performance.now();
      this.scrollSpringStartTime = now;
      this.programmaticScrollUntil = now + 650;
      if (this._prefersReducedMotion()) {
        this.scrollSpring.snapTo(targetScroll);
        this.scrollSpringActive = true;
        this.lastWrittenScrollY = targetScroll;
        this._writeScrollPosition(targetScroll);
      } else {
        this.scrollSpring.setParams(34.0, 1.0);
        if (!this.scrollSpringActive) this.scrollSpring.snapTo(this._readScrollPosition());
        this.scrollSpring.setTarget(targetScroll);
        this.scrollSpringActive = true;
      }
      if (this.isRailScrollable && this.railEl) {
        this.railScrollSpring.snapTo(this.railEl.scrollTop);
      }
      this.showTooltip(nearestIdx, mappedY + this.rubberSpring.x * 0.65);
    } else {
      const center = this.dotCenters[nearestIdx];
      const halfStep = Math.max(4, this.cachedStep * 0.5);
      const u = clamp((mappedY - center) / halfStep, -1, 1);
      const lean = this._prefersReducedMotion() ? 0 : u * u * u * Math.min(2.0, halfStep * 0.22);
      this.hoverTargetLocalY = center + lean;
      this.hoverIndex = nearestIdx;

      if (!this.hoverRingVisible) {
        this.hoverYSpring.snapTo(this.hoverTargetLocalY);
        this.hoverRingVisible = true;
      } else {
        this.hoverYSpring.setTarget(this.hoverTargetLocalY);
      }
      this.showTooltip(nearestIdx, this.hoverTargetLocalY);
    }

    this.wakeLoop();
  }

  rebuildAnchors(items, { force = false } = {}) {
    if (this.isScrubbing || this.isPointerDown) {
      this.pendingRebuild = { items, opts: { force } };
      return this.anchorItems.length;
    }
    this.pendingRebuild = null;

    const hasStoredStop = (it) => it && it.stop !== undefined && it.stop !== null && Number.isFinite(Number(it.stop));
    const valid = Array.isArray(items)
      ? items.filter((it) => it && (
        (it.element && it.element.nodeType === 1) || hasStoredStop(it)
      ))
      : [];

    if (valid.length === 0) {
      this.anchorItems = [];
      this.anchorSignature = '';
      this.dotButtons = [];
      this.dotNodes = [];
      if (this.railEl) this.railEl.innerHTML = '';
      this.hide();
      return 0;
    }

    const sig = valid.map((it, i) => `${it.key ?? i}::${it.title}`).join('\n');
    if (!force && sig === this.anchorSignature && valid.length === this.anchorItems.length) {
      for (let i = 0; i < valid.length; i++) {
        this.anchorItems[i].element = valid[i].element || null;
        if (hasStoredStop(valid[i])) this.anchorItems[i].stop = Number(valid[i].stop);
        if (valid[i].element && valid[i].element.dataset) valid[i].element.dataset.qqScrollspyIdx = String(i);
      }
      this.syncContainerLayout();
      this.measureGeometry();
      this.show();
      return valid.length;
    }

    if (this.intersectionObserver) {
      try {
        this.intersectionObserver.disconnect();
      } catch (_) {}
      this.intersectionObserver = null;
    }
    this.visibleAnchors.clear();
    this.widthCache.clear();

    const wasVisible = Boolean(this.hostEl && !this.hostEl.hidden);
    if (!this.isScrubbing) {
      this.hideTooltip();
      this.isHoveringRail = false;
      this.hoverIndex = -1;
      this.hoverRingVisible = false;
    }
    this.focusedIndex = -1;
    this.observerActiveIndex = -1;

    this.anchorItems = valid.map((it) => ({
      element: it.element || null,
      title: String(it.title || '').trim() || '消息锚点',
      key: it.key,
      stop: hasStoredStop(it) ? Number(it.stop) : null
    }));
    this.anchorSignature = sig;
    this.dotButtons = [];
    this.dotNodes = [];
    this.railEl.innerHTML = '';

    this.trackEl = document.createElement('div');
    this.trackEl.className = 'scrollspy-track';

    this.activeRingEl = document.createElement('span');
    this.activeRingEl.className = 'scrollspy-ring scrollspy-ring--active';
    this.activeRingEl.setAttribute('aria-hidden', 'true');

    this.hoverRingEl = document.createElement('span');
    this.hoverRingEl.className = 'scrollspy-ring scrollspy-ring--hover';
    this.hoverRingEl.setAttribute('aria-hidden', 'true');

    const frag = document.createDocumentFragment();
    frag.appendChild(this.activeRingEl);
    frag.appendChild(this.hoverRingEl);

    const count = this.anchorItems.length;
    for (let i = 0; i < count; i++) {
      const item = this.anchorItems[i];
      if (item.element && item.element.dataset) item.element.dataset.qqScrollspyIdx = String(i);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'scrollspy-dot-btn';
      btn.dataset.index = String(i);
      btn.dataset.title = item.title;
      btn.setAttribute('aria-label', item.title);

      const dot = document.createElement('span');
      dot.className = 'scrollspy-dot';
      dot.setAttribute('aria-hidden', 'true');
      btn.appendChild(dot);

      btn.addEventListener('focus', () => {
        if (!btn.matches(':focus-visible')) return;
        this.focusedIndex = i;
        this.hoverIndex = i;
        this.hoverTargetLocalY = this.dotCenters[i];
        if (!this.hoverRingVisible) {
          this.hoverYSpring.snapTo(this.hoverTargetLocalY);
          this.hoverRingVisible = true;
        } else {
          this.hoverYSpring.setTarget(this.hoverTargetLocalY);
        }
        this.showTooltip(i, this.dotCenters[i]);
        this.wakeLoop();
      });

      btn.addEventListener('blur', () => {
        if (this.focusedIndex === i) {
          this.focusedIndex = -1;
          if (!this.isHoveringRail && !this.isScrubbing) {
            this.hoverIndex = -1;
            this.hideTooltip();
          }
          this.wakeLoop();
        }
      });

      btn.addEventListener('click', (ev) => {
        if (ev.detail === 0) {
          this.scrollToIndex(i, 'keyboard');
        }
      });

      this.dotButtons.push(btn);
      this.dotNodes.push(dot);
      frag.appendChild(btn);
    }

    this.trackEl.appendChild(frag);
    this.railEl.appendChild(this.trackEl);

    this.hostEl.hidden = false;
    this.syncContainerLayout();
    this.updateRailDensity();
    this.measureGeometry();

    try {
      if (typeof IntersectionObserver !== 'undefined' && this.scrollContainer) {
        this.intersectionObserver = new IntersectionObserver(
          (entries) => {
            for (let i = 0; i < entries.length; i++) {
              const entry = entries[i];
              if (entry.isIntersecting) this.visibleAnchors.add(entry.target);
              else this.visibleAnchors.delete(entry.target);
            }
            this._resolveObserverActive();
            this.wakeLoop();
          },
          {
            root: this.scrollContainer,
            rootMargin: '-10% 0px -35% 0px',
            threshold: [0, 0.25, 0.5, 1]
          }
        );
        for (let i = 0; i < count; i++) {
          const el = this.anchorItems[i].element;
          if (el && el.nodeType === 1) this.intersectionObserver.observe(el);
        }
      }
    } catch (_) {
      // 回退到连续滚动计算
    }

    const scrollTop = this._readScrollPosition();
    const cIdx = this._computeContinuousIndex(scrollTop);
    const initialIdx = clamp(Math.floor(cIdx + 0.45), 0, count - 1);
    this.activeIndex = -1;
    this._syncActiveIndex(initialIdx);

    if (!wasVisible || this._prefersReducedMotion()) {
      this.activeYSpring.snapTo(this.dotCenters[initialIdx]);
      this.activeOpSpring.snapTo(1);
    } else {
      this.activeYSpring.setTarget(this.dotCenters[initialIdx]);
      this.activeOpSpring.setTarget(1);
    }
    if (this.isRailScrollable && this.railEl) {
      const center = this.dotCenters[initialIdx];
      const viewH = this.railEl.clientHeight;
      const maxRailScroll = Math.max(0, this.railEl.scrollHeight - viewH);
      const targetRailTop = clamp(center - viewH * 0.5, 0, maxRailScroll);
      this.railEl.scrollTop = targetRailTop;
      this.railScrollSpring.snapTo(targetRailTop);
      this.measureGeometry();
    } else {
      this.railScrollSpring.snapTo(this.railEl.scrollTop);
    }
    this.wakeLoop();
    return count;
  }

  destroy() {
    this.destroyed = true;
    this.detachContainer();
    if (this.touchPeekTimer) clearTimeout(this.touchPeekTimer);
    if (this.resizeRafId !== null) cancelAnimationFrame(this.resizeRafId);
    window.removeEventListener('resize', this._onWindowResize);
    window.removeEventListener('keydown', this._onKeyDown);
    if (this.hostEl) {
      this.hostEl.remove();
      this.hostEl = null;
    }
  }
}
