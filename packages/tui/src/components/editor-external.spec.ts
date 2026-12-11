import { describe, expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { resolveExternalEditorCommand, runExternalEditor } from "./editor-external";

describe("T-24 外部编辑器", () => {
  test("命令解析：VISUAL 优先于 EDITOR，空值视为未配置", () => {
    expect(resolveExternalEditorCommand({ VISUAL: "code --wait", EDITOR: "vim" })).toBe("code --wait");
    expect(resolveExternalEditorCommand({ EDITOR: "vim" })).toBe("vim");
    expect(resolveExternalEditorCommand({ VISUAL: "  ", EDITOR: "" })).toBeNull();
    expect(resolveExternalEditorCommand({})).toBeNull();
  });

  test("命令行拆分：引号内空格保留为一个参数，分批传给编辑器", async () => {
    const seen: string[][] = [];
    const exec = async (command: string, args: readonly string[]) => {
      seen.push([command, ...args]);
      return 0;
    };
    await runExternalEditor({ text: "x", command: 'code --wait "a b"', exec });
    expect(seen).toEqual([["code", "--wait", "a b"]]);
    await runExternalEditor({ text: "x", command: "  spaced   out  ", exec });
    expect(seen[1]).toEqual(["spaced", "out"]);
  });

  test("尾部换行：恰好一条时去掉，多条原样保留", async () => {
    const once = await runExternalEditor({
      text: "abc",
      command: "ed",
      exec: async (_command, _args, file) => { await writeFile(file, "abc\n", "utf8"); return 0; },
    });
    expect(once.text).toBe("abc");
    const twice = await runExternalEditor({
      text: "abc",
      command: "ed",
      exec: async (_command, _args, file) => { await writeFile(file, "abc\n\n", "utf8"); return 0; },
    });
    expect(twice.text).toBe("abc\n\n");
  });

  test("编辑成功：真实异步读写临时文件并回填", async () => {
    const seen: string[] = [];
    const exec = async (command: string, args: readonly string[], file: string) => {
      seen.push(`${command} ${args.join(" ")}`);
      const current = await readFile(file, "utf8");
      await writeFile(file, `${current} 已编辑\n`, "utf8");
      return 0;
    };
    const result = await runExternalEditor({ text: "原稿", command: "probe-editor --flag", exec });
    expect(result).toEqual({ ok: true, text: "原稿 已编辑" });
    expect(seen).toEqual(["probe-editor --flag"]);
  });

  test("编辑器非零退出、未配置与抛错都失败并保留原因", async () => {
    expect(await runExternalEditor({ text: "原稿", command: null })).toEqual({
      ok: false,
      reason: "未配置编辑器（VISUAL 或 EDITOR）",
    });
    expect(await runExternalEditor({ text: "原稿", command: "ed", exec: async () => 2 })).toEqual({
      ok: false,
      reason: "编辑器退出码 2",
    });
    expect(
      await runExternalEditor({ text: "原稿", command: "ed", exec: async () => { throw new Error("spawn 失败"); } }),
    ).toEqual({ ok: false, reason: "spawn 失败" });
  });

  test("真实子进程：以 bun 脚本作为编辑器改写文件", async () => {
    const code = "require('fs').appendFileSync(process.argv.at(-1), 'REAL')";
    const result = await runExternalEditor({
      text: "base",
      command: `bun -e "${code}"`,
      platform: "linux",
    });
    expect(result.ok).toBe(true);
    expect(result.text).toBe("baseREAL");
  });
});
