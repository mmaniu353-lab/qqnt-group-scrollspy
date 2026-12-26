import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  AnalyticalSpring,
  KalmanPointerPredictor,
  rubberBand,
  projectLanding,
  applySemanticGain,
  SecondOrderDynamics,
  OneEuroFilter,
  ContainerScrollspyRail,
  normalizeAnchorStops
} from '../src/scrollspy-core.js';
import {
  normalizeConfig,
  parseTokenList,
  matchesTargetGroup,
  extractAnchors,
  extractStructuralMessages
} from '../src/qqnt-adapter.js';
import { mergeHistoryRecords, buildHistoryAnchors, normalizeHistoryCache } from '../src/history-cache.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

// 1. 校验 manifest.json v4 规范及所有入口文件语法
const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'manifest.json'), 'utf8'));
assert.equal(manifest.manifest_version, 4, 'manifest_version must be 4');
assert.equal(manifest.type, 'extension');
assert.ok(manifest.slug && /^[a-z0-9_-]+$/i.test(manifest.slug));
for (const key of ['main', 'preload', 'renderer']) {
  const rel = manifest.injects[key];
  assert.ok(rel, `missing injects.${key}`);
  const full = path.join(rootDir, rel);
  assert.ok(fs.existsSync(full), `missing file: ${full}`);
  execFileSync(process.execPath, ['--check', full], { stdio: 'pipe' });
}

// 2. 校验二阶弹簧动力学（240Hz 收敛稳定性 + Hermite 插值）
const spring = new SecondOrderDynamics(3.1, 0.96, 0.0, 0);
const dt = 1 / 240;
for (let i = 0; i < 600; i++) {
  spring.snapshot();
  spring.update(dt, 180);
}
assert.ok(spring.isSettled(0.05, 0.2), `SecondOrderDynamics failed to settle: y=${spring.y}, yd=${spring.yd}`);
assert.ok(Math.abs(spring.getHermite(0.5, dt) - 180) < 0.05);

// 2b. 校验 QQNT column-reverse 虚拟列表的负 scrollTop 坐标归一化
const railProto = ContainerScrollspyRail.prototype;
const reverseCtx = Object.assign(Object.create(railProto), {
  scrollContainer: { scrollTop: 0, scrollHeight: 300000, clientHeight: 537 }
});
globalThis.getComputedStyle = () => ({ flexDirection: 'column-reverse' });
assert.equal(railProto._isReverseScroll.call(reverseCtx), true);
assert.equal(railProto._readScrollPosition.call(reverseCtx), 299463);
reverseCtx.scrollContainer.scrollTop = -266.5;
assert.equal(railProto._readScrollPosition.call(reverseCtx), 299196.5);
railProto._writeScrollPosition.call(reverseCtx, 296944);
assert.ok(Math.abs(reverseCtx.scrollContainer.scrollTop + 2519) < 1e-6);
const normalCtx = Object.assign(Object.create(railProto), {
  scrollContainer: { scrollTop: 120, scrollHeight: 1000, clientHeight: 200 }
});
globalThis.getComputedStyle = () => ({ flexDirection: 'column' });
assert.equal(railProto._isReverseScroll.call(normalCtx), false);
assert.equal(railProto._readScrollPosition.call(normalCtx), 120);
railProto._writeScrollPosition.call(normalCtx, 640);
assert.equal(normalCtx.scrollContainer.scrollTop, 640);
delete globalThis.getComputedStyle;

// 3. 校验 One-Euro 滤波
const filter = new OneEuroFilter(2.8, 0.06, 1.0);
const f0 = filter.filter(100, 0.016);
const f1 = filter.filter(120, 0.016);
assert.equal(f0, 100);
assert.ok(f1 > 100 && f1 < 120, `OneEuroFilter should smooth step jump, got ${f1}`);

// 4. 校验白名单解析与指定群精准过滤
assert.deepEqual(parseTokenList('123456789，987654321\n研发群; 123456789'), ['123456789', '987654321', '研发群']);

const cfgWhitelist = normalizeConfig({
  enabled: true,
  matchMode: 'whitelist',
  targetGroups: ['123456789', '核心研发']
});
assert.equal(matchesTargetGroup({ isGroup: true, groupId: '123456789', groupName: '任意名', windowKind: 'main' }, cfgWhitelist), true);
assert.equal(matchesTargetGroup({ isGroup: true, groupId: '555555', groupName: '核心研发一组', windowKind: 'record' }, cfgWhitelist), true);
assert.equal(matchesTargetGroup({ isGroup: true, groupId: '987654321', groupName: '周末摸鱼群', windowKind: 'main' }, cfgWhitelist), false);
assert.equal(matchesTargetGroup({ isGroup: false, groupId: '123456789', groupName: '核心研发', windowKind: 'main' }, cfgWhitelist), false, 'Private chat must never match');
assert.equal(matchesTargetGroup({ isGroup: true, groupId: '123456789', groupName: '核心研发', windowKind: 'record' }, { ...cfgWhitelist, enableRecordWindow: false }), false);

const cfgAll = normalizeConfig({ enabled: true, matchMode: 'all_groups' });
assert.equal(matchesTargetGroup({ isGroup: true, groupId: '987654321', groupName: '任意群', windowKind: 'main' }, cfgAll), true);
assert.equal(matchesTargetGroup({ isGroup: false, groupId: 'u_alice', groupName: 'Alice', windowKind: 'main' }, cfgAll), false);

// 5. 校验 5 种锚点提取模式 + 上限均匀采样（极简 DOM 模拟）
function mkFakeContainer(rows) {
  const nodes = rows.map((r, idx) => {
    const el = {
      nodeType: 1,
      id: r.id || `n-${idx}`,
      _order: idx,
      _role: r.type,
      _sender: r.sender || '',
      _time: r.time || '',
      _text: r.text || '',
      _media: Boolean(r.media),
      parentElement: null,
      textContent: r.text || '',
      getAttribute(k) {
        if (k === 'data-msg-id') return this.id;
        if (k === 'data-sender') return this._sender;
        if (k === 'data-msg-time') return this._time;
        return null;
      },
      querySelector(sel) {
        if (sel.includes('user-name') && this._sender) return { textContent: this._sender, getAttribute: () => null };
        if (sel.includes('message-time') && this._time) return { textContent: this._time };
        if (sel.includes('text-normal') && this._text) return { textContent: this._text };
        if (sel.includes('image-content') && this._media) return { tagName: 'IMG' };
        return null;
      },
      compareDocumentPosition(other) {
        return this._order < other._order ? 4 : 2;
      }
    };
    return el;
  });

  return {
    querySelectorAll(sel) {
      if (sel.includes('gray-tip-message')) return nodes.filter((n) => n._role === 'time');
      if (sel.includes('ml-item')) return nodes.filter((n) => n._role === 'msg');
      return [];
    }
  };
}

const sampleRows = [
  { type: 'time', text: '昨天 09:00' },
  { type: 'msg', sender: '林工', time: '09:01', text: '今天发布公告与总结' },
  { type: 'msg', sender: '路人A', time: '09:02', text: '收到' },
  { type: 'msg', sender: '路人B', time: '09:03', text: '好的' },
  { type: 'msg', sender: '陈默', time: '09:05', text: '发一份设计图', media: true },
  { type: 'time', text: '今天 14:00' },
  { type: 'msg', sender: '路人C', time: '14:01', text: '下午开会吗' },
  { type: 'msg', sender: '林工', time: '14:05', text: '这里有会议链接' },
  { type: 'msg', sender: '路人D', time: '14:06', text: 'OK' }
];
const fakeContainer = mkFakeContainer(sampleRows);

const tsAnchors = extractAnchors(fakeContainer, { anchorMode: 'timestamps' });
assert.equal(tsAnchors.length, 2);
assert.equal(tsAnchors[0].title, '昨天 09:00');

const senderAnchors = extractAnchors(fakeContainer, { anchorMode: 'senders', targetSenders: ['林工'] });
assert.equal(senderAnchors.length, 2);
assert.ok(senderAnchors[0].title.includes('林工'));

const kwAnchors = extractAnchors(fakeContainer, { anchorMode: 'keywords', keywords: ['公告', '图片'] });
assert.equal(kwAnchors.length, 2, 'Should match keyword text + media attachment');

const everyAnchors = extractAnchors(fakeContainer, { anchorMode: 'every_n', segmentStep: 3 });
assert.equal(everyAnchors.length, 3);
assert.ok(everyAnchors[0].title.startsWith('#1-3'));

// 校验「每 50 条算 1 个点」不会被旧上限 30 截断（260 条消息 => 6 个点：#1-50 .. #251-260）
const rows260 = Array.from({ length: 260 }, (_, i) => ({
  type: 'msg',
  id: `m-${i + 1}`,
  sender: i % 2 === 0 ? '林工' : '陈默',
  time: '10:00',
  text: `第 ${i + 1} 条聊天记录`
}));
const every50 = extractAnchors(mkFakeContainer(rows260), { anchorMode: 'every_n', segmentStep: 50 });
assert.equal(every50.length, 6, `260 msgs / 50 per dot should produce 6 dots, got ${every50.length}`);
assert.ok(every50[0].title.startsWith('#1-50'));
assert.ok(every50[1].title.startsWith('#51-100'));
assert.ok(every50[5].title.startsWith('#251-260'));

// 校验不足 50 条时（如 18 条）保留首尾 2 个点（#1-18 与 最新 #18）
const rows18 = rows260.slice(0, 18);
const every50Short = extractAnchors(mkFakeContainer(rows18), { anchorMode: 'every_n', segmentStep: 50 });
assert.equal(every50Short.length, 2);
assert.ok(every50Short[0].title.startsWith('#1-18'));
assert.ok(every50Short[1].title.startsWith('最新 #18'));

const smartAnchors = extractAnchors(fakeContainer, { anchorMode: 'smart', targetSenders: ['林工'], keywords: ['链接'] });
assert.ok(smartAnchors.length >= 4, `Smart mode should combine timestamps + highlights, got ${smartAnchors.length}`);
for (let i = 1; i < smartAnchors.length; i++) {
  assert.ok(smartAnchors[i - 1].element._order < smartAnchors[i].element._order, 'Smart anchors must stay in DOM order');
}

// 8. 每条结构化消息 = 一个锚点；缓存合并去重、跨登录坐标规范化
const structural = extractStructuralMessages(fakeContainer);
assert.equal(structural.length, 7, 'Every rendered message structure must become one anchor');
assert.deepEqual(structural.map((x) => x.id), ['n-1', 'n-2', 'n-3', 'n-4', 'n-6', 'n-7', 'n-8']);
const allAnchors = extractAnchors(fakeContainer, { anchorMode: 'every_message', keywords: [] });
assert.equal(allAnchors.length, 7);
assert.ok(allAnchors.every((a) => /^msg:/.test(a.key)));

const merged = mergeHistoryRecords(
  [{ id: '900', title: '旧缓存', stop: 8100 }],
  [{ id: '901', title: '较新', stop: 8200 }, { id: '900', title: '刷新标题', stop: 8150 }]
);
assert.deepEqual(merged.map((x) => x.id), ['900', '901']);
assert.equal(merged[0].title, '刷新标题');
assert.equal(merged[0].stop, 8150);
assert.equal(normalizeHistoryCache({ messages: merged, complete: true }).complete, true);
const cachedAnchors = buildHistoryAnchors([
  { id: '1', title: '最早', stop: 100 },
  { id: '2', title: '中间', stop: 250 },
  { id: '3', title: '最新', stop: 950 }
], 800);
assert.equal(cachedAnchors.length, 3);
assert.ok(cachedAnchors[0].stop >= 0 && cachedAnchors[2].stop <= 800);
assert.ok(cachedAnchors[0].stop < cachedAnchors[1].stop && cachedAnchors[1].stop < cachedAnchors[2].stop);
assert.equal(cachedAnchors[0].element, null, 'Cached anchors must render without a live DOM element');

// 校验全量历史缓存按「每 50 条算 1 个点」聚合（5312 条 => 107 个点，不破坏原始缓存）
const fakeHistory5312 = Array.from({ length: 5312 }, (_, i) => ({
  id: String(7000000000 + i),
  title: `成员${i % 5}：消息 ${i + 1}`,
  stop: 1000 + i * 50
}));
const grouped50 = buildHistoryAnchors(fakeHistory5312, 299000, { step: 50 });
assert.equal(grouped50.length, 107, `Expected 107 buckets for 5312 msgs @ 50/dot, got ${grouped50.length}`);
assert.ok(grouped50[0].title.startsWith('#1-50 · '));
assert.ok(grouped50[1].title.startsWith('#51-100 · '));
assert.ok(grouped50[106].title.startsWith('#5301-5312 · '));
for (let i = 1; i < grouped50.length; i++) {
  assert.ok(grouped50[i - 1].stop < grouped50[i].stop, 'Grouped history stops must stay strictly increasing');
}
const normalized = normalizeAnchorStops([296984, 299463, 299792], 299463);
assert.equal(normalized.length, 3);
assert.ok(normalized[2] <= 299463 && normalized[0] < normalized[1]);

// 9. 回归校验：重进 QQ 后 maxScroll 远小于缓存 stop（例如 14463 vs 238881..299792）时，
// 锚点必须等比例铺满 [0, maxScroll]，绝不能把所有点挤在底部 32px 导致上拉弹回！
const staleNormalized = normalizeAnchorStops([238881, 269000, 299792], 14463);
assert.equal(staleNormalized[0], 0, 'First stop must remap to 0 instead of staying > maxScroll');
assert.ok(Math.abs(staleNormalized[2] - 14463) < 0.01, 'Last stop must map to maxScroll');
assert.ok(staleNormalized[1] > 6000 && staleNormalized[1] < 8500, `Mid stop should scale evenly, got ${staleNormalized[1]}`);

const staleHistory = Array.from({ length: 5312 }, (_, i) => ({
  id: String(7000000000 + i),
  title: `成员：消息 ${i + 1}`,
  stop: 238881 + (i / 5311) * (299792 - 238881)
}));
const remappedSmall = buildHistoryAnchors(staleHistory, 14463, { step: 50 });
assert.equal(remappedSmall.length, 107);
assert.equal(remappedSmall[0].stop, 0);
assert.ok(Math.abs(remappedSmall[106].stop - 14463) < 0.01);
assert.ok(remappedSmall[53].stop > 6500 && remappedSmall[53].stop < 8000);

// 若当前 maxScroll 更大（如 400000），按实际跨度（60911px）底对齐到 [339089 .. 400000]
const remappedLarge = buildHistoryAnchors(staleHistory, 400000, { step: 50 });
assert.ok(Math.abs(remappedLarge[106].stop - 400000) < 1);
assert.ok(Math.abs(remappedLarge[0].stop - (400000 - (299792 - 238881))) < 200);

// 验证 maxDots 上限采样保留首尾
const manyRows = Array.from({ length: 60 }, (_, i) => ({ type: 'time', text: `第 ${i + 1} 天` }));
const capped = extractAnchors(mkFakeContainer(manyRows), { anchorMode: 'timestamps', maxDots: 12 });
assert.equal(capped.length, 12);
assert.equal(capped[0].title, '第 1 天');
assert.equal(capped[11].title, '第 60 天');

// 10. 校验 v2 第一性原理核心原语（闭式解析弹簧 + 速度守恒 + 卡尔曼预测 + 橡皮筋 + 语义 C-D）
const aSpring = new AnalyticalSpring(20, 0.9, 0);
aSpring.setTarget(200);
for (let i = 0; i < 6; i++) aSpring.step(1 / 60);
const velBeforeInterrupt = aSpring.v;
assert.ok(velBeforeInterrupt > 200, `AnalyticalSpring should build velocity mid-flight, got ${velBeforeInterrupt}`);
// 中途反向打断：严禁清零速度！
aSpring.setTarget(0);
assert.equal(aSpring.v, velBeforeInterrupt, 'setTarget must strictly preserve velocity on interruption');
aSpring.step(1 / 60);
assert.ok(Math.abs(aSpring.v - velBeforeInterrupt) < Math.abs(velBeforeInterrupt) * 1.5, 'velocity must reverse continuously without jump to 0');
for (let i = 0; i < 120; i++) aSpring.step(1 / 60);
assert.ok(aSpring.isSettled(0.05, 0.2), `AnalyticalSpring must settle at 0: x=${aSpring.x}, v=${aSpring.v}`);

// 校验卡尔曼前瞻预测器：匀速扫动时给出正向超前补偿，静止/慢速自动衰减归零
const pred = new KalmanPointerPredictor({ leadMs: 18, processNoise: 2200, measNoise: 0.28 });
pred.reset(0, 0);
for (let i = 1; i <= 20; i++) {
  pred.pushSample(i * 6, i * 0.016); // 375 px/s
}
const fastSample = pred.sampleAt(20 * 0.016);
assert.ok(fastSample.leadAppliedMs > 10, `Expected forward Kalman lead on fast sweep, got ${fastSample.leadAppliedMs}`);
assert.ok(fastSample.y > 120, `Predicted Y should lead current sample 120, got ${fastSample.y}`);

// 校验渐近双曲橡皮筋：单调有界且奇函数对称
const rbSmall = rubberBand(10, 46, 0.55);
const rbLarge = rubberBand(400, 46, 0.55);
assert.ok(rbSmall > 4 && rbSmall < 6, `Small overshoot should deform smoothly (~4.9px), got ${rbSmall}`);
assert.ok(rbLarge > 35 && rbLarge < 46, `Large overshoot must asymptotically stay < dimension(46), got ${rbLarge}`);
assert.ok(Math.abs(rubberBand(-80, 46, 0.55) + rubberBand(80, 46, 0.55)) < 1e-9, 'rubberBand must be odd-symmetric');

// 校验速度投影惯性落点
assert.ok(projectLanding(100, 500, 0.992) > 140, 'Positive flick velocity must project forward');
assert.ok(projectLanding(100, -500, 0.992) < 60, 'Negative flick velocity must project backward');

// 校验语义指向局部 C-D 增益：慢速在圆点中心降至 ~0.58×，高速回归 1.00×，密集模式直通 1.00×
const centers = new Float32Array([10, 30, 50, 70, 90]);
const semSlow = applySemanticGain(30, centers, 20, 20);
const semFast = applySemanticGain(30, centers, 20, 500);
const semDense = applySemanticGain(12, new Float32Array([2, 6, 10, 14]), 4, 20);
assert.ok(semSlow.gain < 0.62 && semSlow.gain > 0.54, `Slow gain at dot center should be ~0.58, got ${semSlow.gain}`);
assert.ok(Math.abs(semFast.gain - 1.0) < 0.01, `Fast sweep should relax to 1:1 gain, got ${semFast.gain}`);
assert.equal(semDense.gain, 1.0, 'Dense pixel rail (step < 10) must bypass semantic warp');

// 校验默认配置不因 Windows MinAnimate=0 禁用流体动画
assert.equal(normalizeConfig({}).respectReducedMotion, false);

console.log(JSON.stringify({
  status: 'PASS',
  engine: 'v2-first-principles',
  manifestVersion: manifest.manifest_version,
  slug: manifest.slug,
  springSettledY: Number(spring.y.toFixed(3)),
  analyticalSettledX: Number(aSpring.x.toFixed(4)),
  kalmanFastLeadMs: Number(fastSample.leadAppliedMs.toFixed(2)),
  rubberAt400Px: Number(rbLarge.toFixed(2)),
  semanticSlowGain: Number(semSlow.gain.toFixed(3)),
  tsCount: tsAnchors.length,
  senderCount: senderAnchors.length,
  kwCount: kwAnchors.length,
  smartCount: smartAnchors.length,
  cappedCount: capped.length,
  reverseScrollNormalized: true,
  everyMessageAnchors: structural.length,
  cacheMergeDedup: true
}, null, 2));
