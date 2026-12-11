# 工程化：技术栈、构建与运行形态

> **文档定位**：声明系统的最终工程形态——技术栈、包命名与版本、构建任务图、运行形态。
> **所属索引**：[本目录索引](./README.md) · [总索引](../README.md)
> **设计事实**：[事实登记与来源分级](./fact-registry.md)。

## 目录

- [3 技术栈事实核对](#3-技术栈事实核对)
- [7 包命名与版本策略](#7-包包名与版本策略)
- [8 构建任务图](#8-构建任务图)
- [9 运行形态：CLI / SDK / RPC / 静默模式](#9-运行形态cli-sdk-rpc-静默模式)
- [9.1 部署拓扑与三态运行](#91-部署拓扑与三态运行)
- [9.2 性能预算与诊断](#92-性能预算与诊断)

## 3 技术栈事实核对

### 3.1 Bun + TypeScript

- 系统采用 Bun monorepo（bun v1.4.5）：`package.json` 为 ESM，`typescript: ^5.9.2`，`bun.lock` 为唯一依赖锁定文件。
- Bun 原生支持 TypeScript/TSX 执行与 workspaces；`bunfig.toml` 契约要求 `preload = ["@opentui/solid/preload"]`。
- 工具链的权威配置为工作区 `package.json` / `bun.lock` 与终端 UI 绑定的官方 API 文档。

### 3.2 Turborepo

构建工具的契约如下：

- 根 `package.json` 声明 `"workspaces": ["apps/*", "packages/*"]`，并配根 `turbo.json` 与 `bun.lock`。
- 任务声明在 `turbo.json` 的 `tasks` 中；`"dependsOn": ["^build"]` 表示先构建依赖包再构建本包；同包内任务依赖用不带 `^` 的字符串；`"outputs": ["dist/**"]` 才缓存产物；`dev` 任务设 `"cache": false, "persistent": true`。
- 根脚本用 `turbo run build`，避免与子命令冲突；根 `devEngines.packageManager` 锁定 bun 版本。
- 构建工具不支持嵌套包（`apps/**` / `packages/**`），故用 `packages/*` + `packages/group/*` 且不建 group 的 `package.json`。

→ 完整 `turbo.json` 契约见 [§8](#8-构建任务图)。

### 3.3 OpenTUI 与 SolidJS

终端 UI 绑定的契约如下：

- 终端 UI 核心提供组件树渲染、Flexbox 布局、终端输入处理与按 cell 增量更新；TypeScript 绑定为 `@opentui/solid`。
- 版本锁定：`@opentui/solid`、core 与 `@opentui/keymap` 同为 `^0.9.9`，`solid-js` peer `^1.9.12`（安全基线 ≥1.9.16）；安装命令 `bun install solid-js@^1.9 @opentui/solid @opentui/keymap`。
- 配置：TS `jsx: "preserve"`, `jsxImportSource: "@opentui/solid"`；Bun `bunfig.toml` 加 `preload = ["@opentui/solid/preload"]`。
- 入口：`import { render } from "@opentui/solid"; await render(() => <App />)`；`render` 不返回 disposer，渲染器销毁负责 dispose Solid root 与 `onCleanup`。
- Hooks：`useRenderer()`, `useKeyboard()`, `onResize()`, `onFocus/blur`, `useTerminalDimensions()`, `usePaste`, `useSelectionHandler`, `useTimeline()`；特殊组件 `Portal`, `Dynamic`。
- **插件槽位**：`createSolidSlotRegistry(renderer, context, options?)`, `Slot`, `createSlot()`, `SolidPlugin<TSlots,TContext>`；运行时加载 TSX 插件需 `import "@opentui/solid/runtime-plugin-support"`。
- 自定义 renderable：`extend({ custom_box: BoxRenderable })` + `declare module "@opentui/solid" { interface OpenTUIComponents { ... } }`。
- 测试：`testRender(() => <App />, {width, height})` + `renderOnce()` + `captureCharFrame()`（配合 `bun:test`）。
- 组件：Text / Box / Input / Textarea / Select / TabSelect / ScrollBox / Code / Markdown / Diff 等；Solid 用 snake_case 多词标签（`<tab_select>`）。

→ TUI 设计详见 [agent/tui.md](../agent/tui.md)。

### 3.4 版本与锁定策略

| 依赖 | 锁定约束 | 契约理由 |
| --- | --- | --- |
| bun | `devEngines.packageManager` 固定 `bun@1.4.5` | 复现性；preload 与原生渲染器对运行时敏感 |
| typescript | `^5.9.2` | 类型检查基线 |
| turbo | 具体版本写入 lockfile | 构建图可复现 |
| solid-js | `^1.9.16` | 安全基线 |
| @opentui/solid + core + keymap | `^0.9.9`，同版本对齐 | 同一发布族，键位库经受控 seam 接入 |


## 7 包包名与版本策略

- npm scope 统一为 `@zeta-agent/*`：根工作区包名 `zeta-agent`，CLI 二进制名 `zeta-agent`。
- 全部 coeffect 键的命名空间前缀为 `@zeta-agent/...`（如 `@zeta-agent/tools:registry`），见 [framework-model §6.2](./framework-model.md#62-键命名空间防止-key-collision)。
- 内部包为 private、版本统一，依赖用 workspace 协议引用：`"@zeta-agent/framework": "workspace:*"`。
- 所有包 `"type": "module"`，`exports` 至少 `"."` 与 `"./package.json"`；稳定子路径显式声明（如 `@zeta-agent/framework/objects`）。
- 外部依赖锁定：精确版本写入 lockfile；`bun install --frozen-lockfile` 用于 CI。



## 8 构建任务图

```json
{
  "$schema": "https://turborepo.dev/schema.json",
  "tasks": {
    "build": {
      "dependsOn": ["^build"],
      "outputs": ["dist/**"]
    },
    "typecheck": {
      "dependsOn": ["^build"],
      "outputs": []
    },
    "test": {
      "dependsOn": ["build"],
      "outputs": ["coverage/**"]
    },
    "dev": {
      "cache": false,
      "persistent": true
    }
  }
}
```

根 `package.json` 脚本：

```json
{
  "private": true,
  "workspaces": ["apps/*", "packages/*", "packages/components/*"],
  "devEngines": { "packageManager": { "name": "bun", "version": "1.4.5" } },
  "scripts": {
    "build": "turbo run build",
    "typecheck": "turbo run typecheck",
    "test": "turbo run test",
    "dev": "turbo run dev"
  },
  "devDependencies": { "turbo": "<pinned>", "typescript": "^5.9.2" }
}
```

任务顺序由 `dependsOn: ["^build"]` 自动得到 `cordis → {events, capabilities, process} → {loader, observability, security} → framework facade → {runtime, tools, session} → agent-framework facade → {agent, tui} → cli`，与 [§5.1 依赖图](./framework-model.md#51-组件子包清单与依赖图c-方案) 一致。`build` 产物放各包 `dist/**`；`dev` 不缓存。分组目录 `components/` 自身无 `package.json`，不产生 turbo 任务，只作为 workspace glob 的容器。


## 9 运行形态：CLI / SDK / RPC / 静默模式

| 形态 | 入口 | 说明 |
| --- | --- | --- |
| 交互 CLI | `apps/zeta-cli` + `@zeta-agent/tui` | 默认形态；OpenTUI 渲染 |
| SDK | `@zeta-agent/agent` 的 `createAgent()` | 供外部程序嵌入；事件流可订阅 |
| print / JSON | CLI flag `--print` / `--json` | 不启动 TUI，输出最终消息或 JSON 事件 |
| RPC | CLI `--rpc` | 通过 stdin/stdout JSON-RPC 暴露 agent 控制面 |

所有形态共享同一个 `ctx` + fiber loader；TUI 只是众多 observer 之一。这保证汇合判据可在无 UI 的测试中验证。

### 9.1 部署拓扑与三态运行

**三态运行形态**（沿用 §9 的 facade，仅部署拓扑不同）：

| 形态 | 部署单元 | 适用场景 |
| --- | --- | --- |
| **local 单文件** | `zeta-cli` 单二进制（内嵌 SQLite + inproc backend + prompts/skills/schema） | 离线 / air-gapped / 个人使用 |
| **daemon 本地守护** | `zeta-daemon` 本地 HTTP + token + IPC heartbeat/autoRestart | 多客户端共享、IDE/桌面接入 |
| **remote 远程** | SDK/gRPC + 远程执行后端（容器/microVM） | 团队/云端、不可信代码 |

```mermaid
flowchart TB
    subgraph L["local 单文件"]
        CLI["zeta-cli (Bun compile)<br/>内嵌 SQLite + inproc backend"]
    end
    subgraph D["daemon 本地守护"]
        GW["本地 HTTP + X-ZETA-TOKEN"]
        DM["zeta-daemon<br/>heartbeat / autoRestart / IPC"]
        GW --> DM
    end
    subgraph R["remote 远程"]
        SDK["SDK / gRPC"]
        SRV["zeta-server（控制面）"]
        EXE["执行后端<br/>container / microVM + egress sidecar"]
        SDK --> SRV --> EXE
    end
    CLI --> GW
    GW --> SDK
```

**运行契约**：local 单文件发布物由 `scripts/build-local.ts` 以 Bun compile 生成目标矩阵，manifest 记录 SHA-256 并校验主二进制与嵌入资源同架构；daemon 形态为 HTTP + token + IPC heartbeat/autoRestart（`packages/deploy/src/daemon.ts`）；remote 形态提供 SDK 与远程 backend（`packages/deploy/src/remote.ts`），走 `/rpc` 的 HTTP JSON-RPC 并映射 gRPC 风格状态码。wire-level gRPC server/client 由 `packages/deploy/src/grpc.ts` 提供，完整 gRPC 控制面作为可选拓扑。readiness/liveness/configDigest 接运行时/RPC，configDigest 由 `canonical.ts` 的 canonical encoding + SHA-256 生成。默认 profile 仅装配 local；daemon/remote 需显式启用。构建矩阵与运行矩阵分层：构建阶段只做构建与静态校验，运行阶段覆盖三平台宿主运行。

**运营契约**：
- 框架暴露 `AgentRuntime.readiness() / liveness() / configDigest()` seam，`--rpc` 可直接查询；
- 容器部署配 liveness/readiness probe + 资源限制 + Recreate 滚动策略；密钥走 Secret 引用而非明文 `value`；
- 灰度/回滚沿用 [plugin-system §8.2 晋升状态机](../agent/plugin-system.md#82-晋升状态机uml)：`qualify → canary → digest 校验 → promote/rollback`；
- 单文件二进制须做**架构校验**：`NativeArch.verify(file, arch)` 校验主镜像与所有嵌入资源同架构，避免跨架构嵌入资源导致终端无法启动；
- 12 target 矩阵：`os (linux/darwin/win32) × arch (arm64/x64) × libc (glibc/musl) × avx2 baseline`；原生资源用 `import with {type:"file"}` 嵌入；
- 启动关键路径：重模块（OTLP 五件套、Sentry）用 `await import()`，写测试断言"首帧不 await telemetry、产物无顶层 sentry import"。

### 9.2 性能预算与诊断

**性能预算**（定义可强制的上限）：
```ts
interface PerformanceBudget {
  maxSteps?: number;              // turn 内最大步骤
  maxToolCalls?: number;          // 单次执行工具调用数
  maxOutputBytes?: number;        // 输出裁剪（boundOutput）——须与压缩阈值联动，见下
  // 上下文预算拆为双阈值 + peak 指标
  totalContextLimit?: number;     // 硬终止线
  compactionThreshold?: number;   // 越过即触发压缩，为压缩 turn 预留空间
  peakLiveContextTokens?: number; // 一等预算指标：成本/延迟/内存由 peak 决定而非累计量
  maxWallMs?: number; maxCpuMs?: number; maxMemBytes?: number;
}
```
`ctx.effect` 在工具/turn 边界检查预算：越过 `compactionThreshold` 先触发压缩，超 `totalContextLimit` 才 degrade/kill，并落审计事件。

**Profiling 工具**：TUI Debug HUD（`monitorEventLoopDelay` + cpu/rss ring + p99，见 [observability.md §6](../framework/observability.md#6-debug-hud-与诊断)）；首帧时间（TimeToFirstDraw）；effect/fiber 派发延迟。

**性能口径**：基准采用中位数 + min、warm-up、交错抗 JIT、`--base <main> --head .` 对比；阈值在脚本层门禁执行。长会话使用虚拟滚动（`@tanstack/solid-virtual`），避免 `For each={messages()}` 全量挂载——见 [tui.md §4](../agent/tui.md#4-agentevent-solid-signal-映射) 的性能约束。

**TUI 帧率**：`CliRendererConfig { targetFps:60, gatherStats:false, openConsoleOnError:false }`，全屏动画期间临时降到 30 并恢复。





## 文档关系

| 关系 | 文档 |
| --- | --- |
| 所属目录索引 | [./README.md](./README.md) |
| 全局索引 | [总索引](../README.md) |
| 设计事实 | [事实登记与来源分级](./fact-registry.md) |
