# 对外 API、测试与取舍

> **文档定位**：对外 API、测试与取舍（从 `04-开发框架层设计.md` 拆分/重命名而来，内容保持原样，链接已按新结构重写）。
> **所属索引**：[本目录索引](./README.md) · [总索引](../README.md)
> **来源分级**：一手来源为 [在线论文](https://arxiv.org/abs/2608.25512v1) 与 [GitHub 源码](https://github.com/earendil-works/pi)（逐文件链接见正文）；汇总见 [事实登记](../architecture/fact-registry.md)。

## 目录

- [11 测试与调试 API](#11-测试与调试-api)
- [12 与 chord / Cordis 的对应关系](#12-与-chord-cordis-的对应关系)
- [13 风险与开放问题](#13-风险与开放问题)
- [14 交叉引用与验证](#14-交叉引用与验证)

## 11 测试与调试 API

`@zeta-agent/testing` 提供（facade 包名统一，见 [overview §2](./overview.md#2-包结构与导出)）：

- `createTestContext(initial?)`：返回可变观察桩 `fibers()` / `effects()` / `snapshot()`（另带 `setFibers`/`setEffects`/`setSnapshot`/`addEffect`），供前两个断言读取；**不是**带 `get/set/use/effect` 的真实 ctx。
- `assertQuiescent(ctx, timeoutMs = 1000)`：轮询 `ctx.fibers()` 直到全部到 settled 状态（PENDING/ACTIVE/FAILED/DISPOSED），超时抛错。
- `assertNoResidue(ctx, baseline)`：断言 `ctx.effects()` 每个逆恰好调用一次、teardown 嵌套位置与同作用域 LIFO 正确、`ctx.snapshot()` 回到基线（对应 Cor 69）。
- `replayConfig(orders, run)`：对多个加载顺序调用 `run(order)`，断言最终观察状态一致（对应 Thm 80）；`orders` 至少一项。
- `observeDispose(effects, disposeAll)`：调用 `disposeAll(effects)` 并断言返回的 uid 序列为逆序。
- `faultInject(fn, rule)`：包裹函数，按 `rule.onCall` / `rule.when` 在指定调用注入 `rule.error`（默认 `Error("faultInject")`），返回同签名函数。

这些 API 是 [framework-model/engineering §12 验收](../architecture/engineering.md#12-验收标准) 的落地手段。

### 11.1 公开 API 与产品 profile（基线权威记录仅本地保留）

| 入口 | 公开 API | 说明 |
| --- | --- | --- |
| `@zeta-agent/framework` | `createContext()`、`defineComponent()`、`defineKey()`、`ctx.use/effect/get/set/isolate/intercept` | 通用框架 facade；effect 4 形态、Impl committed view、6 态 fiber |
| `@zeta-agent/agent-framework` | `createAgent()`、`runLoop()`、`createToolPipeline()`、`AgentEvent` | Agent 运行时、事件协议与统一工具管线 |
| `@zeta-agent/agent` | `createAgent()`、`createDefaultRuntime()`、`createAssemblyManifest()`、`diagnoseCapabilities()` | facade 装配；工具/会话/模式由 builtin 注册表派生 |
| `@zeta-agent/tui` | `createTui({ backend })`、`RendererBackend`、`OpenTuiBackend` | OpenTUI 为默认唯一发布实现；自定义 backend 可接管完整交互 |
| `@zeta-agent/deploy` | `createRuntimeProbeSource()`、`startDaemon()`、`createRemoteClient()`、`verifyArtifactBytes()` | local/daemon/remote 三态与探针、发布物架构校验 |

产品 profile 共六档：`local-safe`（默认）、`local-full`（显式 opt-in）、`daemon`、`remote`、`research`、`multi-tenant`（单一真源 `packages/agent/src/assembly/profile-policy.ts`）；**真实后端档位只有 `local-safe` 与 `local-full`**，`daemon`/`remote`/`research`/`multi-tenant` 都是 `local-full` 后端加开关（`sessionControl` / `research` / `tenantMode`），不引入第三套后端。未知值由 `policyForProfile` / `resolveAssemblyProfile` 抛 `INVALID_PROFILE`，失败关闭、不静默回退。实际安装的 builtin id 由 `packages/agent/src/assembly/builtins.ts` 唯一派生，并在 [capability-matrix.md](../delivery/capability-matrix.md) 的机器可读块中自动比对（`scripts/check-capability-matrix.mjs`）：

- 六档共有：read/edit/find/grep/ls/powershell/write/bash 工具、skills registry、session store、interactive/json/print/rpc 四种 mode。
- 除 `local-safe` 外的五档：prompts registry、themes registry、resources:watcher。
- 仅 `daemon`/`remote`/`multi-tenant`：session:control（跨进程控制面）。
- 默认（`local-safe`）不装配：研究轨、跨进程控制面、跨进程对象；`remote` 通过显式 SDK 注入，默认仍是 HTTP JSON-RPC + gRPC 风格状态码。真实 wire-level gRPC transport 组件已存在（`packages/deploy/src/grpc.ts`），但完整 gRPC 控制面/remote 拓扑未完成（A30 不写 pass，T-24 后续）。
- 四态口径：研究轨/MCP/压缩按 profile 或显式注入开放，默认（`local-safe`）不启用；**压缩已投影进真实 provider 请求**（`createAgent` 的 `prepareRequest` 走 surface projection：recap 六段 + workspace URI 可见，见 T-18 / AC-18），不再是“只有 surface/血缘与专测”；MCP 的真实 OAuth token endpoint 与 stdio/socket 字节传输仍由宿主注入（AC-19 未完成）。压缩的实现与验收结论分开写：AC-18 整体结论以最新验收报告为准，不写“验收通过”。
- 当前基线以本地权威记录为准；CI 证据须按基线重采。历史基线不再表示当前状态。acceptance v2 判据与 AC-01..AC-25 定义见 `../../../scripts/acceptance-report.mjs`（可执行判据源；仓库根 `spec/` 路径不存在）；按最新全量验收结果如实出结论，不沿用历史 40/40。

CLI：`zeta`、`zeta --headless "提示词"`、`zeta --print`、`zeta --json`、`zeta --rpc`、`zeta --version`（返回 `zeta 0.1.0`）。发布与升级步骤见 [release-runbook.md](../delivery/release-runbook.md)。


## 12 与 chord / Cordis 的对应关系

| 维度 | chord 现状（[02](../research/pi-baseline.md)） | Cordis 论文（[01](../research/cordis-paper-theory.md)） | zeta 取舍 |
| --- | --- | --- | --- |
| 插件单元 | facet（setup 只声明） | component `(d,p,e)` | 合并：`Component.inject/provide/apply`，apply 只产出 effect |
| 加载/重载 | `host.load/reload` + closure rule + 旧工作排空 | L-Begin…L-Unload + guard | 用 fiber 状态机统一；保留 closure 思想 |
| 模块缓存 | 无 module map / require cache，digest 复用 | HMR 事务式重载 | 采用"构建产物 + digest + 全新求值"，不依赖 Bun 缓存驱逐 |
| 依赖 | 契约 + 注册表（两种） | coeffect key + target/committed view | 统一为 `CoeffectKey`，注册表是特殊 key |
| 跨进程 | link / remote / hostKind / rollout | service broker（§12.2） | 最小版单进程；接口留 link 位置 |
| 数据 | document / store / delta（非 CRDT） | `Σ` 涵盖所有共享可变状态 | 文档/存储作为可选子路径 |
| 权限 | principal / 注册表 | capability via inject + intercept | `ctx[key]` 门禁 + 拦截元数据 |


## 13 风险与开放问题

| 风险 | 说明 | 缓解 |
| --- | --- | --- |
| async generator 的取消语义 | `iter.return()` 是否触发已 yield 逆的回收？ | 显式 `armed` 门控 + `execute` 统一 dispose，不依赖 generator 自动清理 |
| Bun 模块缓存 | ESM/Bun 的缓存驱逐无稳定公开 API | 构建产物独立 URL + vm/digest；实测验证（O-4） |
| digest 复用 vs fiber 身份 | digest 相同复用 facet 对象，但 fiber 可能需要重启 | 区分"模块实例"与"fiber 实例"：前者按 digest 复用，后者按 entry id 管理 |
| 注册表 compose 的副作用 | 贡献方可能在 compose 里做副作用 | 规定 compose 同步纯函数，测试断言 |
| 过度设计对象运行时 | 一次性实现全部 chord 能力 | §9 明确为可选子路径，最小内核不含 |

**开放问题**：
- O-4：Bun 下能否稳定驱逐 ESM 模块缓存？需实测；若不能，HMR 必须走 vm/独立 URL（建议）。
- O-5：`FAILED` 后的自动重试策略需要配置（立即/退避/仅手动）？建议仅手动 revision，避免无限循环（论文 §4.4）。
- O-6：guard 等待依赖方是否超时——已实现为 `FiberSystem.guardTimeoutMs`（默认 200ms，有界诊断）；无界/严格 guard 未实现、待裁决，见 [core-semantics §7.4](./core-semantics.md#74-失败与取消)。


## 14 交叉引用与验证

| 本文设计 | 上游依据 | 下游验证 |
| --- | --- | --- |
| `effect` 可跟踪操作 / `set`/`provide` 专用 writer | [cordis-paper §10.1](../research/cordis-paper-system.md) | [08](../delivery/roadmap.md#4-验收标准) 可逆性测试 |
| LIFO 累积器 | [cordis-paper §4.2](../research/cordis-paper-theory.md) | `observeDispose` 逆序断言 |
| 键命名空间 | [cordis-paper §12.6](../research/cordis-paper-system.md)、[framework-model/engineering §6.2](../architecture/framework-model.md) | 同名键冲突测试 |
| target/committed view | [cordis-paper §10.3](../research/cordis-paper-system.md) | 同值替换触发 reload 测试 |
| guard / Thm 70 | [cordis-paper §9](../research/cordis-paper-system.md#9-元理论五条承重保证) | teardown 读依赖测试 |
| entry 对账 | [cordis-paper §10.5](../research/cordis-paper-system.md) | 配置 revision 测试 |
| HMR 三阶段 | [cordis-paper-system §10.6](../research/cordis-paper-system.md#10-实现cordis-三层架构与十一个算法)、[02 chord 报告](../research/pi-baseline.md) | 故障注入测试 |
| 注册表 contribution | [02 chord 报告 §3.5](../research/pi-baseline.md) | 冲突报告测试 |
| 对象运行时 | [02 chord 报告 §4-5](../research/pi-baseline.md) | 文档事务回放测试 |
| 供上层使用 | [05](../agent-framework/overview.md)、[06](../agent/plugin-system.md)、[07](../agent/tui.md) | 各层集成测试 |

**返回索引**：[00 索引与交叉验证](../README.md)


## 文档关系

| 关系 | 文档 |
| --- | --- |
| 所属目录索引 | [./README.md](./README.md) |
| 全局索引 | [总索引](../README.md) |
| 事实来源 | [事实登记与交叉验证矩阵](../architecture/fact-registry.md) |
