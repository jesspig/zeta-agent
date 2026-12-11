/**
 * 外部编辑器往返：解析命令、写临时文件、等待退出、读回内容并去掉仅一条尾部换行。
 * 平台差异只在启动方式：Windows 经系统 shell，其余直接启动。
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface ExternalEditorEnv {
  readonly VISUAL?: string;
  readonly EDITOR?: string;
}

/** 优先图形编辑器，其次文本编辑器；都缺失时返回 null。 */
export function resolveExternalEditorCommand(env: ExternalEditorEnv): string | null {
  const visual = env.VISUAL?.trim();
  if (visual !== undefined && visual.length > 0) return visual;
  const editor = env.EDITOR?.trim();
  if (editor !== undefined && editor.length > 0) return editor;
  return null;
}

/** 拆分命令与参数：支持单双引号，保留引号内空格。 */
function splitCommandLine(command: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let started = false;
  for (const char of command) {
    if (quote !== null) {
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      started = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (started) {
        parts.push(current);
        current = "";
        started = false;
      }
      continue;
    }
    current += char;
    started = true;
  }
  if (started) parts.push(current);
  return parts;
}

/** 只有恰好一条尾部换行时去掉；多条原样保留。 */
function trimSingleTrailingNewline(text: string): string {
  if (!text.endsWith("\n") || text.endsWith("\n\n")) return text;
  return text.slice(0, -1);
}

interface ExternalEditorResult {
  readonly ok: boolean;
  readonly text?: string;
  readonly reason?: string;
}

type EditorExec = (command: string, args: readonly string[], file: string) => Promise<number>;

async function spawnEditor(command: string, args: readonly string[], file: string, platform: NodeJS.Platform): Promise<number> {
  const { spawn } = await import("node:child_process");
  return await new Promise<number>((resolve, reject) => {
    const child = spawn(command, [...args, file], {
      stdio: "inherit",
      shell: platform === "win32",
    });
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? 1));
  });
}

/** 打开外部编辑器并回读；编辑器非零退出或异常时保留原文并给出原因。 */
export async function runExternalEditor(options: {
  readonly text: string;
  readonly command: string | null;
  readonly exec?: EditorExec;
  readonly platform?: NodeJS.Platform;
  readonly tempDir?: string;
}): Promise<ExternalEditorResult> {
  if (options.command === null || options.command.trim().length === 0) {
    return { ok: false, reason: "未配置编辑器（VISUAL 或 EDITOR）" };
  }
  const parts = splitCommandLine(options.command);
  const command = parts[0];
  if (command === undefined) return { ok: false, reason: `编辑器命令为空：${options.command}` };
  const dir = await mkdtemp(join(options.tempDir ?? tmpdir(), "zeta-editor-"));
  const file = join(dir, "prompt.md");
  try {
    await writeFile(file, options.text, "utf8");
    const exec = options.exec ?? ((cmd, args, target) => spawnEditor(cmd, args, target, options.platform ?? process.platform));
    let code: number;
    try {
      code = await exec(command, parts.slice(1), file);
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
    if (code !== 0) return { ok: false, reason: `编辑器退出码 ${code}` };
    const edited = await readFile(file, "utf8");
    return { ok: true, text: trimSingleTrailingNewline(edited) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
