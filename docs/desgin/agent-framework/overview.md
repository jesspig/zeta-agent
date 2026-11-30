# Agent 框架总览

> **文档定位**：Agent 框架总览——系统的定位、包边界与 facade 出口。
> **所属索引**：[本目录索引](./README.md) · [总索引](../README.md)
> **契约依据**：[事实登记](../architecture/fact-registry.md)。

## 目录

- [1 定位：不变量与扩展契约](#1-定位不变量与扩展契约)
- [2 包边界与依赖](#2-包边界与依赖)

## 1 定位：不变量与扩展契约

系统以**不变量与顺序控制**为核心：10 种事件、一条工具流水线、有序 hook 管线。

- **运行时契约**：`runLoop` 状态机的轮次边界、事件屏障、工具流水线阶段顺序、`terminate` 规则、错误归一化；system 消息是单一事实源。
- **扩展契约**：扩展通过**有序插件管线**装配，插件可作为 component/fiber 加载与撤销；字段赋值形式在内部归一化为插件，只有一条执行路径。
- **边界**：框架不提供内置工具、provider 目录、持久化与会话抽象；这些能力由 [agent 插件系统](../agent/plugin-system.md) 提供。

> 顺序语义是核心契约：事件与工具结果的顺序由 [不变量清单](./state-and-events.md#13-不变量清单) 固定。

> **框架定位**：`@zeta-agent/agent-framework` 是由内部组件（loop/turn/inbox、tools/decision/guard、session/stream/interrupt）**拼装成的 Agent 框架**，对上层应用只暴露 facade API（`createAgent()` / `Agent` / `AgentPlugin` / `AgentRuntime`，见 `src/index.ts`）。上层应用调用 facade，**不 import 内部组件**。本框架通过 `@zeta-agent/framework` 的 facade 使用通用能力，也不深入其内核。详见 [framework-model §4](../architecture/framework-model.md#4-两个框架与应用形态组件拼装模型)。


## 2 包边界与依赖

**包边界**：`@zeta-agent/agent-framework` 只依赖 `@zeta-agent/framework` 的 **facade**（`src/index.ts` 的导出），**不 import 其 `src/components/**` 内部组件**；运行时通过构造参数注入 facade 句柄（`CoreContextLike`）：

```ts
export interface AgentCoreOptions {
  readonly ctx?: CoreContextLike;                 // 运行时可选；缺省用最小内部实现
  readonly streamFn: StreamFn;                    // 必需（保持 provider 无关）
  readonly identity?: ClientIdentity;
  readonly initialState?: AgentInitialState;
  readonly plugins?: readonly AgentPlugin[];
}
```

理由：

1. 与通用运行时解耦：只依赖公开的 facade 类型，包可独立发布与测试；
2. 需要 fiber 语义时（如工具插件热重载），由上层把 `ctx` 注入，插件通过 `AgentPluginApi` 使用；
3. 类型导入保证 `AgentEvent` 等可与通用框架的 `CoeffectKey` 互操作，但不产生运行时耦合。

`CoreContextLike` 最小接口：`effect()`, `use()`, `get()`, `set()`, `onDispose()`；不暴露完整 `Context`。

### 包子路径清单（以本包 package.json exports 为事实源）

| 子路径 | 内容 |
| --- | --- |
| `.` | 公开 facade（src/index.ts 全量导出，含 Context 兼容器 createCompatAccessor） |
| `./context` | effect/coeffect/fiber 语义单一入口（Context/createView/use/on/notify） |
| `./objects` | 值对象工具 |
| `./loader` | extension-policy / discovery（插件发现与审查） |
| `./events` | 事件总线 |
| `./observability` | 可观测性（诊断/观察者） |
| `./types` | 公开类型（AgentTool/AgentPlugin/事件与钩子类型） |
| `./package.json` | 包清单自省 |

本表以本包 `package.json` 的 `exports` 声明为事实源；子路径的增删以该声明为准。


## 文档关系

| 关系 | 文档 |
| --- | --- |
| 所属目录索引 | [./README.md](./README.md) |
| 全局索引 | [总索引](../README.md) |
| 事实来源 | [事实登记与交叉验证矩阵](../architecture/fact-registry.md) |
