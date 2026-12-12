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

- 系统采用 Bun monorepo：版本由根 `package.json` 的 `devEngines.runtime`/`packageManager` 固定，`bun.lock` 为唯一依赖锁定文件；具体数值不在此复制，以根 `package.json` 为准（`scripts/check-agent-conventions.mjs` 编码锁定校验）。
- Bun 原生支持 TypeScript/TSX 执行与 workspaces；`bunfig.toml` 的 `[test]` preload 同时包含 `scripts/test-preload.ts` 与 `@opentui/solid/preload`。

### 3.2 Turborepo

构建工具的事实源为根 `turbo.json` 与根 `package.json` 的 `workspaces`/`scripts`，不在此复制配置：

- workspace glob 为 `apps/*`、`packages/*`、`packages/components/*`（见根 `package.json`）；`packages/components/` 同时是分组目录与聚合包 `@zeta-agent/components`（自带 `package.json`）。
- 任务语义见 [§8](#8-构建任务图)；构建顺序由依赖图派生，与 [framework-model §5.1](./framework-model.md#51-组件子包清单与依赖图c-方案) 一致。

### 3.3 OpenTUI 与 SolidJS

终端 UI 绑定（`@opentui/solid` 家族）的 API 事实基础在 [agent/tui.md §2](../agent/tui.md#2-opentui-solid-事实基础) 单点维护，本节不再复制。版本以根 `package.json` 与 `bun.lock` 为准；JSX 配置（`jsx: "preserve"`、`jsxImportSource: "@opentui/solid"`）由根 `tsconfig.json` 声明并被 `scripts/check-agent-conventions.mjs` 编码。

### 3.4 版本与锁定策略

版本数值不在此复制：事实源为根 `package.json`（`devEngines`/`packageManager`/`devDependencies`/`dependencies`）与 `bun.lock`，bun 锁定值由 `scripts/check-agent-conventions.mjs` 编码。保留的策略理由：

- bun 固定版本：复现性；preload 与原生渲染器对运行时敏感。
- typescript/turbo：类型检查与构建图基线，精确版本写入 lockfile 复现。
- solid-js：安全基线（≥1.9.16）。
- `@opentui/solid` + core + keymap：同一发布族同版本对齐，键位库经受控 seam 接入。


## 7 包包名与版本策略

包命名与版本策略已全部编码在 `scripts/check-agent-conventions.mjs`（含根 `package.json` 的 bin 指向与各包清单校验），本节只保留指针：

- npm scope 为 `@zeta-agent/*`（根工作区包名 `zeta-agent-workspace`，CLI bin 名 `zeta`）；内部依赖用 `workspace:*`；各包 `private`、版本、`type: "module"`、`exports` 至少含 `"."` 与 `"./package.json"`，由检查强制。
- coeffect 键命名空间前缀为 `@zeta-agent/...`，见 [framework-model §6.2](./framework-model.md#62-键命名空间防止-key-collision)，字面量由检查静态扫描。
- 外部依赖锁定：精确版本写入 `bun.lock`；`bun install --frozen-lockfile` 用于 CI（工作流与供应链门编码）。



## 8 构建任务图

构建任务图的事实源为根 `turbo.json` 与根 `package.json` 的 `scripts`，不在此复制配置（此前手工复制的 JSON 与当前 `turbo.json` 已不一致）。保留不变量：

- `build` 任务 `"dependsOn": ["^build"]` 且 `"outputs": ["dist/**"]`：先构建依赖包再构建本包，产物落在各包 `dist/**`（由 `.gitignore` 忽略、不入库）；`typecheck`/`test` 不声明缓存产物之外的依赖；`dev` 不缓存且常驻（`cache: false, persistent: true`）。具体字段以 `turbo.json` 为准。
- 任务顺序由依赖图派生，与 [framework-model §5.1](./framework-model.md#51-组件子包清单与依赖图c-方案) 依赖图一致；依赖图无环由 `scripts/guard-architecture.mjs` 强制。
- 分组目录 `packages/components/` 自身带有聚合包 `package.json`（`@zeta-agent/components`），并作为 workspace glob 的容器参与构建。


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

**性能预算**（定义可强制的上限）：预算接口定义在 `packages/deploy/src/budget.ts` 的 `PerformanceBudget`，数值上限在 `quality-gates.config.json` 的 `performance.budget` 并由 `scripts/gate-performance.mjs` 执行，不在此复制接口。

`ctx.effect` 在工具/turn 边界检查预算：context 预算拆为硬终止线与压缩阈值双阈值（越过压缩阈值先触发压缩，为压缩 turn 预留空间，超硬终止线才 degrade/kill）并落审计事件；`peakLiveContextTokens` 为一等预算指标：成本/延迟/内存由 peak 决定而非累计量。

**Profiling 工具**：TUI Debug HUD（`monitorEventLoopDelay` + cpu/rss ring + p99，见 [observability.md §6](../framework/observability.md#6-debug-hud-与诊断)）；首帧时间（TimeToFirstDraw）；effect/fiber 派发延迟。

**性能口径**：基准采用中位数 + min、warm-up、交错抗 JIT、`--base <main> --head .` 对比；阈值在脚本层门禁执行。长会话使用虚拟滚动（`@tanstack/solid-virtual`），避免 `For each={messages()}` 全量挂载——见 [tui.md §4](../agent/tui.md#4-agentevent-solid-signal-映射) 的性能约束。

**TUI 帧率**：`CliRendererConfig { targetFps:60, gatherStats:false, openConsoleOnError:false }`，全屏动画期间临时降到 30 并恢复。





## 文档关系

| 关系 | 文档 |
| --- | --- |
| 所属目录索引 | [./README.md](./README.md) |
| 全局索引 | [总索引](../README.md) |
| 设计事实 | [事实登记与来源分级](./fact-registry.md) |
