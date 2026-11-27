import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ACCEPTANCE_SCHEMA,
  CRITERION_VERSION,
  GENERATOR_VERSION,
  ITEM_IDS,
  ITEMS,
  applyCiEvidenceBinding,
  applyAcceptedRisks,
  validateAcceptanceMap,
  ACCEPTANCE_MAP_PATH,
  assertAcceptedRisksDoNotUpgrade,
  buildSummaryFromLogs,
  evaluateItem,
  executeCommand,
  exitCodeForReport,
  main,
  parseArgs,
  planPartialRerun,
  renderAcceptanceMarkdown,
  sha256Hex,
} from "./acceptance-report.mjs";

const HEAD = "abcdef1234567890abcdef1234567890abcdef12";
const TREE = "tree1234567890abcdef1234567890abcdef1234";

function context() {
  return {
    id: "zeta-acceptance-test-run",
    baseline: { ref: "feature/test", commit: HEAD, sourceTreeHash: TREE, worktreeClean: true },
    toolchain: { bun: "1.4.2", node: "22.0.0", packageManager: "bun@1.4.2" },
    generator: { version: GENERATOR_VERSION, sourceHash: "a".repeat(64) },
    criterionVersion: CRITERION_VERSION,
    generatedAt: "2026-11-26T00:00:00.000Z",
  };
}

function commandResult(overrides = {}) {
  return {
    argv: ["bun", "test", "fixture.spec.ts"],
    cwd: ".",
    exitCode: 0,
    signal: null,
    timedOut: false,
    log: { path: "reports/evidence/acceptance/run/fixture.0.log", sha256: "b".repeat(64), bytes: 16 },
    output: "PASS fixture exit=0\n",
    expected: true,
    ...overrides,
  };
}

function previousReport(readBytes) {
  const items = ITEM_IDS.map((id) => {
    const path = `reports/evidence/acceptance/run/${id}.0.log`;
    const bytes = readBytes(path);
    return {
      id,
      criterionVersion: CRITERION_VERSION,
      status: "pass",
      commands: [{ log: { path, sha256: sha256Hex(bytes), bytes: bytes.length } }],
      evidence: [path],
      summary: "PASS fixture exit=0",
      reasonCodes: [],
    };
  });
  return { schema: ACCEPTANCE_SCHEMA, run: context(), items };
}

function logReader() {
  const logs = new Map(ITEM_IDS.map((id) => [
    `reports/evidence/acceptance/run/${id}.0.log`,
    Buffer.from(`PASS ${id} exit=0\n`, "utf8"),
  ]));
  return (path) => {
    const bytes = logs.get(path);
    if (bytes === undefined) throw new Error(`missing log: ${path}`);
    return bytes;
  };
}

describe("T-25 acceptance v2 判据覆盖", () => {
  test("AC-01..AC-25 一一覆盖且无旧 A 项", () => {
    expect(ITEM_IDS).toEqual(Array.from({ length: 25 }, (_, index) => `AC-${String(index + 1).padStart(2, "0")}`));
  });
});

describe("T-01 acceptance v2 故障注入与退出码", () => {
  test("首次运行自动创建 runId 证据目录", () => {
    const dir = mkdtempSync(join(tmpdir(), "zeta-acceptance-dir-"));
    try {
      const result = executeCommand({ args: ["fixture"] }, {
        root: dir,
        runId: "fresh-run",
        itemId: "AC-01",
        index: 0,
        spawn: () => ({ status: 0, stdout: "PASS fixture\n", stderr: "" }),
      });
      expect(result.exitCode).toBe(0);
      expect(existsSync(join(dir, "reports/evidence/acceptance/fresh-run/AC-01.0.log"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("命令非零退出/标记缺失/超时/信号都判 fail", () => {
    const item = { id: "B1", title: "fixture" };
    const nonzero = evaluateItem(item, [commandResult({ exitCode: 7, output: "exit=7\n" })]);
    expect(nonzero.status).toBe("fail");
    expect(nonzero.reasonCodes.some((code) => code.startsWith("COMMAND_NONZERO_EXIT"))).toBe(true);

    const missing = evaluateItem(item, [commandResult({ expected: false })]);
    expect(missing.status).toBe("fail");
    expect(missing.reasonCodes.some((code) => code.startsWith("EXPECTED_MARKER_MISSING"))).toBe(true);

    const timeout = evaluateItem(item, [commandResult({ timedOut: true })]);
    expect(timeout.reasonCodes.some((code) => code.startsWith("COMMAND_TIMED_OUT"))).toBe(true);

    const signal = evaluateItem(item, [commandResult({ signal: "SIGKILL" })]);
    expect(signal.reasonCodes.some((code) => code.startsWith("COMMAND_SIGNAL"))).toBe(true);

    const blocked = evaluateItem(item, [commandResult({ spawnError: "ENOENT bun" })]);
    expect(blocked.status).toBe("blocked");
    expect(blocked.reasonCodes.some((code) => code.startsWith("COMMAND_SPAWN_ERROR"))).toBe(true);

    expect(evaluateItem(item, [commandResult()]).status).toBe("pass");
  });

  test("fail/blocked/unverified 退出码非零，ci fail 同样非零", () => {
    const base = { items: [{ status: "pass" }], ciEvidence: { result: "unverified" } };
    expect(exitCodeForReport(base)).toBe(0);
    expect(exitCodeForReport({ ...base, items: [{ status: "fail" }] })).toBe(1);
    expect(exitCodeForReport({ ...base, items: [{ status: "blocked" }] })).toBe(1);
    expect(exitCodeForReport({ ...base, items: [{ status: "unverified" }] })).toBe(1);
    expect(exitCodeForReport({ ...base, ciEvidence: { result: "fail" } })).toBe(1);
  });

  test("main 故障注入：报告与 Markdown 均来自本次日志，退出码为 1", async () => {
    const dir = mkdtempSync(join(tmpdir(), "zeta-acceptance-main-"));
    try {
      const logText = "PASS injected\nFAIL injected exit=7\n";
      const logPath = join(dir, "injected.log");
      writeFileSync(logPath, logText);
      const summary = buildSummaryFromLogs(logText);
      const injected = [{
        id: ITEM_IDS[0],
        criterionVersion: CRITERION_VERSION,
        status: "fail",
        commands: [{
          argv: ["bun", "test", "injected.spec.ts"],
          cwd: ".",
          exitCode: 7,
          signal: null,
          timedOut: false,
          log: { path: logPath, sha256: sha256Hex(Buffer.from(logText)), bytes: Buffer.byteLength(logText) },
        }],
        evidence: [logPath],
        summary,
        reasonCodes: ["COMMAND_NONZERO_EXIT:injected=7"],
      }];
      const plan = { mode: "full", reusedIds: [], rerunIds: [ITEM_IDS[0]], reasonCodes: [] };
      const code = await main([ITEM_IDS[0], "--run-id=test-run"], {
        root: dir,
        reportDir: dir,
        context: context(),
        plan,
        runAcceptanceFn: async () => injected,
        acceptanceMap: { path: "acceptance-map.json", entries: 49, specAcCount: 49, specAnchorChecked: false, failures: [], warnings: [] },
      });
      expect(code).toBe(1);
      const report = JSON.parse(readFileSync(join(dir, "acceptance-report.json"), "utf8"));
      expect(report.schema).toBe(ACCEPTANCE_SCHEMA);
      expect(report.run.baseline.commit).toBe(HEAD);
      expect(report.items[0].status).toBe("fail");
      expect(report.items[0].commands[0].exitCode).toBe(7);
      expect(report.items[0].commands[0].log.sha256).toBe(sha256Hex(Buffer.from(logText)));
      expect(report.ciEvidence.result).toBe("unverified");
      expect(report.acceptanceMap.entries).toBe(49);
      const markdown = readFileSync(join(dir, "acceptance-report.md"), "utf8");
      for (const line of summary.split("\n")) expect(markdown).toContain(line);
      expect(markdown).toContain(report.run.baseline.commit);
      expect(readFileSync(logPath, "utf8")).toContain(summary);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("T-01 部分重跑拒绝过期基线/缺失哈希", () => {
  test("完全一致时允许 partial 复用", () => {
    const readBytes = logReader();
    const plan = planPartialRerun({
      ids: [ITEM_IDS[0]],
      previous: previousReport(readBytes),
      context: context(),
      readBytes,
    });
    expect(plan.mode).toBe("partial");
    expect(plan.rerunIds).toEqual([ITEM_IDS[0]]);
    expect(plan.reusedIds.length).toBe(ITEM_IDS.length - 1);
  });

  test("commit/sourceTreeHash/criterionVersion/generator 不一致时全量重跑", () => {
    const readBytes = logReader();
    const previous = previousReport(readBytes);
    const base = context();

    expect(planPartialRerun({
      ids: [ITEM_IDS[0]],
      previous: { ...previous, run: { ...base, baseline: { ...base.baseline, commit: "0".repeat(40) } } },
      context: base,
      readBytes,
    }).reasonCodes).toContain("PARTIAL_BASELINE_MISMATCH");

    expect(planPartialRerun({
      ids: [ITEM_IDS[0]],
      previous: { ...previous, run: { ...base, baseline: { ...base.baseline, sourceTreeHash: "0".repeat(40) } } },
      context: base,
      readBytes,
    }).reasonCodes).toContain("PARTIAL_SOURCE_TREE_HASH_MISMATCH");

    const wrongCriterion = {
      ...previous,
      items: previous.items.map((item, index) => index === 0
        ? { ...item, criterionVersion: "old-version" }
        : item),
    };
    expect(planPartialRerun({ ids: [ITEM_IDS[0]], previous: wrongCriterion, context: base, readBytes }).reasonCodes)
      .toContain("PARTIAL_CRITERION_VERSION_MISMATCH:AC-01");

    expect(planPartialRerun({
      ids: [ITEM_IDS[0]],
      previous: { ...previous, run: { ...base, generator: { version: "1.0.0", sourceHash: base.generator.sourceHash } } },
      context: base,
      readBytes,
    }).reasonCodes).toContain("PARTIAL_GENERATOR_MISMATCH");
  });

  test("旧日志哈希缺失或不匹配时全量重跑", () => {
    const readBytes = logReader();
    const previous = previousReport(readBytes);
    const base = context();

    const missing = {
      ...previous,
      items: previous.items.map((item, index) => index === 0
        ? { ...item, commands: [{ log: { path: item.commands[0].log.path } }] }
        : item),
    };
    expect(planPartialRerun({ ids: [ITEM_IDS[0]], previous: missing, context: base, readBytes }).reasonCodes
      .some((code) => code.startsWith("PARTIAL_LOG_HASH_MISSING"))).toBe(true);

    const mismatch = {
      ...previous,
      items: previous.items.map((item, index) => index === 0
        ? { ...item, commands: [{ log: { ...item.commands[0].log, sha256: "0".repeat(64) } }] }
        : item),
    };
    expect(planPartialRerun({ ids: [ITEM_IDS[0]], previous: mismatch, context: base, readBytes }).reasonCodes
      .some((code) => code.startsWith("PARTIAL_LOG_HASH_MISMATCH"))).toBe(true);

    const noIds = planPartialRerun({ ids: [], previous, context: base, readBytes });
    expect(noIds.mode).toBe("full");
    expect(noIds.rerunIds.length).toBe(ITEM_IDS.length);
  });
});

describe("T-01 Markdown 摘要与 acceptedRisk 边界", () => {
  test("摘要片段逐项来自同次日志并可定位", () => {
    const logText = "PASS AC-01\nFAIL AC-01 exit=3\n";
    const summary = buildSummaryFromLogs(logText);
    const report = {
      schema: ACCEPTANCE_SCHEMA,
      run: context(),
      ciEvidence: { result: "unverified", verifier: "ci-evidence/1", reasonCodes: [] },
      partialRerun: { mode: "full", reusedIds: [], rerunIds: [], reasonCodes: [] },
      items: [{
        id: ITEM_IDS[0],
        criterionVersion: CRITERION_VERSION,
        status: "fail",
        evidence: ["reports/evidence/acceptance/run/AC-01.0.log"],
        summary,
        reasonCodes: ["COMMAND_NONZERO_EXIT"],
      }],
    };
    const markdown = renderAcceptanceMarkdown(report);
    for (const line of summary.split("\n")) expect(markdown).toContain(line);
    expect(logText).toContain(summary);
  });

  test("accepted-risk 只记录，绝不把 AC 项改成 pass", () => {
    const failItem = { id: ITEM_IDS[0], status: "fail", reasonCodes: [] };
    const withRisk = applyAcceptedRisks([failItem], [{ itemId: ITEM_IDS[0], reason: "known" }]);
    expect(withRisk[0].status).toBe("fail");
    expect(withRisk[0].reasonCodes).toContain("ACCEPTED_RISK_RECORDED");
    expect(applyAcceptedRisks([{ id: ITEM_IDS[1], status: "pass", reasonCodes: [] }], [{ itemId: ITEM_IDS[1] }])[0].status)
      .toBe("pass");
    expect(() => assertAcceptedRisksDoNotUpgrade([failItem], [{ id: ITEM_IDS[0], status: "pass" }])).toThrow();
  });

  test("位置参数选择与其他参数互不破坏", () => {
    const args = parseArgs([ITEM_IDS[0], ITEM_IDS[2], "--baseline=" + HEAD, "--ci-evidence=ci.json", "--run-id=r1"]);
    expect(args.ids).toEqual([ITEM_IDS[0], ITEM_IDS[2]]);
    expect(args.baseline).toBe(HEAD);
    expect(args.ciEvidence).toBe("ci.json");
    expect(args.runId).toBe("r1");
    expect(() => parseArgs(["NOT_AN_ITEM"])).toThrow();
    expect(parseArgs([]).ids).toEqual([]);
  });
});

describe("T-06 平台跳过门与 CI 绑定门", () => {
  function commandResult(overrides = {}) {
    return {
      argv: ["bun", "test"],
      cwd: ".",
      exitCode: 0,
      signal: null,
      timedOut: false,
      spawnError: null,
      log: { path: "reports/evidence/acceptance/x.log", sha256: "0".repeat(64), bytes: 1 },
      output: "exit=0\n",
      expected: true,
      ...overrides,
    };
  }

  test("platformSensitive 条目在平台跳过时 fail，非平台条目不受影响", () => {
    const sensitive = ITEMS.find((item) => item.id === "AC-23");
    expect(sensitive.platformSensitive).toBe(true);
    const item = { ...sensitive, note: undefined };
    const result = evaluateItem(item, [commandResult()], { platformSkipped: ["linux-x64", "darwin-arm64"] });
    expect(result.status).toBe("fail");
    expect(result.reasonCodes.some((code) => code.startsWith("PLATFORM_TARGETS_SKIPPED"))).toBe(true);

    const plain = evaluateItem({ id: "AC-01", title: "t" }, [commandResult()], { platformSkipped: ["linux-x64"] });
    expect(plain.status).toBe("pass");
    expect(plain.reasonCodes).toEqual([]);
  });

  test("平台门对全部平台敏感条目生效（AC-23/AC-24 都有对应门）", () => {
    for (const id of ITEM_IDS) {
      const item = ITEMS.find((candidate) => candidate.id === id);
      const evaluated = evaluateItem({ ...item, note: undefined }, [], { platformSkipped: ["win32-arm64"] });
      if (item.platformSensitive === true) {
        expect(evaluated.status).toBe("fail");
      }
    }
    expect(ITEMS.filter((item) => item.platformSensitive === true).map((item) => item.id))
      .toEqual(["AC-23", "AC-24"]);
  });

  test("ciBound 条目在 CI 证据非 pass 时降级为 fail，绝不升级", () => {
    const items = [
      { id: "AC-23", ciBound: true, status: "pass", reasonCodes: [] },
      { id: "AC-24", ciBound: true, status: "unverified", reasonCodes: ["SKELETON_NOT_EXECUTED"] },
      { id: "AC-01", status: "pass", reasonCodes: [] },
    ];
    const unverified = { result: "unverified", verifier: "ci-evidence/1", reasonCodes: ["CI_EVIDENCE_NOT_PROVIDED"] };
    const bound = applyCiEvidenceBinding(items, unverified);
    expect(bound.find((item) => item.id === "AC-23").status).toBe("fail");
    expect(bound.find((item) => item.id === "AC-23").reasonCodes).toContain("CI_EVIDENCE_NOT_BOUND");
    expect(bound.find((item) => item.id === "AC-24").status).toBe("fail");
    expect(bound.find((item) => item.id === "AC-01").status).toBe("pass");

    const passingCi = { result: "pass", verifier: "ci-evidence/1", reasonCodes: [] };
    expect(applyCiEvidenceBinding(items, passingCi).every((item) => item.status !== "fail" || items.find((o) => o.id === item.id).status === "fail"))
      .toBe(true);
    const failing = applyCiEvidenceBinding([{ id: "AC-23", ciBound: true, status: "fail", reasonCodes: ["X"] }], passingCi);
    expect(failing[0].status).toBe("fail");
  });

  test("v2 文案：标题为 AC-01..AC-25，无 A36 残留", () => {
    const report = {
      schema: ACCEPTANCE_SCHEMA,
      run: { id: "r", baseline: { ref: "b", commit: HEAD, sourceTreeHash: TREE, worktreeClean: true }, toolchain: {}, generator: { version: GENERATOR_VERSION, sourceHash: "h" } },
      items: [{ id: "AC-01", title: "t", criterionVersion: CRITERION_VERSION, status: "unverified", evidence: [], summary: "", reasonCodes: ["SKELETON_NOT_EXECUTED"] }],
      ciEvidence: { result: "unverified", verifier: "ci-evidence/1", reasonCodes: ["CI_EVIDENCE_NOT_PROVIDED"] },
      partialRerun: { mode: "skeleton", reusedIds: [], rerunIds: ITEM_IDS, reasonCodes: ["SKELETON_NOT_EXECUTED"] },
    };
    const md = renderAcceptanceMarkdown(report);
    expect(md.startsWith("# 验收报告 v2（AC-01..AC-25）")).toBe(true);
    expect(md).not.toMatch(/A36/);
    expect(md).toContain("historical，不可补证当前结论");
  });
});

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

 describe("T-10 AC→用例映射校验", () => {
  function writeMap(root, map) {
    const file = join(root, ACCEPTANCE_MAP_PATH);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(map), "utf8");
  }
  const entry = (ac, status, files = []) => ({ ac, task: "T-01", title: "t", specAnchor: `.handoff/spec/03-acceptance.md:20`, evidencePlan: "evidence/", status, tests: files.map((file) => ({ file, assertion: "a" })) });

  test("49 条唯一映射通过；mapped 仓库锚点可读；本地产物缺席降级为 warning", () => {
    const root = mkdtempSync(join(tmpdir(), "zeta-map-"));
    try {
      const rows = Array.from({ length: 49 }, (_, i) => entry(`AC-${String(i + 1).padStart(2, "0")}`, i === 0 ? "mapped" : "pending", i === 0 ? ["scripts/check-current-ci.mjs", ".handoff/evidence/T-99/not-exist.mjs"] : []));
      writeMap(root, { schema: 1, specAcCount: 49, entries: rows });
      const result = validateAcceptanceMap(root, undefined, repoRoot);
      expect(result.entries).toBe(49);
      expect(result.failures).toEqual([]);
      expect(result.warnings.some((w) => w.startsWith("ACCEPTANCE_MAP_LOCAL_ARTIFACT_ABSENT"))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("映射缺失、重复、仓库锚点缺失与数量不符均拒绝", () => {
    const root = mkdtempSync(join(tmpdir(), "zeta-map-"));
    const root2 = mkdtempSync(join(tmpdir(), "zeta-map-"));
    try {
      expect(() => validateAcceptanceMap(root)).toThrow(/ACCEPTANCE_MAP_MISSING/);
      const dupRows = Array.from({ length: 49 }, (_, i) => entry(i === 1 ? "AC-01" : `AC-${String(i + 1).padStart(2, "0")}`, i === 0 ? "mapped" : "pending", i === 0 ? ["scripts/nope.mjs"] : []));
      writeMap(root, { schema: 1, specAcCount: 49, entries: dupRows });
      expect(() => validateAcceptanceMap(root)).toThrow(/ACCEPTANCE_MAP_VALIDATION_FAILED/);
      writeMap(root2, { schema: 1, specAcCount: 48, entries: Array.from({ length: 48 }, (_, i) => entry(`AC-${String(i + 1).padStart(2, "0")}`, "pending")) });
      expect(() => validateAcceptanceMap(root2)).toThrow(/ACCEPTANCE_MAP_INVALID/);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(root2, { recursive: true, force: true });
    }
  });
});
