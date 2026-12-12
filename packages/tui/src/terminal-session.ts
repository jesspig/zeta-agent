/**
 * 终端会话：以伪终端启动一个子进程，并把输出暴露为响应式文本。
 *
 * - 输出只保留末尾一段（默认 20 万字符），避免无限增长；
 * - write/resize 直接作用于伪终端；close 关闭终端并终止子进程；
 * - 子进程退出后仍可读取最后输出。
 */
import { createSignal } from "solid-js";
import type { TerminalSession } from "./components/terminal-view";

const OUTPUT_LIMIT = 200_000;

interface TerminalLike {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  close(): void;
}

interface SpawnLike {
  readonly exited: Promise<number | null>;
  readonly terminal?: TerminalLike;
  kill(): void;
}

type SpawnFn = (
  cmd: string[],
  options: {
    readonly cwd: string;
    readonly env: Record<string, string | undefined>;
    readonly terminal: {
      readonly cols: number;
      readonly rows: number;
      data(terminal: TerminalLike, data: Uint8Array): void;
    };
  },
) => SpawnLike;

export interface PtyTerminalOptions {
  readonly command?: readonly string[];
  readonly cwd?: string;
  readonly cols?: number;
  readonly rows?: number;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** 输出保留上限（字符），默认 20 万。 */
  readonly limit?: number;
}

export interface PtyTerminalSession extends TerminalSession {
  readonly exited: Promise<number | null>;
}

/** 平台默认 shell：Windows 用 ComSpec，其余用 $SHELL 或 /bin/sh。 */
export function defaultShellCommand(): readonly string[] {
  if (process.platform === "win32") return [process.env.ComSpec ?? "cmd.exe"];
  return [process.env.SHELL ?? "/bin/sh"];
}

export function createPtyTerminalSession(options: PtyTerminalOptions = {}): PtyTerminalSession {
  const [output, setOutput] = createSignal("");
  const limit = options.limit ?? OUTPUT_LIMIT;
  const decoder = new TextDecoder();
  const spawn = (Bun as unknown as { spawn: SpawnFn }).spawn;
  const proc = spawn([...(options.command ?? defaultShellCommand())], {
    cwd: options.cwd ?? process.cwd(),
    env: { ...process.env, ...options.env },
    terminal: {
      cols: options.cols ?? 80,
      rows: options.rows ?? 24,
      data(_terminal, data) {
        const text = decoder.decode(data, { stream: true });
        setOutput((previous) => {
          const next = previous + text;
          return next.length > limit ? next.slice(next.length - limit) : next;
        });
      },
    },
  });
  return {
    output,
    exited: proc.exited,
    write: (data) => proc.terminal?.write(data),
    resize: (cols, rows) => proc.terminal?.resize(cols, rows),
    close: () => {
      try {
        proc.terminal?.close();
      } catch {
        // 终端已关闭时忽略。
      }
      try {
        proc.kill();
      } catch {
        // 进程已退出时忽略。
      }
    },
  };
}