/**
 * 全量历史锚点的纯数据工具：合并、按时间顺序排序、规范化轨道坐标。
 * 不依赖 DOM，可在 Node 回归测试与 QQNT 渲染进程中复用。
 */
import { normalizeAnchorStops } from './scrollspy-core.js';

export const HISTORY_CACHE_VERSION = 2;

function compareDecimalIds(a, b) {
  if (!/^\d+$/.test(a) || !/^\d+$/.test(b)) return null;
  if (a.length !== b.length) return a.length - b.length;
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function compareHistoryRecords(a, b) {
  const sa = Number(a.stop);
  const sb = Number(b.stop);
  if (Number.isFinite(sa) && Number.isFinite(sb) && sa !== sb) return sa - sb;
  const byId = compareDecimalIds(String(a.id), String(b.id));
  if (byId !== null) return byId;
  return String(a.id).localeCompare(String(b.id));
}

/**
 * 将新扫描到的记录合并进已有缓存；同一个消息 id 只保留一份并刷新标题/坐标。
 * 返回按绝对滚动坐标 stop 递增（最旧 → 最新）的新数组。
 * 注意：QQNT 的 .ml-item id 并不保证全局单调（系统时间行可能是另一套 id），
 * 因此不能用 id 大小代替消息先后顺序。
 */
export function mergeHistoryRecords(existing, incoming) {
  const map = new Map();
  for (const rec of Array.isArray(existing) ? existing : []) {
    if (!rec || rec.id === undefined || rec.id === null) continue;
    const id = String(rec.id);
    const stop = Number(rec.stop);
    map.set(id, {
      id,
      title: String(rec.title || '消息'),
      stop: Number.isFinite(stop) ? stop : null,
      firstSeenAt: rec.firstSeenAt || null,
      updatedAt: rec.updatedAt || null
    });
  }
  for (const rec of Array.isArray(incoming) ? incoming : []) {
    if (!rec || rec.id === undefined || rec.id === null) continue;
    const id = String(rec.id);
    const prev = map.get(id);
    const stop = Number(rec.stop);
    map.set(id, {
      id,
      title: String(rec.title || prev?.title || '消息'),
      stop: Number.isFinite(stop) ? stop : (prev?.stop ?? null),
      firstSeenAt: prev?.firstSeenAt || rec.updatedAt || null,
      updatedAt: rec.updatedAt || prev?.updatedAt || null
    });
  }
  return Array.from(map.values()).sort(compareHistoryRecords);
}

/**
 * 返回带规范化连续 stop 的可渲染锚点数组（不修改缓存原始数据）。
 * 支持按 step 条消息聚合成 1 个圆点（例如 step = 50 表示每 50 条消息算 1 个点）。
 */
export function buildHistoryAnchors(records, maxScroll, options = {}) {
  const list = Array.isArray(records) ? records : [];
  if (list.length === 0) return [];

  const step = Math.max(1, Math.round(Number(options?.step) || 1));
  const picked = [];

  if (step <= 1) {
    for (let i = 0; i < list.length; i++) {
      const rec = list[i];
      picked.push({
        id: rec.id,
        key: `msg:${rec.id}`,
        title: rec.title,
        rawStop: Number(rec.stop),
        fallbackIdx: i
      });
    }
  } else {
    const total = list.length;
    for (let i = 0; i < total; i += step) {
      const rec = list[i];
      const end = Math.min(total, i + step);
      const baseTitle = String(rec.title || '消息').trim();
      const rangeTitle = `#${i + 1}-${end} · ${baseTitle}`;
      picked.push({
        id: rec.id,
        key: `bucket:${step}:${i}:${rec.id}`,
        title: rangeTitle.length > 28 ? `${rangeTitle.slice(0, 27)}…` : rangeTitle,
        rawStop: Number(rec.stop),
        fallbackIdx: i
      });
    }
    if (total > 1 && picked.length === 1) {
      const last = list[total - 1];
      const lastTitle = `最新 #${total} · ${String(last.title || '消息').trim()}`;
      picked.push({
        id: last.id,
        key: `bucket:${step}:last:${last.id}`,
        title: lastTitle.length > 28 ? `${lastTitle.slice(0, 27)}…` : lastTitle,
        rawStop: Number(last.stop),
        fallbackIdx: total - 1
      });
    }
  }

  const rawStops = picked.map((p) => (Number.isFinite(p.rawStop) ? p.rawStop : p.fallbackIdx));
  const max = Math.max(0, Number(maxScroll) || 0);
  let mappedStops = rawStops;

  // QQNT 虚拟列表每次重新进群时 scrollHeight 会变化（未完全展开时远小于上次扫出的 300,000px）。
  // 若缓存 stop 落在当前 maxScroll 之外，按底对齐或等比例映射到 [0, maxScroll]，
  // 防止所有锚点被压死在底部 32px 区间导致往上拖拽时弹回原位。
  if (max > 0 && rawStops.length > 1) {
    const minRaw = rawStops[0];
    const maxRaw = rawStops[rawStops.length - 1];
    const span = Math.max(1, maxRaw - minRaw);
    if (maxRaw > max || minRaw > max || max - maxRaw > 1200) {
      if (span <= max) {
        const base = max - span;
        mappedStops = rawStops.map((v) => base + (v - minRaw));
      } else {
        mappedStops = rawStops.map((v) => ((v - minRaw) / span) * max);
      }
    }
  }

  const stops = normalizeAnchorStops(mappedStops, maxScroll);
  return picked.map((p, i) => ({
    id: p.id,
    key: p.key,
    title: p.title,
    stop: stops[i],
    element: null
  }));
}

export function normalizeHistoryCache(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.messages)) {
    return { version: HISTORY_CACHE_VERSION, messages: [], complete: false };
  }
  return {
    version: HISTORY_CACHE_VERSION,
    groupKey: String(raw.groupKey || ''),
    complete: Boolean(raw.complete),
    updatedAt: Number(raw.updatedAt) || 0,
    messages: mergeHistoryRecords(raw.messages, [])
  };
}

export function cacheKeyForPeer(peer) {
  if (!peer) return 'unknown';
  return String(peer.groupId || peer.groupName || 'unknown').trim() || 'unknown';
}
