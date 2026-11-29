# TUI 设计（OpenTUI 与 SolidJS）

> **实现状态（2026-11-21 更新）**：OpenTUI 0.9.3 + SolidJS 为仓库**默认且唯一发布实现**。交互 TUI 经 `renderTui()` 用 OpenTUI 官方 `render()` 在终端原生绘制；早期自研 ASCII 字符串渲染（`frame.ts` 的 `+---+` 边框，事实上的 StringBackend）已**删除**，不再产出字符画边框。同时公开 `RendererBackend` seam 与 `createTui({ backend })`，供**用户自带** Ink / TermUI / REPL 后端按同一契约接入——仓库自身不提供任何替代后端。native 在 CI 不可用时测试标 skip、`--print` 无头模式绕开，这不是"降级后端"。2026-11-21 增补：运行时 TSX 插件加载与官方 Solid slots 已实测通过（T-01/T-02），以受控 seam（`runtime-plugin-loader.tsx`/`slots-native.tsx`）承载，facade string 槽位契约保持不变。
> **文档定位**：TUI 设计（OpenTUI 与 SolidJS）（从 `07-TUI设计.md` 拆分/重命名而来，链接已按新结构重写）。
> **所属索引**：[本目录索引](./README.md) · [总索引](../README.md)
> **来源分级**：一手来源为 [在线论文](https://arxiv.org/abs/2608.25512v1) 与 [GitHub 源码](https://github.com/earendil-works/pi)（逐文件链接见正文）；汇总见 [事实登记](../architecture/fact-registry.md)。

## 目录

- [1 定位与替换目标](#1-定位与替换目标)
- [2 OpenTUI Solid 事实基础](#2-opentui-solid-事实基础)
- [3 架构：renderer / signal 桥 / 插件槽位](#3-架构renderer-signal-桥-插件槽位)
- [4 AgentEvent → Solid signal 映射](#4-agentevent-solid-signal-映射)
- [5 插件 UI 槽位](#5-插件-ui-槽位)
- [6 与 pi-tui 的对应关系](#6-与-pi-tui-的对应关系)
- [7 主题、语言与快捷键](#7-主题语言与快捷键)
- [8 生命周期、清理与热替换](#8-生命周期清理与热替换)
- [9 测试策略](#9-测试策略)
- [10 无 TUI 的运行形态](#10-无-tui-的运行形态)
- [11 风险与开放问题](#11-风险与开放问题)
- [12 交叉引用与验证](#12-交叉引用与验证)

## 1 定位与替换目标

pi 的 `@earendil-works/pi-tui` 是自研命令式组件模型：`Component.render(width): string[]`、`handleInput`、`invalidate()`，由 `TuiMainScreen.doRender()` 做行级差分（[pi-baseline §6](../research/pi-baseline.md#6-earendil-workspi-tui自研差分渲染)）。它已经支持扩展通过 `ExtensionUIContext.setWidget/setFooter/custom/setEditorComponent` 替换 UI。

目标栈要求用 OpenTUI 与 SolidJS 替代它。替换的收益：

- 差分渲染由 OpenTUI 的 Zig 原生核心完成（只更新变化的 cell），我们不再维护 `doRender()` 的 600 行差分逻辑；
- Solid 的细粒度响应式天然对应论文的"值级 reactivity"（FRP/signals，[cordis-paper-system §13](../research/cordis-paper-system.md#13-相关工作定位) 的 related work 段）——但我们要保持**组件级生命周期语义**由 fiber 管，signal 只负责值级更新；
- OpenTUI 自带 **Solid plugin slots**（`createSolidSlotRegistry` / `Slot` / `createSlot` / `SolidPlugin`），与"万物皆插件"直接契合。


## 2 OpenTUI Solid 事实基础

以下全部来自官方文档（[engineering §3.3](../architecture/engineering.md#33-opentui-与-solidjs) 附链接，访问 2026-11-19）：

| 事实 | 说明 |
| --- | --- |
| `@opentui/solid` 0.9.3 | `solid-js` peer `^1.9.12`，建议 ≥1.9.16（Seroval 安全公告） |
| 安装/配置 | `bun install solid-js@^1.9 @opentui/solid`；`tsconfig`: `jsx:"preserve"`, `jsxImportSource:"@opentui/solid"`；`bunfig.toml`: `preload=["@opentui/solid/preload"]` |
| 入口 | `await render(() => <App />)`；`render` 不返回 disposer，渲染器销毁负责 dispose Solid root |
| Hooks | `useRenderer()`, `useKeyboard(handler, {release?})`, `onResize`, `onFocus/onBlur`, `useTerminalDimensions()`, `usePaste`, `useSelectionHandler`, `useTimeline()` |
| 特殊组件 | `Portal`, `Dynamic`；自定义 renderable 用 `extend({...})` + `declare module "@opentui/solid"` |
| 插件槽位 | `createSolidSlotRegistry(renderer, context, options?)`, `Slot`, `createSlot()`, `SolidPlugin<TSlots,TContext>`；运行时 TSX 插件需 `@opentui/solid/runtime-plugin-support` |
| 测试 | `testRender(() => <App />, {width,height})` → `renderOnce()` + `captureCharFrame()`；必须 `renderer.destroy()` |
| 组件 | `text`, `box`, `input`, `textarea`, `select`, `<tab_select>`, `scrollbox`, `code`, `markdown`, `diff` 等 |


## 3 架构：renderer / signal 桥 / 插件槽位

```mermaid
flowchart LR
    EV["AgentEvent<br/>(来自 agent-framework)"] --> SIG
    UI["UI 插件<br/>(来自 @zeta-agent/agent)"] --> SLOT
    subgraph TUI["@zeta-agent/tui"]
        SIG["signals.ts<br/>createAgentSignals()<br/>→ messages / streaming / tools / status"]
        SLOT["slots.ts<br/>createSolidSlotRegistry()<br/>→ &lt;Slot name=footer /&gt;"]
        APP["App.tsx<br/>render(() =&gt; &lt;App/&gt;)"]
        REN["OpenTUI renderer (Zig native)"]
        SIG --> APP
        SLOT --> APP
        APP --> REN
    end
    FW["@zeta-agent/framework fiber<br/>UI 插件的加载/卸载/热替换"] --> TUI
```

**三层分离**：

1. **signal 桥**：把 AgentEvent 映射为 Solid signal（值级更新）；
2. **槽位注册表**：插件贡献 UI 片段（`JSX.Element`），用 OpenTUI 的 Solid slots；
3. **根组件**：布局与终端事件处理，不含业务逻辑。


## 3.5 渲染后端 seam（可插拔，仅服务用户扩展）

`@zeta-agent/tui` 公开稳定的 `RendererBackend` 契约与 `createTui` 注入点：

```ts
interface RendererBackend { // render/mount/input/event/resize/clipboard/testRender 必需；renderApp 可选
  render(frame: FrameState): Frame;                      // 帧快照投影（定宽裁剪/补齐）
  mount(options: BackendMountOptions): Promise<void> | void; // 接管终端；幂等；已销毁后拒绝
  input(event: BackendKeyEvent): boolean;                // 注入按键；true = 已派发
  event(listener: (event: BackendEvent) => void): () => void; // 订阅后端事件，返回退订
  resize(size: BackendSize): void;                       // 尺寸变化（SSH window-change/测试模拟）
  readonly clipboard: BackendClipboard;                  // 剪贴板能力
  testRender(app: () => FrameState, opts: TestRenderOptions): Promise<TestHandle>;
  renderApp?(app: () => unknown, opts: AppRenderOptions): Promise<AppRenderHandle>; // 可选：接管完整 App（renderTuiWithBackendApp 路径）
  destroy(): void;
}
function createTui(options?: { backend?: RendererBackend }): TuiHandle;
```

- **唯一发布实现**：`OpenTuiBackend`（默认）；OpenTUI 原生调用集中在 `backend-opentui.tsx`（`testRender`）与 `runtime.tsx`（`renderTui`）。三条渲染路径如实区分（见下方"渲染路径"）。
- **seam 面向用户**：用不惯 OpenTUI 的用户可自带 Ink / TermUI / 纯 REPL 后端，经 `createTui({ backend })` 注入，遵循同一契约即可替换；仓库不发布这些替代实现。
- **共享契约测试**：`backendContractTests(factory)` 对任意后端跑同一组断言（定宽定高、帧快照稳定、destroy 幂等），只用 `FrameState` 抽象不引用 OpenTUI 类型。
- **渲染路径（三条，如实定位）**：
  - `OpenTuiBackend.render(frame)`：**无终端环境下的稳定字符串快照投影**——对 `FrameState.lines/hud` 做定宽裁剪/补齐后 `join("\n")` 得到 `Frame.snapshot`，**不调用任何 OpenTUI/native API**。供快照断言与无 TTY 场景使用，不声称是原生渲染。
  - `OpenTuiBackend.testRender(node)`：包装 `@opentui/solid` 官方 `testRender`（`renderOnce` → `captureCharFrame` → `renderer.destroy`），用于真实帧快照稳定性测试。
  - `renderTui(options)`：OpenTUI 官方 `render()` + 自建 `CliRenderer` + Solid signal + `<box>/<scrollbox>/<text>/<input>` 终端原生绘制；返回 `RuntimeTuiHandle`（`appendMessage` / `waitForExit` / `destroy`）。CLI 交互 TUI 默认走此路径；早期画 `+---+` 边框的 ASCII `frame.ts` 已删除。
- **边界**：业务组件（`slots/signal/virtual/hud/frame-state/backend`）零直接 import `@opentui/solid`，由 `scripts/guard-architecture.mjs` 静态守护。运行时插件 API（`@opentui/core/runtime-plugin`、`@opentui/solid/runtime-plugin-support`）仅允许在受控 seam 文件 `runtime-plugin-loader.tsx`/`slots-native.tsx` 中直接 import，已列入守护白名单（T-02）。

## 4 AgentEvent → Solid signal 映射

保持 pi 的事件顺序语义（[agent-framework §10](../agent-framework/state-and-events.md#10-事件协议与屏障语义)）是硬约束：signal 更新必须发生在 `await` listener 之前或之内，不能把异步消费者甩在后面。

```ts
export function createAgentSignals(agent: Agent) {
  const [messages, setMessages] = createSignal<AgentMessage[]>([]);
  const [streaming, setStreaming] = createSignal<AgentMessage | null>(null);
  const [pendingTools, setPendingTools] = createSignal<ReadonlySet<string>>(new Set());
  const [status, setStatus] = createSignal<"idle" | "streaming" | "tool">("idle");

  const dispose = agent.subscribe((event) => {
    switch (event.type) {
      case "message_start": setStreaming(event.message); break;
      case "message_update": setStreaming(event.message); break;  // partial 快照
      case "message_end": setStreaming(null); setMessages(m => [...m, event.message]); break;
      case "tool_execution_start": setPendingTools(s => new Set(s).add(event.toolCallId)); setStatus("tool"); break;
      case "tool_execution_end": setPendingTools(s => { const n = new Set(s); n.delete(event.toolCallId); return n; }); break;
      case "agent_start": setStatus("streaming"); break;
      case "agent_end": setMessages(event.messages); setStatus("idle"); break;
      // turn_start/turn_end 可挂 side-effect 信号（如状态栏）
    }
  });
  onCleanup(dispose);
  return { messages, streaming, pendingTools, status };
}
```

**注意**：

- `message_update` 携带 partial 快照（pi 的 `AssistantMessageEvent`），Solid 用 `setStreaming(event.message)` 触发精细更新，OpenTUI core 只重绘变化 cell。
- 工具事件按**完成顺序**更新 signal（pi 语义），但已落盘的 toolResult 消息按源码顺序（agent-core 保证）。
- 订阅 disposer 挂 `onCleanup`——TUI 卸载时不留 listener（对应 fiber 逆）。


## 5 插件 UI 槽位

> **实现状态（2026-11-30 更新，T-01/T-02）**：运行时 TSX 插件加载与官方 Solid slots 已**实测通过**（AC-01）。`packages/tui/src/runtime-plugin-loader.tsx` 封装 `ensureRuntimePluginSupport`/`createRuntimePlugin`/`loadRuntimePlugin`；`packages/tui/src/slots-native.tsx` 包装官方 `createSolidSlotRegistry`/`createSlot`/`Slot`，仅作**受控 seam**（提供 `useZetaSlots`）；生产槽位注册/注销与 A→B→A 热替换实际由 `packages/tui/src/slots-reactive.tsx` 的 `createReactiveSlotHost` 实现：`register()` 返回的 disposer 内部调用 `entry.off()`，`unregister(id)` 按 id 调用 `off()`，`apply()` 在 `registry.batch()` 内先注销旧组再注册新组，`dispose()` 幂等全量注销（专测 `packages/tui/src/slots-reactive.spec.tsx`：「生产 slots 响应式：register/unregister/onCleanup 与 A→B→A 热替换」，含坏插件回退）。`runtime-plugin-loader.tsx` 与 `slots-native.tsx` 是唯一允许直接 import 运行时插件 API 的**受控 seam**，已列入 `scripts/guard-architecture.mjs` 白名单；`slots-reactive.tsx` 经 `slots-native` 间接使用官方 API；6 个业务组件文件（slots/signal/virtual/hud/frame-state/backend）仍零直接 `@opentui` import。facade 的 string 槽位契约（`slots.ts` 的 `createSlotRegistry()`，IF-05）**保持不变**，官方 Solid slots（IF-03）作为受控 seam 并存，二者不冲突。D-04/O-11 原"延期"结论已由实测收敛为"本轮验证通过"。

使用 OpenTUI 官方 Solid slots（事实 API）：

```ts
// 生产路径经受控 seam 包装官方 API，业务模块不直接 import @opentui/solid
import { createSolidSlotRegistry, Slot, type SolidPlugin } from "./slots-native";
import { createReactiveSlotHost } from "./slots-reactive";

export type ZetaSlots = {
  header: undefined;
  footer: undefined;
  message: { message: AgentMessage };
  tool: { toolCall: ToolCall };
  editor: undefined;
  overlay: undefined;
};

const registry = createSolidSlotRegistry<CliRenderer, ZetaSlots, SlotContext>(renderer, {
  context: { agent, signals, theme },
});

// 生产宿主：注册/注销与热替换走 slots-reactive，官方 registry 只在 seam 内可见
export function createUiHost(renderer: CliRenderer, context: SlotContext) {
  return createReactiveSlotHost(renderer, context);
}
// disposer = host.register(plugin)（内部 entry.off()）；host.unregister(id) 按 id 注销；
// host.apply([...]) 批量 A→B→A；host.dispose() 幂等清理。
```

组件侧：

```tsx
<box>
  <Slot name="header" />
  <scrollbox>
    <For each={signals.messages()}>{(m) => <Slot name="message" props={{ message: m }} />}</For>
  </scrollbox>
  <Slot name="footer" />
</box>
```

**插件贡献方式**：

- `@zeta-agent/agent` 的 UI 插件（如工具渲染器、主题、状态栏）导出 `SolidPlugin<ZetaSlots, SlotContext>`；
- 它们由 `ctx.use(uiPluginComponent, config)` 加载；生产路径经 `slots-reactive.tsx` 的 `createReactiveSlotHost`：`register()` 返回 disposer（内部 `entry.off()`），`unregister(id)` 按 id 注销，`apply()` 在 `registry.batch()` 内先注销旧组再注册新组，`dispose()` 幂等全量注销；
- 热替换 UI 插件时：fiber 卸载 → disposer / `host.unregister`（`off()`）→ 新 fiber `host.register` / `host.apply` 注册；专测 `slots-reactive.spec.tsx` 覆盖 BASE→A→B→A→BASE 的 A→B→A 热替换与坏插件回退，OpenTUI 只重绘变化部分（chord 的"插件 CSS 与代码一起热替换"模式）。
- 运行时加载 TSX 插件需按官方文档引入 `@opentui/solid/runtime-plugin-support`，并配置 Bun 的 module map 与信任边界——这是 [framework §8](../framework/components.md#8-组件加载器与-hmr) HMR 与 OpenTUI 插件支持的交汇点，需实测。

**与 pi 的 `registerMessageRenderer/registerToolRenderer/registerMarkdownTransformer` 对应**：这些都变成 `Slot` 贡献；`setWidget/setFooter/setHeader/custom` 变成对应槽位名。pi 的"扩展可完全替换 editor"用 `editor` 槽位实现。


## 6 与 pi-tui 的对应关系

| pi-tui / coding-agent | zeta / OpenTUI | 说明 |
| --- | --- | --- |
| `Component.render(width): string[]` | Solid 组件 → OpenTUI renderable | 不再手写行数组 |
| `TuiMainScreen.doRender()` 行级差分 | OpenTUI core 的 cell 级更新 | 删除自研差分 |
| `Component.handleInput` | `useKeyboard()` / `usePaste()` | 官方 hooks |
| `invalidate()` | Solid signal 自动触发 | 无需手动失效 |
| `OverlayOptions/OverlayHandle` | `<Portal mount={renderer.root}>` | 官方特殊组件 |
| `SelectList` | `<select>` / `<tab_select>` | 官方组件 |
| `Editor` | `<input>` / `<textarea>` + 自定义 renderable | 可 `extend()` |
| `ExtensionUIContext.setWidget/setFooter/custom` | `Slot` 槽位 | 插件贡献 |
| `Theme`（JSON + schema） | `theme` 注册表 + `@zeta-agent/themes:registry` 插件（[plugin-system §4](./plugin-system.md#4-技能提示词主题插件)） | 主题本身是插件 |
| OKLCH/OKHSL 颜色工具 | OpenTUI 自带颜色；必要时保留工具函数 | 视 API 覆盖情况 |

**迁移注意**：pi 的 `StdinBuffer`、`keys.ts` 借鉴了 OpenTUI（MIT），迁移后直接使用官方实现，删除本地副本。


## 7 主题、语言与快捷键

- **主题**：`@zeta-agent/themes:registry` 插件提供主题对象；TUI 通过 `SlotContext.theme` 消费。切换主题 = `ctx.set(themeKey, newTheme)` → notify → 订阅组件更新（不重启 TUI fiber）。
- **语言/翻译**：chord 的 `Translations`/`LocaleChoice` 模式（[pi-baseline §3](../research/pi-baseline.md#3-earendil-workschord对象运行时与插件)），做成注册表插件；`formatTime/formatNumber` 保留为工具函数。
- **快捷键**：`useKeyboard` 订阅 + 插件注册的 keymap（`@zeta-agent/keymap:registry`，有序 coeffect——快捷键冲突需显式优先级）。pi 的 `KeybindingsManager`/`KeyId/matchesKey` 逻辑保留为纯函数，UI 层用 Solid hook 接入。


## 8 生命周期、清理与热替换

- `await render(() => <App />)` 在初始挂载后 resolve，**不返回 disposer**；若由我们创建 renderer，组件内用 `useRenderer()` 取得并在关闭时 `renderer.destroy()`（官方文档）。
- `renderer.destroy()` 会 dispose Solid root，触发 `onCleanup`——我们在 signal 桥与槽位注册处挂 `onCleanup(disposer)`，与 fiber 的逆一致。
- `render()` 传入已有 renderer 时，Solid 采用但**不取得所有权**；创建者负责销毁（官方文档）——CLI 的根 fiber 持有 renderer，卸载时销毁。
- 热替换 UI 插件：fiber dispose → 插件逆 → 槽位注销 → 新 fiber 注册 → OpenTUI 增量重绘。避免整屏重建。
- 失败：UI 插件求值失败 → `FAILED` fiber，旧 UI 槽位保留（closure rule 思想），不黑屏。


## 9 测试策略

用 OpenTUI 官方 `testRender`（无需真实终端）：

```ts
import { testRender } from "@opentui/solid";
import { expect, test } from "bun:test";

test("renders transcript", async () => {
  const setup = await testRender(() => <App api={fakeAgent()} />, { width: 80, height: 24 });
  try {
    await setup.renderOnce();
    expect(setup.captureCharFrame()).toContain("Hello");
  } finally {
    setup.renderer.destroy();
  }
});
```

覆盖：

1. **帧快照**：消息流、工具状态、状态栏、overlay；
2. **事件顺序**：构造交错的工具完成事件，断言 UI 与 pi 语义一致（完成顺序 vs 源码顺序）；
3. **插件槽位**：加载/卸载 UI 插件，断言槽位贡献出现/消失；
4. **热替换**：换主题/工具渲染插件，断言帧变化且无残留；
5. **键盘**：`useKeyboard` 事件触发命令；
6. **resize**：`onResize` 后布局正确。


## 10 无 TUI 的运行形态

print/json/rpc 模式（[framework-model/engineering §9](../architecture/engineering.md#9-运行形态cli-sdk-rpc-静默模式)、[plugin-system §10](./plugin-system.md#10-模式插件interactive-print-json-rpc)）**不加载 `@zeta-agent/tui`**：

- 只订阅 AgentEvent 输出文本/JSON；
- 不创建 renderer，不 preload Solid；
- 保证在无 TTY、CI、远程执行环境下完整可用。

这也让论文 Thm 80 的汇合测试可以在无 UI 的纯逻辑环境跑。


## 11 风险与开放问题

| 风险 | 缓解 |
| --- | --- |
| OpenTUI native 依赖跨平台/CI 不可用 | `testRender` 无终端测试；CI 用 `--print` 模式；native 不可用时测试标 skip（非 ASCII 降级后端）；文档标注平台矩阵 |
| Solid 与 fiber 生命周期双轨 | `onCleanup` 与 fiber 逆统一：UI 插件一律通过 fiber 加载，cleanup 即逆 |
| 运行时 TSX 插件加载复杂 | 已验证可行：Bun 下动态导入 TSX + 官方 `runtime-plugin-support` + Solid slots 均可用，封装于受控 seam（T-01/T-02）；pi 采用 jiti + 命令式 UI 的不同路线，仅作行为语义参考 |
| 槽位 API 版本变化（0.9.x） | 锁定 `@opentui/*` 同版本；封装在 `@zeta-agent/tui` 内，上层不直接依赖 |
| 主题/语言插件切换引发整树重绘 | 用 signal 精细更新；实测帧差异 |

**开放问题**：
- O-11（已收敛，T-01）：UI 插件允许运行时加载 TSX——实测 `loadRuntimePlugin` 动态导入 `.tsx` 插件并注入官方 Solid Slot 成功，热卸载与失败保留旧 UI 均通过；实现位于受控 seam，不影响 facade string 契约。
- O-12：是否保留 pi 的 alt-screen 模式？OpenTUI 的默认渲染模型不同，需实测决定；initial 只实现主屏幕模式。


## 12 交叉引用与验证

| 本文设计 | 上游依据 | 下游验证 |
| --- | --- | --- |
| AgentEvent → signal | [agent-framework §10](../agent-framework/state-and-events.md#10-事件协议与屏障语义) | 事件顺序测试 |
| 插件槽位 | OpenTUI 官方文档（[engineering §3.3](../architecture/engineering.md#33-opentui-与-solidjs)）、[plugin-system §2](./plugin-system.md#2-插件清单与分类) | 槽位热替换测试 |
| 与 pi-tui 对照 | [pi-baseline §6](../research/pi-baseline.md#6-earendil-workspi-tui自研差分渲染) | 功能清单覆盖 |
| fiber 生命周期承载 UI 插件 | [framework §7](../framework/core-semantics.md#7-生命周期状态机) | onCleanup = 逆 |
| 主题/语言注册表 | [plugin-system §4](./plugin-system.md#4-技能提示词主题插件) | 切换不重启测试 |
| 无 TUI 模式 | [framework-model/engineering §9](../architecture/engineering.md#9-运行形态cli-sdk-rpc-静默模式) | CI 冒烟 |
| 迁移阶段 | [08](../delivery/roadmap.md) | 阶段验收 |

## 13 pi 要素对照清单（T-13/T-14 执行阶段生成）

下表逐项核对 pi 交互式 TUI 的关键体验要素与 zeta 实现的对应关系（体验等价，非像素/API 级 1:1）。证据仅本地保留。

| pi 要素 | zeta 实现 | 达成 | 证据 |
| --- | --- | --- | --- |
| 消息流/流式增量 | `components/message.tsx` 就地更新，partial 快照在 await 前更新 | ✅ | T-05 frames.log / T-03 green.log |
| markdown/code 渲染 | `components/markdown.tsx` 投影 + `<code>`，tree-sitter 不可用时降级 | ✅ | T-05 frames.log |
| 工具盒三态+折叠 | `components/tool-box.tsx` running/done/error + 折叠控制器 | ✅ | T-06 frames.log |
| 行级/词级 diff | `components/diff-view.tsx` LCS 行级 + 词级标记 | ✅ | T-06 frames.log |
| thinking 折叠 | `components/thinking.tsx` 摘要/全文 | ✅ | T-06 frames.log |
| 编辑历史+草稿 | `editor-history.ts` IF-10，100 条+草稿 | ✅ | T-08 green.log |
| CJK/grapheme/kill-ring/undo/paste | `paste.ts` Intl.Segmenter + killRing + undoStack + bracketed paste 折叠 | ✅ | T-08 green.log |
| 文件/slash/provider 补全+防陈旧 | `completion.ts` IF-09，按来源 generation 守卫 | ✅ | T-09 green.log |
| 命令面板 | `command-palette.tsx` 过滤/选中 | ✅ | T-09 green.log |
| 三层键位+冲突检测 | `keymap.ts` IF-07，user>app>tui + KEYMAP_CONFLICT | ✅ | T-10 green.log |
| overlay 确认+resize | `components/overlay.tsx` + useTerminalDimensions 裁剪 | ✅ | T-10 green.log |
| 滚动跟随+状态边框 | `components/status-border.tsx` stickyScroll + working/retry/compaction/blocked | ✅ | T-07 frames.log |
| 主题 system/dark/light+热重载 | `theme.ts` IF-08，token 化、不重启 fiber | ✅ | T-11 frames.log |
| 状态栏+hud+OSC | `components/footer.tsx` + hud.ts + osc.ts（7501/9;4） | ✅ | T-12 frames.log |
| regular/fullscreen 双模式 | `dual-mode.ts` screenMode 映射，O-12 实测可行 | ✅ | T-12 dual-mode-spike.log |
| 运行时插件 UI 替换（万物皆插件） | `runtime-plugin-loader.tsx` + `slots-native.tsx` 受控 seam，closure rule | ✅ | T-01 green.log |
| 事件顺序不变量 | partial 在 await 前更新；工具完成顺序与 transcript 顺序解耦 | ✅ | T-03 green.log |
| CLI 共用 options | `apps/zeta-cli/src/tui-options.ts` source/commands/mode 契约 | ✅ | T-13 green.log |

**已知偏差/边界**（非阻塞）：
- pi 本身用 jiti + 命令式 `ctx.ui` + 自研 TUI，非 OpenTUI slots；zeta 的官方 Solid slots seam 是结合目标栈的自研设计，仅借鉴 pi 的行为语义（命令式替换 + 失败回退）。
- ~~词级 diff 为同位置改写的近似标记，未做完整词级 LCS~~ 已在第二轮深度复刻中升级为真正的词级 LCS（`diffWords`），并接入 `RichMessageList.diffs` seam。
- ~~markdown 在测试环境用纯文本投影、生产由 OpenTUI 原生渲染~~ 该表述与源码不符，已修正：`MarkdownContent` 正文始终用稳定投影，围栏代码块显示语言标签；OpenTUI 原生 `<markdown>` 在测试环境无 `syntaxStyle` 时渲染空白，`<code>` 需 `syntaxStyle` 才能类型正确地高亮，故本轮不启用原生渲染，避免空白/类型风险（详见第二轮范围方案文档）。

## 13.1 第二轮深度复刻（生产接线）增补

上一轮 §13 多项标注 ✅ 但生产路径未接线；第二轮已把下列能力真正接入 `renderTui()` 并用真实事件/键盘测试验证（证据仅本地保留）：

| 能力 | 本轮接线 | 证据 |
| --- | --- | --- |
| 编辑器交互（Enter 提交/Shift+Enter 换行/Ctrl+K kill/历史/yank/undo/paste） | `ZetaEditor` 用 useKeyboard/usePaste 接 `createEditorState`；Ctrl+K 从 overlay 归还编辑器 | editor-wiring.spec / runtime-keymap.spec |
| overlay 闭环 | Ctrl+G 打开、Enter 确认、Esc 取消 | runtime-keymap.spec |
| 真实状态栏 | `FooterBridge` 订阅 signals，status/statusMessage 来自事件，budget 由消息数估算；修复响应式 prop 被缓存的 bug | footer-bridge.spec |
| 主题切换 | `ThemeProvider`/`useTheme` 消费 `options.theme`，token 色接入组件，热切换不重建 | theme-context.spec |
| OSC 上报 | `createOscBridge` 把 status/messages 桥接到 OSC 7501/9;4，退出复位 | osc.spec |
| thinking 折叠 | Ctrl+T 展开/收起全文 | thinking.spec |
| 命令面板 | Ctrl+P 打开，搜索/导航/执行；`RuntimeTuiOptions.commandList` | command-palette.spec / runtime-keymap.spec |
| 生产插件槽位（万物皆插件） | `useZetaSlots` 经 slots-native seam 挂官方 Solid slots，插件可 replace footer 等；`RuntimeTuiOptions.plugins` | runtime-plugin-integration.spec |
| headless 配置诊断 | 缺 ZETA_BASE_URL 等变量时 stderr 明确提示，stdout 零回归 | config.spec / 本地 fake SSE 端到端 |

- headless/print/json/rpc 三模式第二轮回回归均 exit 0。
- 已知边界（非阻塞）：完整 markdown 结构化渲染（列表/表格/链接/LaTeX/mermaid）与鼠标文本选择、全屏搜索、follow-up 队列属第二阶段候选；pi 的 jiti+命令式路线与 zeta 的声明式路线无法 API 级 1:1。

## 13.2 第三轮：全屏 TUI 与对话流 1:1 复刻（2026-11-22）

本轮针对「工具调用显示、思考内容显示、候选命令显示、斜杠命令功能、全屏覆盖并在退出后恢复终端」做直接复刻，主要落点：

| 能力 | 实现 | 验证 |
| --- | --- | --- |
| 全屏备用屏真正生效 | `renderTui()` 显式 `await renderer.setupTerminal()`；`screenMode: "alternate-screen"`；`exitOnCtrlC: false`、Kitty 键盘、鼠标 | PTY 端到端：输出含 `\x1b[?1049h` 与退出时 `\x1b[?1049l`，exit 0，光标/键盘协议复位 |
| 退出恢复命令行与历史 | `destroy()` → `await renderer.closed`；raw mode、括号粘贴、Kitty、鼠标模式由 renderer 复位 | 同上；`process.exit` 前等待关闭完成 |
| 单一对话时间线 | `timeline.ts`：`AgentEvent` → 用户/助手/工具/提示条目，按发生顺序内联；流式 `message_update` 就地更新 | `timeline.spec.ts`；`transcript.visual.spec.tsx` 顺序断言 |
| 工具调用内联显示 | `components/transcript.tsx` 按时间线渲染工具块；`tool-view.ts` 逐工具标题/预览/折叠提示/耗时 | read 折叠不显示内容、bash 末 5 行、edit 完整 diff、write 前 10 行；工具块成功背景 `toolSuccessBg` |
| 思考内容 | 助手消息内联；默认展开灰色斜体思考正文，`Ctrl+T` 折叠为 `Thinking...`（与目标 UI 的 `hideThinkingBlock=false` 对齐） | `transcript.visual.spec.tsx`（默认展开 + Ctrl+T 折叠） |
| 系统提示词 | `createAgent` 自动注入 cwd/platform/date/工具清单/行为准则；只进入请求不写入 transcript；支持 `systemPrompt` 覆盖 | `facade.system-prompt.spec.ts`；PTY 端到端 `firstSystem: true` |
| 候选命令列表 | 编辑器下边框之后展开；`→ ` 选中、两列 label/描述、`(n/total)`；`↑/↓`、Tab 应用（光标停在命令末尾）、Enter 应用并提交、Esc 关闭 | `editor-autocomplete.spec.tsx`（含 Tab 后继续输入） |
| 斜杠命令 | 命令目录（help/clear/new/model/theme/settings/compact/export/quit + 扩展命令）；本地命令真正执行；其余交宿主处理器 | 本地命令、选择器联动；命令面板 |
| 原生工具调用 | provider 解析 OpenAI `tool_calls`、Anthropic `tool_use`、Google `functionCall`；facade 自动续跑消费工具结果；工具 schema 随请求发送 | `facade.native-tools.spec.ts`（两轮：read → 最终回答） |
| 推理流 | provider 解析 `reasoning_content`/`reasoning`/`thinking_delta`/Google `thought`，写入 `message.thinking` 并随流式快照更新 | `facade.native-tools.spec.ts`、PTY 端到端（屏幕出现 `Thinking...`） |
| 键位对齐 | Esc 中止；Ctrl+C 清空（空输入 500ms 内双击退出）；Ctrl+D 退出；Ctrl+L 模型；Ctrl+O 工具展开；Ctrl+T 思考展开；↑/↓ 历史 | `runtime-keymap.spec.tsx` |
| 主题对齐 | dark/light 采用目标 UI 的 OKHSL 取色（accent 紫、blueBg 蓝灰、tool* 背景等） | `theme-context.spec.tsx`、`transcript.visual.spec.tsx` 背景断言 |
| Markdown 稳定投影 | 标题/列表/引用/代码块/分隔线/行内代码/链接；标识符下划线不再被误判为斜体 | `markdown-blocks.spec.ts` |

**仍属边界（未在本轮声称 1:1）**：

- 图片内联渲染（Kitty/iTerm2）与 LaTeX/mermaid；
- 语法高亮（当前代码块为单色投影）；
- 鼠标点击单个工具/思考展开（仅全局 Ctrl+O / Ctrl+T）；
- 会话持久化、`/resume`、`/tree`、`/fork` 的完整交互；
- 退出时把最终 transcript 重新打印到主屏幕（目标 UI 默认行为；当前只恢复到进入前的屏幕，保持 shell 历史干净）；
- 真实 bash 隔离执行后端（默认后端仍为空执行）。

**返回索引**：[00 索引与交叉验证](../README.md)


## 文档关系

| 关系 | 文档 |
| --- | --- |
| 所属目录索引 | [./README.md](./README.md) |
| 全局索引 | [总索引](../README.md) |
| 事实来源 | [事实登记与交叉验证矩阵](../architecture/fact-registry.md) |
