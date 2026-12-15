# TUI 设计（OpenTUI 与 SolidJS）

> **文档定位**：TUI 由 OpenTUI + SolidJS 实现；交互 TUI 经 `renderTui()` 用官方 `render()` 在终端原生绘制。系统公开稳定的 `RendererBackend` 契约与 `createTui({ backend })` 注入点，用户可按同一契约注入自带后端；仓库只发布 OpenTUI 实现。facade string 槽位契约与官方 Solid slots 并存于受控 seam。
> **范围**：OpenTUI 与 SolidJS 的 TUI 契约、槽位、主题、快捷键与无 TUI 运行形态。
> **所属索引**：[本目录索引](./README.md) · [总索引](../README.md)
> **事实基线**：设计结论以 [事实登记](../architecture/fact-registry.md) 为准。

## 目录

- [1 定位与替换目标](#1-定位与替换目标)
- [2 OpenTUI Solid 事实基础](#2-opentui-solid-事实基础)
- [3 架构：renderer / signal 桥 / 插件槽位](#3-架构renderer-signal-桥-插件槽位)
- [4 AgentEvent → Solid signal 映射](#4-agentevent-solid-signal-映射)
- [5 插件 UI 槽位](#5-插件-ui-槽位)
- [6 渲染模型映射](#6-渲染模型映射)
- [7 主题、语言与快捷键](#7-主题语言与快捷键)
- [8 生命周期、清理与热替换](#8-生命周期清理与热替换)
- [9 测试策略](#9-测试策略)
- [10 无 TUI 的运行形态](#10-无-tui-的运行形态)
- [11 风险与设计边界](#11-风险与设计边界)
- [12 交叉引用与事实基线](#12-交叉引用与事实基线)
- [13 交互要素契约](#13-交互要素契约)

## 1 定位与替换目标

系统以 OpenTUI 与 SolidJS 作为 TUI 实现：组件渲染、输入处理与失效通知由终端渲染核心承担，扩展通过槽位贡献或替换 UI 片段。

采用该栈的收益：

- 差分渲染由 OpenTUI 的 Zig 原生核心完成（只更新变化的 cell），我们不再维护 `doRender()` 的 600 行差分逻辑；
- Solid 的细粒度响应式承担值级更新（FRP/signals），**组件级生命周期语义**仍由 fiber 管理；
- OpenTUI 自带 **Solid plugin slots**（`createSolidSlotRegistry` / `Slot` / `createSlot` / `SolidPlugin`），与"万物皆插件"直接契合。


## 2 OpenTUI Solid 事实基础

TUI 依赖的公开 API 契约事实基础（版本以根 `package.json` 为准；工程侧索引见 [engineering §3.3](../architecture/engineering.md#33-opentui-与-solidjs)）：

| 事实 | 说明 |
| --- | --- |
| `@opentui/solid`（版本以根 `package.json` 为准） | `solid-js` peer 约束见该包清单，安全基线建议 ≥1.9.16（Seroval 安全公告，见 engineering §3.4） |
| `@opentui/keymap` | 分层键位库；业务模块只经 `keymap-seam.ts` 接入，不直接 import |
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

- **渲染实现**：`OpenTuiBackend` 为默认实现；OpenTUI 原生调用集中在 `backend-opentui.tsx`（`testRender`）与 `runtime.tsx`（`renderTui`），三条渲染路径如下。
- **seam 面向用户**：需要替换渲染的用户可经 `createTui({ backend })` 注入自带后端，遵循同一契约即可替换；仓库不发布替代实现。
- **共享契约测试**：`backendContractTests(factory)` 对任意后端跑同一组断言（定宽定高、帧快照稳定、destroy 幂等），只用 `FrameState` 抽象不引用 OpenTUI 类型。
- **渲染路径（三条）**：
  - `OpenTuiBackend.render(frame)`：**无终端环境下的稳定字符串快照投影**——对 `FrameState.lines/hud` 做定宽裁剪/补齐后 `join("\n")` 得到 `Frame.snapshot`，**不调用任何 OpenTUI/native API**。供快照断言与无 TTY 场景使用，不声称是原生渲染。
  - `OpenTuiBackend.testRender(node)`：包装 `@opentui/solid` 官方 `testRender`（`renderOnce` → `captureCharFrame` → `renderer.destroy`），用于真实帧快照稳定性测试。
  - `renderTui(options)`：OpenTUI 官方 `render()` + 自建 `CliRenderer` + Solid signal + `<box>/<scrollbox>/<text>/<input>` 终端原生绘制；返回 `RuntimeTuiHandle`（`appendMessage` / `waitForExit` / `destroy`）。CLI 交互 TUI 走此路径。
- **边界**：业务组件（`slots/signal/virtual/hud/frame-state/backend`）零直接 import `@opentui/solid`，由 `scripts/guard-architecture.mjs` 静态守护。键位库 `@opentui/keymap` 仅允许在受控 seam `keymap-seam.ts` 与其契约测试 `keymap-seam.spec.ts` 中直接 import。运行时插件 API（`@opentui/core/runtime-plugin`、`@opentui/solid/runtime-plugin-support`）仅允许在受控 seam 文件 `runtime-plugin-loader.tsx`/`slots-native.tsx` 中直接 import，由 `scripts/guard-architecture.mjs` 守护。

## 4 AgentEvent → Solid signal 映射

保持事件顺序语义（[agent-framework §10](../agent-framework/state-and-events.md#10-事件协议与屏障语义)）是硬约束：signal 更新必须发生在 `await` listener 之前或之内，不能把异步消费者甩在后面。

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

- `message_update` 携带 partial 快照（流式增量事件），Solid 用 `setStreaming(event.message)` 触发精细更新，OpenTUI core 只重绘变化 cell。
- 工具事件按**完成顺序**更新 signal，但已落盘的 toolResult 消息按源码顺序（agent-core 保证）。
- 订阅 disposer 挂 `onCleanup`——TUI 卸载时不留 listener（对应 fiber 逆）。


## 5 插件 UI 槽位

> **槽位契约**：系统同时提供 facade 的 string 槽位注册表（`slots.ts` 的 `createSlotRegistry()`）与官方 Solid slots（`createSolidSlotRegistry` / `createSlot` / `Slot`），二者并存且不冲突。运行时 TSX 插件经受控 seam（`runtime-plugin-loader.tsx` / `slots-native.tsx`）加载：插件注册后槽位可见，卸载后逆注销并恢复原 UI，求值失败时保留旧槽位（closure rule）。业务组件零直接依赖运行时插件 API，seam 是唯一入口；facade 的 string 槽位契约保持不变。

使用 OpenTUI 官方 Solid slots（事实 API）：

```ts
import { createSolidSlotRegistry, Slot, type SolidPlugin } from "@opentui/solid";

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

export function registerUiPlugin(plugin: SolidPlugin<ZetaSlots, SlotContext>) {
  registry.register(plugin);
  return () => registry.unregister?.(plugin);  // 逆：若官方 API 支持；否则用 fiber dispose 管理
}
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
- 它们由 `ctx.use(uiPluginComponent, config)` 加载，fiber 的 `apply` 中调用 `registry.register()` 并 `yield` 逆（unregister）；
- 热替换 UI 插件时：fiber 卸载 → 逆注销槽位 → 新 fiber 注册新槽位；OpenTUI 只重绘变化部分（插件 CSS 与代码一起热替换的语义）。
- 运行时加载 TSX 插件经 `@opentui/solid/runtime-plugin-support` 接入，并配置 Bun 的 module map 与信任边界——这是 [framework §8](../framework/components.md#8-组件加载器与-hmr) 的 HMR 契约与 OpenTUI 插件支持的交汇点。

**UI 贡献映射**：消息渲染器、工具渲染器与 Markdown 变换器都是 `Slot` 贡献；`setWidget/setFooter/setHeader/custom` 对应槽位名；`editor` 槽位允许完全替换编辑器。


## 6 渲染模型映射

| 命令式组件模型 | zeta / OpenTUI | 说明 |
| --- | --- | --- |
| `Component.render(width): string[]` | Solid 组件 → OpenTUI renderable | 不手写行数组 |
| `TuiMainScreen.doRender()` 行级差分 | OpenTUI core 的 cell 级更新 | 差分由核心承担 |
| `Component.handleInput` | `useKeyboard()` / `usePaste()` | 官方 hooks |
| `invalidate()` | Solid signal 自动触发 | 无需手动失效 |
| `OverlayOptions/OverlayHandle` | `<Portal mount={renderer.root}>` | 官方特殊组件 |
| `SelectList` | `<select>` / `<tab_select>` | 官方组件 |
| `Editor` | `<input>` / `<textarea>` + 自定义 renderable | 可 `extend()` |
| `ExtensionUIContext.setWidget/setFooter/custom` | `Slot` 槽位 | 插件贡献 |
| `Theme`（JSON + schema） | `theme` 注册表 + `@zeta-agent/themes:registry` 插件（[plugin-system §4](./plugin-system.md#4-技能提示词主题插件)） | 主题本身是插件 |
| OKLCH/OKHSL 颜色工具 | OpenTUI 自带颜色；必要时保留工具函数 | 视 API 覆盖情况 |

**键盘与粘贴**：直接使用官方输入实现，不保留本地副本。


## 7 主题、语言与快捷键

- **主题**：`@zeta-agent/themes:registry` 插件提供主题对象；TUI 通过 `SlotContext.theme` 消费。切换主题 = `ctx.set(themeKey, newTheme)` → notify → 订阅组件更新（不重启 TUI fiber）。
- **语言/翻译**：由 `Translations`/`LocaleChoice` 注册表插件提供；`formatTime/formatNumber` 保留为工具函数。
- **快捷键**：`useKeyboard` 订阅 + 插件注册的 keymap（`@zeta-agent/keymap:registry`，有序 coeffect——快捷键冲突需显式优先级）。`KeybindingsManager`/`KeyId/matchesKey` 逻辑保留为纯函数，UI 层用 Solid hook 接入。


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
2. **事件顺序**：构造交错的工具完成事件，断言 UI 事件顺序语义一致（完成顺序 vs 源码顺序）；
3. **插件槽位**：加载/卸载 UI 插件，断言槽位贡献出现/消失；
4. **热替换**：换主题/工具渲染插件，断言帧变化且无残留；
5. **键盘**：`useKeyboard` 事件触发命令；
6. **resize**：`onResize` 后布局正确。


## 10 无 TUI 的运行形态

print/json/rpc 模式（[framework-model/engineering §9](../architecture/engineering.md#9-运行形态cli-sdk-rpc-静默模式)、[plugin-system §10](./plugin-system.md#10-模式插件interactive-print-json-rpc)）**不加载 `@zeta-agent/tui`**：

- 只订阅 AgentEvent 输出文本/JSON；
- 不创建 renderer，不 preload Solid；
- 保证在无 TTY、CI、远程执行环境下完整可用。

这也让汇合性测试可以在无 UI 的纯逻辑环境跑。


## 11 风险与设计边界

| 风险 | 缓解 |
| --- | --- |
| OpenTUI native 依赖跨平台差异 | `testRender` 提供无终端测试路径；`--print` 模式可在无终端环境运行；平台差异由平台门禁覆盖 |
| Solid 与 fiber 生命周期双轨 | `onCleanup` 与 fiber 逆统一：UI 插件一律通过 fiber 加载，cleanup 即逆 |
| 运行时 TSX 插件加载复杂 | 经受控 seam 封装：Bun 动态导入 TSX + 官方 `runtime-plugin-support` + Solid slots，遵循同一槽位契约 |
| 槽位 API 版本变化（0.9.x） | 锁定 `@opentui/*` 同版本；封装在 `@zeta-agent/tui` 内，上层不直接依赖 |
| 主题/语言插件切换引发整树重绘 | 用 signal 精细更新，帧差异可核验 |

**设计边界**：
- 运行时 TSX 插件：系统允许经受控 seam 动态加载 `.tsx` 插件并注入官方 Solid Slot；热卸载恢复与失败保留旧 UI 由槽位契约保证，不影响 facade string 契约。
- 屏幕模式：系统提供主屏幕模式与全屏备用屏模式，退出时复位终端状态与命令行。


## 12 交叉引用与事实基线

| 本文设计契约 | 依据（保留文档） | 验证方式 |
| --- | --- | --- |
| AgentEvent → signal | [agent-framework §10](../agent-framework/state-and-events.md#10-事件协议与屏障语义) | 事件顺序测试 |
| 插件槽位 | [engineering §3.3](../architecture/engineering.md#33-opentui-与-solidjs)、[plugin-system §2](./plugin-system.md#2-插件清单与分类) | 槽位热替换 |
| 渲染差分契约 | [engineering §3.3](../architecture/engineering.md#33-opentui-与-solidjs) | 帧快照断言 |
| fiber 生命周期承载 UI 插件 | [framework §7](../framework/core-semantics.md#7-生命周期状态机) | onCleanup = 逆 |
| 主题/语言注册表 | [plugin-system §4](./plugin-system.md#4-技能提示词主题插件) | 切换不重启 |
| 无 TUI 模式 | [framework-model/engineering §9](../architecture/engineering.md#9-运行形态cli-sdk-rpc-静默模式) | 无头冒烟 |
| 事实基线 | [事实登记](../architecture/fact-registry.md) | 设计结论可核验 |

## 13 交互要素契约

交互 TUI 提供以下最终要素；这是体验契约，不承诺与任何既有界面像素级或 API 级一致。

| 要素 | 契约 |
| --- | --- |
| 消息流 | 助手消息就地更新，partial 快照在 `await` 前写入；工具结果按 transcript 顺序落盘 |
| Markdown / 代码 | `MarkdownContent` 使用稳定投影，围栏代码块显示语言标签；代码高亮需 `syntaxStyle`，未配置时保持单色投影 |
| 工具显示 | running/done/error 三态与折叠；read 折叠不显示内容，bash 显示末 5 行，edit 显示完整 diff，write 显示前 10 行 |
| 行级/词级 diff | 行级 LCS + 词级标记（`diffWords`） |
| 思考内容 | 助手消息内联，默认展开；`Ctrl+T` 折叠为 `Thinking...` |
| 编辑与输入 | 提交/换行/kill/历史/yank/undo/paste；Intl.Segmenter 处理 CJK 与 grapheme |
| 补全与命令面板 | 文件/slash/provider 补全按来源 generation 守卫；命令面板支持过滤、导航、执行 |
| 键位 | 三层键位 user>app>tui，冲突显式报错；Esc 中止、Ctrl+C 清空、Ctrl+D 退出、Ctrl+L 模型、Ctrl+O 工具展开、Ctrl+T 思考展开 |
| overlay 与 resize | overlay 确认/取消；尺寸变化时按终端维度裁剪 |
| 滚动与状态边框 | 滚动跟随，working/retry/compaction/blocked 状态边框 |
| 主题 | system/dark/light，token 化，热切换不重建 fiber |
| 状态栏 / hud / OSC | 状态来自事件，预算按消息数估算；OSC 7501/9;4 上报，退出复位 |
| 屏幕模式 | 主屏幕与全屏备用屏；退出时复位 raw mode、括号粘贴、键盘与鼠标协议 |
| 单一对话时间线 | `AgentEvent` → 用户/助手/工具/提示条目按发生顺序内联 |
| 系统提示词 | 自动注入 cwd/platform/date/工具清单/行为准则；只进入请求，不写入 transcript；可覆盖 |
| 候选命令 | 编辑器下边框之后展开，两列 label/描述，`↑/↓` 导航、Tab/Enter 应用、Esc 关闭 |
| 斜杠命令 | help/clear/new/model/theme/settings/compact/export/quit 及扩展命令；本地命令直接执行，其余交宿主 |
| 原生工具调用 | provider 解析 `tool_calls`/`tool_use`/`functionCall` 形式；facade 自动续跑消费结果 |
| 推理流 | provider 解析 `reasoning_content`/`reasoning`/`thinking_delta`/`thought` 增量，写入 `message.thinking` |
| 运行时插件槽位 | 插件经受控 seam 替换 footer 等槽位，失败保留旧 UI |
| 反馈与时序 | 短暂提示单条排他、默认 5000ms、悬停保留剩余；通知默认关闭且只在失焦发送；中断二次确认 5000ms；启动加载延迟 500ms 出现且至少保留 3000ms；关闭动画显示静态省略号 |
| 平台差异 | 三平台同一套默认键位，修饰键按平台命名；Windows 禁用挂起并默认手动复制；CJK 宽度三平台一致；鼠标上报默认开启、可关闭 |
| CLI 共用 options | source/commands/mode 契约由 CLI 与 TUI 共用 |

**最终边界**：
- 图片内联渲染、LaTeX/mermaid、语法高亮、鼠标点击单个工具/思考展开、会话持久化与 `/resume` `/tree` `/fork` 的完整交互、退出时把最终 transcript 重打印到主屏幕、真实 bash 隔离执行后端——这些不是默认 TUI 契约的一部分；需要时由宿主或扩展提供。

**返回索引**：[总索引](../README.md)


## 文档关系

| 关系 | 文档 |
| --- | --- |
| 所属目录索引 | [./README.md](./README.md) |
| 全局索引 | [总索引](../README.md) |
| 事实来源 | [事实登记与交叉验证矩阵](../architecture/fact-registry.md) |
