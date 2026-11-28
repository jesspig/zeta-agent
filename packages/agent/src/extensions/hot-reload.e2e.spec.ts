import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createExtensionLoader, type ExtensionLoader, type LoadResult } from "./loader";
import { resolveReplaceable, type Replaceable } from "./replaceable";

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

/** T-13 隔离契约：default-export 数据经 api.provide 过桥，从 IsolatedPlugin 投影还原。 */
function projectDefault(plugin: unknown): Record<string, unknown> {
  const contributions = Array.isArray(asRecord(plugin).contributions)
    ? (asRecord(plugin).contributions as unknown[])
    : [];
  const found = contributions.find(
    (item) => asRecord(item).kind === "service" && asRecord(item).name === "default"
  );
  return asRecord(asRecord(asRecord(found).value).default);
}

const dirs: string[] = [];
const loaders: ExtensionLoader[] = [];
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "zeta-ext-e2e-"));
  dirs.push(dir);
  return dir;
}
/** 统一登记：afterEach 终止全部隔离 worker，不留孤儿进程。 */
function makeLoader() {
  const loader = createExtensionLoader({ trustReview: () => true });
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

describe("T-13 扩展加载端到端", () => {
  test("写扩展 TS → 隔离加载 → 修改文件 → reload 生效 → 语法错误回退 → replaceable 接管", async () => {
    const dir = tempDir();
    const builtinFile = join(dir, "banner.ts");
    writeFileSync(
      builtinFile,
      'export default { name: "banner", version: 1, kind: "builtin" };\n',
    );

    const loader = makeLoader();
    let result: LoadResult = await loader.load([builtinFile]);
    expect(result.failures).toHaveLength(0);
    expect(asRecord(projectDefault(result.entries[0]?.exports.default)).version).toBe(1);

    // 修改扩展源码，无需重启进程即可拿到新版本（新求值新 digest）。
    writeFileSync(
      builtinFile,
      'export default { name: "banner", version: 2, kind: "builtin" };\n',
    );
    result = await loader.reload();
    expect(asRecord(projectDefault(result.entries[0]?.exports.default)).version).toBe(2);

    // 故障注入：语法错误时 reload 记录失败并保留上一版求值结果。
    writeFileSync(builtinFile, "export default { broken\n");
    result = await loader.reload();
    expect(result.failures).toHaveLength(1);
    expect(asRecord(projectDefault(result.entries[0]?.exports.default)).version).toBe(2);

    // 恢复源码后重试成功，失败单元被重新拉起。
    writeFileSync(
      builtinFile,
      'export default { name: "banner", version: 3, kind: "builtin" };\n',
    );
    result = await loader.reload();
    expect(result.failures).toHaveLength(0);
    expect(asRecord(projectDefault(result.entries[0]?.exports.default)).version).toBe(3);

    // replaceable 解析：第三方扩展按 name 整包接管内置项。
    const builtins: Replaceable<string>[] = [
      { name: "banner", replaceable: true, value: "builtin:v3" },
      { name: "core", replaceable: false, value: "builtin:core" },
    ];
    const extras: Replaceable<string>[] = [
      { name: "banner", replaceable: true, value: "third:v3" },
    ];
    const resolved = resolveReplaceable(builtins, extras);
    expect(resolved.active).toEqual(["third:v3", "builtin:core"]);
    expect(resolved.replaced).toEqual(["banner"]);
  });
});

/**
 * T-06：evaluation 失败时 closure rule 复用旧求值结果的等价路径，
 * 必须保留旧导出与宿主会话（对应 cordis 的"按 unit 恢复旧实例 / FAILED 留待重试"）。
 * T-13 隔离求值后宿主拿到的是过桥数据投影副本：对象引用不变即会话保留证据。
 */
describe("T-06 e2e reload 保留会话与旧导出", () => {
  test("语法错误 reload 保留旧求值结果引用与会话状态，恢复后重试成功", async () => {
    const dir = tempDir();
    const file = join(dir, "session.ts");
    writeFileSync(
      file,
      'export default { name: "session", version: 1, session: { count: 0 } };\n'
    );

    const loader = makeLoader();
    const first = await loader.load([file]);
    expect(first.failures).toHaveLength(0);
    expect(asRecord(projectDefault(first.entries[0]?.exports.default)).version).toBe(1);

    // reload 到 v2，拿到新求值投影，并在其上累积宿主会话状态。
    writeFileSync(
      file,
      'export default { name: "session", version: 2, session: { count: 0 } };\n'
    );
    const second = await loader.reload();
    const pluginV2 = second.entries[0]?.exports.default;
    const v2 = projectDefault(pluginV2);
    expect(v2.version).toBe(2);
    (asRecord(v2.session) as Record<string, unknown>).count = 42;

    // 语法错误：reload 记录失败，exports.default 仍是同一个 v2 IsolatedPlugin 引用
    // （旧求值结果未破坏，其数据投影上的会话状态不丢失）。
    writeFileSync(file, "export default { broken\n");
    const failed = await loader.reload();
    expect(failed.failures).toHaveLength(1);
    expect(failed.entries[0]?.exports.default).toBe(pluginV2);
    expect(asRecord(projectDefault(failed.entries[0]?.exports.default).session)).toBe(
      asRecord(v2.session)
    );
    expect(asRecord(projectDefault(failed.entries[0]?.exports.default).session).count).toBe(42);

    // 恢复源码后重试成功，失败单元被重新拉起。
    writeFileSync(
      file,
      'export default { name: "session", version: 3, session: { count: 0 } };\n'
    );
    const third = await loader.reload();
    expect(third.failures).toHaveLength(0);
    expect(asRecord(projectDefault(third.entries[0]?.exports.default)).version).toBe(3);
  });
});
