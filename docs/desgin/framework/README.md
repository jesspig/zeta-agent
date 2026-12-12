# 通用框架设计（framework）

> **目录定位**：`@zeta-agent/framework` 的**内部组件与对外 facade**。本框架由组件拼装而成；effect/coeffect/fiber 语义组件依据公开论文自行实现，是其中一个组件。对上层应用只暴露 facade API。
> **所属索引**：[总索引](../README.md)　|　**架构依据**：[architecture/framework-model.md](../architecture/framework-model.md)

## 文档清单

| 文档 | 内容 | 粒度 |
| --- | --- | --- |
| [overview.md](./overview.md) | 定位、包结构与 facade 出口、依赖边界声明 | 总览 |
| [core-semantics.md](./core-semantics.md) | 核心数据模型、ctx.effect、撤销协议、依赖注入与隔离、fiber 生命周期 | 核心语义 |
| [components.md](./components.md) | loader/patch、HMR、对象运行时、注册表 contribution | 框架组件 |
| [api-and-testing.md](./api-and-testing.md) | 测试与调试 API、对外 API 契约、设计取舍与语义验证 | API 与取舍 |
| [observability.md](./observability.md) | 可观测性：结构化日志、因果 ID、trace、脱敏、SLO | 设计契约 |

## 类图（核心类型）

核心类型（`Context`/`CoeffectKey`/`Component`/`Fiber`/`Disposer`/`EffectIterator` 等）的权威定义见 [core-semantics §3](./core-semantics.md#3-核心数据模型) 与 `packages/components/cordis/src/types.ts`（唯一声明处，由 `scripts/guard-architecture.mjs` 强制）。本索引不重画类图，避免两处维护不一致。

## 状态机图（fiber 生命周期）

权威的 6 态状态机图见 [core-semantics §7.1](./core-semantics.md#71-状态图)（PENDING / LOADING / ACTIVE / UNLOADING / FAILED / DISPOSED）。本索引不重画，避免两处维护不一致——以 §7.1 为准。

## 跨目录关系

- 上游：[architecture/framework-model.md](../architecture/framework-model.md) 定义本框架边界与语义依据。
- 下游：[agent-framework](../agent-framework/README.md) 通过本框架 facade 使用能力；[agent](../agent/README.md)、[agent/tui.md](../agent/tui.md) 只调 facade。
- 事实核验：[architecture/fact-registry.md](../architecture/fact-registry.md)。
