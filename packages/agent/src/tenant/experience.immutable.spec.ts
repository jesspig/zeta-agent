import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createExperienceStore,
  createFileExperiencePersistence,
  type ExperienceEntry,
} from "./experience";

/**
 * T-36 / AC-36：同 id 不可覆盖；崩溃后库可恢复（atomicWrite + manifest 校验）。
 */

const entry = (over: Partial<ExperienceEntry> = {}): ExperienceEntry => ({
  id: "e1",
  candidate: "c1",
  kind: "code",
  code: "const x = 1;",
  scores: { fitness: 0.5 },
  traces: ["full-trace"],
  ...over,
});

function tmp(): string {
  return mkdtempSync(join(tmpdir(), "zeta-t36-"));
}

describe("T-36 不可变证据与经验库", () => {
  test("同 id put 拒绝（EXPERIENCE_ID_CONFLICT），显式 putRevision 才更新", () => {
    const store = createExperienceStore();
    store.put(entry());
    expect(() => store.put(entry({ code: "overwrite();" }))).toThrow(/EXPERIENCE_ID_CONFLICT/);
    expect(store.get("e1")?.code).toBe("const x = 1;");
    // 显式 revision 更新路径
    store.putRevision(entry({ code: "v2();" }));
    expect(store.get("e1")?.code).toBe("v2();");
    expect(() => store.putRevision(entry({ id: "missing" }))).toThrow(/EXPERIENCE_NOT_FOUND/);
  });

  test("atomicWrite 持久化：写入后重启库还原全部字段（逐字）", () => {
    const dir = tmp();
    try {
      const file = join(dir, "experience.json");
      const p1 = createFileExperiencePersistence(file);
      const store = createExperienceStore({ persistence: p1 });
      const full = entry({ traces: ["a", "b"], nested: { x: 1 } });
      store.put(full);
      // 新进程语义：新建 store 从文件还原
      const restored = createExperienceStore({ persistence: createFileExperiencePersistence(file) });
      expect(restored.get("e1")).toEqual(full);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("manifest 摘要校验：文件被改写后 load 抛 EXPERIENCE_MANIFEST_MISMATCH", () => {
    const dir = tmp();
    try {
      const file = join(dir, "experience.json");
      const store = createExperienceStore({ persistence: createFileExperiencePersistence(file) });
      store.put(entry());
      // 模拟历史候选被改写（绕过 put 直接改文件）
      writeFileSync(file, JSON.stringify([entry({ code: "TAMPERED();" })]), "utf8");
      expect(() => createFileExperiencePersistence(file).load()).toThrow(/EXPERIENCE_MANIFEST_MISMATCH/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("崩溃窗口破损 JSON：load 显式抛 EXPERIENCE_CORRUPT，不静默当空库", () => {
    const dir = tmp();
    try {
      const file = join(dir, "experience.json");
      writeFileSync(file, "{broken", "utf8");
      expect(() => createFileExperiencePersistence(file).load()).toThrow(/EXPERIENCE_CORRUPT/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("atomicWrite 临时文件不残留（崩溃后目录只有正式文件+manifest）", () => {
    const dir = tmp();
    try {
      const file = join(dir, "experience.json");
      const store = createExperienceStore({ persistence: createFileExperiencePersistence(file) });
      store.put(entry());
      const names = require("node:fs").readdirSync(dir) as string[];
      expect(names.some((name) => name.includes("zeta-tmp") || name.includes(".tmp"))).toBe(false);
      expect(names).toContain("experience.json");
      expect(names).toContain(".manifest.json");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("内容寻址：相同条目写入稳定，manifest 摘要可复算", () => {
    const dir = tmp();
    try {
      const file = join(dir, "experience.json");
      const store = createExperienceStore({ persistence: createFileExperiencePersistence(file) });
      store.put(entry());
      const content = readFileSync(file, "utf8");
      const manifest = JSON.parse(readFileSync(join(dir, ".manifest.json"), "utf8"));
      const { createHash } = require("node:crypto");
      expect(manifest.digest).toBe(createHash("sha256").update(content).digest("hex"));
      expect(manifest.count).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
