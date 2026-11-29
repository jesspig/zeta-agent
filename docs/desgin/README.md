# zeta-agent 设计文档集

> **文档定位**：纯设计入口。按 5 个主题目录组织，只描述系统的最终形态与设计契约。文档之间用相对链接交叉引用，并配有 UML 图（用例/类/组件/部署/对象/时序/活动/状态机）。
> **组织规范**：无数字前缀；除 `delivery` 外每个子目录一个 `README.md`；文档颗粒度对齐（总览/机制/组件/API/取舍四档）；能力矩阵与机器可读清单只登记设计态口径，不记录实施进度。

## 目录导航

| 目录 | 回答什么 | 入口 |
| --- | --- | --- |
| **architecture** | 框架模型、工程约束与设计事实登记 | [architecture/README.md](./architecture/README.md) |
| **framework** | 通用框架 `@zeta-agent/framework` 的设计 | [framework/README.md](./framework/README.md) |
| **agent-framework** | Agent 框架 `@zeta-agent/agent-framework` 的设计 | [agent-framework/README.md](./agent-framework/README.md) |
| **agent** | 极简 harness 的插件装配与 TUI 设计 | [agent/README.md](./agent/README.md) |
| **delivery** | 系统能力的最终形态与装配清单（仅能力矩阵） | [delivery/capability-matrix.md](./delivery/capability-matrix.md) |

## 完整文档树

```mermaid
flowchart TB
    ROOT["docs/desgin/<br/>README.md（总索引）"]
    subgraph A["architecture/"]
        A0["README.md"] --- A1["framework-model.md<br/>两个框架 + 组件拼装模型"]
        A1 --- A2["engineering.md<br/>技术栈/构建/运行形态"]
        A2 --- A3["fact-registry.md<br/>事实与设计决策登记"]
    end
    subgraph F["framework/"]
        F0["README.md"] --- F1["overview.md<br/>定位与 facade"]
        F1 --- F2["core-semantics.md<br/>effect/coeffect/fiber"]
        F2 --- F3["components.md<br/>loader/HMR/store/registry"]
        F3 --- F4["api-and-testing.md<br/>API/测试/取舍"]
        F4 --- F5["observability.md<br/>可观测性设计"]
    end
    subgraph AF["agent-framework/"]
        AF0["README.md"] --- AF1["overview.md<br/>定位与边界"]
        AF1 --- AF2["runtime.md<br/>API/插件管线/loop"]
        AF2 --- AF3["tools-and-policies.md<br/>顺序/工具/权限"]
        AF3 --- AF4["state-and-events.md<br/>事件/状态/broker/不变量"]
    end
    subgraph AG["agent/"]
        AG0["README.md"] --- AG1["plugin-system.md<br/>插件装配与自演化安全"]
        AG1 --- AG2["tui.md<br/>OpenTUI Solid 界面"]
        AG2 --- AG3["security.md<br/>安全与多租户"]
    end
    subgraph D["delivery/"]
        D1["capability-matrix.md<br/>设计能力清单与机器可读装配清单"]
    end
    ROOT --> A0 & F0 & AF0 & AG0 & D1
```

## UML 概览：文档集关系

```mermaid
flowchart TB
    subgraph A["architecture（设计决策）"]
        A1["framework-model"]
        A2["engineering"]
        A3["fact-registry"]
    end
    subgraph F["framework（通用框架）"]
        F1["overview · core-semantics"]
        F2["components · api-and-testing · observability"]
    end
    subgraph AF["agent-framework（Agent 框架）"]
        AF1["overview · runtime"]
        AF2["tools-and-policies · state-and-events"]
    end
    subgraph AG["agent（应用形态）"]
        AG1["plugin-system · tui · security"]
    end
    subgraph D["delivery（能力形态）"]
        D1["capability-matrix"]
    end
    A --> F --> AF --> AG --> D
```

## 核心概念速查

| 概念 | 系统最终形态（契约） | 设计依据 |
| --- | --- | --- |
| 两个框架 | 通用框架 + Agent 框架，各自内部由组件拼装，对应用只暴露 facade | [framework-model.md](./architecture/framework-model.md#4-两个框架与应用形态组件拼装模型) |
| 自研语义、零同类依赖 | 系统自行实现 effect/coeffect/fiber 语义，不引入任何外部同类框架依赖 | 本文下方「依赖边界」 |
| revertible effect | 每个上下文变换带逆，按 LIFO 组合 | [core-semantics.md](./framework/core-semantics.md#4-核心原语-ctxeffect) |
| reactive coeffect | 上下文变化按依赖规格分类为 activating/deactivating/neutral | [core-semantics.md](./framework/core-semantics.md#6-依赖注入与隔离) |
| fiber 生命周期 | O-Insert → L-Begin → L-Iter/Finish → L-Leave/Divert → L-Unload → guard | [core-semantics.md](./framework/core-semantics.md#7-生命周期状态机) |
| 汇合性保证 | 系统保证生命周期终止后的最终状态只取决于最终配置 | 本表自描述；语义约束见 [core-semantics.md §7](./framework/core-semantics.md#7-生命周期状态机) |
| 万物皆插件 | provision/instantiation/coeffect 操作全部归约为 `ctx.effect` | [core-semantics.md](./framework/core-semantics.md#4-核心原语-ctxeffect) |
| 薄 harness、厚框架 | 装配层只提供 seam 与契约，语义与能力由组件层提供；契约先于实现 | [framework-model.md](./architecture/framework-model.md#4-两个框架与应用形态组件拼装模型) |
| 自演化 seam | 契约是约束可变面 + 无退化晋升，晋升经状态机与护栏约束 | [plugin-system.md §8](./agent/plugin-system.md#8-自演化与安全管理) |
| 可观测性 | 结构化日志 + fiber 归因 + effect 元树即 span；默认 no-op 可热替换 | [observability.md](./framework/observability.md#1-设计原则) |
| 安全与多租户 | 威胁模型 + 执行隔离 + egress 默认拒绝 + 凭证不持明文 + 审计完整性 + realm 隔离 | [security.md](./agent/security.md#1-威胁模型) |
| 性能与压缩契约 | 双阈值预算 + peak 指标；压缩采用 typed recap 与完整证据保留 | 本表自描述；[engineering.md](./architecture/engineering.md)、[plugin-system.md §5](./agent/plugin-system.md#5-会话与持久化插件) |

## 依赖边界（重要）

系统的依赖约束是：effect/coeffect/fiber 语义由本项目自行实现，**不引入任何外部同类框架依赖**；禁包清单以 `quality-gates.config.json` 的 `forbiddenPackages` 为准。`@zeta-agent/cordis` 是本项目自研并命名的组件包，仅对外提供 [core-semantics.md](./framework/core-semantics.md) 定义的契约，不依赖同类上游包。

## 设计文档使用说明

本设计文档集只描述系统的最终形态，按以下结构组织：

1. **architecture**：框架模型、工程约束与设计事实登记，回答「系统由哪些框架组成、受哪些约束」；从 [architecture/README.md](./architecture/README.md) 进入。
2. **framework**：通用框架的语义、组件、API 与可观测性设计。
3. **agent-framework**：Agent 框架的运行时、工具/权限与状态事件设计。
4. **agent**：应用形态的插件装配、TUI 与安全边界设计。
5. **delivery**：只保留 [capability-matrix.md](./delivery/capability-matrix.md)，用设计能力口径与机器可读装配清单描述系统能力的最终契约。

阅读时先用上文「完整文档树」定位主题，再进入对应目录的 `README.md`（`delivery` 除外）与具体文档；每份文档内部的 UML 图与表格给出该部分的结构与契约。核心概念可先查「核心概念速查」，再按「设计依据」列跳转到对应文档。
