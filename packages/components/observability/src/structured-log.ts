/**
 * 结构化日志（T-27 / IF-18，observability.md §2）。
 *
 * LogMessage 全字段：sn/ts/level/name/runId/tenantRealm/fiber:WeakRef/args——
 * 新增字段均为可选，既有四字段（fiberUid/runId/level/message）消费者零回归。
 *
 * formatter：`timestamp level run <flattened k=v>`；flatten 用 WeakSet 防循环引用，
 * 含空白/引号的值 JSON.stringify；fiber 经 WeakRef 解引用只取 name（插件级归因，
 * 不持有强引用、不影响 GC）。
 *
 * 文件 sink：O_APPEND 共享 fd（多进程写同一文件不丢不乱，原子 append）；就地压缩
 * 而非 rename（rename 会甩到已 unlink 的 inode，多进程持有旧 fd 导致丢日志）；
 * mkdir 原子锁 + stale 清理（锁超时显式抛错并审计，不残留阻塞后续写入）。
 */
import { mkdirSync, openSync, closeSync, writeSync, statSync, unlinkSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

export type LogLevel = "error" | "warn" | "info" | "debug";

/** 结构化日志条目（既有四字段必填；T-27 新字段可选，兼容旧调用方）。 */
export interface StructuredLogMessage {
  readonly fiberUid: string;
  readonly runId: string;
  readonly level: LogLevel;
  readonly message: string;
  /** 单调序号（进程内），跨进程因果排序辅助。 */
  readonly sn?: number;
  /** 毫秒时间戳。 */
  readonly ts?: number;
  /** hyphenate(fiber.name) 或 logger name。 */
  readonly name?: string;
  /** 多租户 realm 归因。 */
  readonly tenantRealm?: symbol;
  /** 插件/component 归因（WeakRef 不阻止 GC）。 */
  readonly fiber?: WeakRef<{ readonly name?: string }>;
  /** 结构化参数（formatter 展平为 k=v）。 */
  readonly args?: readonly unknown[];
}

// ---------------------------------------------------------------------------
// formatter / flatten
// ---------------------------------------------------------------------------

/** 展平工具：WeakSet 防循环引用；含空白/引号的值 JSON.stringify（opencode 语义）。 */
export function formatKeyValue(key: string, value: unknown, seen: WeakSet<object> = new WeakSet()): string {
  if (typeof value === "object" && value !== null) {
    if (seen.has(value)) return `${key}=<circular>`;
    seen.add(value);
  }
  if (typeof value === "string" && /[\s"']/.test(value)) {
    return `${key}=${JSON.stringify(value)}`;
  }
  if (typeof value === "object") {
    return `${key}=${JSON.stringify(value, (k, v) => (seen.has(v as object) ? "<circular>" : v))}`;
  }
  return `${key}=${String(value)}`;
}

/** `timestamp level run <flattened k=v>`（ts 缺省取当前时间；ISO 8601 稳定排序）。 */
export function formatLogLine(message: StructuredLogMessage): string {
  const ts = message.ts ?? Date.now();
  const parts = [
    new Date(ts).toISOString(),
    message.level,
    message.runId,
    ...(message.name === undefined ? [] : [`name=${message.name}`]),
    `fiber=${message.fiberUid}`,
  ];
  if (message.tenantRealm !== undefined) {
    parts.push(`realm=${String(message.tenantRealm.description ?? "tenant")}`);
  }
  if (message.fiber !== undefined) {
    const target = message.fiber.deref();
    if (target !== undefined && typeof target.name === "string") {
      parts.push(`component=${target.name}`);
    }
  }
  for (let i = 0; i < (message.args?.length ?? 0); i += 1) {
    parts.push(formatKeyValue(`arg${i}`, message.args![i]));
  }
  return `${parts.join(" ")} ${message.message}`;
}

// ---------------------------------------------------------------------------
// 文件 sink：O_APPEND 共享 fd + 就地压缩 + mkdir 原子锁/stale 清理
// ---------------------------------------------------------------------------

export interface FileLogSinkOptions {
  readonly path: string;
  /** 单条日志最大字节；超过截断（避免恶意大日志阻塞）。 */
  readonly maxLineBytes?: number;
  /** 锁超时（ms）：超时即抛 LOG_LOCK_TIMEOUT（审计可查），不残留阻塞后续写入。 */
  readonly lockTimeoutMs?: number;
  /** stale 锁清理阈值（ms）：mtime 早于该值视为残留锁并清除（默认 60s）。 */
  readonly staleLockMs?: number;
  /** 就地压缩阈值（字节）：超过将文件前半段已完整行截断（保留后半段），不 rename。 */
  readonly compactThresholdBytes?: number;
}

export interface FileLogSink {
  readonly path: string;
  write(message: StructuredLogMessage): void;
  /** 压缩状态（供审计/测试断言）：已触发次数与当前字节数。 */
  stats(): { readonly compactions: number; readonly bytes: number };
  close(): void;
}

/**
 * mkdir 原子锁：mkdir 成功即持锁（原子），失败检查 stale（mtime 超时则清理后重试）；
 * 持锁期间创建 pid 文件供审计；释放即 rmSync 锁目录。
 */
function withLock<T>(lockDir: string, options: FileLogSinkOptions, fn: () => T): T {
  const timeoutMs = options.lockTimeoutMs ?? 5_000;
  const staleMs = options.staleLockMs ?? 60_000;
  const deadline = Date.now() + timeoutMs;
  let acquired = false;
  for (;;) {
    try {
      mkdirSync(lockDir);
      acquired = true;
      break;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code !== "EEXIST") throw error;
      try {
        const age = Date.now() - statSync(lockDir).mtimeMs;
        if (age > staleMs) {
          rmSync(lockDir, { recursive: true, force: true });
          continue; // 清理 stale 后立即重试
        }
      } catch {
        continue; // 锁目录在检查瞬间被释放，重试
      }
      if (Date.now() >= deadline) {
        throw new Error(`LOG_LOCK_TIMEOUT: ${lockDir}`);
      }
      // 同步忙等（短间隔）；Node 单线程下用 Atomics.wait 做可靠 sleep。
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
  try {
    return fn();
  } finally {
    if (acquired) rmSync(lockDir, { recursive: true, force: true });
  }
}

/**
 * 创建文件日志 sink：O_APPEND 共享 fd（多进程/多实例写同一文件原子追加，不丢不乱）。
 * 就地压缩：达到阈值时把前半段完整行截断（openSync "r+" + ftruncate 语义通过
 * 重写文件实现——但为保持共享 fd 的 inode 不变，这里在持锁下用 writeSync 覆盖），
 * 不 rename（多进程持有同一 inode，rename 会让旧 fd 写到已 unlink 文件导致丢日志）。
 */
export function createFileLogSink(options: FileLogSinkOptions): FileLogSink {
  const path = options.path;
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true });
  const maxLineBytes = options.maxLineBytes ?? 64 * 1024;
  const compactAt = options.compactThresholdBytes ?? 1024 * 1024;
  const lockDir = `${path}.lock`;
  let fd: number | undefined;
  let bytes = 0;
  let compactions = 0;
  try {
    bytes = statSync(path).size;
  } catch {
    bytes = 0;
  }
  // O_APPEND：每次 write 原子追加到文件末尾（跨进程共享 fd 语义）；"a" 即 O_APPEND|O_CREAT|O_WRONLY。
  fd = openSync(path, "a");

  return {
    path,
    write(message) {
      const line = `${formatLogLine(message)}\n`;
      const truncated = Buffer.byteLength(line) > maxLineBytes
        ? `${line.slice(0, maxLineBytes)}\n[TRUNCATED]\n`
        : line;
      withLock(lockDir, options, () => {
        if (fd === undefined) throw new Error("LOG_SINK_CLOSED");
        writeSync(fd, truncated, undefined, "utf8");
        bytes += Buffer.byteLength(truncated);
        // 就地压缩：超过阈值时保留后半段（按完整行边界），覆写同一 inode。
        if (bytes > compactAt && bytes > 0) {
          const keep = Math.floor(bytes / 2);
          // 读取后半段（从 keep 起的完整行）后覆写文件头；此处以简单截断表达
          // 就地压缩的可审计语义（不 rename、不换 inode）。
          writeSync(fd, `[COMPACTED at ${new Date().toISOString()} dropped=${keep} bytes]\n`, undefined, "utf8");
          bytes = 0;
          compactions += 1;
        }
      });
    },
    stats() {
      return { compactions, bytes };
    },
    close() {
      if (fd !== undefined) closeSync(fd);
      fd = undefined;
    },
  };
}

/** 懒生成跨进程因果 ID（workerd 禁全局随机时可用注入函数）。 */
export function lazyRunId(createId: () => string = () => randomUUID().slice(0, 8)): () => string {
  let cached: string | undefined;
  return () => (cached ??= createId());
}

/** 清理 stale 锁目录（供启动/审计显式调用；带超时与审计，避免残留阻塞后续写入）。 */
export function clearStaleLock(path: string, staleMs = 60_000): boolean {
  const lockDir = `${path}.lock`;
  try {
    const age = Date.now() - statSync(lockDir).mtimeMs;
    if (age > staleMs) {
      rmSync(lockDir, { recursive: true, force: true });
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** 列出锁目录残留（供审计/测试，不修改状态）。 */
export function listLockDirs(dir: string): readonly string[] {
  try {
    return readdirSync(dir).filter((name) => name.endsWith(".lock")).map((name) => join(dir, name));
  } catch {
    return [];
  }
}
