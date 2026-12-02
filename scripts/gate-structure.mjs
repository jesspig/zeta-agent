import { join } from "node:path";
import { makeGate, readConfig, run, writeGates } from "./gate-lib.mjs";

// 结构门：把「500 行上限」与「零调用导出棘轮」变成可执行检查。
// 两个子检查各自读基线，只允许下降；违规时退出码非零，本门判 fail。
const config = readConfig();
const structure = config.structure ?? {};
const sizeBaseline = structure.fileSizeBaseline ?? "scripts/file-size-baseline.json";
const deadBaseline = structure.deadExportBaseline ?? "scripts/dead-export-baseline.json";

const gates = [];

const size = run("bun", ["scripts/check-file-size.mjs", "--baseline", sizeBaseline]);
gates.push(
  makeGate({
    id: "structure:file-size",
    category: "structure",
    name: `非测试文件不超过 ${structure.fileSizeLimit ?? 500} 行（棘轮）`,
    status: size.code === 0 ? "pass" : "fail",
    scope: "local",
    detail: size.code === 0 ? "存量超限文件与基线一致，无新增、无反弹" : "存在新增超限或行数反弹",
    exitCode: size.code,
    durationMs: size.durationMs,
    evidence: [
      { kind: "command", ref: "bun scripts/check-file-size.mjs" },
      { kind: "file", ref: sizeBaseline },
    ],
  })
);

const dead = run("bun", ["scripts/check-dead-exports.mjs", "--baseline", deadBaseline]);
gates.push(
  makeGate({
    id: "structure:dead-export",
    category: "structure",
    name: "导出必须存在调用方（棘轮）",
    status: dead.code === 0 ? "pass" : "fail",
    scope: "local",
    detail: dead.code === 0 ? "存量零调用导出与基线一致，无新增" : "新增零调用导出",
    exitCode: dead.code,
    durationMs: dead.durationMs,
    evidence: [
      { kind: "command", ref: "bun scripts/check-dead-exports.mjs" },
      { kind: "file", ref: deadBaseline },
    ],
  })
);


const testingNamespace = run("bun", ["scripts/check-testing-namespace.mjs"]);
gates.push(
  makeGate({
    id: "structure:testing-namespace",
    category: "structure",
    name: "测试工具命名空间唯一（无 facade 白名单例外、无第二套命名空间）",
    status: testingNamespace.code === 0 ? "pass" : "fail",
    scope: "local",
    detail: testingNamespace.code === 0 ? "facade 白名单与静态扫描均无 testing 例外" : "出现第二套测试工具命名空间",
    exitCode: testingNamespace.code,
    durationMs: testingNamespace.durationMs,
    evidence: [{ kind: "command", ref: "bun scripts/check-testing-namespace.mjs" }],
  })
);

const roots = run("bun", ["scripts/check-architecture-roots.mjs"]);
gates.push(
  makeGate({
    id: "structure:architecture-roots",
    category: "structure",
    name: "架构根因守护（单一出口/能力探针/直接 fetch）",
    status: roots.code === 0 ? "pass" : "fail",
    scope: "local",
    detail: roots.code === 0 ? "无直接 fetch、声明式 active 或多裁决点回归" : "出现架构根因回归",
    exitCode: roots.code,
    durationMs: roots.durationMs,
    evidence: [{ kind: "command", ref: "bun scripts/check-architecture-roots.mjs" }],
  })
);

writeGates("structure", gates);
for (const item of gates) console.log(`${item.status.toUpperCase()} ${item.id}: ${item.detail}`);
if (gates.some((item) => item.status === "fail")) process.exit(1);
