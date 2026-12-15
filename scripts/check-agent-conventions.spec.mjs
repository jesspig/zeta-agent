import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  collectBannedNameViolations,
  collectCoeffectKeyViolations,
  collectDocsIndexViolations,
  collectPackageManifestViolations,
  collectRatchetFloorViolations,
  collectRegistryViolations,
  collectRepoRootViolations,
  collectSourceNamingViolations,
  collectTextBanViolations,
  collectTsconfigViolations,
  findSecretViolations,
  findTrackedGeneratedViolations,
} from "./check-agent-conventions.mjs";
import { validateBranchName, validateCommitMessage } from "./check-git-conventions.mjs";

const roots = [];
function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), "zeta-conventions-"));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    const path = join(root, name);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content);
  }
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function manifest(overrides = {}) {
  return JSON.stringify({
    name: "@zeta-agent/demo",
    type: "module",
    private: true,
    version: "0.0.0",
    exports: { ".": "./src/index.ts", "./package.json": "./package.json" },
    dependencies: { "@zeta-agent/dep": "workspace:*" },
    ...overrides,
  });
}

describe("check-agent-conventions: package manifests", () => {
  test("compliant manifest passes", () => {
    const root = fixture({
      "package.json": JSON.stringify({
        packageManager: "bun@1.4.5",
        devEngines: { runtime: { name: "bun", version: "1.4.5", onFail: "error" } },
      }),
      "packages/demo/package.json": manifest(),
    });
    expect(collectPackageManifestViolations(root)).toEqual([]);
  });

  test("seeded violations are caught: name casing, testing rebuild, private, version, exports, workspace range, type", () => {
    const root = fixture({
      "package.json": JSON.stringify({ packageManager: "bun@1.3.0", devEngines: { runtime: { name: "bun", version: "1.3.0", onFail: "warn" } } }),
      "packages/bad/package.json": manifest({
        name: "@zeta-agent/Bad_Name",
        private: false,
        version: "1.0.0",
        type: "commonjs",
        exports: { ".": "./src/index.ts" },
        dependencies: { "@zeta-agent/dep": "^1.0.0" },
      }),
      "packages/testing/package.json": manifest({ name: "@zeta-agent/testing" }),
    });
    const violations = collectPackageManifestViolations(root);
    expect(violations.join("\n")).toContain("Bad_Name");
    expect(violations.join("\n")).toContain("不得重建");
    expect(violations.join("\n")).toContain("private");
    expect(violations.join("\n")).toContain("version");
    expect(violations.join("\n")).toContain("./package.json");
    expect(violations.join("\n")).toContain("workspace:*");
    expect(violations.join("\n")).toContain("module");
    expect(violations.join("\n")).toContain("devEngines");
  });
});

describe("check-agent-conventions: tsconfig", () => {
  test("flags are asserted exactly", () => {
    const root = fixture({
      "tsconfig.base.json": JSON.stringify({ compilerOptions: { strict: false, verbatimModuleSyntax: false } }),
      "tsconfig.json": JSON.stringify({ compilerOptions: { jsx: "react", jsxImportSource: "react" } }),
    });
    const violations = collectTsconfigViolations(root);
    expect(violations.length).toBe(6);
  });
});

describe("check-agent-conventions: repo root", () => {
  test("handoff gitignore, gitignore artifacts, gitattributes LF, root index sole main export", () => {
    const root = fixture({
      ".handoff/.gitignore": "*\nnode_modules\n",
      ".gitignore": "node_modules\n",
      ".gitattributes": "apps/zeta-cli/assets/prompts/** text eol=lf\n",
      "index.ts": "export const other = 1;\nexport function main() {}\n",
    });
    const joined = collectRepoRootViolations(root).join("\n");
    expect(joined).toContain(".handoff/.gitignore");
    expect(joined).toContain("reports/");
    expect(joined).toContain("assets/skills");
    expect(joined).toContain("只能导出 main");
    expect(joined).toContain("apps/zeta-cli/src/index");
  });

  test("compliant root passes", () => {
    const root = fixture({
      ".handoff/.gitignore": "*\n",
      ".gitignore": "reports/\ndist\n.turbo\n",
      ".gitattributes":
        "apps/zeta-cli/assets/prompts/** text eol=lf\napps/zeta-cli/assets/skills/** text eol=lf\napps/zeta-cli/assets/schema/** text eol=lf\n",
      "index.ts": 'import { main } from "./apps/zeta-cli/src/index";\nexport { main };\n',
    });
    expect(collectRepoRootViolations(root)).toEqual([]);
  });
});

describe("check-agent-conventions: source naming", () => {
  test("kebab filenames, PascalCase types, camelCase functions (tsx components exempt), test suffix baseline", () => {
    const root = fixture({
      "packages/demo/src/GoodName.ts": "export interface lowercaseOptions {}\nexport function DoThing() {}\n",
      "packages/demo/src/good-name.tsx": "export function FancyWidget() { return null; }\n",
      "packages/demo/src/sneaky-tests.ts": "export const x = 1;\n",
      "packages/demo/src/ok.spec.ts": "export const y = 1;\n",
    });
    const violations = collectSourceNamingViolations(root, { testSuffixExceptions: [] });
    const joined = violations.join("\n");
    expect(joined).toContain("kebab-case");
    expect(joined).toContain("lowercaseOptions");
    expect(joined).toContain("DoThing");
    expect(joined).toContain("sneaky-tests.ts");
    expect(joined).not.toContain("FancyWidget");
    expect(joined).not.toContain("ok.spec");
  });

  test("stale baseline exception is reported", () => {
    const root = fixture({
      "packages/demo/src/ok.spec.ts": "export const y = 1;\n",
    });
    const violations = collectSourceNamingViolations(root, {
      testSuffixExceptions: ["packages/demo/src/gone-tests.ts"],
    });
    expect(violations.join("\n")).toContain("基线例外已失效");
  });
});

describe("check-agent-conventions: tsconfig subpackage weakening", () => {
  test("subpackage tsconfig may inherit but must not weaken strict flags", () => {
    const root = fixture({
      "tsconfig.base.json": JSON.stringify({ compilerOptions: { strict: true, verbatimModuleSyntax: true, noUncheckedIndexedAccess: true, noEmit: true } }),
      "tsconfig.json": JSON.stringify({ compilerOptions: { jsx: "preserve", jsxImportSource: "@opentui/solid" } }),
      "packages/demo/tsconfig.json": JSON.stringify({ extends: "../../tsconfig.base.json", compilerOptions: { strict: false } }),
      "packages/ok/tsconfig.json": JSON.stringify({ extends: "../../tsconfig.base.json", compilerOptions: { composite: true } }),
    });
    const violations = collectTsconfigViolations(root);
    expect(violations.join("\n")).toContain("packages/demo/tsconfig.json");
    expect(violations.join("\n")).toContain("不得弱化");
    expect(violations.join("\n")).not.toContain("packages/ok/tsconfig.json");
  });
});

describe("check-agent-conventions: coeffect keys", () => {
  test("defineKey literals must carry @zeta-agent/ prefix", () => {
    const root = fixture({
      "packages/demo/src/keys.ts":
        'const a = defineKey("@zeta-agent/tools:registry", 1);\nconst b = defineKey("other:thing", 2);\nconst c = defineKey(someVar, 3);\n',
    });
    const violations = collectCoeffectKeyViolations(root);
    expect(violations.length).toBe(1);
    expect(violations[0]).toContain("other:thing");
  });

  test("template-literal keys and scripts/ sources are also scanned", () => {
    const tick = String.fromCharCode(96);
    const root = fixture({
      "packages/demo/src/keys.ts": "const a = defineKey(" + tick + "bad-tick" + tick + ");\nconst b = defineKey(" + tick + "@zeta-agent/ok:thing" + tick + ");\n",
      "scripts/keys.mjs": "defineKey('bad-in-scripts');\n",
    });
    const violations = collectCoeffectKeyViolations(root);
    expect(violations.length).toBe(2);
    expect(violations.join("\n")).toContain("bad-tick");
    expect(violations.join("\n")).toContain("bad-in-scripts");
  });
});


describe("check-agent-conventions: banned names", () => {
  test("hashed blacklist catches scoped name, exception honors and stale exception fails", () => {
    const scoped = "@cordis" + "js";
    const root = fixture({
      "docs/note.md": "see " + scoped + "/core here\n",
      "docs/ok.md": "see @zeta-agent/cordis here\n",
    });
    const violations = collectBannedNameViolations(root);
    expect(violations.length).toBe(1);
    expect(violations[0]).toContain("4bcd45ec");
    expect(violations[0]).not.toContain(scoped);
    const honored = collectBannedNameViolations(root, {
      bannedNameExceptions: [{ path: "docs/note.md", pattern: "4bcd45ec" }],
    });
    expect(honored).toEqual([]);
    const stale = collectBannedNameViolations(root, {
      bannedNameExceptions: [{ path: "docs/missing.md", pattern: "4bcd45ec" }],
    });
    expect(stale.join("\n")).toContain("基线例外已失效");
  });
});

describe("check-agent-conventions: secrets and tracked generated files", () => {
  test("high-confidence secret patterns caught, baseline exception honored", () => {
    const root = fixture({
      "packages/demo/src/leak.ts": 'export const k = "ghp_' + "A".repeat(24) + '";\n',
      "packages/demo/src/fake.spec.ts": 'export const k = "sk-' + "b".repeat(24) + '";\n',
    });
    const violations = findSecretViolations(root, {
      secretExceptions: [{ path: "packages/demo/src/fake.spec.ts", pattern: "openai-style-key" }],
    });
    expect(violations.length).toBe(1);
    expect(violations[0]).toContain("github-token");
  });

  test("tracked generated artifacts and missing bun.lock caught", () => {
    const violations = findTrackedGeneratedViolations(["reports/x.json", "packages/a/dist/y.js", "src/index.ts"]);
    expect(violations.length).toBe(3);
    expect(findTrackedGeneratedViolations(["bun.lock", "src/index.ts"])).toEqual([]);
  });
});

describe("check-agent-conventions: ratchet floors", () => {
  test("lowering config floors or dropping a category fails", () => {
    const root = fixture({
      "quality-gates.config.json": JSON.stringify({
        authenticity: { baseline: { files: 1, publicApiImports: 99, realAsyncFiles: 215, parallelFiles: 33, faultInjectionFiles: 62, mockOnlyFiles: 0, emptyAssertionFiles: 0, fakeTimerFilesMax: 1 } },
        testCategories: { unit: { files: ["a.spec.ts"] } },
      }),
      "scripts/test-baseline.json": JSON.stringify({ pass: 1, files: 325 }),
    });
    const joined = collectRatchetFloorViolations(root).join("\n");
    expect(joined).toContain("authenticity.baseline.files");
    expect(joined).toContain("testCategories.property");
    expect(joined).toContain("test-baseline.json");
  });
});

describe("check-agent-conventions: text bans and docs index", () => {
  test("40/40 claim, docs/design dir, hyphenated JSX tags caught", () => {
    const root = fixture({
      "docs/desgin/README.md": "# 索引\n[设计](spec.md)\n宣称 40/40 通过\n",
      "docs/desgin/spec.md": "# 规格\n",
      "packages/tui/src/view.tsx": "export const view = <tab-select />;\n",
    });
    mkdirSync(join(root, "docs/design"), { recursive: true });
    const joined = collectTextBanViolations(root).join("\n");
    expect(joined).toContain("40/40");
    expect(joined).toContain("docs/design");
    expect(joined).toContain("tab-select");
  });

  test("orphan design doc not reachable from index is caught", () => {
    const root = fixture({
      "docs/desgin/README.md": "# 索引\n[设计](spec.md)\n",
      "docs/desgin/spec.md": "# 规格\n",
      "docs/desgin/orphan.md": "# 孤儿\n",
    });
    const violations = collectDocsIndexViolations(root);
    expect(violations.length).toBe(1);
    expect(violations[0]).toContain("orphan.md");
  });
});

describe("check-agent-conventions: registry", () => {
  test("every AGENTS section must be mapped; enforced paths must exist", () => {
    const root = fixture({
      "AGENTS.md": "# 指南\n\n## 第一节\n\n## 第二节\n",
      "scripts/agent-text-registry.json": JSON.stringify({
        entries: [
          { id: "a1", agentsSection: "第一节", disposition: "enforced", enforcedBy: ["scripts/exists.mjs"] },
          { id: "a2", agentsSection: "第二节", disposition: "retained", retainedReason: "判断类" },
          { id: "a3", agentsSection: "第二节", disposition: "enforced", enforcedBy: ["scripts/missing.mjs"] },
        ],
      }),
      "scripts/exists.mjs": "// ok\n",
    });
    const joined = collectRegistryViolations(root).join("\n");
    expect(joined).toContain("scripts/missing.mjs");
    expect(joined).not.toContain("未登记处置");
  });

  test("unmapped section is reported", () => {
    const root = fixture({
      "AGENTS.md": "# 指南\n\n## 未登记\n",
      "scripts/agent-text-registry.json": JSON.stringify({ entries: [{ id: "a1", agentsSection: "其他", disposition: "retained", retainedReason: "x" }] }),
    });
    expect(collectRegistryViolations(root).join("\n")).toContain("未登记处置");
  });

  test("desgin doc without registry entry is reported; registered doc passes", () => {
    const root = fixture({
      "AGENTS.md": "# 指南\n",
      "scripts/agent-text-registry.json": JSON.stringify({
        entries: [
          { id: "doc-index", disposition: "reference", source: "docs/desgin/README.md", note: "索引" },
        ],
      }),
      "docs/desgin/README.md": "# 索引\n",
      "docs/desgin/orphan.md": "# 孤儿\n",
    });
    const joined = collectRegistryViolations(root).join("\n");
    expect(joined).toContain("docs/desgin/orphan.md");
    expect(joined).toContain("未登记处置（须在 scripts/agent-text-registry.json 补条目）");
    expect(joined).not.toContain("docs/desgin/README.md: 未登记处置");
  });

  test("registry section missing from AGENTS.md is reported (reverse check)", () => {
    const root = fixture({
      "AGENTS.md": "# 指南\n\n## 第一节\n",
      "scripts/agent-text-registry.json": JSON.stringify({
        entries: [
          { id: "a1", agentsSection: "第一节", disposition: "retained", retainedReason: "x" },
          { id: "a2", agentsSection: "已删章节", disposition: "retained", retainedReason: "x" },
        ],
      }),
    });
    expect(collectRegistryViolations(root).join("\n")).toContain("注册表章节不存在于 AGENTS.md: 已删章节");
  });
});

describe("check-git-conventions: branch names", () => {
  test("accepts flow-compliant names", () => {
    for (const name of ["develop", "master", "release/1.2.3", "hotfix/0.1.1", "feature/tui-keymap-config"]) {
      expect(validateBranchName(name)).toEqual([]);
    }
  });

  test("rejects numeric, single-word, generic, and off-flow names", () => {
    for (const name of ["feature/12345", "feature/tui", "feature/update", "feature/20261213", "bugfix/x-y", "Feature/Bad-Case"]) {
      expect(validateBranchName(name).length).toBeGreaterThan(0);
    }
  });
});

describe("check-git-conventions: commit messages", () => {
  test("compliant subject and bullet body pass", () => {
    expect(validateCommitMessage("feat(cli): 压缩事件转发", "- 新增转发通道\n- 测试：映射断言")).toEqual([]);
    expect(validateCommitMessage("fix(tui)!: 修复点击区域", "BREAKING CHANGE: 接口变更")).toEqual([]);
  });

  test("bad type, overlength, missing body, non-bullet body caught; merges exempt", () => {
    const joined = (...args) => validateCommitMessage(...args).join("\n");
    expect(joined("merge(tui): 归并分支", "")).toContain("不在允许列表");
    expect(joined("wip: 随便改改", "")).toContain("不在允许列表");
    expect(joined("feat(cli): " + "长".repeat(80), "- x")).toContain("超过 72");
    expect(joined("feat(cli): 标题", "")).toContain("必须带正文");
    expect(joined("feat(cli): 标题", "正文不是列表")).toContain("仅用 - xxx");
    expect(validateCommitMessage("merge(tui): 归并分支", "", { isMerge: true })).toEqual([]);
  });
});
