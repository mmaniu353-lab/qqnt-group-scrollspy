/**
 * QQNT 9.9.x 群聊识别、消息容器定位、锚点提取与主题适配器
 *
 * 采用「多层回退」设计，兼容 QQNT 主聊天窗（#ml-root / .ml-list）
 * 与独立「聊天记录」弹窗（#/record / .chat-history），且不强耦合单一易变类名。
 */

export const PLUGIN_SLUG = 'qqnt_group_scrollspy';

export const DEFAULT_CONFIG = {
  enabled: true,
  matchMode: 'whitelist', // 'whitelist' | 'all_groups'
  targetGroups: [],       // 指定群号或群名关键词数组，例如 ['123456789', '研发交流群']
  enableMainWindow: true,
  enableRecordWindow: true,
  anchorMode: 'every_n',  // 'every_n' | 'every_message' | 'smart' | 'timestamps' | 'senders' | 'keywords'
  autoScan: false,        // 默认关闭自动上滑扫描，可在聊天右侧轨道顶部开关按钮一键启停
  scanStepRatio: 0.72,    // 每次向上翻页占消息视口高度的比例
  scanSettleMs: 160,      // 翻页后等待虚拟列表落稳的时间
  targetSenders: [],      // 仅在 senders/smart 模式下优先标记的群成员昵称或 QQ 号
  keywords: ['总结', '链接', '文件', '公告', '决定'],
  segmentStep: 50,        // every_n 模式下每隔多少条消息算 1 个点（默认 50 条 = 1 个点）
  maxDots: 20000,         // 安全上限；every_message 模式下每条消息都保留一个点
  insetRight: 12,         // 轨道距消息滚动区右边缘像素
  respectReducedMotion: false, // 默认不因 Windows 关闭窗口动画而禁用流体弹簧，可在需要时开启
  customScrollSelector: '' // 可选：未来 QQNT 升级改 DOM 时的自定义滚动容器选择器
};

export function normalizeConfig(raw = {}) {
  const merged = { ...DEFAULT_CONFIG, ...(raw || {}) };
  merged.enabled = Boolean(merged.enabled);
  merged.matchMode = merged.matchMode === 'all_groups' ? 'all_groups' : 'whitelist';
  merged.targetGroups = parseTokenList(merged.targetGroups);
  merged.enableMainWindow = merged.enableMainWindow !== false;
  merged.enableRecordWindow = merged.enableRecordWindow !== false;
  merged.anchorMode = ['every_message', 'smart', 'timestamps', 'senders', 'keywords', 'every_n'].includes(merged.anchorMode)
    ? merged.anchorMode
    : 'every_n';
  merged.autoScan = Boolean(merged.autoScan);
  merged.scanStepRatio = Math.max(0.2, Math.min(0.95, Number(merged.scanStepRatio) || 0.72));
  merged.scanSettleMs = Math.max(40, Math.min(1000, Math.round(Number(merged.scanSettleMs) || 160)));
  merged.targetSenders = parseTokenList(merged.targetSenders);
  merged.keywords = parseTokenList(merged.keywords);
  merged.segmentStep = Math.max(1, Math.min(500, Math.round(Number(merged.segmentStep) || 50)));
  merged.maxDots = Math.max(4, Math.min(50000, Number(merged.maxDots) || 20000));
  merged.insetRight = Math.max(4, Math.min(48, Number(merged.insetRight) || 12));
  merged.respectReducedMotion = Boolean(merged.respectReducedMotion);
  merged.customScrollSelector = String(merged.customScrollSelector || '').trim();
  return merged;
}

export function parseTokenList(input) {
  if (Array.isArray(input)) {
    return Array.from(new Set(input.map((s) => String(s || '').trim()).filter(Boolean)));
  }
  return Array.from(
    new Set(
      String(input || '')
        .split(/[\r\n,，;；]+/)
        .map((s) => s.trim())
        .filter(Boolean)
    )
  );
}

/* =========================================================================
 * 1. 多信号检测当前会话与群号（Vue 实例 → URL 参数 → DOM 属性与标题栏）
 * ========================================================================= */
function inspectVuePeer(el) {
  if (!el) return null;
  const visited = new Set();
  const queue = [];

  if (el.__vueParentComponent) queue.push(el.__vueParentComponent);
  if (el.__vue_app__?._instance) queue.push(el.__vue_app__._instance);
  if (el.__vue__) queue.push(el.__vue__);

  let steps = 0;
  while (queue.length > 0 && steps < 48) {
    steps++;
    const node = queue.shift();
    if (!node || typeof node !== 'object' || visited.has(node)) continue;
    visited.add(node);

    const candidates = [
      node.props,
      node.setupState,
      node.proxy,
      node.ctx,
      node.data,
      node.setupState?.curAioData,
      node.setupState?.aioPeer,
      node.setupState?.peer,
      node.props?.peer,
      node.props?.aioData
    ];

    for (const c of candidates) {
      if (!c || typeof c !== 'object') continue;
      const chatType = Number(c.chatType ?? c.chat_type ?? c.peer?.chatType);
      const peerUid = String(c.peerUid ?? c.peer_uid ?? c.groupCode ?? c.groupId ?? c.peer?.peerUid ?? '').trim();
      const peerName = String(c.peerName ?? c.groupName ?? c.name ?? c.peer?.peerName ?? '').trim();
      if (peerUid && (chatType === 1 || chatType === 2 || /^\d{5,12}$/.test(peerUid))) {
        return {
          isGroup: chatType === 2 || (chatType !== 1 && /^\d{5,12}$/.test(peerUid)),
          chatType: chatType || (/^\d{5,12}$/.test(peerUid) ? 2 : 0),
          groupId: peerUid,
          groupName: peerName
        };
      }
    }

    if (node.parent && !visited.has(node.parent)) queue.push(node.parent);
    if (node.subTree?.component && !visited.has(node.subTree.component)) {
      queue.push(node.subTree.component);
    }
  }
  return null;
}

function detectWindowKind(win, doc) {
  const hash = String(win?.location?.hash || '').toLowerCase();
  const href = String(win?.location?.href || '').toLowerCase();
  if (
    hash.includes('record') ||
    hash.includes('history') ||
    href.includes('record') ||
    doc?.querySelector?.('.chat-history, .record-msg-list, [data-window-kind="record"]')
  ) {
    return 'record';
  }
  if (
    hash.includes('main') ||
    hash.includes('chat') ||
    hash.includes('message') ||
    doc?.querySelector?.('#ml-root, .ml-list, .chat-msg-area')
  ) {
    return 'main';
  }
  return 'unknown';
}

function parsePeerFromUrl(win) {
  const raw = `${win?.location?.search || ''}&${win?.location?.hash || ''}`;
  const uidMatch = raw.match(/(?:peerUid|groupCode|groupId|uin)=([^&#]+)/i);
  const typeMatch = raw.match(/chatType=(\d+)/i);
  if (!uidMatch) return null;
  const uid = decodeURIComponent(uidMatch[1]).trim();
  const chatType = typeMatch ? Number(typeMatch[1]) : (/^\d{5,12}$/.test(uid) ? 2 : 0);
  return {
    isGroup: chatType === 2 || (chatType !== 1 && /^\d{5,12}$/.test(uid)),
    chatType,
    groupId: uid,
    groupName: ''
  };
}

export function detectCurrentPeer(doc = document, win = window) {
  const windowKind = detectWindowKind(win, doc);

  // 信号 1：从聊天关键挂载点探测 Vue 状态
  const vueRoots = [
    doc.querySelector?.('#ml-root'),
    doc.querySelector?.('.chat-history'),
    doc.querySelector?.('.chat-header'),
    doc.querySelector?.('.aio-container'),
    doc.querySelector?.('#app')
  ];
  for (const el of vueRoots) {
    try {
      const fromVue = inspectVuePeer(el);
      if (fromVue && fromVue.groupId) {
        return { ...fromVue, windowKind, source: 'vue' };
      }
    } catch (_) {
      // 忽略私有对象访问异常
    }
  }

  // 信号 2：DOM 显式数据属性 + 激活会话项 + 标题栏
  const activeSessionEl =
    doc.querySelector?.('[data-peer-uid][data-active="true"]') ||
    doc.querySelector?.('.recent-contact-item.selected, .recent-contact-item.active, .list-item--selected') ||
    doc.querySelector?.('#ml-root[data-peer-uid], .chat-history[data-peer-uid], .chat-panel[data-peer-uid], [data-chat-type]');

  let groupId = '';
  let chatType = 0;
  if (activeSessionEl) {
    groupId = String(
      activeSessionEl.getAttribute?.('data-peer-uid') ||
      activeSessionEl.getAttribute?.('peer-uid') ||
      activeSessionEl.getAttribute?.('data-group-id') ||
      ''
    ).trim();
    chatType = Number(
      activeSessionEl.getAttribute?.('data-chat-type') ||
      activeSessionEl.getAttribute?.('chat-type') ||
      0
    );
  }

  const headerNameEl = doc.querySelector?.(
    '.chat-header__contact-name, .chat-header .peer-name, .chat-header .group-name, .record-header__title, [data-peer-name]'
  );
  const rawHeaderText = String(
    headerNameEl?.getAttribute?.('data-peer-name') ||
    headerNameEl?.textContent ||
    ''
  ).trim();
  // 去掉群标题末尾人数括号，例如 "前端摸鱼群 (128)" -> "前端摸鱼群"
  const hasMemberCountBadge = /[（(]\d+[）)]/.test(rawHeaderText);
  const groupName = rawHeaderText.replace(/\s*[（(]\d+[）)]\s*$/, '').trim();

  // 信号 3：URL 参数补充
  const fromUrl = parsePeerFromUrl(win);
  if (!groupId && fromUrl?.groupId) {
    groupId = fromUrl.groupId;
    if (!chatType) chatType = fromUrl.chatType;
  }

  const hasGroupDomMarker = Boolean(
    hasMemberCountBadge ||
    doc.querySelector?.('.group-member, .member-list, [data-is-group="true"]')
  );

  // 严格区分私聊（chatType === 1 或 u_ 开头的私聊 uid）与群聊
  const isPrivateUid = /^u_/i.test(groupId);
  const isGroup = chatType === 2 || (
    chatType !== 1 &&
    !isPrivateUid &&
    (/^\d{5,12}$/.test(groupId) || hasGroupDomMarker)
  );

  return {
    isGroup,
    chatType: chatType || (isGroup ? 2 : (isPrivateUid ? 1 : 0)),
    groupId,
    groupName,
    windowKind,
    source: activeSessionEl || headerNameEl ? 'dom' : (fromUrl ? 'url' : 'none')
  };
}

export function matchesTargetGroup(peer, rawConfig) {
  const config = normalizeConfig(rawConfig);
  if (!config.enabled) return false;
  if (!peer || !peer.isGroup) return false;

  if (peer.windowKind === 'main' && !config.enableMainWindow) return false;
  if (peer.windowKind === 'record' && !config.enableRecordWindow) return false;

  if (config.matchMode === 'all_groups') return true;

  if (config.targetGroups.length === 0) return false;
  const gid = String(peer.groupId || '').trim();
  const gname = String(peer.groupName || '').trim().toLowerCase();

  return config.targetGroups.some((rule) => {
    const token = String(rule || '').trim();
    if (!token) return false;
    if (gid && token === gid) return true;
    if (gname && gname.includes(token.toLowerCase())) return true;
    return false;
  });
}

/* =========================================================================
 * 2. 定位 QQNT 消息滚动容器（主窗口 & 聊天记录弹窗双兼容）
 * ========================================================================= */
const SCROLL_CONTAINER_SELECTORS = [
  '.chat-history .q-scroll-view',
  '.chat-history-list',
  '.record-msg-list',
  '.msg-record-list',
  '#ml-root .ml-list',
  '#ml-root .q-scroll-view',
  '.chat-msg-area .ml-list',
  '.chat-msg-area .q-scroll-view',
  '.message-panel .q-scroll-view',
  '.ml-list'
];

function isScrollableElement(el, win) {
  if (!el || el.nodeType !== 1) return false;
  const rect = el.getBoundingClientRect?.();
  if (!rect || rect.width < 160 || rect.height < 140) return false;
  const style = win?.getComputedStyle?.(el);
  const oy = style?.overflowY || '';
  return /(auto|scroll|overlay)/.test(oy) || el.scrollHeight > el.clientHeight + 24;
}

export function findMessageScrollContainer(doc = document, rawConfig = {}, win = window) {
  const config = normalizeConfig(rawConfig);

  if (config.customScrollSelector) {
    try {
      const custom = doc.querySelector(config.customScrollSelector);
      if (custom) return custom;
    } catch (_) {
      // 忽略无效选择器
    }
  }

  for (const sel of SCROLL_CONTAINER_SELECTORS) {
    const el = doc.querySelector?.(sel);
    if (el && isScrollableElement(el, win)) {
      return el;
    }
  }

  // 结构化兜底：寻找面积最大且包含消息节点的纵向滚动容器
  const candidates = doc.querySelectorAll?.('div, section, main') || [];
  let best = null;
  let bestScore = 0;
  for (let i = 0; i < candidates.length; i++) {
    const el = candidates[i];
    if (!isScrollableElement(el, win)) continue;
    const msgCount = el.querySelectorAll?.('.ml-item, .message, .msg-content-container, .chat-history-message, [data-msg-id]').length || 0;
    if (msgCount < 2) continue;
    const rect = el.getBoundingClientRect();
    const score = rect.width * rect.height + msgCount * 4000;
    if (score > bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return best;
}

/* =========================================================================
 * 3. 多模式锚点提取（适配时间分割线、指定成员、关键词、均匀分段与上限采样）
 * ========================================================================= */
const TIMESTAMP_SELECTOR = [
  '.gray-tip-message',
  '.message-timestamp',
  '.msg-time',
  '.time-divider',
  '[data-role="timestamp"]',
  '[class*="timestamp"]'
].join(', ');

const MESSAGE_ITEM_SELECTOR = [
  '.ml-item',
  '.chat-history-message',
  '.message',
  '[data-msg-id]'
].join(', ');

function cleanTitle(raw, maxLen = 24) {
  const s = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

function getMessageMeta(el) {
  const senderEl = el.querySelector?.('.user-name, .sender-name, .message-sender, [data-sender-name]');
  const timeEl = el.querySelector?.('.message-time, .msg-send-time, time, [data-msg-time]');
  const bodyEl = el.querySelector?.('.text-normal, .message-content, .msg-content-container, .text-element, [data-msg-text]');
  const hasMedia = Boolean(el.querySelector?.('img.image-content, .file-element, .pic-element, video, [data-msg-media]'));

  const sender = cleanTitle(
    senderEl?.getAttribute?.('data-sender-name') || senderEl?.textContent || el.getAttribute?.('data-sender') || '',
    10
  );
  const senderUin = String(el.getAttribute?.('data-sender-uin') || senderEl?.getAttribute?.('data-uin') || '').trim();
  const time = cleanTitle(timeEl?.textContent || el.getAttribute?.('data-msg-time') || '', 12);
  const body = cleanTitle(bodyEl?.textContent || (hasMedia ? '[图片/文件]' : el.textContent || ''), 20);
  const key = String(el.getAttribute?.('data-msg-id') || el.id || `${sender}|${time}|${body}`);

  const prefix = time ? `${time} ` : '';
  const title = sender && body
    ? cleanTitle(`${prefix}${sender}：${body}`, 26)
    : cleanTitle(`${prefix}${body || sender || '消息'}`, 26);

  return { sender, senderUin, time, body, hasMedia, key, title };
}

/**
 * 把当前已实例化的每一条结构化消息都映射成一个稳定锚点。
 * QQNT 的 .ml-item 自带消息 id（通常为十进制数字串），虚拟列表滚出视口后会卸载 DOM，
 * 因此缓存/回放只依赖这里的 id 与标题，不依赖短期存在的 DOM 节点。
 */
export function extractStructuralMessages(container) {
  if (!container) return [];
  const rawNodes = Array.from(container.querySelectorAll(MESSAGE_ITEM_SELECTOR));
  const nodeSet = new Set(rawNodes);
  const nodes = rawNodes.filter((el) => {
    let p = el.parentElement;
    while (p && p !== container) {
      if (nodeSet.has(p)) return false;
      p = p.parentElement;
    }
    return true;
  });
  return nodes.map((el, index) => {
    const meta = getMessageMeta(el);
    const domId = String(
      el.id || el.getAttribute?.('data-msg-id') || el.getAttribute?.('data-message-id') || ''
    ).trim();
    const id = domId || `fallback-${index}-${meta.sender}-${meta.time}-${meta.key}`;
    return {
      element: el,
      id,
      stable: Boolean(domId),
      key: `msg:${id}`,
      title: meta.title || `消息 #${index + 1}`,
      meta
    };
  });
}

function downsamplePreserveEnds(items, maxDots) {
  if (items.length <= maxDots) return items;
  if (maxDots <= 2) return [items[0], items[items.length - 1]].slice(0, maxDots);

  const result = [];
  const step = (items.length - 1) / (maxDots - 1);
  let lastPicked = -1;
  for (let i = 0; i < maxDots; i++) {
    const idx = Math.min(items.length - 1, Math.round(i * step));
    if (idx !== lastPicked) {
      result.push(items[idx]);
      lastPicked = idx;
    }
  }
  return result;
}

export function extractAnchors(container, rawConfig = {}) {
  if (!container) return [];
  const config = normalizeConfig(rawConfig);
  const mode = config.anchorMode;

  const timestampNodes = Array.from(container.querySelectorAll(TIMESTAMP_SELECTOR))
    .filter((el) => cleanTitle(el.textContent, 30).length > 0);

  // 只取顶层消息节点，避免嵌套子元素重复命中
  const rawMsgNodes = Array.from(container.querySelectorAll(MESSAGE_ITEM_SELECTOR));
  const msgSet = new Set(rawMsgNodes);
  const msgNodes = rawMsgNodes.filter((el) => {
    let p = el.parentElement;
    while (p && p !== container) {
      if (msgSet.has(p)) return false;
      p = p.parentElement;
    }
    return true;
  });

  const toTimestampAnchors = () => timestampNodes.map((el, i) => ({
    element: el,
    title: cleanTitle(el.textContent, 24) || `时间点 #${i + 1}`,
    key: `ts:${el.id || i}:${cleanTitle(el.textContent, 24)}`
  }));

  const matchesSender = (meta) => {
    if (config.targetSenders.length === 0) return false;
    const sLow = meta.sender.toLowerCase();
    return config.targetSenders.some((t) => {
      const k = t.toLowerCase();
      return (meta.senderUin && meta.senderUin === t) || (sLow && sLow.includes(k));
    });
  };

  const matchesKeyword = (meta) => {
    if (meta.hasMedia && config.keywords.some((k) => ['图片', '文件', '媒体'].includes(k))) return true;
    if (config.keywords.length === 0) return false;
    const full = `${meta.sender} ${meta.body}`.toLowerCase();
    return config.keywords.some((k) => full.includes(k.toLowerCase()));
  };

  let picked = [];

  if (mode === 'every_message') {
    picked = extractStructuralMessages(container).map((item) => ({
      element: item.element,
      title: item.title,
      key: item.key,
      id: item.id
    }));
  } else if (mode === 'timestamps') {
    picked = toTimestampAnchors();
  } else if (mode === 'senders') {
    for (const el of msgNodes) {
      const meta = getMessageMeta(el);
      if (matchesSender(meta)) {
        picked.push({ element: el, title: meta.title, key: `sender:${meta.key}` });
      }
    }
  } else if (mode === 'keywords') {
    for (const el of msgNodes) {
      const meta = getMessageMeta(el);
      if (matchesKeyword(meta)) {
        picked.push({ element: el, title: meta.title, key: `kw:${meta.key}` });
      }
    }
  } else if (mode === 'every_n') {
    const step = config.segmentStep;
    const total = msgNodes.length;
    for (let i = 0; i < total; i += step) {
      const end = Math.min(total, i + step);
      const meta = getMessageMeta(msgNodes[i]);
      const rangeTag = step > 1 ? `#${i + 1}-${end}` : `#${i + 1}`;
      const snippet = meta.time || meta.sender || meta.body;
      const title = cleanTitle(snippet ? `${rangeTag} · ${meta.title}` : rangeTag, 28);
      picked.push({ element: msgNodes[i], title, key: `seg:${i}:${meta.key}` });
    }
    // 当消息数不足 1 个步长（如刚进群只加载了 20 条，而步长设了 50）时，补一个最新底部锚点方便跳转
    if (total > 1 && picked.length === 1) {
      const lastEl = msgNodes[total - 1];
      const meta = getMessageMeta(lastEl);
      picked.push({
        element: lastEl,
        title: cleanTitle(`最新 #${total} · ${meta.title}`, 28),
        key: `seg:last:${meta.key}`
      });
    }
  } else {
    // 'smart' 智能混合：优先按 DOM 顺序收集「时间分割线 + 命中的指定成员/关键词」；
    // 若总数不足 4 个，再按 segmentStep 自动补齐均匀段落锚点。
    const seen = new Set();
    const mixed = [];

    for (const ts of toTimestampAnchors()) {
      seen.add(ts.element);
      mixed.push(ts);
    }
    for (const el of msgNodes) {
      if (seen.has(el)) continue;
      const meta = getMessageMeta(el);
      if (matchesSender(meta) || matchesKeyword(meta)) {
        seen.add(el);
        mixed.push({ element: el, title: meta.title, key: `hi:${meta.key}` });
      }
    }

    if (mixed.length < 4 && msgNodes.length > 0) {
      const step = config.segmentStep;
      for (let i = 0; i < msgNodes.length; i += step) {
        const el = msgNodes[i];
        if (seen.has(el)) continue;
        const meta = getMessageMeta(el);
        seen.add(el);
        mixed.push({ element: el, title: meta.title, key: `auto:${meta.key}` });
      }
    }

    // 按真实 DOM 文档顺序排列，保证圆点顺序与滚动方向完全一致
    mixed.sort((a, b) => {
      if (a.element === b.element) return 0;
      const pos = a.element.compareDocumentPosition?.(b.element) || 0;
      return (pos & 4) ? -1 : 1;
    });
    picked = mixed;
  }

  return downsamplePreserveEnds(picked, config.maxDots);
}

/* =========================================================================
 * 4. 亮色 / 深色主题自动检测
 * ========================================================================= */
function parseRgbBrightness(bgStr) {
  const m = String(bgStr || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/i);
  if (!m) return null;
  const alpha = m[4] === undefined ? 1 : Number(m[4]);
  if (alpha < 0.15) return null;
  return (0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3])) / 255;
}

export function detectQQTheme(doc = document, win = window, container = null) {
  const attr = String(
    doc.body?.getAttribute?.('q-theme') ||
    doc.documentElement?.getAttribute?.('q-theme') ||
    doc.body?.getAttribute?.('data-theme') ||
    ''
  ).toLowerCase();
  if (attr.includes('light')) return 'light';
  if (attr.includes('dark')) return 'dark';

  if (doc.documentElement?.classList?.contains?.('dark') || doc.body?.classList?.contains?.('dark')) {
    return 'dark';
  }
  if (doc.documentElement?.classList?.contains?.('light') || doc.body?.classList?.contains?.('light')) {
    return 'light';
  }

  // 根据实际背景亮度兜底判断
  for (const el of [container, doc.body, doc.documentElement]) {
    if (!el || !win?.getComputedStyle) continue;
    const lum = parseRgbBrightness(win.getComputedStyle(el).backgroundColor);
    if (lum !== null) return lum > 0.55 ? 'light' : 'dark';
  }

  if (win?.matchMedia?.('(prefers-color-scheme: light)')?.matches) return 'light';
  return 'dark';
}
