# AGENTS.md

本文件为 Agents 在此仓库中工作时提供指导

## 原创（Cleanroom）约束

- 原创采用分析/开发分离的 Cleanroom 流程：依据公开论文与规格自行复现行为与语义。**污染组（分析师）**可查看、逆向原项目，澄清其目标、输入输出、接口与行为逻辑，产出**纯功能规格文档**；规格 MUST NOT 夹带源码、变量名、注释、代码片段等受版权保护内容。**干净组（编码者）** MUST NOT 接触原版代码与反编译结果，只能依据功能规格从零实现；实现与对外产出 MUST NOT 照搬或改写其它项目的代码、脚本、数据格式、命名与措辞。
- 源码、文档、界面输出、提交信息与 PR 正文 MUST NOT 提及其它产品或参考实现的名称；论文与公开规格的引用不受此限。
- 历史文档与既有提交中的参考实现痕迹属既有状态；新增或修改内容 MUST NOT 继续引入，统一清理需单独任务裁决。

## 仓库形态与事实源

- 万物皆插件的 Agent Harness：依据 Cordis 论文自行复现 effect/coeffect/fiber 语义，采用「两个框架 + facade + 应用形态」。MUST NOT 引入外部同类框架依赖；禁包清单以 `quality-gates.config.json` 的 `forbiddenPackages` 为准。
- 执行入口：`apps/zeta-cli/src/index.ts`（bin `zeta`；根 `index.ts` 仅 re-export）；包分层为两个框架 → `agent`/`tui`/`deploy` facade → `packages/components/*` 子包；独立测试工具包已收敛，不设 `testing` 包。
- 设计文档在 `docs/desgin/`（目录名就是 desgin），总入口 `docs/desgin/README.md`。MUST 以代码与 `scripts/` 的可执行检查为准；文档与代码冲突时补代码或改文档并写明理由，MUST NOT 保留两套口径。
- 历史报告 MUST NOT 当作当前结论或宣称 40/40。
- `.handoff/.gitignore` MUST 恒为单行 `*`

## 代码风格与命名约定

- TS + ESM；`tsconfig.base.json` 为 strict、verbatimModuleSyntax、noUncheckedIndexedAccess、noEmit；根 `tsconfig.json` 用 jsx preserve + jsxImportSource `@opentui/solid`。
- 包名 `@zeta-agent/*`（小写连字符），内部依赖 `workspace:*`，包为 private、version `0.0.0`（现状）。`exports` MUST 含 `.` 与 `./package.json`，稳定子路径须显式声明。
- 标识符：类型/接口 PascalCase（FiberId、CoeffectKey、LifecycleState），函数/变量 camelCase（createContext、defineKey、runLoop），文件名 kebab-case；测试文件用 `.spec.ts` / `.test.ts` / `.test-d.ts`；多词 JSX 标签用 snake_case（`<tab_select>`）。
- `FiberId`、`Disposer`、`EffectIterator`、`Effect`、`OperationSet`、`CoeffectKey`、`Impl`、`FiberContext`、`EffectCallback`、`ExecuteFn`、`Component`、`LifecycleState`、`View` MUST 只在 `packages/components/cordis/src/types.ts` 声明。
- coeffect 键命名空间前缀为 `@zeta-agent/...`（如 `@zeta-agent/tools:registry`）。新增命名 MUST 原创；既有命名 MUST NOT 顺手改写，统一调整须单独任务裁决。

## 包边界与导入（`scripts/guard-architecture.mjs` 强制）

- `apps/*`、`packages/tui`、`packages/deploy` 只可 import facade 白名单；facade/聚合包可额外依赖 7 个组件子包；组件包只能依赖组件包，MUST NOT 反向依赖 facade。
- 组件内部只能经 `package.json` exports 声明的子路径访问；MUST NOT 直连 `src/`、MUST NOT 跨包相对 import；共享 peer MUST 为 `workspace:*`；依赖图 MUST 无环。
- TUI 业务模块 `slots.ts`、`signal.ts`、`virtual.ts`、`hud.ts`、`frame-state.ts`、`backend.ts` MUST NOT 直接 import `@opentui/solid`；运行时插件 API 仅允许在 `slots-native.tsx` seam 中使用。
- `packages/agent-framework/src/runtime` MUST NOT import 持久化或 provider 实现（type-only 可）；core 无 I/O，effects 放 `@zeta-agent/agent` 服务插件层。
- `*.generated.ts` 是构建产物，不参与 guard；嵌入资源由产物清单 SHA-256 校验，Windows checkout 须保持 LF（见 `.gitattributes`），否则 ARTIFACT_SHA256_MISMATCH。

## 命令与验证

- 工具链固定 bun 1.4.5（devEngines onFail=error）；`bun install --frozen-lockfile`，CI 追加 `--os=* --cpu=*`。
- 提交前 MUST 跑 `bun run check`：静态检查（check-file-size、check-dead-exports、check-facade-exports、check-aggregate-exports、guard-architecture、check-invariant-points、check-core-dependencies）→ turbo build/typecheck → `bun test` → 文档链接 → 零回归 → readme-closeout → gates；CI 随后另跑 `bun scripts/quality-gates.mjs`。
- 单测 `bun test <file...>`；单组门禁 `bun scripts/quality-gates.mjs --only=tests|security|performance|authenticity|platform|pty|supply-chain`。
- 运行/构建：`bun run zeta`、`bun run zeta --headless "提示词"`、`bun scripts/build-local.ts --all|--target=<target>`、`bun scripts/smoke-local.ts`。
- gates:platform 前 MUST 先 `bun scripts/target-evidence.mjs` 生成本地 `reports/target-evidence.json`（gitignore，各 job 自生成，不能依赖上传）。
- RED 反例 `bun scripts/red-gates.mjs` 默认不参与 `bun test`；当前预期全 RED、退出码 1，needs-fixture 不计入。
- 发布 `bun scripts/release-check.mjs`，验收 `bun scripts/acceptance-report.mjs`；产物在 gitignore 的 `reports/`，历史报告 MUST NOT 当作当前结论。
- 模型配置 `ZETA_BASE_URL` / `ZETA_API_KEY` / `ZETA_MODEL`，缺失回退 echo；密钥 MUST NOT 写入仓库。profile 仅 `local-safe`（默认）与 `local-full`（显式 opt-in），未知值失败关闭。

## 测试指南

- `bunfig.toml` 全局 preload `scripts/test-preload.ts` 与 `@opentui/solid/preload`；TUI 用 `testRender` / `renderOnce` / `captureCharFrame`，无 UI 用 `--print` / `--headless`。
- 不提供独立测试工具包：`@zeta-agent/testing` 命名空间已收敛，并由 `scripts/check-testing-namespace.mjs` 禁止重建；语义验收直接用 `bun:test` 对真实 context / 事件流断言，不再加一层包装。
- 测试 MUST 走公共 API + 真实异步，MUST NOT 用 mock-only、空断言或多个 fake timer（authenticity 基线：mockOnlyFiles=0、emptyAssertionFiles=0、fakeTimerFiles≤1）。`quality-gates.config.json` 的 requiredMarkers 列出必带标记的测试文件，改动时 MUST 保留相应标记。
- 零回归门：`bun test` 的 pass 数与文件数不得低于 `scripts/test-baseline.json` 记录的 pass/files（可用 `--pass=` / `--files=` 上调），且核心包测试须确实执行（`check-zero-regression` 解析 JUnit 报告中的 `packages/...` 目录，不依赖控制台字符串）。
- 测试类别见 `quality-gates.config.json` 的 testCategories（unit/property/contract/e2e/pty/crash/sandbox/network/conformance）；阈值为棘轮下限，MUST NOT 下调。
- 能力状态 MUST 区分 active/partial/degraded/disabled/unsupported/pending；partial ≠ active，skipped ≠ pass，emulated ≠ native pass；组件存在或显式可注入 ≠ 默认启用 ≠ 验收通过。

## 提交与 Pull Request

- 工作流为 Git Flow：集成分支 `develop`，生产主线以 `origin/HEAD` 为准（当前 master）。`feature/<语义名>` 自 develop 创建并回目标 develop；`release/<X.Y.Z>` / `hotfix/<X.Y.Z>` 回主线与 develop。
- 分支名 MUST 为 kebab-case 且含真实语义；MUST NOT 用纯编号、日期、任务号、占位串、通用动词（update/fix）或工具名作名称主体。同一分支只能在一个 worktree 检出。
- 暂存 MUST 用 `git add -p` 或显式路径，MUST NOT 用 `git add -A` / `git add .`；提交前 MUST 用 `git diff --staged` 复核；单逻辑一提交，每笔可独立编译、回滚与理解，回滚后不得留绕过或半开状态。
- 类型仅限 feat / fix / docs / style / refactor / perf / test / build / ci / chore / revert；格式 `<type>(<scope>): <描述>`，祈使句现时态、≤72 字符；破坏性变更加 `!` 或 `BREAKING CHANGE` 脚注。
- 除合并提交外每笔 MUST 带正文：空行后仅用 `- xxx` 逐条列出全部实质变更，一行一点；用 `git commit -F <消息文件>`，仅合并提交可 `-m`。
- MUST NOT 使用 `--force`、hard reset、`--no-verify`，MUST NOT 修改 git 身份/远端/凭证配置，MUST NOT 提交 secrets；写操作前 MUST 上报完整命令待确认，push 与远端资源创建后 MUST 回读确认。
- PR 用 `gh pr create --title ... --body ... --base develop`，正文写变更、验证命令与结果、关联 `Closes #n`；合并前 CI MUST 绿并跑全量测试，合并后 MUST 再复跑；Git Flow 用 `git flow finish` 系列（`--no-ff`）。
- PR 证据 MUST 由「命令 → 产物路径 → 断言」三元组组成；headSha 与权威基线不符的历史证据 MUST NOT 复用。`bun.lock` MUST 提交；`reports/`、`dist/`、`.turbo/` 为生成物，MUST NOT 提交。
- CI 对 push 到 `develop`/`feature/**` 与所有 pull_request 跑三平台 quality、36 job 构建矩阵与 3 job 原生运行矩阵。
