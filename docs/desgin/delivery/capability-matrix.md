# 设计能力清单

> **用途**：列明系统最终提供的能力及其装配契约。系统通过公开 API 提供显式注入点，标准 profile 按设计装配默认集合。
> **装配口径**：`local-safe` 为默认 profile；`local-full` / `daemon` / `remote` / `research` / `multi-tenant` 为显式选择的 profile，未知 profile 失败关闭。

## 设计口径

- **显式可注入**：SDK/调用方可通过公开 API 注入该能力的实现并按其契约运行。
- **默认启用**：该能力由默认 CLI、`createAgent()` 或对应 profile 装配，具体集合见下方机器可读装配清单。
- **显式启用**：未纳入默认装配的能力由调用方显式启用；启用路径不改变安全护栏与失败关闭约定。

## 设计能力清单

| 能力 | 默认启用 | 显式可注入 |
| --- | --- | --- |
| Framework Context/Fiber | 是 | 是 |
| 事件五模式 | 按 profile 显式启用 | 是 |
| Registry/Seam/Health | 按 profile 显式启用 | 是 |
| Loader/HMR | 是 | 是 |
| Objects 进程内 + 跨进程最小集 | 否（显式启用） | 是 |
| Agent Event/State | 是 | 是 |
| Agent Framework `createAgent` | 按 profile 显式启用 | 是 |
| Agent Facade `createAgent` | 是 | 是 |
| Provider OpenAI 兼容 | 是 | 是 |
| 内置 read/ls/grep/find | 是 | 是 |
| 内置 write/edit | 按 profile 显式启用 | 是 |
| bash/powershell | 按 profile 显式启用 | 是 |
| 统一 ToolPipeline | 是 | 是 |
| Permission/Approval | 按 profile 显式启用 | 是 |
| Durable Effects | 是（默认内存 journal；crash-durable 需显式后端） | 是 |
| Egress | 是 | 是 |
| Credential Broker | 按 profile 显式启用 | 是 |
| AuditSink | 按 profile 显式启用 | 是 |
| Realm 多租户 | 按 profile 显式启用 | 是 |
| SessionStore | 是 | 是 |
| Compaction/Offloader | 是 | 是 |
| Skills/Resources | 按 profile 显式启用 | 是 |
| MCP | 按 profile 显式启用 | 是 |
| TUI/OpenTUI | 是 | 是 |
| CLI print/json/rpc | 是 | 是 |
| Deploy local/daemon/remote | 按 profile 显式启用 | 是 |
| Research/Promotion/Fitness | 否（显式启用） | 是 |
| Observability | 是 | 是 |

装配契约：默认 profile 装配上表标记为“是”的能力；“按 profile 显式启用”项在对应 profile 或调用方显式装配后生效；“否（显式启用）”项不进入默认集合。所有能力的注入路径遵循同一公开 API 与失败关闭约定。

## 机器可读装配清单

下列 JSON 由 `scripts/check-capability-matrix.mjs` 与 `packages/agent/src/assembly/builtins.ts` 的 `builtinIdsForProfile()` 逐项比对；builtin 注册表变化时必须同步本块，保持装配契约一致。

```json
{
  "basis": "packages/agent/src/assembly/builtins.ts",
  "profiles": {
    "local-safe": [
      "builtin:bash",
      "builtin:edit",
      "builtin:find",
      "builtin:grep",
      "builtin:ls",
      "builtin:powershell",
      "builtin:read",
      "builtin:write",
      "mode:interactive",
      "mode:json",
      "mode:print",
      "mode:rpc",
      "session:store",
      "skills:registry"
    ],
    "local-full": [
      "builtin:bash",
      "builtin:edit",
      "builtin:find",
      "builtin:grep",
      "builtin:ls",
      "builtin:powershell",
      "builtin:read",
      "builtin:write",
      "mode:interactive",
      "mode:json",
      "mode:print",
      "mode:rpc",
      "service:prompts:registry",
      "service:resources:watcher",
      "service:themes:registry",
      "session:store",
      "skills:registry"
    ],
    "daemon": [
      "builtin:bash",
      "builtin:edit",
      "builtin:find",
      "builtin:grep",
      "builtin:ls",
      "builtin:powershell",
      "builtin:read",
      "builtin:write",
      "mode:interactive",
      "mode:json",
      "mode:print",
      "mode:rpc",
      "service:prompts:registry",
      "service:resources:watcher",
      "service:session:control",
      "service:themes:registry",
      "session:store",
      "skills:registry"
    ],
    "remote": [
      "builtin:bash",
      "builtin:edit",
      "builtin:find",
      "builtin:grep",
      "builtin:ls",
      "builtin:powershell",
      "builtin:read",
      "builtin:write",
      "mode:interactive",
      "mode:json",
      "mode:print",
      "mode:rpc",
      "service:prompts:registry",
      "service:resources:watcher",
      "service:session:control",
      "service:themes:registry",
      "session:store",
      "skills:registry"
    ],
    "research": [
      "builtin:bash",
      "builtin:edit",
      "builtin:find",
      "builtin:grep",
      "builtin:ls",
      "builtin:powershell",
      "builtin:read",
      "builtin:write",
      "mode:interactive",
      "mode:json",
      "mode:print",
      "mode:rpc",
      "service:prompts:registry",
      "service:resources:watcher",
      "service:themes:registry",
      "session:store",
      "skills:registry"
    ],
    "multi-tenant": [
      "builtin:bash",
      "builtin:edit",
      "builtin:find",
      "builtin:grep",
      "builtin:ls",
      "builtin:powershell",
      "builtin:read",
      "builtin:write",
      "mode:interactive",
      "mode:json",
      "mode:print",
      "mode:rpc",
      "service:prompts:registry",
      "service:resources:watcher",
      "service:session:control",
      "service:themes:registry",
      "session:store",
      "skills:registry"
    ]
  }
}
```


