import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  collectPackageGraph,
  detectPackageCycles,
  findComponentFacadeDependencies,
  findCoreTypeDeclarations,
  findCrossPackageRelativeImports,
  findDisallowedComponentSubpaths,
  inventoryRootContextReads,
  validateSharedPeerIdentity,
} from "./guard-architecture.mjs";

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), "zeta-architecture-"));
  for (const [name, content] of Object.entries(files)) {
    const path = join(root, name);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, content);
  }
  return root;
}

function manifest(name, dependencies = {}, peerDependencies = {}) {
  return JSON.stringify({ name, private: true, dependencies, peerDependencies }, null, 2);
}

describe("package graph guard", () => {
  test("collects workspace edges and rejects cycles", () => {
    const root = fixture({
      "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }),
      "packages/a/package.json": manifest("@zeta-agent/a", { "@zeta-agent/b": "workspace:*" }),
      "packages/b/package.json": manifest("@zeta-agent/b", { "@zeta-agent/a": "workspace:*" }),
    });
    try {
      const graph = collectPackageGraph(root);
      expect(graph.get("@zeta-agent/a")).toEqual(["@zeta-agent/b"]);
      expect(detectPackageCycles(graph)).toEqual([["@zeta-agent/a", "@zeta-agent/b", "@zeta-agent/a"]]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("rejects relative imports crossing package roots through the TypeScript AST", () => {
    const root = fixture({
      "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }),
      "packages/a/package.json": manifest("@zeta-agent/a"),
      "packages/b/package.json": manifest("@zeta-agent/b"),
      "packages/a/src/index.ts": `import type { Value } from "../../b/src/value";\nexport { Value } from "../../b/src/value";\nvoid import("../../b/src/value");`,
      "packages/b/src/value.ts": "export type Value = string;",
    });
    try {
      const violations = findCrossPackageRelativeImports(root);
      expect(violations).toHaveLength(3);
      expect(violations.every((item) => item.includes("@zeta-agent/a") && item.includes("@zeta-agent/b"))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("allows relative imports within one package", () => {
    const root = fixture({
      "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }),
      "packages/a/package.json": manifest("@zeta-agent/a"),
      "packages/a/src/index.ts": `import { value } from "./value";\nexport { value } from "./nested/value";`,
      "packages/a/src/value.ts": "export const value = 1;",
      "packages/a/src/nested/value.ts": "export const value = 2;",
    });
    try {
      expect(findCrossPackageRelativeImports(root)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("rejects conflicting shared peer identities", () => {
    const root = fixture({
      "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }),
      "packages/shared/package.json": manifest("@zeta-agent/shared"),
      "packages/a/package.json": manifest("@zeta-agent/a", {}, { "@zeta-agent/shared": "workspace:*" }),
      "packages/b/package.json": manifest("@zeta-agent/b", {}, { "@zeta-agent/shared": "^1.0.0" }),
    });
    try {
      expect(validateSharedPeerIdentity(root)).toEqual([
        expect.stringContaining("@zeta-agent/shared"),
        expect.stringContaining("workspace:*"),
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("detects duplicate core type declarations outside cordis", () => {
    const root = fixture({
      "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }),
      "packages/framework/package.json": manifest("@zeta-agent/framework"),
      "packages/framework/src/types.ts": "export interface CoeffectKey<T> { readonly symbol: symbol }",
      "packages/framework/src/types.spec.ts": "export interface Impl {}",
    });
    try {
      expect(findCoreTypeDeclarations(root)).toEqual([
        { name: "CoeffectKey", file: "packages/framework/src/types.ts", line: 1 },
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("rejects component -> facade reverse dependency but allows component -> component", () => {
    const negative = fixture({
      "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["packages/*", "packages/components/*"] }),
      "packages/components/cordis/package.json": manifest("@zeta-agent/cordis"),
      "packages/components/events/package.json": manifest("@zeta-agent/events", {
        "@zeta-agent/cordis": "workspace:*",
        "@zeta-agent/framework": "workspace:*",
      }),
      "packages/components/events/src/index.ts": `import type { Disposer } from "@zeta-agent/framework";`,
    });
    const positive = fixture({
      "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["packages/*", "packages/components/*"] }),
      "packages/components/cordis/package.json": manifest("@zeta-agent/cordis"),
      "packages/components/events/package.json": manifest("@zeta-agent/events", { "@zeta-agent/cordis": "workspace:*" }),
    });
    try {
      expect(findComponentFacadeDependencies(negative)).toEqual([
        expect.stringContaining('禁止反向依赖 facade "@zeta-agent/framework"'),
        expect.stringContaining('组件源码禁止反向依赖 facade "@zeta-agent/framework"'),
      ]);
      expect(findComponentFacadeDependencies(positive)).toEqual([]);
    } finally {
      rmSync(negative, { recursive: true, force: true });
      rmSync(positive, { recursive: true, force: true });
    }
  });

  test("rejects direct component internals while allowing declared stable subpaths", () => {
    const root = fixture({
      "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["packages/*", "packages/components/*"] }),
      "packages/components/events/package.json": JSON.stringify({
        name: "@zeta-agent/events",
        private: true,
        exports: { ".": "./src/index.ts", "./types": "./src/types.ts", "./package.json": "./package.json" },
      }),
      "packages/app/package.json": manifest("@zeta-agent/app"),
      "packages/app/src/index.ts": [
        `import { createEventBus } from "@zeta-agent/events/src/events";`,
        `import type { Events } from "@zeta-agent/events/types";`,
      ].join("\n"),
    });
    try {
      const violations = findDisallowedComponentSubpaths(root);
      expect(violations).toHaveLength(1);
      expect(violations[0]).toContain('@zeta-agent/events/src/events');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("inventories root context reads without scanning tests", () => {
    const root = fixture({
      "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }),
      "packages/framework/package.json": manifest("@zeta/framework"),
      "packages/framework/src/context.ts": "export const read = (ctx: { get(key: symbol): unknown }) => ctx.get(Symbol('key'));",
      "packages/framework/src/context.spec.ts": "ctx.get(Symbol('test'));",
    });
    try {
      const reads = inventoryRootContextReads(root);
      expect(reads).toHaveLength(1);
      expect(reads[0]).toMatch(/packages\/framework\/src\/context\.ts:1/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

// T-39：模块语句判定收紧后，defineKey 的 namespace 字符串不再被误报为 import。
describe("T-39 模块语句判定（防误报）", () => {
  test("export const 中的字符串字面量不算 import 说明符", () => {
    const src = readFileSync(join(process.cwd(), "scripts/guard-architecture.mjs"), "utf8");
    expect(src).toContain("T-39");
    // guard 源码里正则文本的精确片段（转义保留，避免被 heredoc 吞掉反斜杠）
    expect(src).toContain("export\\s+(?:\\*|\\{|default\\b)");
    expect(src).not.toContain("(?:import|export)\\b");
  });

  test("三方一致：framework-model §6.1 与 overview §2 facade-only 边界声明在列", () => {
    const fm = readFileSync(join(process.cwd(), "docs/desgin/architecture/framework-model.md"), "utf8");
    const ov = readFileSync(join(process.cwd(), "docs/desgin/agent-framework/overview.md"), "utf8");
    expect(fm).toContain("禁止反向依赖");
    expect(fm).toContain("facade");
    expect(ov).toContain("ContextLike");
    expect(ov).toContain("facade");
  });
});

// T-42：TUI seam 范围与守护一致（6 业务文件零直连，受控 seam 白名单例外）。
describe("T-42 TUI seam 守护范围", () => {
  test("6 业务模块白名单与 tui.md 文档口径一致", () => {
    const guardSrc = readFileSync(join(process.cwd(), "scripts/guard-architecture.mjs"), "utf8");
    const tuiDoc = readFileSync(join(process.cwd(), "docs/desgin/agent/tui.md"), "utf8");
    for (const name of ["slots.ts", "signal.ts", "virtual.ts", "hud.ts", "frame-state.ts", "backend.ts"]) {
      expect(guardSrc).toContain(name);
    }
    expect(tuiDoc).toContain("6 个业务组件文件");
    expect(tuiDoc).toContain("受控 seam 文件按白名单例外");
  });

  test("运行时插件 API 仅允许受控 seam 文件", () => {
    const guardSrc = readFileSync(join(process.cwd(), "scripts/guard-architecture.mjs"), "utf8");
    expect(guardSrc).toContain("runtime-plugin-loader.tsx");
    expect(guardSrc).toContain("slots-native.tsx");
    expect(guardSrc).toContain("运行时插件 API 仅允许在受控 seam");
  });
});
