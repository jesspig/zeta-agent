import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import {
  ACCEPTANCE_MAP_PATH,
  ACCEPTANCE_SCHEMA,
  CRITERION_VERSION,
  GENERATOR_VERSION,
  ITEM_IDS,
  ITEMS,
  ROOT,
  REPORT_REL,
  SCHEMA,
  applyAcceptedRisks,
  applyCiEvidenceBinding,
  assertAcceptedRisksDoNotUpgrade,
  buildSummaryFromLogs,
  collectRunContext,
  defaultPlatformSkip,
  defaultRunGit,
  evaluateItem,
  executeCommand,
  exitCodeForReport,
  parseArgs,
  planPartialRerun,
  renderAcceptanceMarkdown,
  runAcceptance,
  sha256Hex,
  validateAcceptanceMap,
} from "./acceptance-report-engine.mjs";
import { verifyCiEvidence, unverifiedCiEvidence } from "./ci-evidence.mjs";

export {
  ACCEPTANCE_MAP_PATH, ACCEPTANCE_SCHEMA, CRITERION_VERSION, GENERATOR_VERSION,
  ITEM_IDS, ITEMS, applyAcceptedRisks, applyCiEvidenceBinding,
  assertAcceptedRisksDoNotUpgrade, buildSummaryFromLogs, collectRunContext,
  defaultPlatformSkip, defaultRunGit, evaluateItem, executeCommand,
  exitCodeForReport, parseArgs, planPartialRerun, renderAcceptanceMarkdown,
  runAcceptance, sha256Hex, validateAcceptanceMap,
};

export async function main(argv = process.argv.slice(2), deps = {}) {
  const args = parseArgs(argv);
  const {
    root = ROOT,
    reportDir = join(root, REPORT_REL),
    runGit = defaultRunGit(root),
    now = () => new Date(),
    execute = executeCommand,
    runAcceptanceFn = runAcceptance,
    readText = (path) => readFileSync(path, "utf8"),
    writeText = (path, text) => writeFileSync(path, text, "utf8"),
    mkdir = (path) => mkdirSync(path, { recursive: true }),
  } = deps;
  const context = deps.context ?? collectRunContext({ root, baselineArg: args.baseline, runIdArg: args.runId, runGit, now });
  // AC→用例映射启动校验（T-10）：映射缺失或不可读即拒绝生成报告
  const acceptanceMap = deps.acceptanceMap ?? validateAcceptanceMap(root);
  if (acceptanceMap.warnings.length > 0) {
    console.warn(`acceptance-map warnings: ${acceptanceMap.warnings.join("; ")}`);
  }

  // 骨架模式（T-04）：只生成结构与判据清单，不执行任何命令；
  // 全部条目 unverified 且 reasonCodes 标记 SKELETON_NOT_EXECUTED，退出码非零，
  // 骨架永远不能被当作验收结论（partialRerun 也会因缺日志哈希强制全量重跑）。
  if (args.skeleton) {
    const skeletonPlan = { mode: "skeleton", reusedIds: [], rerunIds: ITEM_IDS.slice(), reasonCodes: ["SKELETON_NOT_EXECUTED"] };
    const skeletonItems = ITEMS.map((item) => ({
      ...item,
      status: "unverified",
      commands: [],
      evidence: [],
      summary: "骨架条目：未执行（T-04 生成结构，T-46 全量重跑出具结论）",
      reasonCodes: ["SKELETON_NOT_EXECUTED"],
    }));
    const report = {
      schema: SCHEMA,
      run: context,
      items: skeletonItems,
      ciEvidence: unverifiedCiEvidence("CI_EVIDENCE_NOT_PROVIDED"),
      partialRerun: skeletonPlan,
      acceptedRisks: [],
      acceptanceMap: { path: acceptanceMap.path, entries: acceptanceMap.entries, specAcCount: acceptanceMap.specAcCount, specAnchorChecked: acceptanceMap.specAnchorChecked, warnings: acceptanceMap.warnings },
    };
    mkdir(reportDir);
    writeText(join(reportDir, "acceptance-report.json"), `${JSON.stringify(report, null, 2)}\n`);
    writeText(join(reportDir, "acceptance-report.md"), renderAcceptanceMarkdown(report));
    const code = exitCodeForReport(report);
    console.log(`acceptance v2 skeleton: run=${context.id} baseline=${context.baseline.commit} items=${skeletonItems.length} exit=${code}`);
    return code;
  }

  const previousPath = join(reportDir, "acceptance-report.json");
  const previous = existsSync(previousPath) ? JSON.parse(readText(previousPath)) : undefined;
  const plan = deps.plan ?? planPartialRerun({ ids: args.ids, previous, context, root });

  const targets = plan.mode === "partial" ? plan.rerunIds : ITEM_IDS;
  const fresh = await runAcceptanceFn(targets, {
    root,
    runId: context.id,
    criterionVersion: context.criterionVersion,
    execute,
  });
  const freshById = new Map(fresh.map((item) => [item.id, item]));
  let items = (previous?.items ?? []).map((item) => freshById.get(item.id) ?? item);
  for (const item of fresh) {
    if (!items.some((existing) => existing.id === item.id)) items.push(item);
  }
  items = ITEMS.map((item) => items.find((candidate) => candidate.id === item.id)).filter((item) => item !== undefined);

  let ciEvidence = unverifiedCiEvidence();
  if (args.ciEvidence !== undefined) {
    const ciPath = isAbsolute(args.ciEvidence) ? args.ciEvidence : resolve(root, args.ciEvidence);
    const data = JSON.parse(readText(ciPath));
    const expectedDigests = args.expectedDigests !== undefined
      ? JSON.parse(readText(isAbsolute(args.expectedDigests) ? args.expectedDigests : resolve(root, args.expectedDigests)))
      : data.expectedDigests ?? {};
    ciEvidence = verifyCiEvidence(data, { baselineCommit: context.baseline.commit, root, expectedDigests });
  }

  let acceptedRisks = [];
  if (args.acceptedRisks !== undefined) {
    const riskPath = isAbsolute(args.acceptedRisks) ? args.acceptedRisks : resolve(root, args.acceptedRisks);
    acceptedRisks = JSON.parse(readText(riskPath));
  }
  const beforeRisks = applyCiEvidenceBinding(items, ciEvidence);
  items = beforeRisks;
  items = applyAcceptedRisks(items, acceptedRisks);
  assertAcceptedRisksDoNotUpgrade(beforeRisks, items);

  const report = {
    schema: SCHEMA,
    run: context,
    items,
    ciEvidence,
    partialRerun: plan,
    acceptedRisks,
    acceptanceMap: { path: acceptanceMap.path, entries: acceptanceMap.entries, specAcCount: acceptanceMap.specAcCount, specAnchorChecked: acceptanceMap.specAnchorChecked, warnings: acceptanceMap.warnings },
  };
  mkdir(reportDir);
  writeText(join(reportDir, "acceptance-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  writeText(join(reportDir, "acceptance-report.md"), renderAcceptanceMarkdown(report));
  const code = exitCodeForReport(report);
  console.log(`acceptance v2: run=${context.id} baseline=${context.baseline.commit} ci=${ciEvidence.result} exit=${code}`);
  return code;
}

if (import.meta.main) {
  process.exit(await main());
}
