import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const repoRoot = resolve(import.meta.dir, "..");

function fixture(files) {
  const dir = mkdtempSync(join(tmpdir(), "zeta-structure-root-"));
  for (const [name, text] of Object.entries(files)) {
    const target = join(dir, name);
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, text, "utf8");
  }
  return dir;
}

function runCheck(script, dir, baseline) {
  return spawnSync(
    process.execPath,
    [join(repoRoot, "scripts", script), "--root", dir, "--baseline", baseline],
    { cwd: repoRoot, encoding: "utf8" }
  );
}

describe("T-01 结构门 --root 隔离", () => {
  test("临时目录新增 600 行文件为红，删除后为绿", () => {
    const dir = fixture({
      "scripts/file-size-baseline.json": JSON.stringify({ files: {} }),
      "packages/src/oversize.ts": Array.from({ length: 600 }, (_, i) => "const x" + i + " = " + i + ";").join("\n") + "\n",
    });
    try {
      const red = runCheck("check-file-size.mjs", dir, "scripts/file-size-baseline.json");
      expect(red.status, red.stderr).toBe(1);
      expect(red.stderr).toContain("新增超限");
      expect(red.stderr).toContain("packages/src/oversize.ts");

      rmSync(join(dir, "packages/src/oversize.ts"));
      const green = runCheck("check-file-size.mjs", dir, "scripts/file-size-baseline.json");
      expect(green.status, green.stderr).toBe(0);
      expect(green.stdout).toContain("PASS check-file-size");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("临时目录新增零引用导出为红，删除后为绿", () => {
    const dir = fixture({
      "scripts/dead-export-baseline.json": JSON.stringify({ symbols: {} }),
      "scripts/export-allowlist.json": JSON.stringify({ symbols: {} }),
      "packages/src/orphan.ts": "const untouched = 1;\nexport function unreferencedProbe() { return untouched; }\n",
    });
    try {
      const red = runCheck("check-dead-exports.mjs", dir, "scripts/dead-export-baseline.json");
      expect(red.status, red.stderr).toBe(1);
      expect(red.stderr).toContain("新增零调用导出");
      expect(red.stderr).toContain("unreferencedProbe");

      rmSync(join(dir, "packages/src/orphan.ts"));
      const green = runCheck("check-dead-exports.mjs", dir, "scripts/dead-export-baseline.json");
      expect(green.status, green.stderr).toBe(0);
      expect(green.stdout).toContain("PASS check-dead-exports");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
