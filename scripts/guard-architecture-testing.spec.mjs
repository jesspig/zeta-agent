import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  facadePackageNames,
  findAlternateTestToolkits,
  guardArchitecture,
} from "./guard-architecture.mjs";

function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), "zeta-testing-guard-"));
  for (const [name, text] of Object.entries(files)) {
    const path = join(root, name);
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text, "utf8");
  }
  return root;
}

describe("T-09 测试工具命名空间唯一性", () => {
  test("facade 白名单不再包含 @zeta-agent/testing", () => {
    expect(facadePackageNames().has("@zeta-agent/testing")).toBe(false);
  });

  test("换名的第二套测试工具包与 import 都被静态扫描捕获", () => {
    const root = fixture({
      "packages/kit/package.json": JSON.stringify({ name: "@zeta-agent/test-kit", private: true }),
      "packages/canonical/package.json": JSON.stringify({ name: "@zeta-agent/testing", private: true }),
      "packages/app/package.json": JSON.stringify({ name: "@zeta-agent/app", private: true }),
      "packages/app/src/index.ts": [
        `import { probe } from "@zeta-agent/testing-extra";`,
        `import { createTestContext } from "@zeta-agent/testing";`,
        `export const namespace = "@zeta-agent/testing";`,
      ].join("\n"),
    });
    try {
      const violations = findAlternateTestToolkits(root);
      expect(violations).toHaveLength(2);
      expect(violations[0]).toContain("@zeta-agent/test-kit");
      expect(violations[1]).toContain("packages/app/src/index.ts:1");
      expect(violations[1]).toContain("@zeta-agent/testing-extra");
      expect(violations.join("\n")).not.toContain("namespace =");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("当前工作树架构守护无违规且无测试命名空间例外", () => {
    const violations = guardArchitecture();
    expect(violations).toEqual([]);
    expect(violations.join("\n")).not.toContain("@zeta-agent/testing");
  }, 15000);
});
