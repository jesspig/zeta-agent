import { describe, expect, test } from "bun:test";
import { buildTestInventory } from "./test-inventory";

function source(path: string, content: string) {
  return { path, content };
}

describe("test-inventory", () => {
  test("配置类别优先于路径启发式", () => {
    const inventory = buildTestInventory({
      sources: [source("packages/agent/src/property-note.spec.ts", "test(\"a\", () => { expect(value).toBe(1); });")],
      configCategories: { unit: ["packages/agent/src/property-note.spec.ts"] },
      baseline: { pass: 10, files: 2 },
      hasCppProject: true,
    });
    const file = inventory.files[0]!;
    expect(file.categorySource).toBe("config");
    expect(file.categories).toContain("unit");
    expect(file.categories).not.toContain("property");
  });

  test("未配置时按路径启发式归类并给出包域", () => {
    const inventory = buildTestInventory({
      sources: [
        source("scripts/property/demo.property.spec.ts", "test(\"a\", () => { expect(value).toBe(2); });"),
        source("packages/components/security/src/egress.spec.ts", "test(\"b\", () => { expect(value).toBe(3); });"),
      ],
      configCategories: {},
      baseline: { pass: 10, files: 2 },
      hasCppProject: true,
    });
    const propertyFile = inventory.files.find((file) => file.path.startsWith("scripts/"))!;
    const securityFile = inventory.files.find((file) => file.subDomain === "packages/components/security")!;
    expect(propertyFile.categories).toContain("property");
    expect(securityFile.domain).toBe("packages/components");
    expect(securityFile.subDomain).toBe("packages/components/security");
    expect(inventory.byDomain.map((row) => row.key)).toContain("scripts");
  });

  test("注释与字面量中的 test/expect 不计数", () => {
    const content = "const label = \"test( expect(\"; // test( expect(\ntest(\"real\", () => { expect(value).toBe(4); });";
    const inventory = buildTestInventory({
      sources: [source("packages/agent/src/plain.spec.ts", content)],
      configCategories: {},
      baseline: { pass: 10, files: 2 },
      hasCppProject: true,
    });
    const file = inventory.files[0]!;
    expect(file.testCases).toBe(1);
    expect(file.assertions).toBe(1);
  });

  test("skip 标记按既有检测口径计数", () => {
    const inventory = buildTestInventory({
      sources: [source("packages/agent/src/skipped.spec.ts", "test.skip(\"off\", () => {});")],
      configCategories: {},
      baseline: { pass: 10, files: 2 },
      hasCppProject: true,
    });
    expect(inventory.files[0]!.skipped).toBe(1);
    expect(inventory.totals.skipped).toBe(1);
  });

  test("五类预言机缺失时生成带归属的盲区", () => {
    const inventory = buildTestInventory({
      sources: [source("packages/agent/src/plain.spec.ts", "test(\"a\", () => { expect(value).toBe(5); });")],
      configCategories: {},
      baseline: { pass: 10, files: 325 },
      hasCppProject: false,
    });
    const owners = new Map(inventory.blindSpots.map((spot) => [spot.id, spot.ownerTask]));
    expect(owners.get("BL-01")).toBe("T-04");
    expect(owners.get("BL-02")).toBe("T-05");
    expect(owners.get("BL-03")).toBe("T-02");
    expect(owners.get("BL-04")).toBe("T-06");
    expect(owners.get("BL-05")).toBe("T-07");
    expect(inventory.totals.files).toBe(1);
    expect(inventory.discrepancies.map((item) => item.id)).toContain("DC-01");
  });
});
