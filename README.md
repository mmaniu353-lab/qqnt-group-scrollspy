# QQ 群聊右侧圆点导航（Scrollspy）

给 **QQ（LiteLoaderQQNT）** 群聊和聊天记录窗口右边加一排极简小圆点，像书籍目录一样快速翻找聊天记录：鼠标放上去看摘要，点击或按住上下拖就能丝滑跳转，零第三方依赖。

![License: GPL-3.0 / Commercial](https://img.shields.io/badge/License-GPL--3.0%20%7C%20Commercial-blue.svg)
![LiteLoaderQQNT](https://img.shields.io/badge/LiteLoaderQQNT-v4-0099ff.svg)
![Zero Dependencies](https://img.shields.io/badge/Dependencies-0-16a34a.svg)

---

## 效果预览

> 左：旧版效果 ｜ 右：新版效果（更跟手、零卡顿、拖到顶底有弹性回弹）

![新旧手感实机对比](./assets/demo-v1-vs-v2.gif)

| 深色主题 | 浅色主题 |
| :---: | :---: |
| ![深色主题预览](./assets/preview-dark.png) | ![浅色主题预览](./assets/preview-light.png) |

---

## 能做什么

- **每 50 条消息一个圆点**：几千条群聊记录也不会挤成一团，悬停就能看到时间、发言人和内容摘要。
- **丝滑跟手不卡顿**：快速上下拖扫紧跟鼠标，慢速停在圆点附近自带轻微防滑停顿，拖到首尾带橡皮筋弹性回弹。
- **自动适配、不打扰**：自动跟随 QQ 深/浅色主题，紧贴消息区右边缘不挡群成员栏；私聊永不显示，切走自动休眠。
- **历史记录缓存**：点轨道顶部的 `↑` 按钮可一键开关自动向上扫描历史，扫完自动记住，下次打开直接秒加载。
- **支持普通网页复用**：不装 QQ 也能直接拿 [showcase/scrollspy-v2-engine.js](./showcase/scrollspy-v2-engine.js) 用在自己的网页侧边栏里。

---

## 3 步安装（QQ 插件）

前提：电脑已安装 [LiteLoaderQQNT](https://liteloaderqqnt.github.io/)。

1. 打开 [Releases 页面](https://github.com/mmaniu353-lab/qqnt-group-scrollspy/releases)，下载 `qqnt-group-scrollspy-v2.0.0.zip`。
2. 解压到 LiteLoaderQQNT 的 `plugins/qqnt-group-scrollspy/` 目录（确保里面直接能看到 `manifest.json`）。
3. 重启 QQ → 打开 **设置 → LiteLoaderQQNT → 群聊 Scrollspy 锚点导航**，选 **全部群聊** 或填指定群号/群名，保存即生效。

### 第一次用 AI 帮装 / 改自己网页？直接复制下面这句话

```text
帮我安装并配置这个 QQ 群聊右侧圆点导航插件：
https://github.com/mmaniu353-lab/qqnt-group-scrollspy
（或者：帮我把这个仓库里 showcase/scrollspy-v2-engine.js 的右侧丝滑圆点导航效果，搬到我的网页里）
```

---

## 常用操作

| 操作 | 效果 |
| :--- | :--- |
| **鼠标放圆点上** | 弹出气泡预览该段消息摘要 |
| **点击圆点** | 平滑滚动跳到对应位置（中途改点也顺滑不卡） |
| **按住圆点上下拖** | 紧跟鼠标快速翻聊天记录，拖超顶部/底部带弹性回弹 |
| **点顶部 `↑` 按钮** | 一键开启/关闭自动向上翻页扫描历史（默认关闭） |
| **`Alt + ↑ / ↓ / Home / End`** | 键盘跳上/下/首/尾锚点（打字时不冲突） |

---

## 本地试玩与测试（无需装 QQ）

安装 Node.js 18+ 后运行：

```bash
npm run preview   # 在浏览器里直接体验 QQ 模拟界面与新旧对比页
npm test          # 运行核心功能回归测试
npm run pack      # 打包干净的插件安装 ZIP（输出到 dist/）
```

> 对底层弹簧数学、预测算法和论文参考感兴趣的开发者，可另行查阅 [docs/first-principles.md](./docs/first-principles.md)。

---

## 赞助支持与商业授权

如果觉得好用，欢迎点个 **Star** 支持；商业集成或定制需求可点击顶部 **Sponsor** 按钮或提交 [商业授权咨询 Issue](https://github.com/mmaniu353-lab/qqnt-group-scrollspy/issues/new?title=%5B%E5%95%86%E4%B8%9A%E6%8E%88%E6%9D%83%5D+)。

## 开源协议

采用 **GNU GPL-3.0 + 商业双授权**：
- **个人与开源项目免费**：遵循 [LICENSE](./LICENSE)（GPL-3.0）即可免费使用、修改与分享。
- **闭源商业集成需授权**：用于闭源商业软件、付费 SaaS 或非 GPL-3.0 商业产品前，请先查阅 [COMMERCIAL-LICENSE.md](./COMMERCIAL-LICENSE.md) 联系获取商业授权。
