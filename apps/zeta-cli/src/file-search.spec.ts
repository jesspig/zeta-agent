import { afterEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createFileSearch } from "./file-search";

let root = "";
afterEach(async () => {
  if (root.length > 0) await rm(root, { recursive: true, force: true });
  root = "";
});

test("文件搜索：返回相对路径候选并跳过构建目录与忽略名", async () => {
  root = await mkdtemp(path.join(tmpdir(), "zeta-file-search-"));
  await mkdir(path.join(root, "src"), { recursive: true });
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  await writeFile(path.join(root, "src", "probe-alpha.ts"), "export const a = 1;\n");
  await writeFile(path.join(root, "src", "probe-beta.ts"), "export const b = 2;\n");
  await writeFile(path.join(root, "node_modules", "probe-gamma.ts"), "export const g = 3;\n");
  await writeFile(path.join(root, ".gitignore"), "ignored-probe.ts\n");
  await writeFile(path.join(root, "ignored-probe.ts"), "export const i = 4;\n");

  const search = createFileSearch(root);
  const hits = await search("probe");
  const paths = hits.map((hit) => hit.path);
  expect(paths).toContain("src/probe-alpha.ts");
  expect(paths).toContain("src/probe-beta.ts");
  expect(paths).not.toContain("node_modules/probe-gamma.ts");
  expect(paths).not.toContain("ignored-probe.ts");
  const rootHits = await search("");
  expect(rootHits.some((hit) => hit.path === "src" && hit.kind === "directory")).toBe(true);
});
