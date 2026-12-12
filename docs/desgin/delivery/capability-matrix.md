# 设计能力清单

> **用途**：列明系统最终提供的能力及其装配契约。系统通过公开 API 提供显式注入点，标准 profile 按设计装配默认集合。
> **装配口径**：`local-safe` 为默认 profile；`local-full` / `daemon` / `remote` / `multi-tenant` 为显式选择的 profile，未知 profile 失败关闭。

## 设计口径

- **显式可注入**：SDK/调用方可通过公开 API 注入该能力的实现并按其契约运行。
- **默认启用**：该能力由默认 CLI、`createAgent()` 或对应 profile 装配，具体集合见下方机器可读装配清单。
- **显式启用**：未纳入默认装配的能力由调用方显式启用；启用路径不改变安全护栏与失败关闭约定。

## 设计能力清单

能力清单的逐项归属不在此以散文表格复制（此前表格与下方 JSON 已不一致）：builtin 的 profile 归属以紧随其后的机器可读装配清单为准，该清单由 scripts/check-capability-matrix.mjs 与 packages/agent/src/assembly/builtins.ts 逐项比对。非 builtin 能力（框架语义、工具流水线、权限、持久化、安防等）按「设计口径」三档理解：默认启用、按 profile 显式启用、显式可注入，具体以对应设计文档与能力诊断为准。

装配契约：所有能力的注入路径遵循同一公开 API 与失败关闭约定；行级差异以 JSON 块、能力诊断与 builtins.ts 为准。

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


