# 通用框架总览

> **文档定位**：通用框架总览（从 `04-开发框架层设计.md` 拆分/重命名而来，内容保持原样，链接已按新结构重写）。
> **所属索引**：[本目录索引](./README.md) · [总索引](../README.md)
> **来源分级**：一手来源为 [在线论文](https://arxiv.org/abs/2608.25512v1) 与 [GitHub 源码](https://github.com/earendil-works/pi)（逐文件链接见正文）；汇总见 [事实登记](../architecture/fact-registry.md)。

## 目录

- [1 定位与设计目标](#1-定位与设计目标)
- [2 包结构与导出](#2-包结构与导出)

## 1 定位与设计目标

`@zeta-agent/framework` 是**通用框架**：它由 **6 个内部组件子包**拼装而成（`components/cordis`、`events`、`capabilities`、`loader`、`observability`、`security`，见 [§2](#2-包结构与导出)），对外暴露封装好的 facade API。Cordis 论文复刻只是其中**一个组件**（`components/cordis/`，提供 effect/coeffect/fiber 语义），**不是框架全部**——这是与早期草案的关键区别。scope/seam/registry/health 职责并入 `capabilities`，HMR 并入 `loader`，observability/security 分别提供观测与安全能力；`@zeta-agent/framework/objects` 已提供 contract/document/store/link/delta 的进程内最小实现，host/facet/Reference、IPC/WS、SQLite、group commit、outbox、jobs/derive/rollout 属于完整对象运行时的后续阶段。S12 的 `vendor/cordis/src/*` 是 `cordis` 组件的一手复刻蓝本；其 `packages/boot/*` 等是通用框架其他组件的蓝本。

> **依赖边界（重要）**：本组件是对论文的**自行实现**，**不引入任何上游 Cordis 包**（`cordis`、`@cordisjs/*`、`@deepseek-ai/cordis` 均不进依赖树）。`@zeta-agent/cordis`（及 C 方案下的 `packages/components/cordis/`）只是我们对该组件的命名；S12 源码仅作只读蓝本，不进入构建产物。本文出现的 `@cordisjs/group`、`@cordisjs/include`、`@cordisjs/hmr` 等名称均出自[01 论文精读](../research/cordis-paper-theory.md)对上游 Cordis 的描述，**不是我们的依赖**，对应的实现由我们的 `components/loader`（HMR 已并入）以自研方式提供。

> **API 边界**：上层应用（CLI / TUI / 未来形态）与 Agent 框架**只通过 facade** 使用本框架（`src/index.ts` 导出的 `createContext` / `defineKey` / `defineComponent` / `ctx.use` / `ctx.on` / `loader.load` 等），**不得 import `src/components/**` 内部组件**。内部组件之间可互相组合，但对内不对外。详见 [framework-model/engineering §4](../architecture/framework-model.md#4-两个框架与应用形态组件拼装模型)。

> **HMR 的定位**：HMR 不是开发期可选工具，而是 component loader 的一部分（论文 §5.2 明确把"配置对账 + 热模块替换"列为 Cordis 三层中的第二层）。chord 设计文档同样强调"没有 dev/prod 之分，插件机械是核心机械"（[pi-baseline §3](../research/pi-baseline.md#3-earendil-workschord对象运行时与插件)）。因此 HMR 必须在本层实现，并被 agent 运行时（包括自演化）直接使用。

**必须做到的六件事**（与 [03 P1-P6](../architecture/framework-model.md#2-从论文推导出的十条工程原则) 一致）：

1. `effect` 承载任意可跟踪操作；`set`/`provide` 是专用可逆 writer，逆登记进 `internals.resources` 并 LIFO 撤销，effect 元树观测对直写有盲区（见 [core-semantics §6.1](./core-semantics.md#61-基本操作)）；
2. 逆在施加点返回，按 LIFO 组合，至多执行一次；
3. 组件声明 `inject`（需要）与 `provide`（提供），键带命名空间；
4. target / committed view 记录 provider 的 uid（而非值）；
5. provider 的撤回延迟到消费者去活之后（guard，当前为 FiberSystem 级有界超时，见 [core-semantics §7.4](./core-semantics.md#74-失败与取消)）；
6. 状态机是惯性的：一次转换跑完再检查 target。

> **historical**：本清单早期写作「所有上下文变换只有 `ctx.effect` 一个入口」；当前实现里 `set`/`provide` 是独立 writer，只有 `ctx.effect` 注册的操作会进入 effect 元树，不能据 span 覆盖断言所有写入都已跟踪。

**明确不做**：HTTP server、worker 池、Web/终端客户端、业务工具——这些在上层以 facet/插件实现（chord 的"每个实现都是插件"原则，[02 chord 报告 §7](../research/pi-baseline.md)）。对象运行时（§9）作为**可选子路径**提供，最小可用内核只需要 ctx/fiber/loader。


## 2 包结构与导出

> **以 [framework-model §5/§5.1](../architecture/framework-model.md#5-monorepo-目录草案) 的 C 方案为准**（用户裁决）：通用框架 = facade 包 + 独立组件 workspace 包，而非单体包内的 `src/components/` 目录。本节早前草案已废弃。

```
packages/
  framework/            # @zeta-agent/framework —— facade 包（唯一公开出口）
    package.json        # exports: "." / "./package.json" / 显式子路径（见下）
    src/index.ts        # createContext / defineKey / defineComponent / use / on / loader.load ...
  components/           # 聚合包 @zeta-agent/components + 6 个组件子包（实际落地）
    cordis/             # @zeta-agent/cordis —— effect/coeffect/fiber/context（论文复刻组件）
    events/             # @zeta-agent/events —— 五模式派发 + Events 声明合并约束
    capabilities/       # @zeta-agent/capabilities —— scope/seam/registry/health 职责并入
    loader/             # @zeta-agent/loader —— entry 对账 / patch 分层；HMR 完整事务已迁至 packages/framework/src/loader/hmr.ts，本包 src/hmr.ts 仅为兼容入口（SkipReason 仍为 4 项）
    observability/      # @zeta-agent/observability —— effect 元树→span / 脱敏 / HealthBoard
    security/           # @zeta-agent/security —— 能力探测 / 隔离 / egress 默认拒绝
  testing/              # @zeta-agent/testing —— 独立测试工具包（非组件子包）
  agent-components/     # @zeta-agent/agent-components —— Agent 侧聚合出口
```

`framework` facade 包只依赖组件包做装配与统一出口。应用（agent/tui/cli）**只依赖 facade 包**，不依赖任何组件子包（架构守护脚本强制，见 [framework-model §6.1](../architecture/framework-model.md#61-packagejson-依赖方向静态可检查)）。组件包可独立单测与替换实现。

**facade exports 必须显式声明的子路径**（正文导入用到，缺了会解析失败）：

```jsonc
"exports": {
  ".": "./src/index.ts",
  "./package.json": "./package.json",
  "./types": "./src/types.ts"
  // 仅声明源码真实存在的子路径；objects 已存在，group/include/store/testing 草案路径不声明
}
```

> **实现状态（2026-11-20 更新）**：facade 包已落地 `exports`（含 `.` / `./package.json` / 实际存在的子路径，见各包 `package.json`，由 `scripts/check-facade-exports.mjs` 校验）。早期草案里的 `./group` / `./include` / `./store` / `./testing` 在源码中无对应稳定入口文件，按“不声明不存在的 path”裁剪；`./objects` 已有稳定入口并对外导出。子路径只再导出 facade 稳定契约，不暴露组件内部实现；`scripts/guard-architecture.mjs` 同时校验"应用不得 import `components/**` 内部实现"与"业务组件不得直接 import `@opentui/solid`"，已纳入 `bun run check`。聚合包 `@zeta-agent/components` / `@zeta-agent/agent-components` 已从空壳填为真实聚合出口。


## 文档关系

| 关系 | 文档 |
| --- | --- |
| 所属目录索引 | [./README.md](./README.md) |
| 全局索引 | [总索引](../README.md) |
| 事实来源 | [事实登记与交叉验证矩阵](../architecture/fact-registry.md) |
