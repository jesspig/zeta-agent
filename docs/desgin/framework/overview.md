# 通用框架总览

> **文档定位**：通用框架总览——定位、包结构与 facade 出口、依赖边界。
> **所属索引**：[本目录索引](./README.md) · [总索引](../README.md)
> **设计依据**：公开论文与规格；契约汇总见 [事实登记](../architecture/fact-registry.md)。

## 目录

- [1 定位与设计目标](#1-定位与设计目标)
- [2 包结构与导出](#2-包结构与导出)

## 1 定位与设计目标

`@zeta-agent/framework` 是**通用框架**：由 **6 个内部组件子包**拼装而成（`components/cordis`、`events`、`capabilities`、`loader`、`observability`、`security`，见 [§2](#2-包结构与导出)），对外暴露封装好的 facade API。effect/coeffect/fiber 语义由其中一个组件（`components/cordis/`）提供，不是框架全部。scope/seam/registry/health 由 `capabilities` 提供，HMR 由 `loader` 提供（权威实现位于 `framework/src/loader/hmr.ts`），observability/security 分别提供观测与安全能力。`@zeta-agent/framework/objects` 作为可选子路径提供 contract/document/store/link/delta；host/facet/Reference、IPC/WS、SQLite、group commit、outbox、jobs/derive/rollout 通过 link 抽象接入完整对象运行时。

> **依赖边界**：语义依据公开论文自行实现，**不引入任何外部同类框架依赖**；外部参考实现不进入依赖树与构建产物。本文不把外部产品名当作依赖，对应能力由本框架的组件以自研方式提供。

> **API 边界**：上层应用（CLI / TUI / 未来形态）与 Agent 框架**只通过 facade** 使用本框架（`src/index.ts` 导出的 `createContext` / `defineKey` / `defineComponent` / `ctx.use` / `ctx.on` / `loader.load` 等），**不得 import `src/components/**` 内部组件**。内部组件之间可互相组合，但对内不对外。详见 [framework-model/engineering §4](../architecture/framework-model.md#4-两个框架与应用形态组件拼装模型)。

> **HMR 的定位**：HMR 是 component loader 的组成部分，不是可选开发期工具。系统把"配置对账 + 热模块替换"作为插件机械的核心能力，由 `framework/src/loader/hmr.ts` 统一实现，并被 agent 运行时（包括自演化）直接使用。

**六项核心语义约束**（见 [framework-model 设计契约索引](../architecture/framework-model.md#13-设计契约索引)）：

1. 所有上下文变更只有一个入口 `ctx.effect`；
2. 逆在施加点返回，按 LIFO 组合，至多执行一次；
3. 组件声明 `inject`（需要）与 `provide`（提供），键带命名空间；
4. target / committed view 记录 provider 的 uid（而非值）；
5. provider 的撤回延迟到消费者去活之后（guard）；
6. 状态机是惯性的：一次转换跑完再检查 target。

**明确不做**：HTTP server、worker 池、Web/终端客户端、业务工具——这些在上层以 facet/插件实现（"每个实现都是插件"原则）。对象运行时（§9）作为**可选子路径**提供，最小可用内核只需要 ctx/fiber/loader。


## 2 包结构与导出

> 包结构以 [framework-model §5/§5.1](../architecture/framework-model.md#5-monorepo-目录草案) 为准：通用框架 = facade 包 + 独立组件 workspace 包，而非单体包内的 `src/components/` 目录。

```
packages/
  framework/            # @zeta-agent/framework —— facade 包（唯一公开出口）
    package.json        # exports: "." / "./package.json" / 显式子路径（见下）
    src/index.ts        # createContext / defineKey / defineComponent / use / on / loader.load ...
  components/           # 聚合包 @zeta-agent/components + 6 个组件子包
    cordis/             # @zeta-agent/cordis —— effect/coeffect/fiber/context（论文复刻组件）
    events/             # @zeta-agent/events —— 五模式派发 + Events 声明合并约束
    capabilities/       # @zeta-agent/capabilities —— scope/seam/registry/health 职责并入
    loader/             # @zeta-agent/loader —— entry 对账 / patch 分层 / HMR（权威实现 framework/src/loader/hmr.ts）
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
  // 只声明稳定契约子路径；无稳定入口的路径不声明
}
```

> **facade 契约**：`exports` 声明 `.` / `./package.json` / 稳定子路径（见各包 `package.json`，由 `scripts/check-facade-exports.mjs` 校验）；无稳定入口的路径不声明。子路径只再导出 facade 稳定契约，不暴露组件内部实现；`scripts/guard-architecture.mjs` 同时校验"应用不得 import `components/**` 内部实现"与"业务组件不得直接 import `@opentui/solid`"，纳入 `bun run check`。聚合包 `@zeta-agent/components` / `@zeta-agent/agent-components` 提供统一出口。


## 文档关系

| 关系 | 文档 |
| --- | --- |
| 所属目录索引 | [./README.md](./README.md) |
| 全局索引 | [总索引](../README.md) |
| 事实来源 | [事实登记与交叉验证矩阵](../architecture/fact-registry.md) |
