import { describe, expect, test } from "bun:test";
import { defineComponent } from "../context";
import { createComponentRegistry } from "./registry";
import {
  analyzeGraph,
  buildImportGraph,
  closureDigest,
  createHmrController,
  detectCycles,
  digestText,
  parseImports,
  runExclusive,
  signFile,
  type BuildArtifact,
  type HmrUnit,
  type UnitInstance,
} from "./hmr";

const unit = (id: string, entry: string): HmrUnit => ({ id, entry });

function files(record: Record<string, string>): (path: string) => string | undefined {
  return (path) => record[path];
}

function artifact(id: string, digest: string, version: number): BuildArtifact {
  return { id, digest, version };
}

function instance(artifact: BuildArtifact, value: unknown): UnitInstance {
  return { artifact: artifact.id, value };
}

describe("T-15 输入闭包 digest", () => {
  test("digestText 对内容敏感且稳定", () => {
    expect(digestText("abc")).toBe(digestText("abc"));
    expect(digestText("abc")).not.toBe(digestText("abd"));
    expect(digestText("abc")).toMatch(/^[0-9a-f]{64}$/);
  });

  test("signFile 签名内容，验证可检测篡改", () => {
    const signature = signFile("a.ts", files({ "a.ts": "v1" }));
    expect(signature.path).toBe("a.ts");
    expect(signature.digest).toBe(digestText("v1"));
    expect(signature.digest).not.toBe(digestText("v2"));
  });

  test("parseImports 解析静态 import / export-from 并解析相对路径", () => {
    const source = [
      'import a from "./a";',
      'import { b } from "../shared/b.ts";',
      'export { c } from "./c";',
      'const d = "not an import";',
    ].join("\n");
    const parsed = parseImports(source, "plugins/entry.ts");
    expect(parsed).toContain("plugins/a");
    expect(parsed).toContain("shared/b.ts");
    expect(parsed).toContain("plugins/c");
    expect(parsed).not.toContain("not an import");
  });

  test("buildImportGraph 收集传递闭包，closureDigest 只随闭包内容变化", () => {
    const read = files({
      "a.ts": 'import "./shared.ts";',
      "shared.ts": "shared-v1",
      "b.ts": "b-v1",
    });
    const graph = buildImportGraph(["a.ts", "b.ts"], read);
    expect(graph.edges["a.ts"]).toContain("shared.ts");

    const signatures = new Map<string, string>([
      ["a.ts", digestText('import "./shared.ts";')],
      ["shared.ts", digestText("shared-v1")],
      ["b.ts", digestText("b-v1")],
    ]);
    const before = closureDigest(graph, "a.ts", signatures);
    expect(before).toBe(closureDigest(graph, "a.ts", signatures));
    signatures.set("shared.ts", digestText("shared-v2"));
    expect(closureDigest(graph, "a.ts", signatures)).not.toBe(before);
    // b 的闭包不含 shared，digest 不受影响。
    const beforeB = closureDigest(graph, "b.ts", signatures);
    signatures.set("a.ts", digestText("a-changed"));
    expect(closureDigest(graph, "b.ts", signatures)).toBe(beforeB);
  });
});

describe("T-15 import graph accepted/declined 不动点与连通 unit", () => {
  test("共享依赖变更让两个 unit 落入同一连通分区", () => {
    const graph = buildImportGraph(
      ["a.ts", "b.ts"],
      files({
        "a.ts": 'import "./shared.ts";',
        "b.ts": 'import "./shared.ts";',
        "shared.ts": "shared-v1",
      })
    );
    const analysis = analyzeGraph(graph, ["shared.ts"], ["a.ts", "b.ts"], ["a.ts", "b.ts"]);
    expect(analysis.declined).toContain("shared.ts");
    const partition = analysis.partitions.find((group) => group.length === 2);
    expect(partition?.slice().sort()).toEqual(["a.ts", "b.ts"]);
  });

  test("accept 边界吸收变更，不动点停止传播", () => {
    const graph = buildImportGraph(
      ["entry.ts"],
      files({
        "entry.ts": 'import "./dep.ts";',
        "dep.ts": 'import "./leaf.ts";',
        "leaf.ts": "leaf-v1",
      })
    );
    const analysis = analyzeGraph(graph, ["leaf.ts"], ["entry.ts"], ["entry.ts"]);
    expect(analysis.accepted).toContain("entry.ts");
    expect(analysis.declined).not.toContain("entry.ts");
    expect(analysis.partitions.flat()).toEqual(["entry.ts"]);
  });
});

describe("T-15 runExclusive 与 readiness barrier", () => {
  test("单队列串行，嵌套调用拒绝", async () => {
    const order: string[] = [];
    const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 5));
    const first = runExclusive(async () => {
      order.push("a-start");
      await pause();
      order.push("a-end");
    });
    const second = runExclusive(async () => {
      order.push("b-start");
      await pause();
      order.push("b-end");
    });
    await Promise.all([first, second]);
    expect(order).toEqual(["a-start", "a-end", "b-start", "b-end"]);
    await expect(runExclusive(() => runExclusive(() => 1))).rejects.toThrow("HMR_NESTED");
  });
});
