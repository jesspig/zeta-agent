# 运行时：API、插件管线与 loop

> **文档定位**：运行时：公开 API、插件管线与 loop 的最终契约。
> **所属索引**：[本目录索引](./README.md) · [总索引](../README.md)
> **契约依据**：[事实登记](../architecture/fact-registry.md)。

## 目录

- [3 公开 API](#3-公开-api)
- [4 AgentPlugin 管线](#4-agentplugin-管线)
- [5 Agent loop 作为 effect iterator](#5-agent-loop-作为-effect-iterator)
- [6 取消与中断](#6-取消与中断)

## 3 公开 API

### 3.1 事件协议（10 种事件）

```ts
export type AgentEvent =
  | { type: "agent_start" }
  | { type: "agent_end"; messages: AgentMessage[] }
  | { type: "turn_start" }
  | { type: "turn_end"; message: AgentMessage; toolResults: ToolResultMessage[] }
  | { type: "message_start"; message: AgentMessage }
  | { type: "message_update"; message: AgentMessage; assistantMessageEvent: AssistantMessageEvent }
  | { type: "message_end"; message: AgentMessage }
  | { type: "tool_execution_start"; toolCallId: string; toolName: string; args: unknown }
  | { type: "tool_execution_update"; toolCallId: string; toolName: string; args: unknown; partialResult: unknown }
  | { type: "tool_execution_end"; toolCallId: string; toolName: string; result: unknown; isError: boolean; durationMs?: number };
```

> **派发契约**：**agent runtime 固定串行派发**——`createEventStream().dispatch` 按 listener 注册顺序逐个 `await`，`AgentEvent` 不携带 `DispatchMode` 字段，`agent_end` 后 `waitForIdle` 等待全部 listener 完成。这是不可配置的确定性屏障语义。
>
> **五模式的边界**：`DispatchMode = 'emit'|'parallel'|'serial'|'bail'|'waterfall'` 仅由通用事件组件提供；它**不是 agent 运行时的契约**，不接线到 `AgentEvent` 派发。
>
> **通用事件组件的静态约束**：派发模式通过 `interface Events` 的 TypeScript 声明合并声明，并以类型测试固定；`parallel` 模式用 `Promise.allSettled` 聚合为 `AggregateError`，不用 `Promise.all`。`AgentEvent` 不支持 `@mode` 或 `DispatchMode` 字段。

两条顺序契约：

- `tool_execution_end` 按**完成顺序** emit；toolResult 消息与 `turn_end.toolResults` 按 **assistant 源码顺序**落盘。
- assistant `message_end` 是工具 preflight 前的屏障。

### 3.2 状态

```ts
export interface AgentState {
  readonly systemPrompt: string;                 // 由 transcript system 消息回放
  model: Model<Api>;
  thinkingLevel: ThinkingLevel;
  tools: AgentTool<any>[];                       // 赋值 slice() 拷贝
  messages: AgentMessage[];                      // 赋值 slice() 拷贝
  readonly isStreaming: boolean;
  readonly streamingMessage?: AgentMessage;
  readonly pendingToolCalls: ReadonlySet<string>;
  readonly errorMessage?: string;
}
```

`CustomAgentMessages` 提供声明合并扩展；`AgentMessage = Message | CustomAgentMessages[keyof ...]`。

### 3.3 工具

```ts
export interface AgentTool<P extends object = object, D = any> extends Tool<P> {
  label: string;
  prepareArguments?: (args: unknown) => Static<P>;
  outputSchema?: object;                         // 机器可读、不发模型
  execute(id: string, params: Static<P>, signal?: AbortSignal, onUpdate?: (r: D) => void): Promise<AgentToolResult<D>>;
  replay?: "never" | "safe";                     // 交给持久化插件的语义钩子
  executionMode?: "sequential" | "parallel";
  exposure?: "direct" | "model-only" | "codemode" | "deferred" | "hidden"; // 工具暴露级别
  namespace?: string;
  defaultActive?: boolean;
}
```

`AgentToolResult` 的契约为 `content/details/structuredContent?/usage?/isError?/terminate?`。参数类型通过 `Static<P>` 推导，不绑定具体 schema 库。

### 3.4 Agent 类与插件

```ts
export class Agent {
  readonly state: AgentState;
  readonly plugins: AgentPluginManager;           // 有序插件管线
  subscribe(listener: (event: AgentEvent, signal?: AbortSignal) => void | Promise<void>): () => void;
  prompt(messages: AgentMessage[] | string, signal?: AbortSignal): Promise<AgentMessage[]>;
  continue(signal?: AbortSignal): Promise<AgentMessage[]>;
  steer(messages: AgentMessage[]): void;          // QueueMode
  followUp(messages: AgentMessage[]): void;
  abort(): void;
  waitForIdle(): Promise<void>;
  reset(): void;
}

export interface AgentPlugin {
  readonly kind: "AgentPlugin";
  readonly name: string;
  readonly version?: string;
  readonly contributions: readonly PluginContribution[]; // 声明式装配入口：core 只读此数组
  install(): Disposer;                                  // 生命周期 disposer，无参数（不接收 api）
}

export interface BeforeToolCallOptions {
  readonly priority?: number;              // 默认 100，数值升序
  readonly before?: readonly string[];     // 必须先执行的条目名，参与拓扑排序与环检测
}

export interface AgentPluginApi {
  registerTool(tool: AgentTool<any>): () => void;
  onEvent(handler: (event: AgentEvent, signal?: AbortSignal) => void | Promise<void>): () => void;
  addConverter(fn: Converter): () => void;
  addContextTransform(fn: ContextTransform): () => void;
  addBeforeToolCall(fn: BeforeHook, options?: BeforeToolCallOptions): () => void;
  addAfterToolCall(fn: AfterHook): () => void;
  addTurnBoundary(fn: FinishTurn): () => void;
  addPrepareRequest(fn: PrepareRequest): () => void;
  addPrepareNextTurn(fn: PrepareNextTurn): () => void;
  provideSteering(source: QueueSource): () => void;
  provideFollowUp(source: QueueSource): () => void;
  provideStreamFn(fn: StreamFn): () => void;
  declareToolLoadout(tools: AgentTool<any>[]): void; // 对齐 transcript 声明
  useContext(): CoreContextLike | undefined;        // 注入的 ctx（若有）
  readonly events: EventBus;                        // 插件间共享事件总线

  // 安全与可观测能力契约
  capabilities(): Capabilities;                     // 能力探测：关键层退化即 FAILED
  onEffect(handler: (meta: EffectMeta) => void): () => void;  // effect 元树 → span
  addRedactor(rule: RedactRule): () => void;         // 源头脱敏
}

export interface Capabilities {
  isolation: LayerState; seccomp: LayerState; fsConfinement: LayerState;
  auditSink: LayerState; egressDefaultDeny: LayerState;
}
type LayerState = 'active' | 'degraded' | 'unsupported' | 'disabled';
```

> **装配契约**：`AgentPlugin.install(): Disposer` **无参数**，只提供生命周期逆操作；装配时**只遍历 `plugin.contributions`**（tool/hook 等声明式贡献），从不调用 `install`。因此**声明式 `contributions` 是唯一装配路径**，`install()` 仅为生命周期 disposer 钩子；`AgentPluginApi` 是 `createAgent` 在装配时对外提供的 hook 表面，不由 `install` 接收。
>
> `defineServicePlugin` 是 `AgentPlugin` 的便利构造器，产出声明式 `contributions`；`capabilities()/onEffect()/addRedactor()` 由上述 `AgentPluginApi` 提供，默认实现为 no-op/`active`，由 `@zeta-agent/framework` 的对应组件（health/observability/security）在 facade 层提供。能力探测与观测不要求插件深入内核。

**每个注册都返回 disposer**：插件卸载时按 LIFO 撤销它的全部注册。若上层注入了 `ctx`，插件可用 `ctx.effect` 把这些注册纳入 fiber 生命周期，实现插件热重载；注入 `ctx` 时 `install()` 返回的 disposer 自动纳入 `ctx.effect` 的逆，未注入时由调用方负责撤销。


## 4 AgentPlugin 管线

### 4.1 有序 hook 链

`AgentPluginManager` 维护**按声明顺序排列的 hook 数组**，`runLoop` 只调用组合后的集合：

```ts
type HookChain<T> = {
  add(fn: T, priority?: number): Disposer;          // priority 决定顺序，默认注册序
  run(input: Input, signal?: AbortSignal): Promise<Input>;  // 依次 await
};
```

规则：

1. **顺序确定**：`priority` 数值升序（默认 100），同值按注册顺序；`before` 声明参与拓扑排序，成环时环内条目 FAILED 且不影响其他条目；组合结果可打印为插件名列表。
2. **await 屏障**：每个 hook 都 `await`，与事件 listener 的屏障语义一致。
3. **no-throw 契约**：普通 hook 返回安全回退值而非抛错；抛错被归一化并产生 `isError` 事件。工具钩子链采用 **fail-closed**：链内错误原样上抛，不回退到字段赋值兜底，由调用方终止该次调用。
4. **可逆**：每个 `add` 返回 disposer，按 LIFO 撤销。
5. **字段赋值归一化**：`agent.prepareRequest = fn` 等赋值形式在内部转换为名为 `legacy:<field>` 的插件（优先级最低），与声明式管线共用一条执行路径。

系统的决策面提供三种动作：`reasoning`（继续推理）、`acting`（执行工具）、`exit`（终止）；决策瀑布按注册顺序调用 hook，每个 hook 只能通过 `next` 推进一次，重复推进即错误。

### 4.2 与 fiber 的关系

插件可以作为 fiber 安装：

```ts
const fiber = ctx.use(agentPluginComponent, { plugin: myPlugin, agent });
// fiber.apply 中：api.registerTool(...) → yield 逆；ctx.effect 自动跟踪
```

热重载工具、权限、提示词插件与热重载普通组件使用同一套机制（[framework §7](../framework/core-semantics.md#7-生命周期状态机)）：扩展统一为 `AgentPlugin` + fiber。


## 5 Agent loop 作为 effect iterator

### 5.1 映射

effect iterator 模型 `ℑΓ = Γ → Γ × (Γ→Γ) × Maybe(ℑ)` 在 agent 里对应：

| 模型概念 | agent 对应 |
| --- | --- |
| 一次迭代 | 一个 turn（或一次工具调用） |
| 正向变换 `f` | 向 transcript 追加消息、更新 state |
| 产出的逆 `g` | 撤销该 turn 的状态变更（用于回滚/重试） |
| 续延 `Just(i′)` | 下一轮（有工具调用 / steering / follow-up） |
| `Nothing` | `{action:"end"}` 或硬退出 |
| guard / 迭代边界 | `AbortSignal` 与"target 稳定性检查" |

**边界**：transcript 与工具副作用不可物理回滚；因此逆操作只撤销**框架内部状态**（pendingToolCalls、streamingMessage、临时 tool loadout），不撤销已发射的 AssistantMessage 或工具外部副作用。外部副作用按 [plugin-system §6](../agent/plugin-system.md#6-工具副作用的边界分类) 处理。

### 5.2 runLoop 顺序

```ts
async function* agentIterator(input: AgentInput, api: AgentPluginApi): EffectIterator {
  let lastCompletedTurn;
  let explicitContinuation = false;
  let pending = [...(await api.pollSteering())];
  while (true) {
    while (hasMoreToolCalls || pending.length) {
      if (lastCompletedTurn) {
        const update = await api.prepareNextTurn(lastCompletedTurn);  // 插件链
        apply(update);
        pending.push(...(await api.pollSteering()));                  // 再轮询一次
        emit({ type: "turn_start" });
      }
      for (const msg of declareToolChanges([...prepared, ...pending])) {
        emit({ type: "message_start", message: msg });
        emit({ type: "message_end", message: msg });
        appendToTranscript(msg);
      }
      pending = [];
      const request = await api.prepareRequest(buildRequest(), signal); // 不轮询队列
      const assistant = await streamAssistantResponse(request, signal); // 映射事件
      if (assistant.stopReason === "error" || assistant.stopReason === "aborted") {              // 硬退出
        const decision = await api.finishTurn(turn, signal);
        emit({ type: "turn_end", ... }); emit({ type: "agent_end", messages }); return;
      }
      const toolCalls = assistant.content.filter(c => c.type === "toolCall");
      const results = assistant.stopReason === "length"
        ? failAll(toolCalls)                                            // 截断一律不执行
        : await executeToolCalls(toolCalls, api, signal);
      appendToolResultsInSourceOrder(results);                          // 与完成顺序解耦
      lastCompletedTurn = { message: assistant, toolResults, context, newMessages };
      const decision = await api.finishTurn(lastCompletedTurn, signal);
      emit({ type: "turn_end", message: assistant, toolResults });
      if (decision?.action === "end") { emit({ type: "agent_end", messages }); return; }
      explicitContinuation = decision?.action === "continue";
      pending.push(...(await api.pollSteering()));
      if (toolCalls.length || pending.length) explicitContinuation = false;
    }
    const followUps = await api.pollFollowUp();
    if (followUps.length) { pending = followUps; continue; }
    if (explicitContinuation) { await oneContextOnlyRequest(signal); }
    else break;
  }
  emit({ type: "agent_end", messages });
}
```

**顺序契约**：上述 11 步是 runLoop 的固定顺序，由 [不变量清单](./state-and-events.md#13-不变量清单) 约束。

### 5.3 运行时 11 步与 inbox/step 机制映射表

§5.2 的 11 步是**运行时顺序模型**；[目录时序图](./README.md#时序图一次-prompt-的完整链路) 的 `agent/pre-step`、`step/start`、`agent/turn-stopping`、`turn/end` 与 inbox 的 `nextTurn/nextStep` 双队列是**装配/调度模型**。两套模型的逐项对应关系如下：

| # | 运行时 11 步 | inbox / step 事件图对应机制 | loop 组件（`RUN_LOOP_STEPS` + `AgentEvent`） |
| --- | --- | --- | --- |
| 1 | `prepareNextTurn(lastCompletedTurn)` → 再轮询 steering → `turn_start` | `inbox.steer()` 写 `nextTurn`、`inject()` 写 `nextStep`；`QueueMode="step"` 每轮只取一条；`agent/pre-step` waterfall（reject → `turn/end` 无 step，enter → `step/start`） | `prepareNextTurn`（仅 `lastTurn !== undefined` 时进入 step1）、`inbox.poll("nextTurn")`、`emit(turn_start)`；首轮的 `turn_start` 与初始轮询在循环前完成 |
| 2 | `declareToolChanges` 产出待发消息 | `step/start` 之后的声明边界；工具/提示词插件的 `contributions` 在此进入 transcript | `declareToolChanges`、`message_start/message_end`（声明消息 + steering 消息） |
| 3 | `prepareRequest`（此处不轮询队列） | 请求构造阶段，inbox 不参与 | `prepareRequest`、`getState().messages` 组装请求 |
| 4 | `streamAssistantResponse` | 流式事件映射到 `message_*` | `streamAssistant`、`message_start/message_update/message_end` |
| 5 | `error/aborted` 硬退出：`finishTurn` → `turn_end` → `agent_end` | `agent/turn-stopping` 的硬退出分支；`turn/end` 不可被 continue 推翻 | `hardExitCheck`、`turn_end`、`agent_end`，直接 return |
| 6 | 提取 toolCalls；`length` 一律失败，否则 `executeToolCalls` | [目录活动图](./README.md#活动图工具流水线) 的 `tools/pre-execute → guard → execute → post-execute` | `executeToolCalls`、`toolPipeline.executeBatch`、`tool_execution_start/update/end` |
| 7 | 构造 lastCompletedTurn → `finishTurn` → `turn_end` | toolResult 消息落盘；`agent/turn-stopping` 串行屏障 | `appendToolResultsAndFinishTurn`（完成通知与 transcript 顺序解耦）、`turn_end`、`lastTurn = turn` |
| 8 | decision `end` → `agent_end` → return | `turn/end → 等下一条输入`（不轮询队列、不清队列） | `decisionEnd`、`emitAgentEnd`、return |
| 9 | decision `continue` → 再轮询 steering | `agent/turn-stopping` 不拦截；续跑轮次由 inbox 决定 | `decisionContinue`、`explicitContinuation` 判定；下一轮 step1 再 `poll` |
| 10 | 内层退出：followUp → pending；否则 explicitContinuation → 一次 context-only；否则 break | `inbox.followUp()` 写 `nextTurn`；`QueueMode="step"` 决定每轮取几条；外层 while 处理 follow-up | `outerFollowUpOrBreak`、`inbox.size("nextTurn")`、`pollFollowUp?.() ?? inbox.poll("nextTurn")`、break |
| 11 | 统一 `emit agent_end` | `agent_end` 后 `waitForIdle` 等 listener 屏障（≠ idle） | `emitAgentEnd`（幂等 `ended` 门） |

> **边界说明**：`agent/pre-step`、`step/start`、`agent/turn-stopping`、`turn/end` 是框架事件组件的内部 hook 名，**不是** `AgentEvent` 的变体；§3.1 的 10 种 `AgentEvent` 是 loop 对外发出的运行时事件。`nextTurn/nextStep` 双队列只决定"何时把哪条消息交给下一轮"，不决定流的顺序——顺序由上表 11 步固定。


## 6 取消与中断

- `signal` 贯穿 `prompt/continue/stream/executeToolCalls/hooks/subscribe`；abort 时 `streamFn` 产出 `stopReason:"aborted"`，工具在 `prepare` 与执行前各检查一次。
- `AgentPlugin` 的 hook 收到 signal；长时间 hook 必须配合。
- abort 与 `error` 都是**硬退出**，不能被 `finishTurn` 的 continue 推翻。
- 若上层注入了 ctx，`ctx.effect` 的 `armed` 门控可同时停止在途迭代（[framework §4](../framework/core-semantics.md#4-核心原语-ctxeffect)）；这是取消 agent turn 的统一路径。


## UML 视图

### 图 1：Agent 框架核心类型（类图）

```mermaid
classDiagram
    class Agent {
      +state: AgentState
      +plugins: AgentPluginManager
      +prompt(input, signal) Promise
      +subscribe(listener) Disposer
      +abort() void
      +whenIdle() Promise
    }
    class AgentState {
      +messages: AgentMessage[]
      +tools: AgentTool[]
      +isStreaming: boolean
      +pendingToolCalls: Set
    }
    class AgentEvent {
      <<union: 10 kinds（AgentEvent 对外事件）>>
    }
    class AgentTool {
      +name: string
      +execute(...) Promise~AgentToolResult~
      +replay: never|safe
    }
    class AgentPlugin {
      +name: string
      +kind: "AgentPlugin"
      +contributions: PluginContribution[]
      +install() Disposer
    }
    class AgentPluginApi {
      +addBeforeToolCall(fn, options?) Disposer
      +registerTool(tool) Disposer
      +onEvent(handler) Disposer
    }
    Agent --> AgentState
    Agent --> AgentPluginManager
    AgentPluginManager o-- AgentPlugin
    AgentPlugin o-- PluginContribution : contributions（声明式装配入口）
    Agent --> AgentEvent : emits
    AgentState o-- AgentTool
```

### 图 2：runLoop 决策流（活动图）

```mermaid
flowchart TD
    START[turn_start] --> CLAIM[claim inbox + 一条消息]
    CLAIM --> PRE[agent/pre-step waterfall]
    PRE -->|reject| CLOSE[turn/end 无 step]
    PRE -->|enter| STEP[step/start]
    STEP --> CALL[prepareCall → stream 模型]
    CALL --> TC{有 toolCall?}
    TC -->|是| EXEC[executeToolCalls 流水线]
    EXEC --> OWE{工具欠一次请求?}
    OWE -->|是| CLAIM
    OWE -->|否| STOP[agent/turn-stopping serial]
    TC -->|否| STOP
    STOP --> END[turn/end → 等下一条输入]
```

## 文档关系

| 关系 | 文档 |
| --- | --- |
| 所属目录索引 | [./README.md](./README.md) |
| 全局索引 | [总索引](../README.md) |
| 事实来源 | [事实登记与交叉验证矩阵](../architecture/fact-registry.md) |
