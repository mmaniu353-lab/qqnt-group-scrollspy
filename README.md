# 群聊 Scrollspy 锚点导航

为 **QQNT（LiteLoaderQQNT v4）** 群聊与独立聊天记录窗口打造的右侧流体圆点锚点导航，零外部依赖，支持「每 N 条消息聚合为一个点」、按住拖拽滑扫、全量历史持久化缓存，以及可复用的第一性原理物理内核。

![License: GPL-3.0 / Commercial](https://img.shields.io/badge/License-GPL--3.0%20%7C%20Commercial-blue.svg)
![LiteLoaderQQNT](https://img.shields.io/badge/LiteLoaderQQNT-v4-0099ff.svg)
![Zero Dependencies](https://img.shields.io/badge/Dependencies-0-16a34a.svg)

---

## 效果预览

> 左：传统数值弹簧 + `1€` 滤波 + `width` 回流（v1）｜ 右：闭式解析 ODE + 卡尔曼预测 + `clip-path` 零回流（v2）

![v1 vs v2 实机流体对比](./assets/demo-v1-vs-v2.gif)

| 深色主题 | 浅色主题 |
| :---: | :---: |
| ![深色主题预览](./assets/preview-dark.png) | ![浅色主题预览](./assets/preview-light.png) |

---

## 快速安装（3 步）

前提：已安装 [LiteLoaderQQNT](https://liteloaderqqnt.github.io/)。

1. 前往 [Releases](https://github.com/mmaniu353-lab/qqnt-group-scrollspy/releases) 下载 `qqnt-group-scrollspy-v2.0.0.zip`（或直接克隆本仓库）。
2. 解压到 LiteLoaderQQNT 的 `plugins/qqnt-group-scrollspy/` 目录（确保目录内包含 `manifest.json`）。
3. 重启 QQ → 打开 **设置 → LiteLoaderQQNT → 群聊 Scrollspy 锚点导航**，选择 **全部群聊** 或填写指定群号/群名关键词，保存即生效。

> 私聊会话永远不会挂载；切离目标群聊后自动隐藏并停止 `rAF`，静息零 CPU 占用。

---

## 使用方式

| 操作 | 效果 |
| :--- | :--- |
| **鼠标悬停圆点** | 右侧弹出防裁切胶囊气泡，预览该段消息时间、发送者与摘要 |
| **点击任意圆点** | 闭式弹簧平滑滚动定位，飞行中途改点自动继承速度、不卡顿 |
| **按住圆点上下拖扫** | 高刚度直驱跟随 + 卡尔曼前瞻补偿；拖超首尾自动呈现橡皮筋阻尼，松手弹性复位 |
| **点击轨道顶部 `↑` 按钮** | 一键开启/暂停自动上滑扫描历史并持久化缓存（默认关闭，不打扰正常阅读） |
| **`Alt + ↑ / ↓ / Home / End`** | 快捷切换上/下/首/尾锚点（在输入框打字时不触发，不劫持 QQ 原生快捷键） |

### 常用设置项
- **锚点模式**：默认「每隔 N 条算 1 个点（50 条/点）」，也支持全量消息、智能混合、仅时间线、仅指定成员、仅关键词/图片文件。
- **独立聊天记录窗**：主聊天窗与「聊天记录」弹窗配置通过 Electron IPC 实时同步。
- **样式隔离**：全部 UI 挂载在 Shadow DOM 内，自动跟随 QQ 深/浅色主题，紧贴消息区右边界且不遮挡群成员栏。

---

## v2 核心特性速览

相比常规前端动效，v2 内核落地了 4 项底层交互原理（完整推演与 15 篇顶会论文参考见 [docs/first-principles.md](./docs/first-principles.md)）：

- **零回流胶囊形变**：摒弃每帧改 `style.width` 与强制同步回流，改用 `clip-path: inset()` + Web Animations API，实测滑扫期间 **0 次 Layout 重排**。
- **VSync 重采样 + 卡尔曼前瞻预测**：吃入 `getCoalescedEvents()` 高刷采样并在每帧 VSync 重采样，高速滑扫滞后降低约 **70%**，慢速瞄准或急停自动衰减归零。
- **闭式解析 ODE + 动量守恒 + 橡皮筋**：O(1) 解析求解二阶弹簧，中途打断绝不速度清零；甩手按速度投影自然停靠；首尾越界采用双曲渐近阻力 `f(x)=xcd/(d+cx)`。
- **语义指向局部 C-D 增益**：不增大 `4px` 视觉圆点，慢速微调时在圆点中心平滑将运动增益降至 `0.58×` 形成稳定棘轮手感，高速跨段无缝回归 `1:1`。

---

## 本地预览、测试与打包

无需安装 QQ，使用 Node.js 18+ 即可本地运行全部单测与交互预览：

```bash
# 运行核心物理引擎、倒序虚拟列表归一化与锚点回归测试
npm test

# 启动本地离线预览（同时提供 QQ 聊天模拟页 & v1 vs v2 同屏物理对比页）
npm run preview

# 打包干净的 LiteLoaderQQNT 直装 ZIP（输出至 dist/）
npm run pack
```

如果你希望在自己的网页项目里复用这套流体内核，可参考零依赖的 [showcase/scrollspy-v2-engine.js](./showcase/scrollspy-v2-engine.js)（请留意下方开源与商业授权条款）。

---

## 赞助支持与商业授权

如果这个项目帮你改善了群聊体验，或为你的前端交互带来启发，欢迎点个 **Star** 支持；如需商业集成或定制合作，可通过以下方式联系：

- **商业授权 / 企业集成 / 动效定制**：[提交商业授权咨询 Issue](https://github.com/mmaniu353-lab/qqnt-group-scrollspy/issues/new?title=%5B%E5%95%86%E4%B8%9A%E6%8E%88%E6%9D%83%5D+)（或点击仓库顶部 **Sponsor** 按钮；后续可直接补充爱发电 / 赞赏码）。

---

## 开源协议（GPL-3.0 + 商业双授权）

本项目采用 **GNU GPL-3.0 与商业授权双重许可**：

- **开源与个人免费**：个人使用及遵循 **GPL-3.0** 的开源项目可免费使用、修改与分发，详见 [LICENSE](./LICENSE)。
- **闭源商业需授权**：若将本项目代码或流体物理内核集成至**闭源商业软件、付费 SaaS 或非 GPL-3.0 商业产品**，必须先联系作者获取商业授权，详见 [COMMERCIAL-LICENSE.md](./COMMERCIAL-LICENSE.md)。
