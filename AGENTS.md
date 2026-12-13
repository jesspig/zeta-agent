# AGENTS.md

本文件为 Agents 在此仓库中工作时提供指导。可机检的规范不在此复述：由 `bun run check` 中的静态检查编码，逐条处置台账为 `scripts/agent-text-registry.json`，冲突时以代码与检查为准。本文件只保留检查无法表达的判断类规则与导航指针。

## 原创（Cleanroom）约束

- 净室采用分析/开发分离：污染组（分析师）可查看、逆向原项目，澄清目标、输入输出、接口与行为逻辑，产出纯功能规格（不得夹带源码、变量名、注释、代码片段等受版权保护内容）；干净组（编码者）不得接触原版代码与反编译结果，只能依据功能规格从零实现，不得照搬或改写其它项目的代码、脚本、数据格式、命名与措辞。两个角色不得在同一上下文中兼任。
- 源码、文档、界面输出、提交信息与 PR 正文不得提及其它产品或参考实现的名称（论文与公开规格的引用不受此限）；依赖层面的禁包清单以 `quality-gates.config.json` 的 `forbiddenPackages` 为准，由供应链门编码。
- 历史文档与既有提交中的参考实现痕迹属存量；新增或修改内容不得继续引入，统一清理需单独任务裁决。

## 仓库形态与事实源

- 事实源是代码与 `scripts/` 的可执行检查，本文与设计文档只是指针。发现文档与代码不一致时，修正代码或文档并在提交正文写明理由，不得保留两套口径。
- 仓库形态：两个框架（`packages/framework`、`packages/agent-framework`）→ facade（`agent`/`tui`/`deploy` 等）→ `packages/components/*` 组件包与 `apps/*` 应用；执行入口 `apps/zeta-cli/src/index.ts`（bin `zeta`，根 `index.ts` 仅导出 `main`）；不设独立测试工具包。
- 设计文档在 `docs/desgin/`（目录名就是 desgin），总入口其 `README.md`，逐文件处置见注册表；能力口径以 `docs/desgin/delivery/capability-matrix.md` 的机器可读块与 `packages/agent/src/assembly/builtins.ts` 为准。
- 历史报告与历史证据不得当作当前结论；证据须绑定当前基线提交。
- `.handoff/` 是本地工作记忆（由单行 `*` 的 `.gitignore` 忽略全部内容），不入库、不作仓库事实源。

## 代码风格与命名约定

- 可机检项全部由 `scripts/check-agent-conventions.mjs` 编码并在 `bun run check` 强制：tsconfig 严格标志、包名/`exports`/`workspace:*`/ESM、文件名 kebab-case、导出类型 PascalCase 与 `.ts` 导出函数 camelCase（`.tsx` 组件豁免）、测试文件后缀、coeffect 键 `@zeta-agent/` 前缀、根 `index.ts` 导出面。处置与例外明细见注册表，例外基线登记在 `scripts/agent-conventions-baseline.json`（只允许删减）。
- `FiberId`、`Disposer`、`EffectIterator`、`Effect`、`OperationSet`、`CoeffectKey`、`Impl`、`FiberContext`、`EffectCallback`、`ExecuteFn`、`Component`、`LifecycleState`、`View` 必须只在 `packages/components/cordis/src/types.ts` 声明（由 guard 强制）。
- 新增命名必须原创；既有命名不要顺手改写，统一调整须单独任务裁决。

## 包边界与导入（`scripts/guard-architecture.mjs` 强制）

- 边界、白名单、子路径、依赖环、TUI seam、runtime 无持久化/provider 依赖等由 guard、`check-core-dependencies` 与 `check-architecture-roots` 编码，本文不再复述清单；组件计数口径以 guard 白名单为准。
- 已知缺口（如实记录，不要以本文口径替代检查结论）：framework 内 `node:fs` 存量尚未编码为禁令；运行时 `defineKey` 不强制键前缀，靠静态扫描覆盖入库代码。
- `*.generated.ts` 为已跟踪快照（不参与 guard，嵌入资源由产物清单 SHA-256 校验），例外 `packages/agent/src/providers/models-dev.generated.ts` 为构建时生成且不跟踪（`.gitignore` 忽略，`bun run generate:models-dev` 手动重生成）；`reports/`、`dist/`、`.turbo/` 为生成物不得提交；嵌入 assets 在 Windows checkout 须保持 LF（由 `.gitattributes` 编码）。

## 命令与验证

- 提交前必须跑 `bun run check`：静态检查（含 `check-agent-conventions` 与 `check-git-conventions`）→ turbo build/typecheck → `bun test` → 文档链接 → 零回归 → readme-closeout → gates；CI 随后另跑 `bun scripts/quality-gates.mjs`。单组门禁：`bun scripts/quality-gates.mjs --only=<组名>`；单测：`bun test <file...>`。
- 运行/构建：`bun run generate:models-dev` 为模型目录构建时生成（新克隆 `bun install` 的 prepare 在缺失时生成，`bun run check` 每次重生成）；`bun run zeta [--headless "提示词"]`、`bun scripts/build-local.ts --all|--target=<target>`、`bun scripts/smoke-local.ts`；发布 `bun scripts/release-check.mjs`，验收 `bun scripts/acceptance-report.mjs`，产物在 gitignore 的 `reports/`。
- `gates:platform` 前须先 `bun scripts/target-evidence.mjs` 生成本地 `reports/target-evidence.json`（各 job 自生成，不依赖上传）。RED 反例 `bun scripts/red-gates.mjs` 默认不参与 `bun test`，当前预期全 RED、退出码 1，needs-fixture 不计入。
- 模型配置 `ZETA_BASE_URL` / `ZETA_API_KEY` / `ZETA_MODEL`，缺失回退 echo（由 config 测试编码）；密钥不得写入仓库（由高置信模式扫描编码，测试夹具例外见基线）。后端 profile 仅 `local-safe`（默认）与 `local-full`（显式 opt-in）；装配 profile 共 5 个（见 `builtins.ts` 的 `ASSEMBLY_PROFILES`），未知值失败关闭。

## 测试指南

- 测试必须走公共 API + 真实异步：mock-only 与空断言基线为 0、fake timer 至多 1 个文件，零回归与棘轮下限由 `gate-authenticity`、`check-zero-regression` 与注册表常量编码；逐文件语义仍是聚合启发式，不要绕过其实质要求。`quality-gates.config.json` 的 requiredMarkers 必须保留。
- 不提供独立测试工具包（由 `check-testing-namespace` 与命名空间扫描禁止重建）；语义验收直接用 `bun:test` 对真实 context / 事件流断言，不再加一层包装。TUI 测试用 `testRender` / `renderOnce` / `captureCharFrame`，无 UI 用 `--print` / `--headless`。
- 能力状态必须区分 active/partial/degraded/disabled/unsupported/pending；partial ≠ active，skipped ≠ pass，emulated ≠ native pass；组件存在或显式可注入 ≠ 默认启用 ≠ 验收通过。

## 提交与 Pull Request

- Git Flow：集成分支 `develop`，生产主线以 `origin/HEAD` 为准（当前 master）；`feature/<语义名>` 自 develop 创建并回目标 develop，`release/<X.Y.Z>` / `hotfix/<X.Y.Z>` 回主线与 develop。分支命名、提交类型白名单、标题长度与正文 `- xxx` 列表由 `scripts/check-git-conventions.mjs` 编码（在本地分支与基线差异范围内检查）。
- 以下过程规则不可机检，仍须遵守：暂存用 `git add -p` 或显式路径（不得 `git add -A` / `git add .`），提交前以 `git diff --staged` 复核；单逻辑一提交，每笔可独立编译、回滚与理解；不得使用 `--force`、hard reset、`--no-verify`，不得修改 git 身份/远端/凭证配置；写操作前上报完整命令待确认，push 与远端资源创建后回读确认。提交标题为祈使句现时态；破坏性变更加 `!` 或 `BREAKING CHANGE` 脚注。
- PR 用 `gh pr create --title ... --body ... --base develop`，正文写变更、验证命令与结果（命令 → 产物路径 → 断言）、关联 `Closes #n`；合并前 CI 必须绿且跑全量测试，合并后复跑；Git Flow 用 `git flow finish`（`--no-ff`）。`bun.lock` 必须提交，`reports/`、`dist/`、`.turbo/` 不得提交（由跟踪检查编码）。CI 对 push 到 `develop`/`feature/**` 与所有 pull_request 跑三平台 quality、构建矩阵与原生运行矩阵（以工作流文件为准）。
