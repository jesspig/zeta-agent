# 对外 API、测试与取舍

> **文档定位**：对外 API、测试与取舍。
> **所属索引**：[本目录索引](./README.md) · [总索引](../README.md)
> **设计依据**：公开论文与规格；契约汇总见 [事实登记](../architecture/fact-registry.md)。

## 目录

- [11 测试与调试 API](#11-测试与调试-api)
- [12 设计取舍与概念对应](#12-设计取舍与概念对应)
- [13 设计约束与边界](#13-设计约束与边界)
- [14 交叉引用与验证](#14-交叉引用与验证)

## 11 测试与调试 API

测试不设独立工具包：`@zeta-agent/testing` 命名空间已收敛，并由 `scripts/check-testing-namespace.mjs` 禁止重建（见 [overview §2](./overview.md#2-包结构与导出)）。

- 语义验收直接用 `bun:test` 对真实 context / 事件流 / 工具管线断言，不再加一层包装 API。
- 静止性、无残留、重放顺序与故障注入各自写在对应 `.spec.ts` 里（如 `context.lifecycle.spec.ts` 的 drain 与 churn、`teardown-observability.spec.ts` 的逆调用聚合），断言随被测语义就近维护。
- authenticity 门约束这些测试不得退化成 mock-only 或空断言（阈值见 `quality-gates.config.json`）。

### 11.1 公开 API 与产品 profile

| 入口 | 公开 API | 说明 |
| --- | --- | --- |
| `@zeta-agent/framework` | `createContext()`、`defineComponent()`、`defineKey()`、`ctx.use/effect/get/set/isolate/intercept` | 通用框架 facade；effect 4 形态、Impl committed view、6 态 fiber |
| `@zeta-agent/agent-framework` | `createAgent()`、`runLoop()`、`createToolPipeline()`、`AgentEvent` | Agent 运行时、事件协议与统一工具管线 |
| `@zeta-agent/agent` | `createAgent()`、`createDefaultRuntime()`、`createAssemblyManifest()`、`diagnoseCapabilities()` | facade 装配；工具/会话/模式由 builtin 注册表派生 |
| `@zeta-agent/tui` | `createTui({ backend })`、`RendererBackend`、`OpenTuiBackend` | OpenTUI 为默认唯一发布实现；自定义 backend 可接管完整交互 |
| `@zeta-agent/deploy` | `createRuntimeProbeSource()`、`startDaemon()`、`createRemoteClient()`、`verifyArtifactBytes()` | local/daemon/remote 三态与探针、发布物架构校验 |

后端 profile 只有 `local-safe`（默认）与 `local-full`（显式 opt-in）；装配 profile 共 5 个（`local-safe`/`local-full`/`daemon`/`remote`/`multi-tenant`，见 `builtins.ts` 的 `ASSEMBLY_PROFILES`），未知值抛 `INVALID_PROFILE`，不静默回退。各 profile 实际安装的 builtin id 由 `packages/agent/src/assembly/builtins.ts` 唯一派生，并在 [capability-matrix.md](../delivery/capability-matrix.md) 的机器可读块中自动比对（`scripts/check-capability-matrix.mjs`）：

- 共有：read/edit/find/grep/ls/powershell/write/bash 工具、skills registry、session store、interactive/json/print/rpc 四种 mode。
- 仅 `local-full`（及 daemon/remote/multi-tenant）：prompts registry、themes registry、resources watcher。
- 默认不装配：研究轨、daemon/remote、跨进程对象；`remote` 通过显式 SDK 注入，默认使用 HTTP JSON-RPC + gRPC 风格状态码。wire-level gRPC transport 由 `packages/deploy/src/grpc.ts` 提供，完整控制面与 remote 拓扑通过显式注入接入。
- 能力状态契约：研究轨/MCP/压缩均为“组件存在 + 显式可注入”，默认不启用；压缩提供 surface 与血缘接口；MCP 的 OAuth token endpoint 与 stdio/socket 字节传输由宿主注入。
- CLI 入口：`zeta`、`zeta --headless "提示词"`、`zeta --print`、`zeta --json`、`zeta --rpc`、`zeta --version`（返回 `zeta 0.1.0`）。


## 12 设计取舍与概念对应

| 维度 | 系统契约 | 设计取舍 |
| --- | --- | --- |
| 插件单元 | `Component.inject/provide/apply`，`apply` 只产出 effect | 声明与执行分离 |
| 加载/重载 | fiber 状态机统一 L-Begin…L-Unload + guard | 保留 closure 思想与旧工作排空 |
| 模块缓存 | 构建产物 + digest + 文件签名，依赖闭包分类后按连通单元提交 | 不依赖运行时模块缓存驱逐 |
| 依赖 | 统一为 `CoeffectKey`，注册表是特殊 key | 单一依赖语义 |
| 跨进程 | 进程内为默认；接口留 link 位置 | 可经 link / hostKind / rollout 扩展 |
| 数据 | 文档/存储作为可选子路径，非 CRDT | 单一权威 + 精确 delta |
| 权限 | `ctx[key]` 门禁 + 拦截元数据 | capability 式访问控制 |


## 13 设计约束与边界

| 约束 | 契约 | 保障 |
| --- | --- | --- |
| async generator 的取消语义 | 不依赖 `iter.return()` 自动回收已 yield 的逆 | 显式 `armed` 门控 + `execute` 统一 dispose |
| 模块缓存 | 不依赖运行时模块缓存驱逐 | 构建产物独立 URL + digest + 文件签名 |
| digest 复用 vs fiber 身份 | 模块实例按 digest 复用，fiber 实例按 entry id 管理 | 区分实例身份，避免误重启 |
| 注册表 compose 的副作用 | `compose` 为同步纯函数 | 测试断言 |
| 对象运行时边界 | §9 为可选子路径，最小内核不含 | 内核只依赖 ctx/fiber/loader |

**已确立的契约**：
- HMR 走构建产物独立 URL + digest + 文件签名路径，见 [components §8.4](./components.md#84-hmr-三阶段)。
- `FAILED` 仅由配置 revision 触发重试，不自动重试，避免无限循环。
- guard 等待采用有界 `guardTimeoutMs`（默认 200ms），超时记录诊断并按 FAILED 处理。


## 14 交叉引用与验证

| 设计契约 | 语义依据 | 验证手段 |
| --- | --- | --- |
| `ctx.effect` 唯一入口 | 论文算法 1 | 可逆性测试 |
| LIFO 累积器 | 论文 §4.2 | `observeDispose` 逆序断言 |
| 键命名空间 | [framework-model §6.2](../architecture/framework-model.md) | 同名键冲突测试 |
| target/committed view | 论文 §10.3 | 同值替换触发 reload 测试 |
| guard / Thm 70 | 论文 §9 | teardown 读依赖测试 |
| entry 对账 | 论文 §10.5 | 配置 revision 测试 |
| HMR 三阶段 | 论文 §10.6 | 故障注入测试 |
| 注册表 contribution | 契约 + 注册表 | 冲突报告测试 |
| 对象运行时 | 单一权威 + 精确 delta | 文档事务回放测试 |
| 供上层使用 | [agent-framework](../agent-framework/overview.md)、[plugin-system](../agent/plugin-system.md)、[tui](../agent/tui.md) | 各层集成测试 |

**返回索引**：[总索引](../README.md)


## 文档关系

| 关系 | 文档 |
| --- | --- |
| 所属目录索引 | [./README.md](./README.md) |
| 全局索引 | [总索引](../README.md) |
| 事实来源 | [事实登记与交叉验证矩阵](../architecture/fact-registry.md) |
