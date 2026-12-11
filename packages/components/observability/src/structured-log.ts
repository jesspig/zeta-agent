import { mkdirSync, openSync, closeSync, writeSync, statSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

export type LogLevel = "error" | "warn" | "info" | "debug";

export interface StructuredLogMessage {
  readonly fiberUid: string;
  readonly runId: string;
  readonly level: LogLevel;
  readonly message: string;
  readonly sn?: number;
  readonly ts?: number;
  readonly name?: string;
  readonly tenantRealm?: symbol;
  readonly fiber?: WeakRef<{ readonly name?: string }>;
  readonly args?: readonly unknown[];
}


export function formatKeyValue(key: string, value: unknown, seen: WeakSet<object> = new WeakSet()): string {
  if (typeof value === "object" && value !== null) {
    if (seen.has(value)) return `${key}=<circular>`;
    seen.add(value);
  }
  if (typeof value === "string" && /[\s"']/.test(value)) {
    return `${key}=${JSON.stringify(value)}`;
  }
  if (typeof value === "object") {
    return `${key}=${JSON.stringify(value, (_key, v) => (seen.has(v as object) ? "<circular>" : v))}`;
  }
  return `${key}=${String(value)}`;
}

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


export interface FileLogSinkOptions {
  readonly path: string;
  readonly maxLineBytes?: number;
  readonly lockTimeoutMs?: number;
  readonly staleLockMs?: number;
  readonly compactThresholdBytes?: number;
}

export interface FileLogSink {
  readonly path: string;
  write(message: StructuredLogMessage): void;
  stats(): { readonly compactions: number; readonly bytes: number };
  close(): void;
}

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
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`LOG_LOCK_TIMEOUT: ${lockDir}`);
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
  try {
    return fn();
  } finally {
    if (acquired) rmSync(lockDir, { recursive: true, force: true });
  }
}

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
        if (bytes > compactAt && bytes > 0) {
          const keep = Math.floor(bytes / 2);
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

export function lazyRunId(createId: () => string = () => randomUUID().slice(0, 8)): () => string {
  let cached: string | undefined;
  return () => (cached ??= createId());
}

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

export function listLockDirs(dir: string): readonly string[] {
  try {
    return readdirSync(dir).filter((name) => name.endsWith(".lock")).map((name) => join(dir, name));
  } catch {
    return [];
  }
}
