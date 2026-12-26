'use strict';

/**
 * LiteLoaderQQNT Preload 桥接（CommonJS）
 * 向渲染进程安全暴露跨窗口配置同步通道，避免修改设置后需要重启 QQ。
 */
const CHANNEL_NOTIFY = 'qqnt_group_scrollspy:config_updated';
const CHANNEL_PUSH = 'qqnt_group_scrollspy:config_push';
const CHANNEL_CACHE_LOAD = 'qqnt_group_scrollspy:cache_load';
const CHANNEL_CACHE_SAVE = 'qqnt_group_scrollspy:cache_save';
const CHANNEL_CACHE_CLEAR = 'qqnt_group_scrollspy:cache_clear';
const CHANNEL_COMMAND = 'qqnt_group_scrollspy:command';
const CHANNEL_COMMAND_PUSH = 'qqnt_group_scrollspy:command_push';

try {
  const { contextBridge, ipcRenderer } = require('electron');

  const bridge = {
    notifyConfigUpdated(config) {
      try {
        ipcRenderer.send(CHANNEL_NOTIFY, config);
      } catch (_) {
        // 忽略发送异常
      }
    },
    onConfigUpdated(callback) {
      if (typeof callback !== 'function') return () => {};
      const handler = (_event, config) => {
        try {
          callback(config);
        } catch (_) {
          // 忽略订阅方异常
        }
      };
      ipcRenderer.on(CHANNEL_PUSH, handler);
      return () => {
        try {
          ipcRenderer.removeListener(CHANNEL_PUSH, handler);
        } catch (_) {
          // 忽略解绑异常
        }
      };
    },
    async cacheLoad(groupKey) {
      return ipcRenderer.invoke(CHANNEL_CACHE_LOAD, String(groupKey || 'unknown'));
    },
    async cacheSave(groupKey, payload) {
      return ipcRenderer.invoke(CHANNEL_CACHE_SAVE, String(groupKey || 'unknown'), payload);
    },
    async cacheClear(groupKey) {
      return ipcRenderer.invoke(CHANNEL_CACHE_CLEAR, String(groupKey || 'unknown'));
    },
    sendHistoryCommand(action, payload = {}) {
      try {
        ipcRenderer.send(CHANNEL_COMMAND, { action: String(action || ''), payload });
      } catch (_) {}
    },
    onHistoryCommand(callback) {
      if (typeof callback !== 'function') return () => {};
      const handler = (_event, command) => {
        try {
          callback(command);
        } catch (_) {}
      };
      ipcRenderer.on(CHANNEL_COMMAND_PUSH, handler);
      return () => {
        try {
          ipcRenderer.removeListener(CHANNEL_COMMAND_PUSH, handler);
        } catch (_) {}
      };
    }
  };

  if (contextBridge && typeof contextBridge.exposeInMainWorld === 'function') {
    contextBridge.exposeInMainWorld('qqntGroupScrollspyBridge', bridge);
  }
} catch (_) {
  // 允许在非 Electron 环境下安全语法校验
}
