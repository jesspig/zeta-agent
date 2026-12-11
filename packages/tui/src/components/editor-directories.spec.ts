import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { searchDirectories } from "./editor-directories";

test("目录搜索：真实文件系统异步列举，按前缀匹配并返回相对路径", async () => {
  const root = await mkdtemp(join(tmpdir(), "zeta-dirs-"));
  try {
    await mkdir(join(root, "src", "util"), { recursive: true });
    await mkdir(join(root, "src", "ui"), { recursive: true });
    await mkdir(join(root, "scripts"), { recursive: true });
    await writeFile(join(root, "src", "file.ts"), "x");
    expect(await searchDirectories(root, "")).toEqual(["scripts", "src"]);
    expect(await searchDirectories(root, "sr")).toEqual(["src"]);
    expect(await searchDirectories(root, "src/")).toEqual(["src/ui", "src/util"]);
    expect(await searchDirectories(root, "src/u")).toEqual(["src/ui", "src/util"]);
    expect(await searchDirectories(root, "missing/")).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
