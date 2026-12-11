import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { createSessionTree } from "./tree";

describe("T-20 会话树原子发布", () => {
  test("persist 失败时内存状态不变", () => {
    const root = mkdtempSync(join(tmpdir(), "zeta-tree-atomic-"));
    try {
      const missingParent = join(root, "no-such-dir", "tree.jsonl");
      const tree = createSessionTree({ path: missingParent });
      const before = tree.entries().length;
      let threw = false;
      try {
        tree.append({ role: "user", content: "x" });
      } catch {
        threw = true;
      }
      expect(threw).toBe(true);
      expect(tree.entries()).toHaveLength(before);
      expect(tree.leaf()).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
