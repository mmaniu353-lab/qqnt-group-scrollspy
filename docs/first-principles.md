# 窄轨锚点导航「丝滑性」第一性原理白皮书

> 本文系统记录了 [src/scrollspy-core.js](../src/scrollspy-core.js) 与 [showcase/scrollspy-v2-engine.js](../showcase/scrollspy-v2-engine.js) 从 v1（240Hz 数值弹簧 + One-Euro 滤波 + `style.width` 气泡）演进至 v2（第一性原理流体内核）的底层诊断、跨学科范式、15 篇顶会论文核实与开源项目调研。

---

## 零、v1 架构的 5 处底层瓶颈与局部妥协

传统基于「单线程 JS 物理模拟」的方案虽然已有二阶动力学、240Hz 固定步长与 `OneEuroFilter`，但距离原生客户端（iOS/macOS CoreAnimation、Chromium 合成器输入管线）的“零阻力粘手感”，仍存在 5 处结构性天花板：

| 瓶颈维度 | v1 实现中的具体表现 | 为什么这只是局部妥协 |
| :--- | :--- | :--- |
| **1. 因果滤波滞后 + 异步采样拍频抖动** | 用 `OneEuroFilter` 过滤 `pointermove` / `getCoalescedEvents` 原始点，再在下一拍 `rAF` 消费 | `OneEuroFilter` 是**因果低通滤波器**，按信号理论必然在加速/高速段引入相位滞后；同时 500–1000Hz 鼠标采样率与 60/120/144/240Hz 显示 VSync **不同步**，原始时间戳直接进 `rAF` 会产生周期性**空间拍频微抖（Spatial Jitter）**。 |
| **2. 主线程强耦合 + 每帧触发布局回流** | `tick()` 每帧写 `tooltipEl.style.width = ...px`；`showTooltip()` 内用 `void incoming.offsetWidth` 触发强制同步回流 | 写入 `width` 每帧都会迫使 Blink 重跑 **Layout → Paint → Composite**；`will-change: width` 无法避免重排。在 QQNT/Electron 这种主线程常被 Vue 虚拟列表水合、IPC、GC 抢占的环境里，内部 `240Hz` 再高也会被主线程卡成掉帧。 |
| **3. 标量孤立弹簧 + 动量清零 + 硬撞墙** | 悬停/点击/拖拽切换多处调用 `snapTo()` 把速度 `yd` 强行归 `0`；轨道两端直接 `clamp()` 截断；常数目标仍跑 240Hz 子步循环 | 人类手势是连续可中断的，速度清零会制造肉眼可感的“顿挫感”；硬截断破坏物理边界预期；另外，分段常目标的线性二阶弹簧 ODE 存在**闭式解析解**，240Hz 数值子步本质是在用算力兜底离散误差。 |
| **4. 视觉宽度与运动宽度强绑定（窄轨高难度）** | 宽 `24px`、点距 `13–20px` 的窄轨上，仅做了 `<= 2px` 的视觉微磁吸 `pullY`，指针坐标与锚点索引仍为纯线性映射 | 按 **Steering Law（驾驶定律）**，在极窄竖轨里精准停在某个点上属于极高难度系数（ID）任务。仅做视觉吸附不改变**运动空间控制-显示比（C-D Gain）**，手指轻微抖动依然会跨点误选。 |
| **5. 感知帧率边界与状态机割裂** | 仅用布尔 `prefers-reduced-motion` 分叉，未把显示刷新率/角速度感知阈值与统一状态空间耦合 | 高刷屏（120–240Hz）高速扫过时的采样混叠感知阈值远严于 60Hz；而之前 `reduced` 分支漏更新 `scrollSpring` 导致拖拽弹回，根源正是把动画表现层和交互状态层写在了分叉逻辑里。 |

---

## 一、打通卡点的 4 套跨学科第一性范式（最少分支、最统一因果链）

不要再堆零碎的 `if/else` 阻尼补丁，以下 4 套跨学科原理可以把上述所有问题收束进同一套数学与系统模型：

```mermaid
flowchart LR
    A["硬件指针流\n(125~1000Hz 异步)"] --> B["范式 2: 统一信号管线\nKalman/1€ 估计 -> VSync 重采样 -> 轻量前向预测"]
    B --> C["范式 3: 语义空间映射\n视觉空间 Wv != 运动空间 Wm (局部 C-D Gain 调制)"]
    C --> D["范式 1: 最优反馈控制 (OFC)\n连续状态空间 (x, v) + 闭式解析 ODE + 渐近越界阻力"]
    D --> E["范式 4: 合成线程零回流渲染\nScrollTimeline / WAAPI linear() + 逆缩放 FLIP / clip-path"]
```

### 范式 1：人机闭环的最优反馈控制理论（Optimal Feedback Control, OFC & Minimum-Jerk）
- **核心源头**：神经科学 **Flash & Hogan (1985)** 证明人类手臂自然指向遵循**最小急动度原则**（最小化 \(\int \| \dddot{x}(t) \|^2 dt\)，保证位置、速度、加速度均连续）；**Todorov & Jordan (2002)** 进一步提出**最优反馈控制（OFC）**与**最小干预原则**——人脑不是预先算好死轨迹去回放，而是在含噪感官反馈下，按当前状态 \((x, v)\) 实时求解最小化「终点误差 + 控制能耗」的反馈律；**Fischer et al. (ACM TOCHI 2022)** 已将其严格数学化到桌面鼠标/指针交互。
- **为什么加上它就能根治妥协**：
  - 交互对象不再是“动画片段”，而是一个始终保持状态向量 \(\mathbf{s}(t) = [x(t), v(t)]^\top\) 连续的**动力学控制器**。
  - **可中断性（Interruptibility）天然成立**：点击未完成时被手接管、或拖拽中快速甩手，绝不调用 `snapTo` 清零速度，而是把当前状态 \((x, v)\) 原样注入下一阶段控制律（例如松手瞬间以速度投影落点 \(x_{\text{proj}} = x_0 + \frac{v_0}{1000 \cdot |\ln d|}\) 计算自然减速停靠的锚点，再由闭式临界阻尼弹簧平滑收口）。
  - **边界不再硬 `clamp`**：超出 `[min, max]` 时改用双曲渐近阻力 \(f(x) = \frac{x \cdot c \cdot d}{d + c \cdot x}\)（其中 \(d\) 为最大拉伸尺寸，\(c \approx 0.55\) 为刚度系数），在边界处保持 \(C^1\) 导数连续，手松开后自然回弹。

### 范式 2：视觉-运动端到端延迟预算与「估计–重采样–预测」统一管线
- **核心源头**：心理物理学实测（**Ng et al. UIST '12**；**Jota et al. CHI '13**；**Deber et al. CHI '15**）彻底推翻了古老的“100ms 足够”迷思——在**直接拖拽/滑扫（Direct Manipulation）**任务中，人类对视觉落后于手指的感知阈值低至 **2–10 ms**，且延迟降幅只要超过几毫秒就能被明确察觉。同时 **Antoine et al. (UIST '20)** 从采样理论证明：当鼠标采样率 \(f_{\text{in}}\) 与显示器刷新率 \(f_{\text{out}}\) 不成整数倍同步时，哪怕零掉帧也会出现肉眼可见的**空间拍频抖动**。
- **为什么加上它就能根治妥协**：
  - 你的 `OneEuroFilter` 只解决了“低速抖动 vs 高速滞后”的前半段，却无法消除**滤波固有相移 + 合成器排队 + 面板扫描（总计约 16–45 ms）**。
  - 统一解法是把输入处理升级为三段式状态机（即 Chromium 底层 `ui/base/prediction` 的思路）：
    1. **高频原始采样**：优先接 `pointerrawupdate` / `getCoalescedEvents()`（W3C Pointer Events Level 3）；
    2. **VSync 重采样（Resampling）**：不再直接拿最后一个事件坐标，而是把事件序列插值/重采样到**本次帧实际呈现时刻 \(t_{\text{present}}\)**，直接消除异步采样率拍频抖动；
    3. **受控前向预测（Prediction）**：用二阶卡尔曼滤波器或直接读取浏览器原生 `ev.getPredictedEvents()` 前瞻 **8–16 ms**，并在急转弯/低速时按加速度方差自动衰减预测步长（结合 **Nancel et al. UIST '16** 感知空间误差指标，避免过冲发飘）。

### 范式 3：视觉空间与运动空间解耦（Semantic Pointing & Steering Law）
- **核心源头**：**Accot & Zhai (CHI '97)** 提出轨迹约束任务的**驾驶定律（Steering Law）**，指出在宽度为 \(W(s)\) 的窄通道内滑行难度随 \(\int \frac{ds}{W(s)}\) 线性激增；**Blanch, Guiard & Beaudouin-Lafon (CHI '04)** 提出**语义指向（Semantic Pointing）**，核心洞见只有一句话：**视觉大小 \(W_v\) 决定信息密度，运动大小 \(W_m\) 决定操作难度，二者不必相等！**
- **为什么加上它就能根治妥协**：
  - 你的 Scrollspy 轨道上，圆点只有 `4px`、槽宽 `24px`，为了“看起来极简”，视觉尺寸不可能做粗；但如果不解耦运动空间，用户拖到某个想停的锚点时，轻微松手偏移 2px 就会滑到相邻点。
  - 加上局部 **C-D Gain（控制-显示增益）调制** 后：
    - 指针慢速经过锚点中心 \(\pm 0.35\,\text{step}\) 区域时，局部降低传输增益（例如运动空间放大 `1.5×–2.0×`，相当于手多移 1.5px 轨道才移 1px），手感和“刻度棘轮停顿”一样稳准；
    - 指针高速滑扫跨越多点时，按速度平滑恢复 `1:1` 甚至略微加速增益，毫无粘滞感。
  - 这比单纯给视觉圆点加 `pullY <= 2px` 根本得多——它改的是**真实的人机传递函数**，而不是表面动效。

### 范式 4：主线程与合成线程解耦 + 零回流几何投影 + 闭式解析 ODE
- **核心源头**：现代浏览器渲染引擎（Blink/Compositor）将 **Main Thread（JS/Layout/Paint）** 与 **Compositor Thread（GPU Transform/Opacity/Clip-path）** 彻底隔离；**W3C Web Animations / Scroll-Driven Animations / CSS `linear()`** 允许把物理弹簧曲线预先解析采样成 `linear(...)` 分段点交给合成线程独立执行；而 **Scale-Compensated FLIP（Layout Projection）** 允许不修改 `width/height` 就能实现丝滑的几何尺寸变形。
- **为什么加上它就能根治妥协**：
  - **胶囊气泡零回流**：用 `clip-path: inset(0 0 0 calc(...) round 9999px)` 或 **外层 `transform: scaleX(w / w_max)` + 内层文本 `scaleX(w_max / w)` 逆缩放补偿** 彻底干掉每帧写 `tooltipEl.style.width`，整个滑扫周期 **0 Layout、0 Paint**。
  - **闭式解析解取代 240Hz 数值循环**：对欠阻尼（\(\zeta < 1\)）、临界阻尼（\(\zeta = 1\)）、过阻尼（\(\zeta > 1\)）弹簧直接用解析式 \(x(t) = x_{\text{target}} + e^{-\zeta\omega_0 t}(A\cos\omega_d t + B\sin\omega_d t)\) 求任意时刻精确位置与速度，不仅零累积误差、省掉每帧数十次子步循环，还能直接编译成 `linear()` 曲线下放到 GPU 合成线程（即便 Electron/QQNT 主线程被虚拟列表阻塞 100ms，按钮和圆环也完全不掉帧）。

---

## 二、实时联网核实的权威论文与一线标准（全部含核实 DOI / 一手链接）

> 以下全部来自 **ACM CHI / UIST / TOCHI / SIGGRAPH / MobileHCI、Journal of Neuroscience、Nature Neuroscience 及 W3C `/TR/`** 一手规范，已过滤自媒体、博客与灌水综述。

| 类别 | 论文 / 标准（作者、会议/期刊、年份） | 核实 DOI / 一手链接 | 精准解决你现有基础的哪块短板 |
| :--- | :--- | :--- | :--- |
| **延迟感知阈值** | **Ng, Lepinski, Wigdor, Sanders & Dietz** — *Designing for Low-Latency Direct-Touch Input* (ACM UIST '12) | [doi:10.1145/2380116.2380174](https://doi.org/10.1145/2380116.2380174) | 揭示直接拖拽下人类对 `<10ms` 延迟极其敏感，证明仅靠提升内部积分频率无法掩盖主线程渲染滞后 |
| **延迟与绩效** | **Jota, Ng, Dietz & Wigdor** — *How Fast is Fast Enough?: A Study of the Effects of Latency in Direct-Touch Pointing Tasks* (ACM CHI '13) | [doi:10.1145/2470654.2481317](https://doi.org/10.1145/2470654.2481317) | 量化不同延迟档位对拖拽与点击任务速度/准确率的退化拐点，给出工程延迟预算红线 |
| **延迟 JND 阈值** | **Deber, Jota, Forlines & Wigdor** — *How Much Faster is Fast Enough?: User Perception of Latency & Latency Improvements in Direct and Indirect Touch* (ACM CHI '15) | [doi:10.1145/2702123.2702300](https://doi.org/10.1145/2702123.2702300) | 量化直接触控与间接鼠标操作下“可被用户感知的延迟改善阈值（JND）”，避免无效微调 |
| **异步拍频抖动** | **Antoine, Nancel, Ge, Zheng, Zolghadr & Casiez** — *Modeling and Reducing Spatial Jitter caused by Asynchronous Input and Output Rates* (ACM UIST '20) | [doi:10.1145/3379337.3415833](https://doi.org/10.1145/3379337.3415833) | **直击你当前 `getCoalescedEvents` + `rAF` 的核心盲区**：给出高刷鼠标与显示器异步时的空间抖动数学模型及 VSync 重采样消除法 |
| **预测误差感知** | **Nancel, Vogel, De Araujo, Jota & Casiez** — *Next-Point Prediction Metrics for Perceived Spatial Errors* (ACM UIST '16) | [doi:10.1145/2984511.2984590](https://doi.org/10.1145/2984511.2984590) | 解决单纯用 RMSE 调预测器导致过冲/发抖的问题，提供贴合人眼感知的预测误差指标 |
| **软件延迟补偿** | **Xia et al.** — *Zero-Latency Tapping* (ACM UIST '14)；**Henze et al.** — *Software-Reduced Touchscreen Latency* (MobileHCI '16) & *Improving Software-Reduced Touchscreen Latency* (MobileHCI '17) | [doi:10.1145/2642918.2647348](https://doi.org/10.1145/2642918.2647348) / [doi:10.1145/2935334.2935381](https://doi.org/10.1145/2935334.2935381) / [doi:10.1145/3098279.3122150](https://doi.org/10.1145/3098279.3122150) | 补齐 `1€ Filter` 只有降噪没有补偿的短板：用悬停预判与轨迹外推抵消系统端到端输入延迟 |
| **语义指向与窄轨** | **Accot & Zhai** — *Beyond Fitts' Law: Models for Trajectory-Based HCI Tasks* (ACM CHI '97)；**Blanch, Guiard & Beaudouin-Lafon** — *Semantic Pointing* (ACM CHI '04)；**Grossman & Balakrishnan** — *The Bubble Cursor* (ACM CHI '05) | [doi:10.1145/258549.258760](https://doi.org/10.1145/258549.258760) / [doi:10.1145/985692.985758](https://doi.org/10.1145/985692.985758) / [doi:10.1145/1054972.1055012](https://doi.org/10.1145/1054972.1055012) | **直击你 24px 窄轨滑扫与微磁吸局限**：用运动空间 C-D 增益缩放与动态激活域取代纯视觉吸附 |
| **传递函数与惯性滚动** | **Casiez & Roussel** — *No More Bricolage!* (ACM UIST '11)；**Quinn, Cockburn et al.** — *Exposing and Understanding Scrolling Transfer Functions* (ACM UIST '12) & *Touch Scrolling Transfer Functions* (ACM UIST '13) | [doi:10.1145/2047196.2047276](https://doi.org/10.1145/2047196.2047276) / [doi:10.1145/2380116.2380161](https://doi.org/10.1145/2380116.2380161) / [doi:10.1145/2501988.2501995](https://doi.org/10.1145/2501988.2501995) | 给出操作系统级指针与甩手惯性滚动传递函数的精确反演与建模方法，告别凭感觉硬凑弹簧参数 |
| **最优反馈与生物力学** | **Flash & Hogan** (J. Neurosci. 1985)；**Todorov & Jordan** (Nature Neurosci. 2002)；**Fischer, Fleig, Klar & Müller** — *Optimal Feedback Control for Modeling HCI* (ACM TOCHI 2022) | [doi:10.1523/JNEUROSCI.05-07-01688.1985](https://doi.org/10.1523/JNEUROSCI.05-07-01688.1985) / [doi:10.1038/nn963](https://doi.org/10.1038/nn963) / [doi:10.1145/3524122](https://doi.org/10.1145/3524122) ([arXiv:2204.10188](https://arxiv.org/abs/2204.10188)) | 从神经运动学第一性原理统一解释流畅轨迹、速度连续可中断与人手误差修正机制 |
| **生物力学用户仿真** | **Ikkala, Fischer, Klar, Müller, Oulasvirta et al.** — *Breathing Life Into Biomechanical User Models* (ACM UIST '22) | [doi:10.1145/3526113.3545689](https://doi.org/10.1145/3526113.3545689) | 用物理肌骨模型自动仿真人类操作滑块/按钮，提供客观、可复现的交互流畅度压测手段 |
| **高刷感知运动质量** | **Denes, Jindal, Mikhailiuk & Mantiuk** — *A Perceptual Model of Motion Quality for Rendering with Adaptive Refresh-Rate and Resolution* (ACM SIGGRAPH 2020 / TOG) | [doi:10.1145/3386569.3392411](https://doi.org/10.1145/3386569.3392411) | 建立刷新率 × 运动速度 × 空间频率的视觉流畅度感知模型，指导高刷屏动效速度上限与采样设计 |
| **UI 动效认知基石** | **Chang & Ungar** — *Animation: From Cartoons to the User Interface* (ACM UIST '93)；**Casiez, Roussel & Vogel** — *1€ Filter* (ACM CHI '12，原出处核实) | [doi:10.1145/168642.168647](https://doi.org/10.1145/168642.168647) / [doi:10.1145/2207676.2208639](https://doi.org/10.1145/2207676.2208639) | 明确挤压拉伸（Squash & Stretch）在 UI 认知中的边界条件（服务于状态连续性而非装饰）及 `1€` 原论文基线 |
| **W3C 一手平台规范** | **W3C Pointer Events Level 3**（`getPredictedEvents` / `pointerrawupdate`）、**Scroll-driven Animations L1**、**CSS Easing Functions L2**（`linear()`）、**Web Animations L2** | [pointerevents3](https://www.w3.org/TR/pointerevents3/) · [scroll-animations-1](https://www.w3.org/TR/scroll-animations-1/) · [css-easing-2](https://www.w3.org/TR/css-easing-2/) · [web-animations-2](https://www.w3.org/TR/web-animations-2/) | 浏览器原生的合成线程卸载、滚动时间线绑定、多点弹簧曲线与低延迟预测输入接口标准 |

---

## 三、实时联网核实的核心开源项目审计（区分生产落地 / 底层源码 / 学术基准 / 避坑）

> 所有仓库名、改名史、协议边界、下游采用证据与周下载量均在本次联网核实；未核实到精确数字的直接注明「未核实」。

### A. 生产级：可直接嵌入或参照源码增强你现有组件（零框架绑架、精准补短板）

| 项目与真实仓库地址 | 协议 & 真实使用证据 | 它把什么根本原理落地了？ | 与你现有基础的关系 |
| :--- | :--- | :--- | :--- |
| **Chromium 输入预测与滚动重采样**<br>[ui/base/prediction](https://chromium.googlesource.com/chromium/src/+/main/ui/base/prediction/) & [scroll_predictor.cc](https://chromium.googlesource.com/chromium/src/+/main/third_party/blink/renderer/platform/widget/input/scroll_predictor.cc) | BSD-3；驱动全球 Chrome / Edge / Electron（含 QQNT 本身）输入管线 | 落地了 **UIST '20 VSync 重采样** + **二阶卡尔曼预测 (`kalman_predictor.cc`)** + 最小二乘预测 + `OneEuroFilter` 协同调参 | **最强直接增强参考**：把你现有的 `OneEuroFilter` 升级为「VSync 重采样 + 卡尔曼/原生 `getPredictedEvents` 前向补偿」，直接消除低通滞后与拍频抖动 |
| **Flutter 物理与越界仿真引擎**<br>[flutter/flutter — `spring_simulation.dart`](https://github.com/flutter/flutter/blob/master/packages/flutter/lib/src/physics/spring_simulation.dart) & `BouncingScrollSimulation` | BSD-3；Google Flutter 全平台官方核心物理层，驱动数百万级线上 App | 落地了 **欠/临/过阻尼二阶 ODE 闭式解析解** + **iOS 风格渐近橡皮筋越界阻尼 + 摩擦惯性滑行** | **直接嵌入移植**：百行纯数学即可替换你的 240Hz 子步循环与硬 `clamp()` 边界，零外部依赖，精度更高且可直接生成 CSS `linear()` 合成动画 |
| **Floating UI**<br>[floating-ui/floating-ui](https://github.com/floating-ui/floating-ui) *(原 `popperjs/popper-core` 官方继任者)* | MIT；`@floating-ui/react` npm 周下载 **~3,560 万+**，**Radix UI、MUI** 等顶级组件库底层定位基石 | 精准的视口/滚动容器碰撞检测、`flip` / `shift` / `autoUpdate` 与坐标防裁切 | **直接嵌入增强**：替换或增强你手工写的 `minY/maxY` 气泡边界逻辑，彻底处理 Shadow DOM / 缩放容器 / 多层滚动下的悬浮气泡定位 |
| **libinput**<br>[gitlab.freedesktop.org/libinput/libinput](https://gitlab.freedesktop.org/libinput/libinput) *(托管在 Freedesktop GitLab，非 GitHub)* | MIT；Linux / Wayland 主流桌面合成器（GNOME Mutter、KDE KWin、Sway 等）统一底层输入栈 | 生产级指针 **C-D 加速传递函数**与抗微抖迟滞（hysteresis）工程实现 | **底层算法参考**：设计你窄轨 Semantic Pointing 局部 C-D 增益曲线与防抖死区的生产级范本 |

### B. 生产级：若需重写整套动效/手势架构，可直接替代原组件的核心项目

| 项目与真实仓库地址 | 协议、改名核实与真实下游证据 | 核心架构优势 | 替代适用性判断 |
| :--- | :--- | :--- | :--- |
| **Motion**<br>[motiondivision/motion](https://github.com/motiondivision/motion) *(**改名与合并核实**：原 `framer/motion`，已独立并整合 `Motion One` 与 `Popmotion` 底层；`framer-motion` 保留为同步镜像包)* | 核心引擎为 **MIT 真开源**；npm `motion` 周下载 **~3,600–4,200 万+**，`framer-motion` 镜像 **~5,900 万+**。<br>**商业边界提示**：官方另售 **Motion+** 付费订阅（高级组件模板/源码/工具），但核心运行时全免费 MIT。 | **WAAPI 合成线程 + JS 弹簧混合引擎**，以及业界最成熟的 **Layout Projection（逆缩放失真补偿 FLIP）** | 若你在独立 Web/React 应用里做复杂变形按钮与共享元素过渡，**适合直接替代**；但在你当前 QQNT 零依赖注入插件里，建议只借鉴其逆缩放 FLIP 与 WAAPI 弹簧理念 |
| **Embla Carousel**<br>[davidjerleke/embla-carousel](https://github.com/davidjerleke/embla-carousel) | MIT；npm 周下载 **~1,860 万+**，**`shadcn/ui`** 官方 Carousel 底层依赖 | 零依赖纯物理驱动：可中断速度继承、惯性投影落点、边界橡皮筋阻尼写得极其克制干练 | 其核心物理状态机（`ScrollBody` / `ScrollTarget` / `DragHandler`）非常适合作为你滑扫手势与可中断动量控制的**代码级替代参考** |
| **React Native Reanimated**<br>[software-mansion/react-native-reanimated](https://github.com/software-mansion/react-native-reanimated) | MIT；npm 周下载 **~1,360 万+**，**Expo** 官方生态核心动画栈 | **UI 线程 Worklet + SharedValue** 架构：彻底绕开 JS 主线程桥接，原生锁死 120fps 可中断手势 | 仅适用于 React Native 移动端；但它是“交互逻辑与 UI 渲染线程解耦”的**跨端架构黄金标杆** |
| **Anime.js v4**<br>[juliangarnier/anime](https://github.com/juliangarnier/anime) | MIT；v4 活跃迭代（最新精确周下载量本次未单独核实） | 轻量多目标引擎（DOM / SVG / Canvas / WebGL），v4 新增原生 WAAPI 混合通道与弹簧原语 | 适合作为非 React 的轻量 Web 通用动效层替代，但不自带 C-D 增益与窄轨语义交互 |

### C. 必须识别与避坑：表面妥协、非真 OSI 开源、停更或僵尸仓库

| 项目与仓库地址 | 真实状态核实 | 为什么不建议拿来当底层核心 |
| :--- | :--- | :--- |
| **GSAP** — [greensock/GSAP](https://github.com/greensock/GSAP) | **非 OSI 标准开源**：已被 Webflow 收购，虽然 2025 年起连同原 Club 插件全部免费商用，但使用 **GSAP Standard License**（明确禁止用于构建与 Webflow 竞争的可视化/无代码动效构建器） | 强项是编排型时间轴与营销页面动画；在底层交互上仍偏向主线程时间轴模型，且有商业条款限制，**不是解决低延迟反馈控制的第一性底座** |
| **Lenis** — [darkroomengineering/lenis](https://github.com/darkroomengineering/lenis) *(**改名核实**：原 `studio-freight/lenis`)* | MIT，活跃，npm 周下载 **~310 万+** | 属于展示型网页的平滑滚轮插值层；**在 QQNT `column-reverse` 虚拟列表里属于危险的表面妥协**，会与原生滚动锚定和虚拟 DOM 回收剧烈冲突 |
| **Vaul** — [emilkowalski/vaul](https://github.com/emilkowalski/vaul) | 虽曾被 `shadcn/ui` 集成，但作者已公开声明 **unmaintained（停止维护）** | **已停更**，社区正在转向替代品/分支，不应作为新架构依赖 |
| **POP** — [facebookarchive/pop](https://github.com/facebookarchive/pop) | Meta 早期 iOS/macOS 弹簧库，已正式 **Archived（归档僵尸仓）** | 仅具历史考古价值，切勿当作活跃生态引用 |
| **`pmndrs/use-gesture` 与 `pmndrs/react-spring`** — [pmndrs/use-gesture](https://github.com/pmndrs/use-gesture) / [pmndrs/react-spring](https://github.com/pmndrs/react-spring) | 均为 MIT；`@use-gesture` 周下载存量虽有 ~1,000 万+，但自 `10.3.1`（2024 年 3 月）起更新停滞/极慢；`@react-spring/web` 仍有 ~540 万+ 周下载与 2026 年中 `10.1.2` 维护 | `react-spring` 仍是活跃 React 物理库，但整体与 React 组件树耦合偏重；`use-gesture` 长期缓更，在纯原生/Shadow DOM 场景不如直接写轻量 Pointer Events v3 管线 |
| **AutoAnimate** — [formkit/auto-animate](https://github.com/formkit/auto-animate) | MIT，面向普通列表增删的零配置 FLIP 工具 | 典型的**表面妥协方案**：无法精细控制初速度继承、语义 C-D 增益、手势打断或高刷输入预测 |

### D. 学术前沿基准与底层仿真仓库（用于定量压测与突破上限）

| 仓库与一手地址 | 来源论文 | 核心用途 |
| :--- | :--- | :--- |
| **[INRIA/libpointing](https://github.com/INRIA/libpointing)** | Casiez & Roussel, ACM UIST '11 (`10.1145/2047196.2047276`) | 跨平台 C++ 原始高刷输入采集与 OS 指针传递函数精确复现基准，用于研究硬件级指针加速度与延迟 |
| **[aikkala/user-in-the-box](https://github.com/aikkala/user-in-the-box)** | Ikkala et al., ACM UIST '22 (`10.1145/3526113.3545689`) | 基于生物力学肌骨模型 + 强化学习的仿真用户测试框架，可在真实人体疲劳/误差模型下定量评测按钮、滑轨的瞄准耗时与过冲率 |

---

## 四、在 `Scrollspy` v2 内核中的 4 步工程落地

本仓库零外部依赖地将上述 4 套第一性原理完整落入 [src/scrollspy-core.js](../src/scrollspy-core.js) 与 [showcase/scrollspy-v2-engine.js](../showcase/scrollspy-v2-engine.js)：

1. **消灭每帧 Layout（立竿见影消除掉帧）**：
   - 把 `tooltipEl.style.width` 的每帧写入改为**固定最大宽容器 + `clip-path: inset(0 0 0 calc(...) round 9999px)`**（或 `scaleX` + 子节点逆缩放），并把 `void incoming.offsetWidth` 改为双槽 `Web Animations API (el.animate)`，实现整段滑扫 **0 Reflow / 0 Repaint**。
2. **补齐「VSync 重采样 + 受控预测」管线（根治高刷鼠标微抖与低通跟手延迟）**：
   - 在 `pointermove` 中优先读取 `ev.getPredictedEvents?.()`（受限于 8–12ms 前瞻窗口并随加速度突变衰减），并用 `ev.timeStamp` 线性插值重采样到下一帧目标 VSync 时刻，替代当前仅靠 `OneEuroFilter` 的纯滞后滤波。
3. **升级为「闭式解析弹簧 + 速度继承 + 渐近越界橡皮筋」**：
   - 参照 `flutter/flutter` 的 `spring_simulation.dart` 写出欠/临/过阻尼闭式解析解；删掉所有中途 `snapTo()` 速度清零，松手时按速度投影落点 \(x_{\text{proj}}\) 决定惯性停靠锚点；超出轨道首尾时使用渐近阻尼拉伸而不是硬 `clamp()`。
4. **在 24px 窄轨引入 Semantic Pointing 局部 C-D 增益**：
   - 慢速接近锚点中心时自动把局部 C-D 增益降到 `0.55–0.7`（放宽运动空间热区，停靠稳如物理棘轮），高速跨点扫动时平滑恢复 `1.0`，同时保持极简的 `4px` 视觉圆点不变。
