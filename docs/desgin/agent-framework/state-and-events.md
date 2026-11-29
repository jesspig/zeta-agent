# 状态与事件：协议、持久化与模型服务

> **文档定位**：状态与事件：协议、持久化与模型服务的最终契约。
> **所属索引**：[本目录索引](./README.md) · [总索引](../README.md)
> **契约依据**：[事实登记](../architecture/fact-registry.md)。

## 目录

- [10 事件协议与屏障语义](#10-事件协议与屏障语义)
- [11 状态管理与持久化边界](#11-状态管理与持久化边界)
- [12 模型服务作为 broker](#12-模型服务作为-broker)
- [13 不变量清单](#13-不变量清单)
- [14 风险与缓解](#14-风险与缓解)
- [15 设计契约对照](#15-设计契约对照)

## 10 事件协议与屏障语义

- `subscribe(listener)` 按注册顺序 `await`；listener 收到当前 run 的 signal。
- `processEvents` 先归约 state，再 await listener——`pendingToolCalls` 等状态在事件发出时已经一致。
- `agent_end` ≠ idle；`prompt()`/`waitForIdle()` 等所有 listener 完成。持久化插件在此做提交屏障。
- 无 active run 时 listener 被调用应抛错，错误文本为 `"Agent listener invoked outside active run"`。
- 系统提供低层 API `runAgentLoop(emit)` / `AgentEventSink`：只保序、不等待异步处理；需要屏障时用 `Agent` 类。


## 11 状态管理与持久化边界

- `state.tools/messages` 赋值时 `slice()` 拷贝；直接 push 到返回数组会改变当前 state。
- `systemPrompt` 由 transcript 回放得到；工具声明通过 `declareToolChanges` 以 delta 对齐；system 消息是单一事实源。
- 状态 mutator **不产生事件**。
- `AgentTool.replay?: "never"|"safe"` 是交给持久化插件解释的语义钩子（意图已记录、结果未知），见 [plugin-system §5](../agent/plugin-system.md#5-会话与持久化插件)。


## 12 模型服务作为 broker

模型服务采用 broker 契约：

- `StreamFn` 是唯一模型入口；provider 插件向 broker 注册实现；broker 对 agent 呈现稳定接口。
- 切换后端只改变 broker 内部路由，**不触发工具/agent 重载**。
- 跨进程 provider 必须走异步契约。
- `onPayload/onResponse/onProviderStreamEvent` 是提供给遥测插件的观察钩子。


## 13 不变量清单

两组不变量各自独立，语义不同：

- **运行时 12 条**：事件顺序、状态一致性与硬退出等运行时契约（本节清单）。
- **工具流水线 12 条**：权限、依赖、终止等工具执行契约。

| # | 不变量 | 契约要点 |
| --- | --- | --- |
| 1 | assistant message_end 屏障 | preflight 前 listener 已完成 |
| 2 | 完成顺序 vs 源码顺序解耦 | 延迟工具完成顺序与 toolResult 顺序相反 |
| 3 | error/aborted 硬退出 | continue 无效 |
| 4 | end 不清队列 | 队列保留、无 prepareNextTurn |
| 5 | continue 保证一次请求 | 已有自然请求时不叠加 |
| 6 | hook no-throw | 抛错被归一化，有安全回退 |
| 7 | streamFn 不抛错 | 失败走流协议 |
| 8 | 迟到 onUpdate 丢弃 + durationMs 边界 | settle 后更新忽略 |
| 9 | core 无持久化/provider 依赖 | 核心层不引入持久化/provider 实现 |
| 10 | terminate 全批次规则 | 混合批次继续 |
| 11 | runToolCall 走 hooks 无事件 | 嵌套调用的 hook 序列 |
| 12 | system 消息单一事实源 | 声明 delta 对齐 |

插件化特有的不变量：

- 插件注册/卸载按 LIFO 逆序撤销；
- 插件顺序冲突（环）检测；
- 同 id 工具插件替换后 transcript 声明同步更新；
- 插件版 hook 与 legacy 版行为等价（同一输入事件序列）。


## 14 风险与缓解

| 风险 | 缓解 |
| --- | --- |
| 顺序漂移 | 由 §13 不变量固定；组合结果可打印 |
| 插件管线与字段赋值双轨导致分叉 | 字段赋值统一转为名为 `legacy:*` 的插件，只有一条执行路径 |
| 插件卸载时工具正在执行 | 逆只撤销注册；在途执行持有旧工具引用直到完成 |
| hook 链过长影响性能 | 链在 run 开始时编译为一个组合函数 |
| 与通用框架 fiber 的双向依赖 | 仅类型导入 + 构造注入（§2） |

**顺序与生命周期契约**：
- hook `priority` 默认 100；同优先级按注册顺序，冲突（环）时环内条目 FAILED 并报告，不静默；`before` 依赖参与拓扑排序。
- `AgentPlugin.install()` 返回的 disposer 在注入 `ctx` 时自动纳入 `ctx.effect` 的逆；未注入时由调用方负责撤销。


## 15 设计契约对照

| 设计面 | 契约 | 关联文档 |
| --- | --- | --- |
| 事件 / 状态 / 工具类型 | 10 种事件；状态归约先于 listener；工具结果按源码顺序落盘 | §13 不变量 |
| runLoop 顺序 | 11 步固定顺序与装配/调度模型分离 | runtime.md §5 |
| 插件逆注册 | 注册返回 disposer，按 LIFO 撤销 | [framework §4](../framework/core-semantics.md#4-核心原语-ctxeffect) |
| 顺序敏感声明 | `priority` + `before` 拓扑排序，成环隔离为 FAILED | tools-and-policies.md §7 |
| 模型 broker | 稳定 `StreamFn` 入口，后端切换不重载工具/agent | §12 |
| 权限/intercept | 单调 guard，只能收紧；拦截可热更新 | [security.md](../agent/security.md) |
| 会话插件 | 持久化由插件层提供 | [plugin-system.md](../agent/plugin-system.md) |
| UI 事件消费 | AgentEvent 订阅与帧快照 | [tui.md](../agent/tui.md) |

**返回索引**：[总索引](../README.md)


## UML 视图

### 图 1：inbox 双队列（对象图）

```mermaid
classDiagram
    class Inbox {
      +nextTurn: Message[]
      +nextStep: Message[]
      +append(target, msg)
      +claim(target) Message
    }
    class Message {
      +id: MessageId
      +body: AgentMessage
    }
    class AgentLoop {
      +pollSteering()
      +pollFollowUp()
    }
    Inbox "1" o-- "*" Message
    AgentLoop --> Inbox : claim next-step / next-turn
```

### 图 2：事件屏障语义（时序图）

```mermaid
sequenceDiagram
    participant LP as loop 组件
    participant EV as events 组件
    participant ST as state 归约
    participant SUB as 订阅者 (持久化插件)
    LP->>EV: emit(message_end)
    EV->>ST: 先归约内部 state
    EV->>SUB: await listener (按序)
    SUB-->>EV: done
    EV-->>LP: emit 完成
    Note over LP,SUB: agent_end 只是不再发事件 ≠ idle
    LP->>SUB: waitForIdle 等所有 listener
```

## 文档关系

| 关系 | 文档 |
| --- | --- |
| 所属目录索引 | [./README.md](./README.md) |
| 全局索引 | [总索引](../README.md) |
| 事实来源 | [事实登记与交叉验证矩阵](../architecture/fact-registry.md) |
