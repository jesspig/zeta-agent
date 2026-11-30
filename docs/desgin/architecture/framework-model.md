# 框架模型：两个框架与组件拼装

> **文档定位**：声明系统的最终框架模型——两个框架、各自内部的组件拼装、facade 边界与 monorepo 依赖约束。
> **所属索引**：[本目录索引](./README.md) · [总索引](../README.md)
> **设计事实**：[事实登记与来源分级](./fact-registry.md)。

## 目录

- [1 目标与边界](#1-目标与边界)
- [4 两个框架与应用形态（组件拼装模型）](#4-两个框架与应用形态组件拼装模型)
- [5 monorepo 目录草案](#5-monorepo-目录草案)
- [6 依赖约束与分层](#6-依赖约束与分层)
- [13 设计契约索引](#13-设计契约索引)

## 1 目标与边界

### 1.1 目标

交付**两个框架 + 应用形态**（详见 [§4](#4-两个框架与应用形态组件拼装模型)）：

1. **通用框架 `@zeta-agent/framework`（提供 effect/coeffect/fiber 语义与组件装载）：由 6 个内部组件子包拼装——`cordis`（effect/fiber/coeffect）、`events`、`capabilities`（含 scope/seam/registry/health 职责）、`loader`（含 hmr）、`observability`、`security`；对上层只暴露 facade。
2. **Agent 框架 `@zeta-agent/agent-framework`（提供 agent loop 与工具流水线）：在聚合包内以源码模块提供 agent loop、inbox、工具流水线、事件协议、状态机、可替换 hook（`src/runtime`/`src/tools`/`src/session`）——**核心保持极简，工具/模型/策略全部外置**，对上层只暴露 facade。
3. **应用形态层**：`@zeta-agent/agent`（插件装配出的极简 harness）、`@zeta-agent/tui`（OpenTUI 与 SolidJS，UI 片段作为插件贡献）、`apps/zeta-cli`（装配与入口）——都只调用两个框架的 facade，不深入组件。

### 1.2 明确不做

- 系统不提供 Web ORM 或通用后端框架；开发框架只提供动态组合语义。
- 默认产品 profile 不启用自演化 agent 的自动代码生成与部署；受控热替换以受管插件形式提供；递归自演化 seam 默认禁用（见 [plugin-system §8](../agent/plugin-system.md#8-自演化与安全管理)）。
- 框架预留递归自演化所需的 seam（策略白名单、DecisionSurface、fitness/judge、资格门禁、ExperienceLibrary），以可插拔插件装入，无需改框架本体。
- 系统不引入多余抽象层：两个 facade 包 + 组件子包（见 [§5.1](#51-组件子包清单与依赖图c-方案)），共享类型就地导出，不设 `@zeta-agent/types` 之类空壳包。

### 1.3 汇合契约

系统的静止状态只取决于最终配置，与加载/卸载顺序无关；同一组插件以不同顺序加载、替换、回滚后，观察状态必须一致。





## 4 两个框架与应用形态（组件拼装模型）

> **架构契约**：系统由**两个框架**组成——通用框架 `@zeta-agent/framework` 与 Agent 框架 `@zeta-agent/agent-framework`。每个框架**内部由组件拼装而成**；`cordis` 组件只是**通用框架内部的一个组件**，不等于通用框架本身。框架对上层应用暴露**封装好的 API（facade）**；CLI / TUI / 任何应用形态都调用框架 API，**不深入内核、不直接调用组件**。
>
> **依赖边界**：`cordis` 组件为自研实现；外部同类框架依赖不进入依赖树，禁包清单由 `quality-gates.config.json` 的 `forbiddenPackages` 约束。

```mermaid
flowchart TB
    subgraph APPS["应用形态（调用框架 API，不深入内核）"]
        CLI["CLI / print / json / RPC"]
        TUI["TUI / 未来 Web / 桌面"]
    end

    subgraph AF["Agent 框架 @zeta-agent/agent-framework —— 由组件拼装"]
        subgraph AFC["内部组件（不对外暴露）"]
            AC1["loop / turn / inbox"]
            AC2["tool pipeline / decision / guard"]
            AC3["session / stream / interrupt"]
        end
        AFA["Facade API：createAgent() · Agent · 插件注册 · AgentRuntime"]
    end

    subgraph FF["通用框架 @zeta-agent/framework —— 由组件拼装"]
        subgraph FFC["内部组件（不对外暴露）"]
            CORDIS["cordis：effect/coeffect · fiber · target/committed"]
            EV["events（五模式派发）"]
            CAP["capabilities（scope/seam/registry/health 并入）"]
            LD["loader（profile/bundle/patch · HMR 并入）"]
            OBS["observability · security（HealthBoard 等）"]
        end
        FFA["Facade API：createContext() · defineKey() · 组件装配 · 插件加载"]
    end

    CLI --> AFA
    TUI --> AFA
    CLI -.->|"启动/配置"| FFA
    TUI -.->|"UI 槽位"| FFA
    AFA --> FFA
    AC1 & AC2 & AC3 --> AFA
    CORDIS & EV & LD & OBS --> FFA
```

### 4.1 通用框架 `@zeta-agent/framework`

**定位**：由 6 个内部组件子包拼装成的通用运行时框架。`cordis` 是其中提供 effect/coeffect/fiber 语义的**一个组件**，不是框架全部；其余组件为事件系统、能力登记、加载器、可观测与安全。

**内部组件子包**（6 个，对外不可见，见 [framework 概览](../framework/overview.md)）：
- `cordis/`：`ctx.effect` / `get/set/isolate/intercept` / fiber 状态机
- `events/`：五种派发模式 + `interface Events` 声明合并做静态约束（非 @mode 装饰器）
- `capabilities/`：能力登记与范围路由（scope/seam/registry/health 职责并入）
- `loader/`：配置分层、entry 对账、运行时热替换（hmr 职责并入）
- `observability/`：effect 元树→span、脱敏、HealthBoard
- `security/`：能力探测、隔离/seccomp、egress 默认拒绝

**对外 facade API**（应用与各框架使用的唯一入口）：
`createContext()`、`defineKey()`、`defineComponent()`、`ctx.use()`、`ctx.provide()`、`ctx.on()`、`loader.load(profile)`、`ctx.hmr.watch()` 等。**应用不 import 内部组件**。

> HMR 属于通用框架的 `loader` 组件，是运行时能力，不是开发期工具。

### 4.2 Agent 框架 `@zeta-agent/agent-framework`

**定位**：由多个内部组件拼装成的 agent 框架，构建在通用框架的 facade 之上。**内部组件**：loop / turn / inbox、工具流水线、decision/guard、session / stream / interrupt。

**对外 facade API**：`createAgent(options)`、`Agent` 类（subscribe / prompt / continue / abort / waitForIdle）、`AgentPlugin` 注册 API、`AgentRuntime` 注入。边界契约为零内置工具、零 provider、零持久化。详见 [agent-framework 概览](../agent-framework/overview.md)。

### 4.3 应用形态层

应用形态直接调用上面两个框架的 facade API，不接触任何内部组件：

| 应用 | 调用的 facade |
| --- | --- |
| `apps/zeta-cli` | 通用框架：`createContext()` + `loader.load(profile)`；Agent 框架：`createAgent()`；CLI 参数、`--profile/--patch/--dump-config` |
| `@zeta-agent/tui` | Agent 框架：`agent.subscribe()` 订阅事件；通用框架：`ctx.slots` 贡献 UI；不 import 事件/scope 组件 |
| 未来 Web / 桌面 / RPC | 同一套 facade，形态差异只在装配与渲染 |

> agent 是 Agent 框架 `createAgent()` 的产物，其工具/技能/权限以插件形式挂载；极简 harness 的主程序是一个薄应用形态。插件清单与装配见 [plugin-system](../agent/plugin-system.md)。

### 4.4 依赖方向

依赖方向为 **应用 → 框架 facade → （框架内部组件）**，且 Agent 框架 → 通用框架 facade。应用与组件之间**没有直接依赖边**，facade 是唯一入口。


## 5 monorepo 目录草案

```mermaid
flowchart TB
    ROOT["zeta-agent/ 根<br/>package.json (private/workspaces/devEngines/turbo) · bun.lock · bunfig.toml · turbo.json · tsconfig.base.json"]
    ROOT --> PKG["packages/"]
    ROOT --> APPS["apps/ → zeta-cli (CLI 装配与入口)"]
    ROOT --> DOCS["docs/desgin/ (本设计文档集)"]
    subgraph PKGB["packages/ 包"]
        FW["framework/ (facade)<br/>src/index.ts: createContext/defineKey/defineComponent/loader.load"]
        AFW["agent-framework/ (facade)<br/>src/index.ts: createAgent/Agent/AgentPlugin/AgentRuntime"]
        AG["agent/<br/>src/index.ts · plugins/ · prompts/"]
        TU["tui/<br/>src/index.ts · App.tsx · signals.ts · slots.ts · components/"]
    end
    subgraph COMP["components/ 聚合包 + 6 组件子包"]
        C1["cordis · events · capabilities"]
        C2["loader · observability · security"]
    end
    subgraph AC["agent-components/ 聚合包（Agent 组件以源码模块形式在 agent-framework 内）"]
        D1["runtime · tools · session（agent-framework 聚合包）"]
    end
    PKG --> PKGB
    PKG --> COMP
    PKG --> AC
    COMP --> FW
    AC --> AFW
```

**workspace glob**：`["apps/*", "packages/*", "packages/components/*", "packages/agent-components/*"]`。`components/` 与 `agent-components/` 既是**分组目录**，也各自是**聚合包**（`@zeta-agent/components`、`@zeta-agent/agent-components`，含 `package.json`，汇总子包导出）。Turborepo 通过 `packages/*` + `packages/group/*` 两个 glob 覆盖子包（不支持嵌套包的 `**`，见 [engineering §3.2](./engineering.md#32-turborepo)）。

**精简约束**：不创建 `@zeta-agent/types`、`@zeta-agent/utils`、`@zeta-agent/config` 等公共包；类型与工具就在产生它们的组件包里导出。仅当出现真实的三处重复时才提取（YAGNI）。

### 5.1 组件子包清单与依赖图（C 方案）

> 组织形态：facade 包 + 内部组件子包 + 分组目录；分组目录规避 Turborepo 的嵌套包限制。

**通用框架组件（`packages/components/*`，实际 7 个子包）**：

| 包 | 职责 | 依赖的其他组件 |
| --- | --- | --- |
| `@zeta-agent/cordis` | effect/coeffect/fiber、context、target/committed、guard | 无（最底层） |
| `@zeta-agent/events` | emit/parallel/serial/bail/waterfall、声明合并静态约束 | cordis（listener 注册=effect） |
| `@zeta-agent/capabilities` | 能力登记/范围路由/单一写入者断言（原 scope/seam/registry/health 职责并入） | cordis |
| `@zeta-agent/loader` | profile/bundle/patch 分层、entry 对账、热替换（原 hmr 职责并入） | cordis、capabilities |
| `@zeta-agent/observability` | effect 元树→span、脱敏、HealthBoard | cordis、capabilities |
| `@zeta-agent/security` | 能力探测、隔离/seccomp、egress 默认拒绝 | cordis、capabilities |
| `@zeta-agent/process` | SandboxExecutor 六方法契约、三平台隔离适配器、ProcessLauncher 兼容面 | cordis、capabilities、security |

> **组件边界**：`@zeta-agent/scope`/`seam`/`registry`/`health`/`hmr` 的职责并入 `capabilities`/`loader`/`observability`；`@zeta-agent/framework/objects` 提供 contract/document/store/link/delta 的进程内最小集，以及 host/facet/Reference、admission、SQLite/WAL + group commit + outbox、IPC(worker_threads)/WS(loopback)、jobs/derive/rollout，默认 realm 不装配。`@zeta-agent/testing` 是独立测试工具包（`packages/testing`）；聚合包 `@zeta-agent/components` 汇总上述组件；`@zeta-agent/deploy` 是部署/daemon/remote 独立包（`packages/deploy`），依赖两个框架 facade + security/process。

**工程配置锁定**：根 `package.json` 的 `name=zeta-agent-workspace`、`bin.zeta=./apps/zeta-cli/src/index.ts`、`packageManager=bun@1.4.2` + `devEngines.runtime={name:bun,version:1.4.2,onFail:error}` + `engines.bun>=1.4.2` 锁定运行时；setup-bun 动作读取同一版本。

**Turbo 任务图**：根 `turbo.json` 的 `tasks.build.dependsOn=["^build"]` + `outputs=["dist/**"]`，`typecheck/test.outputs=[]`，`dev.cache=false,persistent=true`；性能预算由 `scripts/gate-performance.mjs` 在脚本层执行（非 turbo 任务），与 `bun run gates` 汇合。

**Agent 框架（聚合包 `@zeta-agent/agent-framework`）**：

runLoop、turn/step 状态机、inbox 双队列、decision 单调 guard、工具流水线、session surface、流式映射均以源码模块提供于 `@zeta-agent/agent-framework`（`src/runtime`、`src/tools`、`src/session`）；聚合包 `@zeta-agent/agent-components` 汇总 Agent 侧组件贡献。

```mermaid
flowchart TB
    subgraph FW["@zeta-agent/framework（facade 包）"]
        FFI["src/index.ts"]
    end
    subgraph CC["packages/components/*（通用框架组件，实际 7 子包）"]
        C1["cordis"]
        C2["events"]
        C3["capabilities（scope/seam/registry/health 并入）"]
        C4["loader（hmr 并入）"]
        C5["observability · security"]
    end
    subgraph AFW["@zeta-agent/agent-framework（facade 包）"]
        AFI["src/index.ts"]
    end
    subgraph AC["agent-framework 聚合包内源码模块"]
        D1["runtime · tools · session"]
    end
    APP["@zeta-agent/agent · @zeta-agent/tui · apps/zeta-cli"]

    C1 --> C2 --> C3
    C1 --> C4 --> C3
    C2 --> C5
    C3 & C4 --> FFI
    D1 --> AFI
    FFI --> AFI
    AFI --> APP
```

**切分原则**：
- `cordis` 是最底层组件，不依赖任何其他组件；其他组件按箭头方向逐层依赖，无环。
- 每个组件包可独立单测、独立替换实现（如换掉 `loader` 不影响 `cordis`）。
- facade 包（`framework`、`agent-framework`）只做装配与统一 API 出口，几乎不含逻辑。
- 应用只依赖两个 facade 包，不依赖任何组件子包（架构守护脚本强制）。


## 6 依赖约束与分层

### 6.1 package.json 依赖方向（静态可检查）

| 包/包族 | 允许依赖 | 禁止依赖 |
| --- | --- | --- |
| `packages/components/*`（通用框架组件） | 同族内按 [§5.1 依赖图](#51-组件子包清单与依赖图c-方案) 向下依赖；外部仅最小 | 反向依赖；上层 facade 包；`packages/agent-components/*`；应用 |
| `@zeta-agent/framework`（facade） | `packages/components/*` 全部、外部最小（esbuild/ws 可选） | agent-framework/agent/tui/cli |
| `packages/agent-components/*`（Agent 框架组件） | 同族内按 §5.1 向下依赖；通用框架组件的 **facade** | 反向依赖；应用；直接 import 通用框架组件内部实现 |
| `@zeta-agent/agent-framework`（facade） | `packages/agent-components/*` 全部、`@zeta-agent/framework` facade、可选 provider SDK | agent/tui/cli、持久化实现 |
| `@zeta-agent/agent` | 两个框架的 **facade** | tui、cli；任何组件子包 |
| `@zeta-agent/tui` | 两个框架的 **facade**（仅类型），`@opentui/*`, `solid-js` | agent、cli；任何组件子包 |
| `apps/zeta-cli` | 两个框架的 **facade** | 被任何包依赖；任何组件子包 |

> **架构守护规则**：静态检查强制三条边界——① 禁止反向依赖；② 禁止 `apps/*`、`agent`、`tui` 直接依赖任何组件子包（`packages/components/*`、`packages/agent-components/*`）；③ 组件子包只能依赖同族更底层组件或另一框架的 facade，不得跨族深入。应用与框架内部组件之间只有 facade 一条通路。

> `@zeta-agent/agent-framework` 对 `@zeta-agent/framework` 采用**仅类型导入 + 构造参数注入 ctx**，把 hook 变成 fiber 插件的同时保持解耦，见 [agent-framework §2](../agent-framework/overview.md#2-包边界与依赖)。

### 6.1b 运行状态写入权表

包依赖是静态约束，运行时还需**单一写入者约束**：每种状态只有一个 writer，其余组件只读或通过窄接口请求；以 `HealthBoard.claim` 式断言落地，重复 claim 直接抛错。

| 状态 | 唯一写入者 |
| --- | --- |
| 会话消息 / surface 节点 | Session 服务（append / replace） |
| Prompt sections 与 tool schemas | systemPrompt 服务 |
| 工具注册表 | tools 服务 |
| fiber 生命周期状态 | core fiber 状态机（L-Begin…L-Unload） |
| effect 行 / 幂等 receipt | effects 服务插件 |
| 设置与策略版本 | settings 服务 |
| health 条目 | 在 HealthBoard claim 该名字的部件 |
| 插件配置树 | loader（按 profile 分层派生，见 [framework §8](../framework/components.md#8-组件加载器与-hmr)） |

调用方只拿到 `EngineFor<Role>` 式的窄接口（Pick），不传整个运行时；事件广播走带类型的 `DomainEvent` 联合 + 单一 `emit()`，避免插件互调形成隐式环。

### 6.2 键命名空间（防止 key collision）

- 所有 coeffect 键采用 `@scope/name:key` 形式，例如 `@zeta-agent/tools:registry`、`@zeta-agent/model:broker`、`@zeta-agent/session:store`；由 `defineKey<T>(namespace, name)` 工厂生成 symbol 键。
- 键命名空间采用 `K×P` 形式，TS 里用 symbol + branded type，消除独立插件同名键冲突。
- 组件版本通过 peer dependency 约束，在 loader 加载 entry 前校验。

### 6.3 循环依赖策略

- 构建期：turbo 任务图 + 包依赖检查禁止循环。
- 运行期：coeffect 依赖环会让相关组件永久 inactive；loader 在加载前按声明做静态环检测并报错。
- 确实需要双向交互时，按四组件拆法把"双向"拆成两个 core + 两个 integration。


## 13 设计契约索引

| 契约 | 承载文档 | 约束点 |
| --- | --- | --- |
| P1-P10 核心不变量 | [framework/core-semantics.md](../framework/core-semantics.md)、[fact-registry.md](./fact-registry.md) | 可撤销 effect / LIFO / 生命周期状态机 |
| 两框架 + 应用形态包布局 | [framework](../framework/overview.md)、[agent-framework](../agent-framework/overview.md)、[agent](../agent/README.md)、[tui](../agent/tui.md) | 包依赖方向（facade 边界） |
| Agent 运行时边界 | [agent-framework/state-and-events.md](../agent-framework/state-and-events.md) | 事件顺序与屏障不变量 |
| 键命名空间 | [§6.2](#62-键命名空间防止-key-collision) | 同名键冲突 |
| 热替换 | [framework/components.md](../framework/components.md) | 故障注入 |
| 技术栈与构建图 | [engineering.md](./engineering.md) | lockfile 与构建任务图 |

**返回索引**：[总索引](../README.md)


## UML 视图

### 图 1：框架的使用用例（用例图）

```mermaid
flowchart LR
    CLIENT((CLI / TUI 应用))
    ARCH((架构师))
    subgraph SYS["两个框架"]
        UC1["createContext 建立运行时"]
        UC2["loader.load(profile) 装配插件"]
        UC3["createAgent 创建 agent"]
        UC4["订阅事件 / UI 槽位"]
        UC5["热替换插件 (HMR)"]
    end
    CLIENT --> UC1
    CLIENT --> UC2
    CLIENT --> UC3
    CLIENT --> UC4
    CLIENT --> UC5
    ARCH --> UC2
```

### 图 2：组件依赖方向（组件图）

```mermaid
flowchart TB
    C1[cordis] --> C2[events]
    C1 --> C3[capabilities]
    C1 --> C4[loader]
    C2 & C3 & C4 --> C5[observability · security]
    C3 & C4 & C5 --> FW[framework facade]
    D1[runtime · tools · session] --> AF[agent-framework facade]
    FW --> AF
```

## 文档关系

| 关系 | 文档 |
| --- | --- |
| 所属目录索引 | [./README.md](./README.md) |
| 全局索引 | [总索引](../README.md) |
| 设计事实 | [事实登记与来源分级](./fact-registry.md) |
