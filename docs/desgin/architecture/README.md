# 架构与工程决策（architecture）

> **目录定位**：声明项目的最终架构形态与工程契约——两个框架的边界、组件拼装、技术栈、依赖约束与设计事实登记。本目录回答"系统最终是什么"。
> **所属索引**：[总索引](../README.md)　|　**事实登记**：[fact-registry.md](./fact-registry.md)（门禁机器源）

## 文档清单

| 文档 | 内容 | 粒度 |
| --- | --- | --- |
| [framework-model.md](./framework-model.md) | 两个框架 + 应用形态、组件拼装模型、monorepo 目录、依赖约束 | 架构决策 |
| [engineering.md](./engineering.md) | 技术栈、包命名与版本、构建任务图、运行形态 | 工程约束 |
| [fact-registry.md](./fact-registry.md) | 设计事实登记与来源分级 | 设计事实（门禁机器源） |

## 组件图（两个框架 + 应用形态）

```mermaid
flowchart TB
    subgraph APP["应用形态"]
        CLI["CLI / print / json / RPC"]
        TUI["TUI / Web / 桌面"]
    end
    subgraph FF["@zeta-agent/framework"]
        FFI["facade API"]
        FCC["components/: cordis · events · capabilities · loader · observability · security（6 子包 + 聚合包）"]
    end
    subgraph AF["@zeta-agent/agent-framework"]
        AFI["facade API"]
        ACC["agent-framework 内: runtime · tools · session（agent-components 为聚合出口）"]
    end
    CLI --> FFI
    CLI --> AFI
    TUI --> FFI
    TUI --> AFI
    AFI --> FFI
    FCC --- FFI
    ACC --- AFI
```

## 部署图（workspace 包分布）

```mermaid
flowchart LR
    subgraph W1["packages/*"]
        FW["framework (facade)"]
        AFW["agent-framework (facade)"]
        AG["agent"]
        TU["tui"]
    end
    subgraph W2["packages/components/*"]
        C1["cordis · events · capabilities"]
        C2["loader · observability · security"]
    end
    subgraph W3["packages/agent-components/*"]
        D1["聚合出口（Agent 组件在 agent-framework 内）"]
    end
    subgraph W4["apps/*"]
        CLI["zeta-cli"]
    end
    C1 & C2 --> FW
    D1 --> AFW
    FW --> AFW
    AFW --> AG
    AFW --> TU
    AG & TU & AFW & FW --> CLI
```

## 跨目录契约关系

- 框架语义：[framework](../framework/README.md)、[agent-framework](../agent-framework/README.md) 展开两个框架的内部契约。
- 应用装配：[agent](../agent/README.md) 装配业务插件；[capability-matrix.md](../delivery/capability-matrix.md) 是机器可读的能力口径。
- 工程约束：[engineering.md](./engineering.md) 定义技术栈、包命名、构建图与运行形态；设计事实由 [fact-registry.md](./fact-registry.md) 登记。
