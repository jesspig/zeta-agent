# 工具与策略：顺序、流水线与权限

> **文档定位**：工具与策略：顺序、流水线与权限的最终契约。
> **所属索引**：[本目录索引](./README.md) · [总索引](../README.md)
> **契约依据**：[事实登记](../architecture/fact-registry.md)。

## 目录

- [7 顺序敏感部分：中间件与提示词](#7-顺序敏感部分中间件与提示词)
- [8 工具流水线](#8-工具流水线)
- [9 权限与沙箱 hook](#9-权限与沙箱-hook)

## 7 顺序敏感部分：中间件与提示词

顺序契约：不同键上的操作天然可交换，同键操作需要可交换见证；**有序链不可交换**。

| 机制 | 是否可交换 | 处理方式 |
| --- | --- | --- |
| 工具注册（唯一 id + 逆删除） | ✅ 可交换 | 可任意顺序加载；用 `commutative: true` 声明 |
| 事件监听器注册 | ✅ 可交换 | 但**触发顺序**敏感 → 用显式 `priority` 声明 |
| `beforeToolCall` / `afterToolCall` 钩子 | ❌ 不可交换 | 声明为有序 coeffect（`before` 依赖 + `priority`），按拓扑序执行 |
| 提示词 sections 拼接 | ❌ 不可交换 | 按 section key 的声明顺序 |
| 中间件链（请求改写） | ❌ 不可交换 | 显式顺序；冲突由插件管理器报告 |

**契约**：`AgentPluginApi` 的 `addBeforeToolCall(fn, options?)` 中 `options` 为 `{ priority?: number; before?: readonly string[] }`：`priority` 默认 100、升序生效（同值按注册序），`before` 声明必须先执行的条目名并参与拓扑排序（如 `["@zeta-agent/framework/permissions"]`）；成环时环内条目 `FAILED`，不影响其他条目。装配层未透传 `options` 时，顺序退化为注册序——这是装配边界，不构成第二条排序规则。


## 8 工具流水线

工具流水线阶段：

```
prepareToolCall:
  查工具（未找到→error result，不进 hook）
  → prepareArguments（兼容 shim）
  → 参数 schema 等价校验（validateToolArguments）
  → beforeToolCall 链（block→error result，reason 作文本，可带 terminate）
  → 异常→error result
executePreparedToolCall:
  durationMs 只包 execute()
  onUpdate 回调的 promise 在 settle 后统一 await；迟到更新丢弃
finalizeExecutedToolCall:
  afterToolCall 链按字段覆盖（content/details/usage/terminate/isError）
  structuredContent 规则：after.content ? undefined : result.structuredContent（除非显式给）
emit tool_execution_end（完成顺序）+ 按源码顺序落 toolResult
```

- `executionMode` 与全局 `toolExecution` 决定串行/并行；并行时 preflight 串行、执行 `Promise.all`、结果按源码顺序落盘。
- `terminate`：**仅当整批所有 finalized result 都为 true** 才停止后续模型调用。
- `runToolCall` 公开 API：复用同一流水线，但**不发事件、不加消息**。
- 工具执行以 fiber 插件形式存在时，`execute()` 内的资源获取通过 `ctx.effect` 跟踪；发射操作不纳入该跟踪。


## 9 权限与沙箱 hook

框架本身**不做权限判断**，只提供插件钩子：

- `beforeToolCall` 链是权限 gate：可 `block`（reason 反馈给模型，可 terminate）。
- **单调 guard**：权限否决的契约是 `ToolGuard = (exec) => string | ToolGuardDenial | undefined`；`undefined` 保留 waterfall 决定，返回 reason **只能收紧权限**。类型上不提供 allow 结果：任意 listener 顺序下 deny 都不会变回 allow。`beforeToolCall` 的 block 属可协商 waterfall，guard 是不可翻回的否决。
- **裁决等级**：`PermissionBehavior`（`ALLOW`/`DENY`/`ASK`/`PASSTHROUGH`）与取严逻辑（`PASSTHROUGH < ALLOW < ASK < DENY`，同级取后者 reason；`bypass` 可跳过非 bypass-immune 的 ASK）定义在 `packages/agent-framework/src/tools/permission-guard.ts`，框架不提供审批通道本身，ASK 的最终处置由上层权限插件决定。
- `afterToolCall` 链做审计与结果改写（decision union：只能替换 `content` 或 `value` 之一）。
- 具体策略（路径白名单、只读数据库、命令审批）由上层插件通过 `ctx.intercept` 的元数据实现；拦截可在运行时增删而**不触发工具 reload**。
- 不可信代码隔离由外部沙箱提供；框架只提供 `execute` 边界，不承诺安全。


## 文档关系

| 关系 | 文档 |
| --- | --- |
| 所属目录索引 | [./README.md](./README.md) |
| 全局索引 | [总索引](../README.md) |
| 事实来源 | [事实登记与交叉验证矩阵](../architecture/fact-registry.md) |
