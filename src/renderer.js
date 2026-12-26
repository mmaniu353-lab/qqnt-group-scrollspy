/**
 * LiteLoaderQQNT 渲染进程入口（ES Module）
 * - 注入到 QQ 主聊天窗与「聊天记录」窗口：实时识别群号、筛选白名单并挂载 240Hz Scrollspy 轨道
 * - 导出 onSettingWindowCreated(view)：在 QQ 设置页提供原生 LiteLoaderQQNT 风格配置界面
 */
import { ContainerScrollspyRail } from './scrollspy-core.js';
import {
  PLUGIN_SLUG,
  DEFAULT_CONFIG,
  normalizeConfig,
  parseTokenList,
  detectCurrentPeer,
  matchesTargetGroup,
  findMessageScrollContainer,
  extractAnchors,
  extractStructuralMessages,
  detectQQTheme
} from './qqnt-adapter.js';
import {
  HISTORY_CACHE_VERSION,
  mergeHistoryRecords,
  buildHistoryAnchors,
  normalizeHistoryCache,
  cacheKeyForPeer
} from './history-cache.js';

const LOCAL_STORAGE_KEY = `liteloader_${PLUGIN_SLUG}_config`;

async function loadConfig() {
  try {
    if (globalThis.LiteLoader?.api?.config?.get) {
      const res = await Promise.resolve(LiteLoader.api.config.get(PLUGIN_SLUG, DEFAULT_CONFIG));
      return normalizeConfig(res);
    }
  } catch (err) {
    console.warn(`[${PLUGIN_SLUG}] LiteLoader.api.config.get 失败，回退 localStorage:`, err);
  }
  try {
    const raw = globalThis.localStorage?.getItem(LOCAL_STORAGE_KEY);
    return normalizeConfig(raw ? JSON.parse(raw) : DEFAULT_CONFIG);
  } catch (_) {
    return normalizeConfig(DEFAULT_CONFIG);
  }
}

async function saveConfig(nextConfig) {
  const normalized = normalizeConfig(nextConfig);
  try {
    if (globalThis.LiteLoader?.api?.config?.set) {
      await Promise.resolve(LiteLoader.api.config.set(PLUGIN_SLUG, normalized));
    }
  } catch (err) {
    console.warn(`[${PLUGIN_SLUG}] LiteLoader.api.config.set 失败:`, err);
  }
  try {
    globalThis.localStorage?.setItem(LOCAL_STORAGE_KEY, JSON.stringify(normalized));
  } catch (_) {}

  // 广播到其他 QQ 窗口（例如独立打开的聊天记录弹窗）
  globalThis.qqntGroupScrollspyBridge?.notifyConfigUpdated?.(normalized);
  return normalized;
}

const LOCAL_HISTORY_PREFIX = `liteloader_${PLUGIN_SLUG}_history_`;

async function loadHistoryCache(groupKey) {
  try {
    const res = await globalThis.qqntGroupScrollspyBridge?.cacheLoad?.(groupKey);
    if (res) return normalizeHistoryCache(res);
  } catch (err) {
    console.warn(`[${PLUGIN_SLUG}] cacheLoad 失败，回退 localStorage:`, err);
  }
  try {
    const raw = globalThis.localStorage?.getItem(LOCAL_HISTORY_PREFIX + groupKey);
    return raw ? normalizeHistoryCache(JSON.parse(raw)) : normalizeHistoryCache(null);
  } catch (_) {
    return normalizeHistoryCache(null);
  }
}

async function saveHistoryCache(groupKey, payload) {
  try {
    const res = await globalThis.qqntGroupScrollspyBridge?.cacheSave?.(groupKey, payload);
    if (res) return res;
  } catch (err) {
    console.warn(`[${PLUGIN_SLUG}] cacheSave 失败，回退 localStorage:`, err);
  }
  try {
    globalThis.localStorage?.setItem(LOCAL_HISTORY_PREFIX + groupKey, JSON.stringify(payload));
    return { ok: true, count: payload.messages.length, fallback: 'localStorage' };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

async function clearHistoryCache(groupKey) {
  try {
    await globalThis.qqntGroupScrollspyBridge?.cacheClear?.(groupKey);
  } catch (_) {}
  try {
    globalThis.localStorage?.removeItem(LOCAL_HISTORY_PREFIX + groupKey);
  } catch (_) {}
}

/* =========================================================================
 * 1. 运行时控制器（负责单页群聊切换、虚拟列表防抖同步与休眠卸载）
 * ========================================================================= */
class QQGroupScrollspyController {
  constructor() {
    this.config = normalizeConfig(DEFAULT_CONFIG);
    this.rail = null;
    this.activeContainer = null;
    this.lastPeer = null;
    this.lastAnchorCount = 0;

    this.domObserver = null;
    this.listObserver = null;
    this.themeObserver = null;
    this.refreshTimer = null;
    this.listTimer = null;
    this.initialized = false;
    this.history = null;
    this.historyToken = 0;
  }

  async init() {
    if (this.initialized || typeof document === 'undefined') return;
    this.initialized = true;
    this.config = await loadConfig();
    this.rail = new ContainerScrollspyRail({
      insetRight: this.config.insetRight,
      theme: detectQQTheme(document, window),
      respectReducedMotion: this.config.respectReducedMotion
    });
    this.rail.setScanToggleHandler(() => this.toggleAutoScan());
    this._syncScanButton();

    // 跨窗口配置热更新
    globalThis.qqntGroupScrollspyBridge?.onConfigUpdated?.((cfg) => {
      this.applyConfig(cfg);
    });
    globalThis.qqntGroupScrollspyBridge?.onHistoryCommand?.((command) => {
      const action = command?.action;
      if (action === 'rescan') this.rescanHistory({ clear: false });
      else if (action === 'rescanClear') this.rescanHistory({ clear: true });
    });
    window.addEventListener('storage', (ev) => {
      if (ev.key === LOCAL_STORAGE_KEY && ev.newValue) {
        try {
          this.applyConfig(JSON.parse(ev.newValue));
        } catch (_) {}
      }
    });

    // 监听 SPA 路由与会话切换
    window.addEventListener('hashchange', () => this.scheduleRefresh(80));
    window.addEventListener('popstate', () => this.scheduleRefresh(80));
    document.addEventListener('click', () => this.scheduleRefresh(180), { passive: true, capture: true });

    // 监听亮/暗主题属性变化
    this.themeObserver = new MutationObserver(() => {
      this.rail?.setTheme(detectQQTheme(document, window, this.activeContainer));
    });
    if (document.body) {
      this.themeObserver.observe(document.body, { attributes: true, attributeFilter: ['q-theme', 'class', 'data-theme'] });
    }
    if (document.documentElement) {
      this.themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['q-theme', 'class'] });
    }

    // 监听主体挂载与聊天切换（低开销防抖）
    this.domObserver = new MutationObserver(() => this.scheduleRefresh(220));
    if (document.body) {
      this.domObserver.observe(document.body, { childList: true, subtree: true });
    }

    this.exposeDebugApi();
    this.refreshNow();
  }

  applyConfig(nextCfg) {
    this.config = normalizeConfig(nextCfg);
    this.rail?.setInsetRight(this.config.insetRight);
    this.rail?.setRespectReducedMotion?.(this.config.respectReducedMotion);
    this.refreshNow(true);
  }

  scheduleRefresh(delay = 160) {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      this.refreshNow(false);
    }, delay);
  }

  scheduleAnchorSync(delay = 140) {
    if (this.listTimer) clearTimeout(this.listTimer);
    this.listTimer = setTimeout(() => {
      this.listTimer = null;
      if (!this.activeContainer || !this.rail) return;
      if (this.history && this.history.container === this.activeContainer) {
        // 拖拽或弹簧跳转进行中推迟重建，避免打断手势导致弹回
        if (this.rail.isScrubbing || this.rail.isPointerDown || this.rail.scrollSpringActive) {
          this.scheduleAnchorSync(240);
          return;
        }
        // 自动扫描关闭时，用户手动向上翻页也顺便把新加载的消息收进缓存并刷新圆点
        if (!this.history.scanning) {
          try {
            const ingested = this._historyIngest(this.history);
            if (ingested.added > 0) {
              this.history.dirty = true;
              this._rebuildHistoryRail(this.history, false);
              this._flushHistorySave(this.history);
            } else {
              this._syncScanButton();
            }
          } catch (_) {}
        }
        return;
      }
      const anchors = extractAnchors(this.activeContainer, this.config);
      this.lastAnchorCount = this.rail.rebuildAnchors(anchors);
    }, delay);
  }

  _bindListObserver(container) {
    if (this.listObserver) {
      this.listObserver.disconnect();
      this.listObserver = null;
    }
    if (!container) return;
    this.listObserver = new MutationObserver(() => this.scheduleAnchorSync(140));
    this.listObserver.observe(container, { childList: true, subtree: true });
  }

  /* =========================================================================
   * 全量历史锚点：自动向上扫描 + 每条消息一个点 + 跨登录持久化缓存
   * ========================================================================= */
  async _enterHistoryMode(container, peer) {
    const groupKey = cacheKeyForPeer(peer);
    const existing = this.history;
    if (existing && existing.groupKey === groupKey && existing.container === container) {
      this._rebuildHistoryRail(existing, true);
      if (!this.config.autoScan && existing.scanning) {
        this._pauseHistoryScan(existing);
      } else if (this.config.autoScan && !existing.scanning && !existing.complete) {
        this._resumeOrStartScan(existing);
      }
      this._syncScanButton();
      return;
    }
    this._stopHistory();
    const token = ++this.historyToken;
    const h = {
      token,
      groupKey,
      container,
      records: [],
      liveById: new Map(),
      complete: false,
      fromCache: false,
      status: 'loading',
      scanning: false,
      timer: null,
      steps: 0,
      added: 0,
      boundaryPolls: 0,
      boundarySince: 0,
      furthestRaw: null,
      resumeGoalRaw: null,
      lastProgressAt: Date.now(),
      startedAt: Date.now(),
      finishedAt: 0,
      pendingRaw: null,
      dirty: false,
      saving: null,
      lastSavedAt: 0,
      lastSavedCount: 0,
      lastSaveOk: null,
      lastUiBuildAt: 0,
      lastCacheMarkAt: 0,
      lastSaveRequestAt: 0,
      lastRawSeen: null,
      error: null
    };
    this.history = h;
    this.lastAnchorCount = 0;
    let saved = null;
    try {
      saved = await loadHistoryCache(groupKey);
    } catch (err) {
      h.error = String(err?.message || err);
    }
    if (token !== this.historyToken || this.history !== h || this.activeContainer !== container) return;
    if (saved && saved.messages.length) {
      h.records = saved.messages;
      h.complete = Boolean(saved.complete);
      h.fromCache = true;
      h.lastSavedCount = h.records.length;
      h.lastSavedAt = saved.updatedAt || 0;
    }
    const first = this._historyIngest(h);
    this._rebuildHistoryRail(h, true);
    h.lastUiBuildAt = Date.now();
    if (h.complete && first.added > 0) h.complete = false; // 上次缓存之后出现了新消息，需要刷新坐标
    if (h.complete) {
      h.status = 'cached';
      this._syncScanButton();
      return;
    }
    if (this.config.autoScan) {
      this._resumeOrStartScan(h);
    } else {
      h.status = h.records.length > 0 ? 'cached' : 'idle';
    }
    this._syncScanButton();
  }

  _resumeOrStartScan(h) {
    if (!h || this.history !== h || !this.rail) return;
    const cachedStops = h.fromCache
      ? h.records.map((rec) => Number(rec.stop)).filter(Number.isFinite)
      : [];
    if (cachedStops.length > 0 && !h.complete) {
      // 从缓存中最旧的已知点续扫，不必每次登录都从底部重新爬一遍。
      const earliest = Math.min(...cachedStops);
      this.rail._writeScrollPosition(earliest);
      const maxScroll = Math.max(0, h.container.scrollHeight - h.container.clientHeight);
      const resumeGoalRaw = this.rail._isReverseScroll() ? earliest - maxScroll : earliest;
      this._startHistoryScan(h, { toBottom: false, resumeGoalRaw });
    } else {
      this._startHistoryScan(h, { toBottom: true });
    }
  }

  _pauseHistoryScan(h) {
    if (!h || !h.scanning) return;
    if (h.timer) {
      clearTimeout(h.timer);
      h.timer = null;
    }
    h.scanning = false;
    h.status = 'idle';
    h.pendingRaw = null;
    h.dirty = true;
    this._flushHistorySave(h);
    this._syncScanButton();
  }

  _syncScanButton() {
    if (!this.rail) return;
    const h = this.history;
    const showBtn = this.config.anchorMode === 'every_message' || this.config.anchorMode === 'every_n';
    this.rail.setScanButtonState({
      visible: showBtn,
      enabled: Boolean(this.config.autoScan),
      scanning: Boolean(h?.scanning),
      count: h ? h.records.length : 0,
      complete: Boolean(h?.complete)
    });
  }

  async toggleAutoScan() {
    const h = this.history;
    const shouldTurnOff = Boolean(h?.scanning || this.config.autoScan);
    if (shouldTurnOff && h?.scanning) {
      this._pauseHistoryScan(h);
    }
    const saved = await saveConfig({ ...this.config, autoScan: !shouldTurnOff });
    this.applyConfig(saved);
    return saved;
  }

  _stopHistory() {
    this.historyToken++;
    const h = this.history;
    if (!h) return;
    if (h.timer) {
      clearTimeout(h.timer);
      h.timer = null;
    }
    if (h.scanning) {
      h.scanning = false;
      h.status = 'stopped';
      this._flushHistorySave(h);
    }
    this.history = null;
  }

  _historyIngest(h) {
    const live = extractStructuralMessages(h.container);
    const raw = Number(h.container.scrollTop) || 0;
    const r = this.rail;
    const reverse = r._isReverseScroll();
    const maxScroll = Math.max(0, h.container.scrollHeight - h.container.clientHeight);
    const effective = reverse ? raw + maxScroll : raw;
    const containerRect = h.container.getBoundingClientRect();
    const now = Date.now();
    const liveById = new Map();
    const incoming = live.map((item) => {
      const rect = item.element.getBoundingClientRect();
      liveById.set(item.id, item.element);
      return {
        id: item.id,
        title: item.title,
        stop: effective + (rect.top - containerRect.top) - 16,
        updatedAt: now,
        firstSeenAt: now
      };
    });
    h.liveById = liveById;
    const before = h.records.length;
    const beforeIds = new Set(h.records.map((rec) => rec.id));
    const added = incoming.reduce((count, rec) => count + (beforeIds.has(rec.id) ? 0 : 1), 0);
    h.records = mergeHistoryRecords(h.records, incoming);
    return { added, before, after: h.records.length, liveCount: live.length };
  }

  _rebuildHistoryRail(h, force = false) {
    if (this.history !== h || this.activeContainer !== h.container || !this.rail) return;
    const maxScroll = Math.max(0, h.container.scrollHeight - h.container.clientHeight);
    const step = this.config.anchorMode === 'every_n' ? this.config.segmentStep : 1;
    const anchors = buildHistoryAnchors(h.records, maxScroll, { step });
    for (const anchor of anchors) anchor.element = h.liveById.get(anchor.id) || null;
    this.lastAnchorCount = this.rail.rebuildAnchors(anchors, { force });
    this._syncScanButton();
  }

  _startHistoryScan(h, { toBottom = false, resumeGoalRaw = null } = {}) {
    if (this.history !== h || !this.rail) return;
    if (h.timer) {
      clearTimeout(h.timer);
      h.timer = null;
    }
    h.scanning = true;
    h.complete = false;
    h.fromCache = false;
    h.status = 'scanning';
    h.startedAt = Date.now();
    h.finishedAt = 0;
    h.steps = 0;
    h.added = 0;
    h.boundaryPolls = 0;
    h.boundarySince = 0;
    h.furthestRaw = null;
    h.resumeGoalRaw = Number.isFinite(resumeGoalRaw) ? resumeGoalRaw : null;
    h.lastRawSeen = null;
    h.lastProgressAt = Date.now();
    h.error = null;
    this.rail.cancelSpringScroll();
    if (toBottom) {
      this.rail._writeScrollPosition(Number.MAX_SAFE_INTEGER);
      h.pendingRaw = 0;
    } else {
      h.pendingRaw = Number(h.container.scrollTop) || 0;
      if (h.resumeGoalRaw !== null) h.furthestRaw = h.resumeGoalRaw;
    }
    this._scheduleHistoryStep(h, 70);
    this._syncScanButton();
  }

  _scheduleHistoryStep(h, delay) {
    if (this.history !== h || !h.scanning) return;
    if (h.timer) clearTimeout(h.timer);
    h.timer = setTimeout(() => {
      h.timer = null;
      this._historyStep(h);
    }, Math.max(30, delay));
  }

  _historyStep(h) {
    if (this.history !== h || h.token !== this.historyToken || !h.scanning) return;
    const sc = h.container;
    const r = this.rail;
    if (!sc || !r || !sc.isConnected || this.activeContainer !== sc) {
      this._stopHistory();
      return;
    }
    const rawBefore = Number(sc.scrollTop) || 0;
    const maxUp = Math.max(0, (sc.scrollHeight || 0) - (sc.clientHeight || 0));
    const floor = -maxUp;
    const resumeActive = h.resumeGoalRaw !== null && rawBefore > h.resumeGoalRaw + 1.5;
    if (!resumeActive && h.resumeGoalRaw !== null) {
      // 已抵达缓存 frontier：从现在开始计“无新增”静默窗口，而不是把续扫耗时算进去。
      h.resumeGoalRaw = null;
      h.lastProgressAt = Date.now();
      h.boundaryPolls = 0;
      h.boundarySince = 0;
    }
    if (!resumeActive && (h.furthestRaw === null || rawBefore < h.furthestRaw)) {
      h.furthestRaw = rawBefore;
    }
    const frontier = resumeActive ? h.resumeGoalRaw : (h.furthestRaw ?? rawBefore);
    // 以实际 scrollTop 是否继续向上移动判定“到顶”，而不是以某次目标是否被钳制判定：
    // QQ 会先钳制目标、异步扩张虚拟列表，再在下一拍接受更深的位置。
    const rawDelta = h.lastRawSeen === null ? -Infinity : rawBefore - h.lastRawSeen;
    h.lastRawSeen = rawBefore;
    const stalledNow = rawDelta > -0.5 && rawDelta < 1.5;
    let ingested = { added: 0 };
    try {
      ingested = this._historyIngest(h);
    } catch (err) {
      h.error = String(err?.message || err);
    }
    h.steps++;
    if (ingested.added > 0) {
      h.added += ingested.added;
      h.lastProgressAt = Date.now();
      const now = Date.now();
      // UI 与落盘都按帧预算节流，避免锚点上千时每一步都重建整条轨道/整份 JSON。
      if (now - h.lastUiBuildAt >= 220) {
        this._rebuildHistoryRail(h, false);
        h.lastUiBuildAt = now;
      }
      if (now - h.lastCacheMarkAt >= 350 || !h.dirty) {
        h.dirty = true;
        h.lastCacheMarkAt = now;
      }
      if (!h.saving && now - h.lastSaveRequestAt >= 350) {
        h.lastSaveRequestAt = now;
        this._flushHistorySave(h);
      }
    }
    if (stalledNow) {
      if (ingested.added > 0 || !h.boundarySince) h.boundarySince = Date.now();
      h.boundaryPolls++;
      // QQ 的虚拟列表在触顶瞬间会先钳制 scrollTop，随后异步扩大已加载区间。
      // 因此边界处仍要继续重试上滚；只有连续一段时间既没有新消息、也无法再向上才判定到顶。
      if (Date.now() - h.boundarySince >= (resumeActive ? 8000 : 5000) && h.boundaryPolls >= 5) {
        this._finishHistoryScan(h);
        return;
      }
    } else {
      h.boundaryPolls = 0;
      h.boundarySince = 0;
    }
    // 即使 QQ 在顶部反复做滚动锚定（scrollTop 来回跳），只要连续 8 秒都没有
    // 再出现新的消息结构，就说明全部历史已入缓存，可以封存这一版坐标。
    if (!resumeActive && Date.now() - h.lastProgressAt >= 8000) {
      this._finishHistoryScan(h);
      return;
    }
    const stepPx = Math.max(120, Math.round((sc.clientHeight || 537) * this.config.scanStepRatio));
    // 以“走到过的最上方 frontier”为基准，而不是当前 scrollTop：
    // 即使用户同时向下滚动或 QQ 做滚动锚定，下一拍仍会继续向更上方推进。
    let targetRaw = frontier - stepPx;
    if (targetRaw < floor) targetRaw = floor;
    try {
      sc.scrollTop = targetRaw;
      h.pendingRaw = targetRaw;
    } catch (err) {
      h.error = String(err?.message || err);
      this._finishHistoryScan(h, false);
      return;
    }
    this._scheduleHistoryStep(h, this.config.scanSettleMs);
  }

  _finishHistoryScan(h, completed = true) {
    if (this.history !== h || !h.scanning) return;
    if (h.timer) {
      clearTimeout(h.timer);
      h.timer = null;
    }
    h.scanning = false;
    h.complete = completed;
    h.status = completed ? 'complete' : 'error';
    h.finishedAt = Date.now();
    h.pendingRaw = null;
    try {
      const finalIngest = this._historyIngest(h);
      h.added += finalIngest.added;
    } catch (err) {
      h.error = String(err?.message || err);
    }
    h.dirty = true;
    this._rebuildHistoryRail(h, true);
    this._flushHistorySave(h);
    this._syncScanButton();
  }

  _flushHistorySave(h) {
    if (h.saving) return h.saving;
    h.saving = (async () => {
      try {
        while (h.dirty) {
          h.dirty = false;
          const payload = {
            version: HISTORY_CACHE_VERSION,
            groupKey: h.groupKey,
            complete: h.complete,
            updatedAt: Date.now(),
            messages: h.records
          };
          const res = await saveHistoryCache(h.groupKey, payload);
          h.lastSavedAt = Date.now();
          h.lastSavedCount = h.records.length;
          h.lastSaveOk = res?.ok !== false;
          if (!h.lastSaveOk) h.error = res?.error || 'cache save failed';
        }
      } catch (err) {
        h.error = String(err?.message || err);
        h.lastSaveOk = false;
      } finally {
        h.saving = null;
      }
    })();
    return h.saving;
  }

  _historyStatus() {
    const h = this.history;
    if (!h) return null;
    return {
      groupKey: h.groupKey,
      status: h.status,
      fromCache: h.fromCache,
      complete: h.complete,
      scanning: h.scanning,
      total: h.records.length,
      visibleLive: h.liveById ? h.liveById.size : 0,
      steps: h.steps,
      added: h.added,
      boundaryPolls: h.boundaryPolls,
      rawScrollTop: h.container ? Number(h.container.scrollTop) || 0 : null,
      startedAt: h.startedAt,
      finishedAt: h.finishedAt,
      elapsedMs: (h.finishedAt || Date.now()) - h.startedAt,
      dirty: h.dirty,
      saving: Boolean(h.saving),
      savedCount: h.lastSavedCount,
      savedAt: h.lastSavedAt,
      saveOk: h.lastSaveOk,
      error: h.error
    };
  }

  async rescanHistory({ clear = false } = {}) {
    const h = this.history;
    if (!h) return { ok: false, reason: '当前不在全量历史模式' };
    if (clear) {
      await clearHistoryCache(h.groupKey);
      h.records = [];
      h.liveById = new Map();
      this.lastAnchorCount = 0;
      this._rebuildHistoryRail(h, true);
    }
    this._startHistoryScan(h, { toBottom: true });
    return { ok: true, count: h.records.length, status: h.status };
  }

  refreshNow(forceRebuild = false) {
    if (!this.rail) return;

    const peer = detectCurrentPeer(document, window);
    this.lastPeer = peer;

    if (!matchesTargetGroup(peer, this.config)) {
      this._unbindActiveContainer();
      this.rail.hide();
      this.lastAnchorCount = 0;
      return;
    }

    const container = findMessageScrollContainer(document, this.config, window);
    if (!container) {
      this._unbindActiveContainer();
      this.rail.hide();
      this.lastAnchorCount = 0;
      return;
    }

    if (container !== this.activeContainer) {
      this._stopHistory();
      this.activeContainer = container;
      this.rail.attachContainer(container);
      this._bindListObserver(container);
      forceRebuild = true;
    }

    this.rail.setTheme(detectQQTheme(document, window, container));
    this.rail.setInsetRight(this.config.insetRight);

    // 无论是否开启自动上滑，every_n / every_message 模式都优先挂载历史缓存：
    // 关掉自动扫描时仅复用已有缓存 + 随手翻页被动收录，绝不自动乱滚。
    const useFullHistory =
      this.config.anchorMode === 'every_message' ||
      this.config.anchorMode === 'every_n';
    if (useFullHistory) {
      this._enterHistoryMode(container, peer);
      return;
    }
    this._stopHistory();
    const anchors = extractAnchors(container, this.config);
    this.lastAnchorCount = this.rail.rebuildAnchors(anchors, { force: forceRebuild });
    this._syncScanButton();
  }

  _unbindActiveContainer() {
    this._stopHistory();
    if (this.listObserver) {
      this.listObserver.disconnect();
      this.listObserver = null;
    }
    if (this.activeContainer) {
      this.rail?.detachContainer();
      this.activeContainer = null;
    }
  }

  exposeDebugApi() {
    globalThis.__QQScrollspyDebug = {
      status: () => ({
        config: this.config,
        peer: this.lastPeer || detectCurrentPeer(document, window),
        matched: matchesTargetGroup(this.lastPeer || detectCurrentPeer(document, window), this.config),
        containerTag: this.activeContainer ? `${this.activeContainer.tagName.toLowerCase()}.${String(this.activeContainer.className || '').trim()}` : null,
        anchorCount: this.lastAnchorCount,
        theme: detectQQTheme(document, window, this.activeContainer),
        fluid: this.rail?.getFluidStats?.() || null,
        history: this._historyStatus()
      }),
      fluidStats: () => this.rail?.getFluidStats?.() || null,
      refresh: () => this.refreshNow(true),
      pinCurrentGroup: async () => {
        const peer = detectCurrentPeer(document, window);
        const token = peer.groupId || peer.groupName;
        if (!token) return { ok: false, reason: '未检测到当前群号或群名' };
        const nextGroups = Array.from(new Set([...this.config.targetGroups, token]));
        const saved = await saveConfig({ ...this.config, matchMode: 'whitelist', targetGroups: nextGroups });
        this.applyConfig(saved);
        return { ok: true, added: token, targetGroups: saved.targetGroups };
      },
      setConfig: async (partial) => {
        const saved = await saveConfig({ ...this.config, ...(partial || {}) });
        this.applyConfig(saved);
        return saved;
      },
      historyStatus: () => this._historyStatus(),
      rescanHistory: (options) => this.rescanHistory(options || {}),
      clearHistory: async () => {
        const h = this.history;
        if (!h) return { ok: false, reason: '当前不在全量历史模式' };
        await clearHistoryCache(h.groupKey);
        return { ok: true, cleared: h.groupKey };
      }
    };
  }
}

const controller = new QQGroupScrollspyController();
globalThis.__QQScrollspyInternal = controller;

if (typeof document !== 'undefined') {
  const boot = () => {
    // 跳过独立设置页本身的聊天注入（设置页仅渲染 onSettingWindowCreated）
    const hash = String(window.location?.hash || '').toLowerCase();
    if (!hash.includes('/setting')) {
      controller.init();
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
}

/* =========================================================================
 * 2. LiteLoaderQQNT 原生设置面板（onSettingWindowCreated）
 * ========================================================================= */
export async function onSettingWindowCreated(view) {
  const cfg = await loadConfig();

  const wrap = document.createElement('div');
  wrap.className = 'qq-scrollspy-settings';
  wrap.innerHTML = `
    <style>
      .qq-scrollspy-settings {
        padding: 4px 0 24px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      }
      .qq-scrollspy-settings textarea,
      .qq-scrollspy-settings input[type="text"],
      .qq-scrollspy-settings input[type="number"],
      .qq-scrollspy-settings select {
        width: 100%;
        padding: 7px 10px;
        border-radius: 6px;
        border: 1px solid rgba(128, 128, 128, 0.28);
        background: rgba(128, 128, 128, 0.08);
        color: inherit;
        font-size: 13px;
        outline: none;
        box-sizing: border-box;
      }
      .qq-scrollspy-settings textarea {
        min-height: 76px;
        resize: vertical;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      }
      .qq-scrollspy-settings .row-hint {
        font-size: 12px;
        opacity: 0.72;
        margin-top: 4px;
      }
      .qq-scrollspy-settings .actions {
        display: flex;
        gap: 10px;
        align-items: center;
        margin-top: 10px;
      }
      .qq-scrollspy-settings .save-tip {
        font-size: 12px;
        color: #16a34a;
        opacity: 0;
        transition: opacity 180ms ease;
      }
      .qq-scrollspy-settings .save-tip.show {
        opacity: 1;
      }
    </style>

    <setting-section data-title="基础与指定群白名单">
      <setting-panel>
        <setting-list data-direction="column">
          <setting-item data-direction="row">
            <div>
              <setting-text>启用群聊 Scrollspy 锚点导航</setting-text>
              <setting-text data-type="secondary">右侧第一性原理流体轨道（闭式解析弹簧 + 卡尔曼预测 + 零回流胶囊 + 橡皮筋越界阻尼）</setting-text>
            </div>
            <setting-switch id="qs-enabled" ${cfg.enabled ? 'is-active' : ''}></setting-switch>
          </setting-item>

          <setting-item data-direction="row">
            <div>
              <setting-text>生效范围</setting-text>
              <setting-text data-type="secondary">默认仅在下方指定的群聊中启用，私聊永远不触发</setting-text>
            </div>
            <div style="width: 180px;">
              <select id="qs-match-mode">
                <option value="whitelist" ${cfg.matchMode === 'whitelist' ? 'selected' : ''}>仅指定白名单群</option>
                <option value="all_groups" ${cfg.matchMode === 'all_groups' ? 'selected' : ''}>全部群聊</option>
              </select>
            </div>
          </setting-item>

          <setting-item data-direction="column">
            <setting-text>指定群号或群名称（每行一个，或逗号分隔）</setting-text>
            <textarea id="qs-target-groups" placeholder="例如：&#10;123456789&#10;核心研发群">${cfg.targetGroups.join('\n')}</textarea>
            <div class="row-hint">填 QQ 群号最精准；也支持填群名称关键词。保存后主窗口与聊天记录弹窗即时生效。</div>
          </setting-item>

          <setting-item data-direction="row">
            <div>
              <setting-text>主聊天窗口启用</setting-text>
              <setting-text data-type="secondary">在主界面右侧群聊消息流边缘显示</setting-text>
            </div>
            <setting-switch id="qs-main-win" ${cfg.enableMainWindow ? 'is-active' : ''}></setting-switch>
          </setting-item>

          <setting-item data-direction="row">
            <div>
              <setting-text>独立「聊天记录」窗口启用</setting-text>
              <setting-text data-type="secondary">打开群聊历史记录/搜索弹窗时同样挂载</setting-text>
            </div>
            <setting-switch id="qs-record-win" ${cfg.enableRecordWindow ? 'is-active' : ''}></setting-switch>
          </setting-item>
        </setting-list>
      </setting-panel>
    </setting-section>

    <setting-section data-title="锚点提取规则与外观">
      <setting-panel>
        <setting-list data-direction="column">
          <setting-item data-direction="row">
            <div>
              <setting-text>自动上滑扫描并缓存全部历史</setting-text>
              <setting-text data-type="secondary">支持全量消息与「每隔 N 条算 1 个点」；扫描到顶后落盘，下次登录直接复用（改步长无需重扫）</setting-text>
            </div>
            <setting-switch id="qs-auto-scan" ${cfg.autoScan ? 'is-active' : ''}></setting-switch>
          </setting-item>

          <setting-item data-direction="row">
            <div>
              <setting-text>圆点锚点模式</setting-text>
              <setting-text data-type="secondary">决定右侧每个圆点对应哪类消息</setting-text>
            </div>
            <div style="width: 220px;">
              <select id="qs-anchor-mode">
                <option value="every_n" ${cfg.anchorMode === 'every_n' ? 'selected' : ''}>每隔 N 条算 1 个点（默认 50 条 + 自动缓存）</option>
                <option value="every_message" ${cfg.anchorMode === 'every_message' ? 'selected' : ''}>全量消息（每 1 条消息一个点 + 自动缓存）</option>
                <option value="smart" ${cfg.anchorMode === 'smart' ? 'selected' : ''}>智能混合（时间线+高亮+自动补齐）</option>
                <option value="timestamps" ${cfg.anchorMode === 'timestamps' ? 'selected' : ''}>仅日期 / 时间分割线</option>
                <option value="senders" ${cfg.anchorMode === 'senders' ? 'selected' : ''}>仅指定群成员发言</option>
                <option value="keywords" ${cfg.anchorMode === 'keywords' ? 'selected' : ''}>仅关键词 / 图片文件消息</option>
              </select>
            </div>
          </setting-item>

          <setting-item data-direction="column">
            <setting-text>指定成员筛选（昵称或 QQ 号，逗号分隔）</setting-text>
            <input type="text" id="qs-senders" value="${cfg.targetSenders.join(', ')}" placeholder="例如：群主, 张三, 10001" />
          </setting-item>

          <setting-item data-direction="column">
            <setting-text>高亮关键词（逗号分隔，填“图片/文件”可自动收录媒体消息）</setting-text>
            <input type="text" id="qs-keywords" value="${cfg.keywords.join(', ')}" />
          </setting-item>

          <setting-item data-direction="row">
            <div>
              <setting-text>分段步长 / 最大圆点数 / 右侧留白(px)</setting-text>
              <setting-text data-type="secondary">控制轨道密度与消息容器右边缘的距离</setting-text>
            </div>
            <div style="display:flex; gap:8px; width: 240px;">
              <input type="number" id="qs-step" min="1" max="500" value="${cfg.segmentStep}" title="每多少条消息算 1 个点（如 50）" />
              <input type="number" id="qs-max-dots" min="4" max="50000" value="${cfg.maxDots}" title="最大锚点数" />
              <input type="number" id="qs-inset" min="4" max="48" value="${cfg.insetRight}" title="右侧边距 px" />
            </div>
          </setting-item>

          <setting-item data-direction="column">
            <setting-text>高级：自定义滚动容器 CSS 选择器（留空自动识别）</setting-text>
            <input type="text" id="qs-selector" value="${cfg.customScrollSelector}" placeholder="例如：#ml-root .ml-list 或 .chat-history .q-scroll-view" />
            <div class="actions">
              <setting-button id="qs-save" data-type="primary">保存并立即生效</setting-button>
              <setting-button id="qs-rescan">重新扫描全部历史</setting-button>
              <setting-button id="qs-rescan-clear">清缓存并重扫</setting-button>
              <span id="qs-save-tip" class="save-tip">✓ 已保存并同步到聊天窗口</span>
            </div>
          </setting-item>
        </setting-list>
      </setting-panel>
    </setting-section>
  `;

  view.appendChild(wrap);

  const toggleSwitch = (el) => {
    if (el.hasAttribute('is-active')) el.removeAttribute('is-active');
    else el.setAttribute('is-active', '');
  };

  const swEnabled = wrap.querySelector('#qs-enabled');
  const swMain = wrap.querySelector('#qs-main-win');
  const swRecord = wrap.querySelector('#qs-record-win');
  const swAutoScan = wrap.querySelector('#qs-auto-scan');
  [swEnabled, swMain, swRecord, swAutoScan].forEach((sw) => sw?.addEventListener('click', () => toggleSwitch(sw)));

  const saveTip = wrap.querySelector('#qs-save-tip');
  let tipTimer = null;

  const commit = async () => {
    const next = {
      enabled: swEnabled.hasAttribute('is-active'),
      matchMode: wrap.querySelector('#qs-match-mode').value,
      targetGroups: parseTokenList(wrap.querySelector('#qs-target-groups').value),
      enableMainWindow: swMain.hasAttribute('is-active'),
      enableRecordWindow: swRecord.hasAttribute('is-active'),
      autoScan: swAutoScan.hasAttribute('is-active'),
      anchorMode: wrap.querySelector('#qs-anchor-mode').value,
      targetSenders: parseTokenList(wrap.querySelector('#qs-senders').value),
      keywords: parseTokenList(wrap.querySelector('#qs-keywords').value),
      segmentStep: Number(wrap.querySelector('#qs-step').value) || 50,
      maxDots: Number(wrap.querySelector('#qs-max-dots').value) || 20000,
      insetRight: Number(wrap.querySelector('#qs-inset').value) || 12,
      customScrollSelector: wrap.querySelector('#qs-selector').value.trim()
    };
    const saved = await saveConfig(next);
    controller.applyConfig(saved);

    saveTip.classList.add('show');
    if (tipTimer) clearTimeout(tipTimer);
    tipTimer = setTimeout(() => saveTip.classList.remove('show'), 2200);
  };

  wrap.querySelector('#qs-save')?.addEventListener('click', commit);
  wrap.querySelector('#qs-rescan')?.addEventListener('click', () => {
    globalThis.qqntGroupScrollspyBridge?.sendHistoryCommand?.('rescan');
  });
  wrap.querySelector('#qs-rescan-clear')?.addEventListener('click', () => {
    globalThis.qqntGroupScrollspyBridge?.sendHistoryCommand?.('rescanClear');
  });
}
