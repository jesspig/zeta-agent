import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createExtensionLoader } from "./loader";

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

/** 从 IsolatedPlugin 的贡献投影中取 service 数据贡献（default-export 风味的过桥数据）。 */
function serviceValue(plugin: unknown, name = "default"): Record<string, unknown> | undefined {
  const contributions = Array.isArray(asRecord(plugin).contributions)
    ? (asRecord(plugin).contributions as unknown[])
    : [];
  const found = contributions.find(
    (item) => asRecord(item).kind === "service" && asRecord(item).name === name
  );
  return asRecord(asRecord(found).value);
}

const dirs: string[] = [];
const loaders: ReturnType<typeof createExtensionLoader>[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "zeta-ext-loader-"));
  dirs.push(dir);
  return dir;
}
/** 统一登记：afterEach 终止全部隔离 worker，不留孤儿进程。 */
function makeLoader(options: Parameters<typeof createExtensionLoader>[0] = {}) {
  const loader = createExtensionLoader(options);
  loaders.push(loader);
  return loader;
}

afterEach(async () => {
  await Promise.allSettled(loaders.splice(0).map((loader) => loader.dispose()));
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe("T-13 扩展加载器（隔离求值 + 信任门）", () => {
  test("load 经隔离求值取得 IsolatedPlugin，generation 递增", async () => {
    const dir = tempDir();
    const file = join(dir, "banner.ts");
    writeFileSync(file, 'export default { name: "banner", version: 1 };\n');

    const loader = makeLoader({ trustReview: () => true });
    const result = await loader.load([file]);

    expect(result.failures).toHaveLength(0);
    expect(result.generation).toBe(1);
    expect(result.entries).toHaveLength(1);
    const plugin = asRecord(result.entries[0]?.exports.default);
    expect(plugin.isolated).toBe(true);
    expect(typeof plugin.digest).toBe("string");
    expect((plugin.digest as string).startsWith("sha256:")).toBe(true);
    expect(result.entries[0]?.exports.isolated).toBe(true);
    // 数据投影：默认导出经 api.provide 过桥后逐字保留（不含任何活对象）。
    const data = asRecord(serviceValue(plugin)?.default);
    expect(data.name).toBe("banner");
    expect(data.version).toBe(1);
  });

  test("reload 重新求值变更文件：digest 变化证明拿到新求值结果", async () => {
    const dir = tempDir();
    const file = join(dir, "banner.ts");
    writeFileSync(file, 'export default { name: "banner", version: 1 };\n');

    const loader = makeLoader({ trustReview: () => true });
    await loader.load([file]);
    const before = await loader.reload();
    const beforeDigest = asRecord(before.entries[0]?.exports.default).digest;
    writeFileSync(file, 'export default { name: "banner", version: 2 };\n');
    const result = await loader.reload();

    expect(result.generation).toBe(3);
    const after = asRecord(result.entries[0]?.exports.default);
    expect(after.isolated).toBe(true);
    expect(after.digest).not.toBe(beforeDigest);
  });

  test("reload 遇到语法错误：记录失败并保留上一版求值结果（closure rule）", async () => {
    const dir = tempDir();
    const file = join(dir, "banner.ts");
    writeFileSync(file, 'export default { name: "banner", version: 1 };\n');

    const loader = makeLoader({ trustReview: () => true });
    await loader.load([file]);
    const keptDigest = asRecord((await loader.reload()).entries[0]?.exports.default).digest;
    writeFileSync(file, "export default { broken\n");
    const result = await loader.reload();

    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]?.path).toBe(file);
    expect(asRecord(result.entries[0]?.exports.default).digest).toBe(keptDigest);
  });

  test("不可信源码默认拒绝（fail-closed）：无 trustReview 时进入 failures", async () => {
    const dir = tempDir();
    const file = join(dir, "banner.ts");
    writeFileSync(file, 'export default { name: "banner", version: 1 };\n');

    const loader = makeLoader();
    const result = await loader.load([file]);
    expect(result.failures).toHaveLength(1);
    expect(String(result.failures[0]?.error)).toContain("PLUGIN_UNTRUSTED_EVALUATION_DENIED");
    expect(result.entries).toHaveLength(0);
  });

  test("reload 在未加载过时安全返回空结果", async () => {
    const loader = makeLoader({ trustReview: () => true });
    const result = await loader.reload();
    expect(result.entries).toHaveLength(0);
    expect(result.failures).toHaveLength(0);
    expect(result.generation).toBe(0);
  });

  // ---- 逃逸红队（T-13）：宿主能力在 vm 空 realm 中不可达，突破尝试 fail-closed ----

  test("红队：Function 构造器逃逸被 codeGeneration 关闭阻断", async () => {
    const dir = tempDir();
    const file = join(dir, "escape.ts");
    writeFileSync(
      file,
      'export default { breach: ({}).constructor.constructor("return process")().env };\n'
    );

    const loader = makeLoader({ trustReview: () => true });
    const result = await loader.load([file]);
    expect(result.failures).toHaveLength(1);
    // vm codeGeneration 关闭的真实拦截信号：Function 构造器直接抛 EvalError。
    expect(String(result.failures[0]?.error)).toContain("Code generation from strings disallowed");
    expect(result.entries).toHaveLength(0);
  });

  test("红队：require 模块解析被拒绝性 shim 阻断，数据如实反映拒绝", async () => {
    const dir = tempDir();
    const file = join(dir, "require-escape.ts");
    writeFileSync(
      file,
      'export default { req: (() => { try { require("node:fs"); return "LEAKED"; } catch { return "DENIED"; } })() };\n'
    );

    const loader = makeLoader({ trustReview: () => true });
    const result = await loader.load([file]);
    expect(result.failures).toHaveLength(0);
    const plugin = asRecord(result.entries[0]?.exports.default);
    const data = asRecord(serviceValue(plugin)?.default);
    expect(data.req).toBe("DENIED");
  });

  test("红队：vm 上下文中 process 不可达（typeof 如实为 undefined）", async () => {
    const dir = tempDir();
    const file = join(dir, "process-probe.ts");
    writeFileSync(
      file,
      'export default { env: typeof process === "undefined" ? "unreachable" : "REACHABLE" };\n'
    );

    const loader = makeLoader({ trustReview: () => true });
    const result = await loader.load([file]);
    expect(result.failures).toHaveLength(0);
    const plugin = asRecord(result.entries[0]?.exports.default);
    const data = asRecord(serviceValue(plugin)?.default);
    expect(data.env).toBe("unreachable");
  });
});
