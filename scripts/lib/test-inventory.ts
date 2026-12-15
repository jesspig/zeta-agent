import { scanAuthenticity, stripCommentsAndLiterals } from "./quality-gates";
import { findSkippedTests } from "./test-integrity";

interface TestInventorySource {
  readonly path: string;
  readonly content: string;
}

interface TestInventoryFile {
  readonly path: string;
  readonly domain: string;
  readonly subDomain: string;
  readonly categories: readonly string[];
  readonly categorySource: "config" | "heuristic";
  readonly testCases: number;
  readonly assertions: number;
  readonly hasPublicApi: boolean;
  readonly hasRealAsync: boolean;
  readonly hasParallel: boolean;
  readonly hasFaultInjection: boolean;
  readonly mockOnly: boolean;
  readonly fakeTimer: boolean;
  readonly emptyAssertion: boolean;
  readonly skipped: number;
}

interface InventoryRollup {
  readonly key: string;
  readonly files: number;
  readonly testCases: number;
  readonly assertions: number;
}

interface InventoryBlindSpot {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly ownerTask: string;
  readonly evidencePaths: readonly string[];
}

interface InventoryDiscrepancy {
  readonly id: string;
  readonly item: string;
  readonly planClaim: string;
  readonly actual: string;
}

interface TestInventoryBaseline {
  readonly pass: number;
  readonly files: number;
}

interface TestInventoryInput {
  readonly sources: readonly TestInventorySource[];
  readonly configCategories: Readonly<Record<string, readonly string[]>>;
  readonly baseline: TestInventoryBaseline;
  readonly hasCppProject: boolean;
}

interface TestInventory {
  readonly schema: 1;
  readonly baselineCommitNote: string;
  readonly totals: {
    readonly files: number;
    readonly testCases: number;
    readonly assertions: number;
    readonly skipped: number;
    readonly authenticity: {
      readonly publicApiImports: number;
      readonly realAsyncFiles: number;
      readonly parallelFiles: number;
      readonly faultInjectionFiles: number;
      readonly mockOnlyFiles: number;
      readonly fakeTimerFiles: number;
      readonly emptyAssertionFiles: number;
    };
  };
  readonly byDomain: readonly InventoryRollup[];
  readonly byCategory: readonly InventoryRollup[];
  readonly configCategoryCount: number;
  readonly configConfiguredFiles: number;
  readonly discrepancies: readonly InventoryDiscrepancy[];
  readonly blindSpots: readonly InventoryBlindSpot[];
  readonly files: readonly TestInventoryFile[];
}

const TEST_CASE = /\b(?:test|it)(?:\s*\.\s*[A-Za-z_$][\w$]*(?:\s*\([^)]*\))?)*\s*\(/g;
const ASSERTION = /\bexpect\s*\(/g;

function packageDomainOf(path: string): { readonly domain: string; readonly subDomain: string } {
  const parts = path.split("/");
  if (parts[0] === "packages" && parts[1] === "components" && parts[2] !== undefined) {
    return { domain: "packages/components", subDomain: `packages/components/${parts[2]}` };
  }
  if (parts[0] === "packages" && parts[1] !== undefined) {
    return { domain: `packages/${parts[1]}`, subDomain: `packages/${parts[1]}` };
  }
  if (parts[0] === "apps" && parts[1] !== undefined) {
    return { domain: `apps/${parts[1]}`, subDomain: `apps/${parts[1]}` };
  }
  if (parts[0] === "scripts") return { domain: "scripts", subDomain: "scripts" };
  return { domain: parts[0] ?? "root", subDomain: parts[0] ?? "root" };
}

function heuristicCategory(path: string): string {
  const lower = path.toLowerCase();
  if (lower.includes("/property/") || lower.includes(".property.")) return "property";
  if (lower.includes("e2e")) return "e2e";
  if (lower.includes("conformance")) return "conformance";
  if (lower.includes(".contract.")) return "contract";
  if (lower.includes("crash") || lower.includes(".atomic.")) return "crash";
  if (lower.includes("pty") || lower.includes("terminal") || lower.includes("osc-")) return "pty";
  if (lower.includes("confinement") || lower.includes("sandbox")) return "sandbox";
  if (lower.includes("egress") || lower.includes("connection") || lower.includes("dataplane")) return "network";
  return "unit";
}

function rollup(files: readonly TestInventoryFile[], keyOf: (file: TestInventoryFile) => readonly string[]): InventoryRollup[] {
  const map = new Map<string, InventoryRollup>();
  for (const file of files) {
    for (const key of keyOf(file)) {
      const current = map.get(key) ?? { key, files: 0, testCases: 0, assertions: 0 };
      map.set(key, {
        key,
        files: current.files + 1,
        testCases: current.testCases + file.testCases,
        assertions: current.assertions + file.assertions,
      });
    }
  }
  return [...map.values()].sort((a, b) => a.key.localeCompare(b.key));
}

export function buildTestInventory(input: TestInventoryInput): TestInventory {
  const configured = new Map<string, string[]>();
  for (const [category, files] of Object.entries(input.configCategories)) {
    for (const file of files) {
      const list = configured.get(file) ?? [];
      list.push(category);
      configured.set(file, list);
    }
  }
  const sortedSources = [...input.sources].sort((a, b) => a.path.localeCompare(b.path));
  const skippedByPath = new Map<string, number>();
  for (const hit of findSkippedTests(sortedSources)) {
    skippedByPath.set(hit.path, (skippedByPath.get(hit.path) ?? 0) + 1);
  }
  const files: TestInventoryFile[] = sortedSources.map((source) => {
    const stripped = stripCommentsAndLiterals(source.content);
    const scan = scanAuthenticity([source]);
    const configuredCategories = configured.get(source.path);
    const domain = packageDomainOf(source.path);
    return {
      path: source.path,
      domain: domain.domain,
      subDomain: domain.subDomain,
      categories: configuredCategories !== undefined ? [...configuredCategories].sort() : [heuristicCategory(source.path)],
      categorySource: configuredCategories !== undefined ? "config" : "heuristic",
      testCases: stripped.match(TEST_CASE)?.length ?? 0,
      assertions: stripped.match(ASSERTION)?.length ?? 0,
      hasPublicApi: scan.publicApiImports > 0,
      hasRealAsync: scan.realAsyncFiles > 0,
      hasParallel: scan.parallelFiles > 0,
      hasFaultInjection: scan.faultInjectionFiles > 0,
      mockOnly: scan.mockOnlyFiles > 0,
      fakeTimer: scan.fakeTimerFiles > 0,
      emptyAssertion: scan.emptyAssertionFiles > 0,
      skipped: skippedByPath.get(source.path) ?? 0,
    };
  });
  const byDomain = rollup(files, (file) => [file.domain]);
  const byCategory = rollup(files, (file) => file.categories);
  const authenticity = scanAuthenticity(sortedSources);
  const countCategory = (name: string): number => files.filter((file) => file.categories.includes(name)).length;
  const oracleHits = (...tokens: string[]): string[] =>
    files
      .filter((file) => {
        const parts = file.path.toLowerCase().split(/[^a-z0-9]+/);
        return tokens.some((token) => parts.includes(token));
      })
      .map((file) => file.path);
  const blindSpots: InventoryBlindSpot[] = [];
  const propertyFiles = countCategory("property");
  if (propertyFiles < 5) {
    blindSpots.push({
      id: "BL-01",
      title: "性质测试覆盖薄弱",
      detail: `property 类别仅 ${propertyFiles} 个文件，低于盘点阈值 5，未见输入空间无锁。`,
      ownerTask: "T-04",
      evidencePaths: files.filter((f) => f.categories.includes("property")).map((f) => f.path),
    });
  }
  const fuzzPaths = oracleHits("fuzz");
  if (fuzzPaths.length === 0) {
    blindSpots.push({
      id: "BL-02",
      title: "无模糊测试文件",
      detail: "按路径 token fuzz 检索为 0，JSON/清单/流解析面无模糊目标与种子语料。",
      ownerTask: "T-05",
      evidencePaths: [],
    });
  }
  const goldenPaths = oracleHits("golden", "corpus");
  if (goldenPaths.length === 0) {
    blindSpots.push({
      id: "BL-03",
      title: "无金标准语料文件",
      detail: "按路径 token golden/corpus 检索为 0，冻结向量与哈希清单尚不存在。",
      ownerTask: "T-02",
      evidencePaths: [],
    });
  }
  const diffPaths = files
    .filter((file) => {
      const parts = file.path.toLowerCase().split(/[^a-z0-9]+/);
      return parts.includes("differential") || (parts.includes("diff") && !file.path.toLowerCase().includes("diff-view"));
    })
    .map((file) => file.path);
  if (diffPaths.length === 0) {
    blindSpots.push({
      id: "BL-04",
      title: "无差异测试驱动",
      detail: "按路径分词 token diff/differential 检索为 0（diff-view 组件测试不计），双端同输入比对驱动尚不存在。",
      ownerTask: "T-06",
      evidencePaths: [],
    });
  }
  if (!input.hasCppProject) {
    blindSpots.push({
      id: "BL-05",
      title: "无 C++ 工程与测试框架",
      detail: "仓库根未发现 CMakeLists.txt 或 .cpp 源文件，C++ 最小测试框架与计数输出尚不存在。",
      ownerTask: "T-07",
      evidencePaths: [],
    });
  }
  const assertionFree = files.filter((file) => file.assertions === 0).map((file) => file.path);
  if (assertionFree.length > 0) {
    blindSpots.push({
      id: "BL-06",
      title: "无断言测试文件",
      detail: `剥离注释与字面量后 expect 调用为 0 的文件共 ${assertionFree.length} 个，需逐个核对名实。`,
      ownerTask: "T-03",
      evidencePaths: assertionFree,
    });
  }
  const domainsWithoutProperty = byDomain
    .filter((row) => row.key.startsWith("packages/") || row.key.startsWith("apps/"))
    .filter((row) => !files.some((file) => file.domain === row.key && file.categories.includes("property")))
    .map((row) => row.key);
  if (domainsWithoutProperty.length > 0) {
    blindSpots.push({
      id: "BL-07",
      title: "部分包域无性质测试",
      detail: `以下包域 property 类别为 0：${domainsWithoutProperty.join(", ")}。`,
      ownerTask: "T-04",
      evidencePaths: [],
    });
  }
  const configuredFiles = files.filter((file) => file.categorySource === "config").length;
  const discrepancies: InventoryDiscrepancy[] = [
    {
      id: "DC-01",
      item: "测试文件数",
      planClaim: "约 420 个测试文件",
      actual: `${files.length} 个物理规格文件（扩展名与 gate-authenticity 同口径）；scripts/test-baseline.json 下限为 ${input.baseline.files} files / ${input.baseline.pass} pass，基线是棘轮下限而非当前精确值`,
    },
    {
      id: "DC-02",
      item: "测试类别数",
      planClaim: "11 个测试类别",
      actual: `quality-gates.config.json testCategories 实有 ${Object.keys(input.configCategories).length} 类，配置直录覆盖 ${configuredFiles} 个文件，其余文件按路径启发式归类`,
    },
    {
      id: "DC-03",
      item: "包域数",
      planClaim: "7 个包域",
      actual: `按 packages 与 apps 顶层分组共 ${byDomain.filter((row) => row.key !== "scripts").length} 个包域，另有 scripts 非包域残余；packages/components 下按子包在 subDomain 字段细分`,
    },
  ];
  return {
    schema: 1,
    baselineCommitNote: "本表由 scripts/test-inventory.mjs 在当前检出上复算生成；基线下限见 scripts/test-baseline.json，类别配置见 quality-gates.config.json",
    totals: {
      files: files.length,
      testCases: files.reduce((sum, file) => sum + file.testCases, 0),
      assertions: files.reduce((sum, file) => sum + file.assertions, 0),
      skipped: files.reduce((sum, file) => sum + file.skipped, 0),
      authenticity: {
        publicApiImports: authenticity.publicApiImports,
        realAsyncFiles: authenticity.realAsyncFiles,
        parallelFiles: authenticity.parallelFiles,
        faultInjectionFiles: authenticity.faultInjectionFiles,
        mockOnlyFiles: authenticity.mockOnlyFiles,
        fakeTimerFiles: authenticity.fakeTimerFiles,
        emptyAssertionFiles: authenticity.emptyAssertionFiles,
      },
    },
    byDomain,
    byCategory,
    configCategoryCount: Object.keys(input.configCategories).length,
    configConfiguredFiles: configuredFiles,
    discrepancies,
    blindSpots,
    files,
  };
}