# 设计事实登记与来源分级

> **文档定位**：登记系统最终形态的设计事实、来源分级与契约-验证锚点的对应关系。本文件是门禁机器源，保留来源分级表与 P1-P10 交叉验证矩阵结构。
> **所属索引**：[本目录索引](./README.md) · [总索引](../README.md)
> **架构模型**：[framework-model.md](./framework-model.md) · **工程契约**：[engineering.md](./engineering.md)

## 目录

- [1 来源清单（按分级）](#1-来源清单按分级)
- [2 事实登记表](#2-事实登记表)
- [6 交叉验证矩阵（设计决策 ↔ 来源 ↔ 验证）](#6-交叉验证矩阵设计决策-来源-验证)
- [文档关系](#文档关系)

## 1 来源清单（按分级）

### 一级来源（规范）

| 类别 | 范围 | 确立的设计契约 |
| --- | --- | --- |
| 公开形式化规格 | effect/coeffect 的形式化模型、可撤销语义、组件与 fiber 的动态组合演算 | 可撤销 effect、声明式依赖与单一 provider、LIFO 累积器、target/committed view、guard、汇合性 |
| 终端与构建工具官方规格 | 终端 UI 绑定、构建任务配置的官方 API | facade 形态、声明式槽位、preload、`dependsOn`/`outputs` 配置 |

### 二级来源（官方资料）

| 类别 | 范围 | 确立的设计契约 |
| --- | --- | --- |
| 官方在线文档与包元数据 | 终端 UI 绑定与构建工具的 API、版本、配置说明 | `@opentui/solid` 版本与 peer、槽位 API、preload、测试渲染接口；`turbo.json` 的 `dependsOn`/`outputs`/`dev` 配置 |

### 三级来源（线索）

| 类别 | 范围 | 处理 |
| --- | --- | --- |
| 其它公开材料 | 仅用于发现可能的设计维度 | 不支撑承重设计结论；未采纳的内容不进入本登记 |

> 来源分级只标注设计契约的依据强度；本登记不记录检索过程、访问时点与待裁决事项。

## 2 事实登记表

> 设计事实以最终形态表述；来源级别取一级（规范）、二级（官方资料）或三级（线索）；承载文档给出契约展开位置。

| 设计事实 | 最终契约 | 来源级别 | 承载文档 |
| --- | --- | --- | --- |
| 可组合性 | 时间可组合性由可撤销 effect 承担，空间可组合性由响应式 coeffect 承担 | 一级 | [core-semantics §4](../framework/core-semantics.md#4-核心原语-ctxeffect) |
| effect 语义 | 所有上下文变更经 `ctx.effect`；逆在施加点返回并按 LIFO 累积 | 一级 | [core-semantics §5](../framework/core-semantics.md#5-撤销协议与-lifo-累积器) |
| coeffect 语义 | 依赖键映射到类型化值；`set` 属于 effect，依赖变化触发反应式重激活 | 一级 | [core-semantics §6](../framework/core-semantics.md#6-依赖注入与隔离) |
| 统一上下文 | 一切交互经上下文中介；恢复按观察等价定义，不是物理状态还原 | 一级 | [core-semantics §6](../framework/core-semantics.md#6-依赖注入与隔离) |
| 同键交换 | 同键操作需可交换见证；不同键天然独立；顺序敏感须显式声明 | 一级 | [tools-and-policies §7](../agent-framework/tools-and-policies.md#7-顺序敏感部分中间件与提示词) |
| 动态组合 | 组件生命周期由 target/committed view + guard 约束；L-Unload 是唯一施加累积器的规则 | 一级 | [core-semantics §7](../framework/core-semantics.md#7-生命周期状态机) |
| 汇合性 | 静止状态只取决于最终配置，与加载顺序无关；验收限定为观察状态 | 一级 | [components §8](../framework/components.md#8-组件加载器与-hmr) |
| 热替换 | HMR 三阶段为分类、过期检测、分区事务式重载；失败单元留 FAILED 并分区补偿回滚 | 一级 | [components §8](../framework/components.md#8-组件加载器与-hmr) |
| 获取/发射 | 边界内的获取可自动撤销；边界外的发射需 withhold 或 compensation | 一级 | [plugin-system §6](../agent/plugin-system.md#6-工具副作用的边界分类) |
| 单一写入者 | 每种运行时状态只有一个 writer；重复 claim 抛错，调用方只拿窄接口 | 一级 | [framework-model §6.1b](./framework-model.md#61b-运行状态写入权表) |
| 自演化 seam | 框架预留策略白名单、DecisionSurface、fitness/judge、资格门禁、ExperienceLibrary，默认禁用 | 一级 | [plugin-system §8](../agent/plugin-system.md#8-自演化与安全管理) |
| 技术栈 | Bun + TypeScript + Turborepo + 终端 UI 绑定；版本精确锁定并写入 lockfile | 二级 | [engineering §3](./engineering.md#3-技术栈事实核对) |
| 构建图 | `dependsOn:["^build"]` + `outputs:["dist/**"]`；依赖图无环 | 二级 | [engineering §8](./engineering.md#8-构建任务图) |
| 测试接口 | `testRender` / `renderOnce` / `captureCharFrame` 提供无终端渲染验证 | 二级 | [api-and-testing](../framework/api-and-testing.md) |

## 6 交叉验证矩阵（设计决策 ↔ 来源 ↔ 验证）

| 设计决策 | 来源级别 | 契约落点（实现 / 验证锚点） |
| --- | --- | --- |
| P1 唯一变更入口 `ctx.effect` | 一级 | `packages/framework/src/context.ts`、`packages/framework/src/context.spec.ts` |
| P2 逆在施加点返回 / LIFO | 一级 | `packages/components/cordis/src/effect.ts`、`effect.spec.ts` |
| P3 声明依赖 + 键命名空间 | 一级 | `packages/framework/src/context.ts`（defineKey）、`context.spec.ts` |
| P4 target/committed 用 uid | 一级 | `packages/components/cordis/src/reflect.ts`、`packages/components/loader/src/reconcile.ts`、`reconcile.spec.ts` |
| P5 guard 延迟撤回 | 一级 | `packages/framework/src/context.ts`（provide/guard）、`context.spec.ts` |
| P6 惯性状态机 | 一级 | `packages/components/cordis/src/fiber.ts`、`fiber.spec.ts` |
| P7 同键交换 / 顺序显式 | 一级 | `packages/agent-framework/src/runtime/loop.order.spec.ts`、`loop.steering.spec.ts` |
| P8 获取 vs 发射 | 一级 | `packages/components/security/src/egress.ts`、`emission.ts`、`egress.spec.ts`、`emission.spec.ts` |
| P9 core 无 provider / 持久化 | 一级 | `scripts/check-core-dependencies.mjs`、`scripts/guard-architecture.mjs` |
| P10 UI 插件槽位 | 二级 | `packages/tui/src/slots.ts`、`slots.spec.ts` |
| 汇合性判据 | 一级 | `packages/components/loader/src/config.ts`、`config.spec.ts`、`reconcile.spec.ts` |
| 对象运行时最小集 | 一级 | `packages/framework/src/objects/`、`objects.spec.ts`、`host.spec.ts`、`admission.spec.ts` |
| 自演化护栏 | 一级 | agent 侧护栏专测与 deploy 侧 fitness 预算身份专测（策略白名单、资格门禁） |

> 矩阵只声明设计契约的实现与验证锚点，不表达实现状态或测试结论。

## 文档关系

| 关系 | 文档 |
| --- | --- |
| 所属目录索引 | [./README.md](./README.md) |
| 全局索引 | [总索引](../README.md) |
| 架构模型 | [framework-model.md](./framework-model.md) |
| 工程契约 | [engineering.md](./engineering.md) |
