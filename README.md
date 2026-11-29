# zeta-agent

万物皆插件的 Agent Harness。本项目依据公开论文与规格自行实现 effect / coeffect / fiber 语义，采用「两个框架 + facade + 应用形态」的分层结构。

## 定位

zeta-agent 面向需要可组合、可观测、可扩展 Agent 运行时的开发者。核心语义来自公开论文与规格，由本项目自行实现；上层应用仅通过 facade 使用框架能力，组件与运行时以插件方式装配。

- **原创实现**：不引入任何上游同类框架依赖；禁包清单以 [`quality-gates.config.json`](quality-gates.config.json) 的 `forbiddenPackages` 为准。
- **双框架结构**：`@zeta-agent/framework` 提供通用的 effect / fiber / loader / 热重载语义；`@zeta-agent/agent-framework` 提供 Agent 运行时、事件协议、工具管线与会话管理。
- **facade 边界**：应用不直接引用组件内部实现；该边界由架构守护脚本静态校验。
- **可插拔界面**：`@zeta-agent/tui` 以 OpenTUI + SolidJS 为默认且唯一发布实现，并通过 `RendererBackend` 允许自定义渲染与交互后端。
- **渐进式装配**：默认 profile 收敛能力面，扩展能力需显式启用，启用路径受统一护栏约束。

## 快速开始

环境要求：Bun 1.4.2（`devEngines` 配置为 `onFail: error`，版本不符时拒绝运行）。

```bash
bun install --frozen-lockfile
bun run zeta                           # 启动交互式 TUI（需 TTY）
bun run zeta --headless "提示词"        # 无 TTY 打印模式，可用于 CI
bun run zeta --json "提示词"            # JSON 输出模式
bun run zeta --capabilities             # 打印装配能力诊断后退出
```

配置模型时设置 `ZETA_BASE_URL` / `ZETA_API_KEY` / `ZETA_MODEL` 三项以接入 OpenAI 兼容模型；任一项缺失时回退至 echo 流，不发起网络请求。密钥不得写入版本库。daemon / remote 控制面令牌缺省时由 `ZETA_DAEMON_TOKEN` 提供。

其余选项包括 `--version`、`--help`、`--print`、`--rpc`、`--daemon`、`--remote`、`--profile`、`--watch`、`--patch` 与 `--dump-config`；完整参数解析见 `apps/zeta-cli/src/args.ts`。

## 运行模式

| 模式 | 参数 | 说明 |
| --- | --- | --- |
| 交互式 | 默认 | 终端交互界面，需 TTY；非 TTY 环境请使用打印模式 |
| 打印 | `--headless` / `--print` | 单条提示词的无 TTY 输出，可用于脚本与 CI |
| JSON | `--json` | 结构化输出 |
| RPC | `--rpc` | 逐行 JSON-RPC 帧，可由标准输入提供 |
| 守护进程 | `--daemon` | 跨进程控制面，使用持久化会话存储 |
| 远程 | `--remote` | 连接 daemon HTTP 端点 |

## 架构

```text
packages/
  framework/           通用框架 facade（createContext / defineComponent / ctx.use / loader）
  agent-framework/     Agent 运行时、AgentEvent 协议、工具管线、会话与压缩
  agent/               createAgent facade，装配 capabilities / onEffect / addRedactor
  tui/                 OpenTUI 唯一实现 + RendererBackend seam + createTui
  components/          cordis / events / capabilities / loader / observability / security 等独立组件
  agent-components/    Agent 侧组件聚合出口
  deploy/              部署形态
  testing/             测试上下文与汇合性测试工具
apps/
  zeta-cli/            zeta 命令入口（TUI / 打印 / JSON / RPC / 守护 / 远程）
```

包分层顺序为「两个框架 → `agent` / `tui` / `deploy` facade → `packages/components/*` 子包」；`testing` 为测试工具包。组件包只能依赖组件包，不得反向依赖 facade，内部仅可通过 `package.json` 的 `exports` 声明访问。执行入口为 `apps/zeta-cli/src/index.ts`（bin `zeta`），根 `index.ts` 仅作 re-export。

详细设计见 [`docs/desgin/`](docs/desgin/README.md)，包括 [框架总览](docs/desgin/framework/overview.md)、[TUI 设计](docs/desgin/agent/tui.md) 与 [工程约定](docs/desgin/architecture/engineering.md)。

## 开发

- 完整校验：`bun run check`（静态守护、构建、类型检查、测试、文档链接与质量门禁）。
- 指定测试：`bun test <file...>`。
- 单组门禁：`bun scripts/quality-gates.mjs --only=<name>`。
- 本地构建与冒烟：`bun scripts/build-local.ts --all` 或 `--target=<target>`、`bun scripts/smoke-local.ts`。
- 发布校验与验收脚本、安装升级回滚步骤见 [交付文档](docs/desgin/delivery/README.md) 与 [release-runbook.md](docs/desgin/delivery/release-runbook.md)。

## 项目状态

本项目处于持续开发阶段。能力现状按 active / partial / degraded / disabled / unsupported / pending 区分，以 [capability-matrix.md](docs/desgin/delivery/capability-matrix.md) 为准；验收结论须由当前基线的验收报告生成，历史报告不得当作当前结论。开发记录见 [review-record.md](docs/desgin/delivery/review-record.md)。

## 文档

| 目录 | 回答的问题 | 入口 |
| --- | --- | --- |
| research | 事实依据是什么 | [research/README.md](docs/desgin/research/README.md) |
| architecture | 决定怎么做 | [architecture/README.md](docs/desgin/architecture/README.md) |
| framework | 通用框架如何设计 | [framework/README.md](docs/desgin/framework/README.md) |
| agent-framework | Agent 框架如何设计 | [agent-framework/README.md](docs/desgin/agent-framework/README.md) |
| agent | 插件装配与界面 | [agent/README.md](docs/desgin/agent/README.md) |
| delivery | 实施顺序与验收 | [delivery/README.md](docs/desgin/delivery/README.md) |

## 开发约定

仓库采用 Git Flow：集成分支为 `develop`，生产主线以 `origin/HEAD`（当前为 master）为准；`feature/<语义名>` 自 develop 创建并回目标 develop，`release/<X.Y.Z>` 与 `hotfix/<X.Y.Z>` 回主线与 develop。提交信息格式为 `<type>(<scope>): <描述>`。完整约定见 [`AGENTS.md`](AGENTS.md)。

## 历史归档

历史快照仅保留于本地 archive，不纳入版本库；当前规划与证据同样仅存于本地。
