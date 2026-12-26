'use strict';

/**
 * LiteLoaderQQNT 主进程入口（CommonJS）
 * 负责在 QQ 主窗口、独立群聊窗口与「聊天记录」弹窗之间实时同步插件配置变更，
 * 并提供跨登录群聊历史锚点缓存的原子落盘能力。
 */
const CHANNEL_NOTIFY = 'qqnt_group_scrollspy:config_updated';
const CHANNEL_PUSH = 'qqnt_group_scrollspy:config_push';
const CHANNEL_CACHE_LOAD = 'qqnt_group_scrollspy:cache_load';
const CHANNEL_CACHE_SAVE = 'qqnt_group_scrollspy:cache_save';
const CHANNEL_CACHE_CLEAR = 'qqnt_group_scrollspy:cache_clear';
const CHANNEL_COMMAND = 'qqnt_group_scrollspy:command';
const CHANNEL_COMMAND_PUSH = 'qqnt_group_scrollspy:command_push';

try {
  const { ipcMain, BrowserWindow } = require('electron');

  if (ipcMain && typeof ipcMain.on === 'function') {
    ipcMain.on(CHANNEL_NOTIFY, (event, nextConfig) => {
      const senderId = event?.sender?.id;
      const windows = BrowserWindow.getAllWindows();
      for (const win of windows) {
        if (!win || win.isDestroyed()) continue;
        const wc = win.webContents;
        if (!wc || wc.isDestroyed() || wc.id === senderId) continue;
        try {
          wc.send(CHANNEL_PUSH, nextConfig);
        } catch (_) {
          // 忽略正在关闭的窗口
        }
      }
    });

    ipcMain.on(CHANNEL_COMMAND, (event, command) => {
      const senderId = event?.sender?.id;
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win || win.isDestroyed()) continue;
        const wc = win.webContents;
        if (!wc || wc.isDestroyed() || wc.id === senderId) continue;
        try {
          wc.send(CHANNEL_COMMAND_PUSH, command);
        } catch (_) {
          // 忽略正在关闭的窗口
        }
      }
    });
  }

  if (ipcMain && typeof ipcMain.handle === 'function') {
    const fs = require('fs');
    const path = require('path');
    const crypto = require('crypto');

    const baseDataDir = (globalThis.LiteLoader && globalThis.LiteLoader.path && globalThis.LiteLoader.path.data)
      ? globalThis.LiteLoader.path.data
      : path.resolve(__dirname, '../../../data');
    const cacheDir = path.join(baseDataDir, 'qqnt_group_scrollspy', 'cache');

    const fileFor = (groupKey) => {
      const digest = crypto.createHash('sha1').update(String(groupKey || 'unknown')).digest('hex');
      return path.join(cacheDir, `${digest}.json`);
    };

    ipcMain.handle(CHANNEL_CACHE_LOAD, async (_event, groupKey) => {
      try {
        const file = fileFor(groupKey);
        if (!fs.existsSync(file)) return null;
        return JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (err) {
        console.warn('[qqnt_group_scrollspy] cache_load failed:', err.message);
        return null;
      }
    });

    ipcMain.handle(CHANNEL_CACHE_SAVE, async (_event, groupKey, payload) => {
      try {
        const messages = Array.isArray(payload?.messages) ? payload.messages : [];
        fs.mkdirSync(cacheDir, { recursive: true });
        const file = fileFor(groupKey);
        const tmp = `${file}.${process.pid}.tmp`;
        const record = {
          version: 2,
          groupKey: String(groupKey || 'unknown'),
          complete: Boolean(payload?.complete),
          updatedAt: Date.now(),
          messages: messages.map((m) => ({
            id: String(m.id),
            title: String(m.title || '消息'),
            stop: Number.isFinite(Number(m.stop)) ? Number(m.stop) : null,
            firstSeenAt: m.firstSeenAt || null,
            updatedAt: m.updatedAt || null
          }))
        };
        fs.writeFileSync(tmp, JSON.stringify(record), 'utf8');
        fs.rmSync(file, { force: true });
        fs.renameSync(tmp, file);
        return { ok: true, count: record.messages.length, file };
      } catch (err) {
        console.warn('[qqnt_group_scrollspy] cache_save failed:', err.message);
        return { ok: false, error: err.message };
      }
    });

    ipcMain.handle(CHANNEL_CACHE_CLEAR, async (_event, groupKey) => {
      try {
        fs.rmSync(fileFor(groupKey), { force: true });
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    });
  }
} catch (_) {
  // 允许在非 Electron 环境下安全语法校验
}
