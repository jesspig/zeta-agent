# 可观测性设计

> 主题：结构化日志、因果 ID、trace/metric、脱敏、SLO、Debug HUD
> 设计依据：公开论文与规格；契约汇总见 [事实登记](../architecture/fact-registry.md)。
> 所属索引：[framework/README.md](./README.md)

## 目录

- [1 设计原则](#1-设计原则)
- [2 结构化日志与因果 ID](#2-结构化日志与因果-id)
- [3 trace：effect 元树即 span 树](#3-traceeffect-元树即-span-树)
- [4 metric 与 SLO](#4-metric-与-slo)
- [5 脱敏](#5-脱敏)
- [6 Debug HUD 与诊断](#6-debug-hud-与诊断)
- [7 观测不破坏 Thm 80](#7-观测不破坏-thm-80)
- [8 公开 API](#8-公开-api)
- [9 交叉引用与验证](#9-交叉引用与验证)

---

## 1 设计原则

1. **默认 no-op、可热替换**：可观测性是插件，不是内核 I/O（见 [framework-model 设计契约索引](../architecture/framework-model.md#13-设计契约索引)）；L1 只在 effect/fiber 边界 emit 结构化事件，具体 sink 由插件提供；
2. **依赖 OTel ≠ 有可观测性**：系统必须有真实埋点与类型测试，不以依赖存在为达成条件；
3. **优雅降级**：OTLP 配置失败退回本地文件日志（`Layer.catchCause(() => local)`），绝不拖垮启动；
4. **脱敏在源头**：系统在事件总线与日志 sink 前统一脱敏；
5. **观测不改变观察状态**：日志/trace/metric 是旁路，不进入 coeffect context Σ，不破坏 Thm 80 汇合判据。

## 2 结构化日志与因果 ID

日志消息契约：`fiber: WeakRef<Fiber>` 提供**插件级归因**；`runId` 懒生成 8 位 UUID（不依赖全局随机）。系统合并两者：

```ts
interface LogMessage {
  sn: number; ts: number;
  level: 'error'|'warn'|'info'|'debug';
  name: string;              // hyphenate(fiber.name)，可 ctx.intercept('logger',{name,level}) 覆盖
  runId: string;             // 跨进程因果 ID（懒生成，如 crypto.randomUUID().slice(0,8)）
  tenantRealm?: symbol;      // 多租户归因（[security.md §多租户](../agent/security.md)）
  fiber?: WeakRef<Fiber>;    // 插件/component 归因
  args: unknown[];
}
```

- **Formatter**：`timestamp level run <flattened k=v>`，`flatten(WeakSet)` 防循环引用，含空白/引号的值 `JSON.stringify`；
- **文件 sink**：就地压缩而非轮转（多进程同 fd + O_APPEND，rename 会甩到已 unlink 的 inode），`mkdir` 原子锁 + stale 清理；
- **Exporter 扩展点**：`ctx.logger.exporter(e): Disposable`，ConsoleExporter 是普通可配置组件。

## 3 trace：effect 元树即 span 树

**契约**：`getEffects(): EffectMeta[]` 返回带 label 的 effect 树（`{label, children}`），fiber 本身有 parent 关系——effect 元树即 span 树；`ctx.effect(cb, label)` 注册时自动建 span，无需另建一套。

```ts
interface EffectMeta { label: string; children: EffectMeta[] }
// ctx.effect(cb, label) 注册时自动建 span
// span 属性：plugin.id / fiber.uid / gen_ai.tool.name / tenant.realm
```

OTLP 适配器：
- `resource()`：`service.name`、`deployment.environment.name=channel`、`client.run`、`service.instance.id`；
- 必须注册全局 AsyncLocalStorageContextManager 才能让 AI SDK 的 span 正确挂父；
- `/v1/logs` + `/v1/traces`；5 个重型包动态 import；
- **类型测试**：断言 span 真的发到 `/v1/traces`，而非仅"依赖存在"。

### 3.1 完整证据落盘与非马尔可夫检索

> **设计契约**：span 必须完整落盘，不只进入 OTLP 的聚合指标/摘要。证据存储保留完整 trace（prompts / tool calls / model outputs / state updates），支持非马尔可夫检索；摘要指标不能替代完整证据。

**证据必须完整落盘**：每候选一目录，含 code / scores / traces（prompts / tool calls / model outputs / state updates），层级化 + JSON + 正则友好命名；span 不只进 OTLP sink。这是旁路（[§7](#7-观测不破坏-thm-80)），不入 coeffect context Σ。

**两类压缩必须区分**：对话上下文可压；**evidence store 禁止有损摘要**。`RedactorPlugin`（§5）只脱敏不裁剪诊断字段；`addContextTransform` 必须声明不可压字段。

**非马尔可夫检索 seam**：

```ts
interface ExperienceStore {
  query(opts: { candidate?: string; kind: 'code'|'score'|'trace'; regex?: string }): AsyncIterable<Evidence>;
  frontier(metric: string): Candidate[];        // Pareto 前沿
  diff(a: string, b: string): { code: string; result: string };
}
// 可选查询 CLI：列 frontier / top-k / 两轮 diff（regex 友好，供 proposer 用 grep/cat 检索）
ctx.set(experienceKey, store);   // 旁路服务，不进 Σ
```

系统提供**任意历史候选的非马尔可夫检索**能力。评分依赖真实 search-set 评估，不使用冻结重放替代。

## 4 metric 与 SLO

- 系统以 OTel 作为 metric/trace 传输层，`SLOError` 提供稳定性标记；
- `SLOError`：`defineErrorCode(code,{affectStability:true})` 的错误喂给 SLO 错误率指标（见错误模型文档）；
- metric 分类：effect 派发延迟、hook 链编译耗时、reload 延迟、工具执行时长（`durationMs`）、事件循环 p99（Debug HUD）；
- **上下文成本旁路 metric**：`liveContextTokens / peakContextTokens / compactionCount / estimatedOptimizedCost`。成本按公开线性插值模型（arXiv:2611.05306，r=0.20）估算，**必须标注为估算模型而非实测账单**；不 `ctx.set` 进 Σ。这些 metric 让 performance budget 成为可测闭环。

## 5 脱敏

`RedactorPlugin` 在事件总线与日志 sink 前注册：
```ts
redactRules: [
  { jsonPath: '$.apiKey', mode: 'mask' },
  { regex: /sk-[A-Za-z0-9]+/g, replacement: '[REDACTED]' },
  { field: 'authorization', mode: 'drop' },
]
```
默认屏蔽 apiKey/token/password/Authorization/cookie/credential。凭证值永不进 label，域名/目标永不成为 metric label（避免高基数与泄漏）。

## 6 Debug HUD 与诊断

Debug HUD 提供：
- `monitorEventLoopDelay({resolution:20})` + `cpuUsage()` + `memoryUsage().rss`，2s 采样 / 30s 保留，展示 p99；
- `runtimeStatus()` 阈值：delay ≥100ms=high、≥20ms=medium；
- `TimeToFirstDraw` 组件；`dump()` 导出 session/events/mcp/plugins/theme 快照到 `0600` 临时文件；
- `DevTools.register({id,title}).set(key,value)` 简易注册表。

## 7 观测不破坏 Thm 80

论文 Thm 80 说"最终状态只取决于最终配置"。观测数据若写入 Σ（coeffect context）会改变观察状态、破坏汇合判据。约束：
- 日志/trace/metric 走**旁路 sink**，不 `ctx.set` 进 context；
- effect label 是元数据，不参与 `notify` 的 satisfaction 计算；
- 汇合测试须断言"有无观测时观察状态一致"。

## 8 公开 API

```ts
defineServicePlugin({
  name: 'observability',
  keys: [TraceKey, MetricsKey, LogKey],
  default: noop,                      // 默认禁用，可由 --patch 换 OTLP 实现
  install(api) {
    api.onEffect((meta) => spanFromEffectMeta(meta));  // effect 元树 → span
    api.addRedactor(defaultRules);
    return () => api.removeAll();
  }
});
ctx.observability.export({ format: 'otlp'|'file', endpoint?, redact? });
```

## 9 交叉引用与验证

| 设计契约 | 语义依据 | 验证 |
| --- | --- | --- |
| 结构化日志 + fiber 归因 | effect/fiber 边界事件模型 | 日志含 runId/fiber |
| OTLP 优雅降级 | OTLP 适配器契约 | 注入失败配置仍启动 |
| effect 元树即 span | `getEffects()` | span 父子与 fiber 树一致 |
| 脱敏源头化 | 源头脱敏约束 | 日志无明文密钥 |
| 观测旁路 | Thm 80 | 汇合测试含观测开关 |

**总索引**：[README.md](../README.md)
