# 安全、多租户与执行边界设计

> 文档定位：agent 篇的安全设计——威胁模型、信任边界、执行隔离、egress、凭证、审计、identity/realm、配额、错误模型。
> 事实基线：设计结论以 [事实登记](../architecture/fact-registry.md) 为准。
> **执行边界**：执行隔离由宿主注入，核心不提供系统级隔离。
> 所属索引：[agent/README.md](./README.md)　|　关联：[plugin-system.md §7](./plugin-system.md#7-权限信任与沙箱)

## 目录

- [1 威胁模型](#1-威胁模型)
- [2 信任边界登记](#2-信任边界登记)
- [3 执行隔离：ExecutionBackend seam](#3-执行隔离executionbackend-seam)
- [4 egress：发射的门禁](#4-egress发射的门禁)
- [5 凭证：SecretProvider](#5-凭证secretprovider)
- [6 审计：AuditSink](#6-审计auditsink)
- [7 多租户：identity 与 realm](#7-多租户identity-与-realm)
- [8 错误模型](#8-错误模型)
- [9 能力探测](#9-能力探测)
- [10 交叉引用与验证](#10-交叉引用与验证)

---

## 1 威胁模型

威胁模型如下：

| 威胁 | 场景 | 我们的防线 |
| --- | --- | --- |
| 生成代码权限提升 | agent 写插件/shell 代码，读取宿主凭据或越权文件 | §3 执行隔离 + §9 能力探测 |
| prompt injection → 工具调用 | 恶意内容诱导 agent 调用危险工具 | `beforeToolCall` 单调 guard（不可翻回）+ §4 egress |
| 数据外泄 | 注入内容诱导把会话/文件 post 到外部站点 | §4 egress 默认拒绝 + §6 审计 |
| 云元数据凭据窃取 | 访问 `169.254.169.254` | §4 egress 端口/目标白名单 |
| 跨租户横向移动 | 扫描其他租户 Pod/数据 | §7 realm 隔离 + 事件级过滤 |
| 供应链投毒 | 第三方插件/解析器含恶意代码 | 来源与签名清单，摘要按 digest 核验 |

**门禁模型**：网络层标签策略不足以覆盖高频沙箱与 FQDN 维度；系统提供专注 egress 的 sidecar 模型。

## 2 信任边界登记

```ts
defineKey<TrustBoundary[]>('@zeta-agent/security:boundaries');
interface TrustBoundary {
  kind: 'inproc-fiber' | 'inproc-vm' | 'bubblewrap' | 'container' | 'microvm' | 'remote';
  isolates: ('fs'|'pid'|'net'|'syscall')[];
  survivesKernelExploit: boolean;
  startupMs: number;
  auditSink: AuditSink;
}
```

`inproc-fiber` 只是协作式隔离（fiber 可被恶意代码突破）；真正的安全边界从 `inproc-vm`（QuickJS/WASM）起步。启动期生成 trust manifest 供审计。

**禁止的默认行为**：系统不以宿主直执行（`direct`）作为默认后端；执行必须经注入的 `ExecutionBackend`。

## 3 执行隔离：ExecutionBackend seam

执行后端契约：

```ts
interface ExecutionBackend {
  name: string;
  capabilities(): LayerState[];           // active|degraded|unsupported|disabled
  run(cmd: Command, opts: RunOptions): Handle;
  createSession?(opts: SessionOptions): Session;  // bubblewrap per-exec
  dispose(): Disposer;
}
ctx.set(executionBackendKey, backend);     // coeffect 注入，应用只依赖 facade
```

宿主可注入的执行后端包括：`inproc-vm`（QuickJS/WASM）、`bwrap-session`（每工具调用一个 disposable session，`workspace.mode:'overlay'`、`env_passthrough.mode:'deny'`、`shareNet:false`）、`container`、`microvm/remote`（gRPC）。session 句柄与 `ctx.effect` 绑定，工具卸载时逆撤销。**核心不内置这些后端，也不提供系统级隔离**；执行隔离由宿主注入。

**硬化底座**：Landlock 路径白名单 + seccomp denylist + capability drop + 真实 setuid；策略经 `memfd_create` 传递不落盘。系统采用 **fail-closed**：关键隔离层不可用时拒绝执行，不静默降级为宿主直执行。

## 4 egress：发射的门禁

egress 门禁由宿主注入的 sidecar 实施：sidecar 与 workload 共享 netns、持有唯一 NET_ADMIN，工作负载没有旁路。

```ts
ctx.intercept(networkPolicyKey, {
  defaultAction: 'deny',
  egress: [{ action:'allow', target:'api.anthropic.com', ports:[443] }],
  denyAlways: [],            // 平台 floor，普通插件不可覆盖（required root）
  reachablePortsCap: [53,80,443],
});
```

三层强制（DNS 默认拒绝 → nftables → 平台覆盖，平台 deny 永远压过用户 allow）+ L7 MITM。`effects` 插件在 commit 派发前校验发射目标——这是 [plugin-system §13 的默认 withhold 策略](./plugin-system.md#13-设计边界与默认策略) 的"目标白名单"补充：withhold 管时序，egress 管目标。fail-closed：策略应用失败即 500，绝不以 no-op 放行。

## 5 凭证：SecretProvider

凭证由 `SecretProvider` 契约管理：

```ts
interface SecretProvider {
  issue(input: {name; binding:{scheme,host,path,methods}; ttl}): Placeholder;  // 返回 __zeta_secret_x__
  resolveAtBoundary(placeholder, request): Headers;  // 出口侧替换为真实头，响应脱敏
}
ctx.set(secretsKey, broker);   // 唯一写入者
```

- 沙箱内只放 fake 环境变量（如 `ANTHROPIC_API_KEY=fake-key-inside-sandbox`），真实密钥只在 broker；
- 按 scheme+host+port+method+path **唯一绑定**，出口侧注入；
- 写操作带 `expectedRevision`（冲突 412），读一律 sanitized；
- **凭证永不进会话/snapshot/日志**；不得明文落库、不得硬编码默认密钥、不得用弱摘要保存。

## 6 审计：AuditSink

**采样日志不是审计轨迹**：agent 自身日志可被 prompt injection 篡改或采样丢弃；审计轨迹必须进程外、只读、带完整性标记：

```ts
interface AuditSink {
  append(rec: {ts; actor; tenant; pluginId; toolName; argsDigest; decision; resultDigest; causalId}): void;
  finalized(rev): 'complete'|'complete-with-drops'|'incomplete';
}
```

- 只追加、可签名；自演化晋升/withhold 副作用必写；
- 与 operational log 分离；凭证值/域名不进 label；
- 以 `finalized.<rev>.json` 标记回答"这些日志可信吗"。
- **审计后端边界**：`AuditSink` 由宿主注入；独立进程 + 本地 socket NDJSON 是推荐形态，签名密钥只驻审计进程，主进程只持端点、append 入有界队列，finalize/verify 跨进程执行。facade 默认使用 memory transport，socket 形态需显式注入；重启不从已有日志重建链状态。

## 7 多租户：identity 与 realm

```ts
interface Principal { userId: string; spaceId: string; realm: symbol }
// 启动时 ctx.isolate(ToolsKey, realmFor(spaceId))，所有 per-tenant 资源经 realm 解析
```

- **避免进程级全局单例与手工空间校验**：per-tenant 资源一律经 realm 解析，不依赖分散的手动检查；
- **事件级过滤**：cordis `Context.filter` + 我们的 `Scoped<T>` 实现跨租户事件路由；
- **配额作为 coeffect**：`QuotaService{check({tenant,tool}),reserve({tokens,qps})}`，withhold 前先 reserve，确保配额可落地；
- **经验库隔离**（自演化）：per-domain + per-mode 各持一个，只读更早任务。
- **事件隔离契约**：`listeners` 按 realm 分桶，`isolate(realm)` 派生 context 的事件严格隔离（root 与派生互不串扰），`on/emit/dispose` 均绑定 realm；facade 自己的 eventBus/stream 是独立总线，不在 realm 隔离范围。
- **租户治理契约**：缺省为 `multi-tenant`，缺 origin 抛 `TENANT_ORIGIN_REQUIRED`、缺 per-realm 工厂抛 `TENANT_FACTORY_REQUIRED`，无共享回退；`single-tenant` 必须由装配点显式声明。配额经 `quotaKey` coeffect 按 realm provide，覆盖工具/token/qps；对象 host 实例身份绑定 realm/principal/space，跨 realm grant 被拒。

## 8 错误模型

错误模型契约：

```ts
defineErrorCode(code, { msg, affectStability, retryable, level: 'warn'|'error'|'cancel' });
interface AgentError { code; msg; level; retryable; affectStability; cause?; debugURL?; extra }
```

- **AIError 11 类 reason**：InvalidRequest/Auth/RateLimit/Quota/ContentPolicy/ProviderInternal/Transport/InvalidProviderOutput/UnknownProvider/Timeout/UnsupportedOperation，带 `isRetryable` 判定表；
- **部分失败分级**：节点 warn 不终止 turn，`PartialFailureMatrix[tool]` 定义 onError/retryable/maxRetry/compensation；
- **分层重试**：指数+jitter+retry-after cap（15min 防恶意）+ 不可达独立预算 + timeout 限次 + `retryOneShot`；
- **工具失败边界**：`ToolFailure` → tool-result error 让模型自我纠正，非 ToolFailure 视为 defect；
- **错误携带 DebugURL** 关联因果 trace。

## 9 能力探测

依赖沙箱/密钥/审计的工具插件在 `install()` 时必须调用 `api.capabilities()`：

```ts
api.capabilities(): { isolation: LayerState; seccomp: LayerState; fsConfinement: LayerState;
                      auditSink: LayerState; egressDefaultDeny: LayerState }
```

关键层返回 `unsupported|degraded` 则插件 FAILED 或显式降级——**禁止"假设 enforcement 有效"**。**执行隔离由宿主注入，核心不提供系统级隔离**；这也是 [plugin-system §8 自演化前置检查](./plugin-system.md#8-自演化与安全管理) 的硬要求。

## 10 交叉引用与验证

| 本文结论 | 设计依据 | 验证方式 |
| --- | --- | --- |
| 威胁模型 | [事实登记](../architecture/fact-registry.md) | 威胁清单覆盖 |
| 执行隔离 seam | `ExecutionBackend` 契约（本文 §3） | capabilities 状态可核验 |
| egress 门禁 | [plugin-system §13](./plugin-system.md#13-设计边界与默认策略) | 发射目标白名单测试 |
| 凭证不持明文 | `SecretProvider` 契约（本文 §5） | 日志/snapshot 无明文 |
| 审计完整性 | `AuditSink` 契约（本文 §6） | finalized 标记 |
| 错误模型 | `AgentError` 码表（本文 §8） | 码表 + 部分失败测试 |
| 能力探测 | `api.capabilities()` 契约（本文 §9） | 关键层降级即 FAILED |

**总索引**：[README.md](../README.md)　|　**事实基线**：[事实登记](../architecture/fact-registry.md)
