import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { buildTestInventory } from "./lib/test-inventory.ts";

const EXTENSIONS = [".spec.ts", ".test.ts", ".spec.tsx", ".test.tsx", ".spec.mjs", ".test.mjs"];
const OUTPUT = "scripts/test-inventory.json";
const rootDir = process.cwd();

function collect(dir, output = []) {
  for (const entry of readdirSync(dir)) {
    if (
      entry === "node_modules" ||
      entry === ".git" ||
      entry === "dist" ||
      entry === "reports" ||
      entry === ".worktrees" ||
      entry === ".handoff"
    ) {
      continue;
    }
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) collect(full, output);
    else if (EXTENSIONS.some((ext) => entry.endsWith(ext))) output.push(full);
  }
  return output;
}

function hasCppProject(dir) {
  for (const entry of readdirSync(dir)) {
    if (["node_modules", ".git", "dist", "reports", ".worktrees", ".handoff", ".turbo"].includes(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (hasCppProject(full)) return true;
    } else if (entry === "CMakeLists.txt" || entry.endsWith(".cpp") || entry.endsWith(".cc") || entry.endsWith(".cxx")) {
      return true;
    }
  }
  return false;
}

const sources = collect(rootDir).map((path) => ({
  path: relative(rootDir, path).split(sep).join("/"),
  content: readFileSync(path, "utf8"),
}));
const config = JSON.parse(readFileSync(join(rootDir, "quality-gates.config.json"), "utf8"));
const baseline = JSON.parse(readFileSync(join(rootDir, "scripts/test-baseline.json"), "utf8"));
const configCategories = {};
for (const [name, value] of Object.entries(config.testCategories ?? {})) {
  configCategories[name] = value?.files ?? [];
}
const inventory = buildTestInventory({
  sources,
  configCategories,
  baseline: { pass: baseline.pass, files: baseline.files },
  hasCppProject: hasCppProject(rootDir),
});
const rendered = JSON.stringify(inventory, null, 2) + "\n";

if (process.argv.includes("--write")) {
  writeFileSync(join(rootDir, OUTPUT), rendered, "utf8");
  console.log(`WROTE ${OUTPUT} files=${inventory.totals.files} testCases=${inventory.totals.testCases} assertions=${inventory.totals.assertions} skipped=${inventory.totals.skipped} blindSpots=${inventory.blindSpots.length}`);
} else if (process.argv.includes("--check")) {
  const existing = existsSync(join(rootDir, OUTPUT)) ? readFileSync(join(rootDir, OUTPUT), "utf8") : "";
  if (existing !== rendered) {
    console.error(`STALE ${OUTPUT} 与当前复算不一致；先运行 bun scripts/test-inventory.mjs --write`);
    process.exit(1);
  }
  console.log(`OK ${OUTPUT} files=${inventory.totals.files} testCases=${inventory.totals.testCases} assertions=${inventory.totals.assertions} skipped=${inventory.totals.skipped} blindSpots=${inventory.blindSpots.length}`);
} else {
  console.log(`files=${inventory.totals.files} testCases=${inventory.totals.testCases} assertions=${inventory.totals.assertions} skipped=${inventory.totals.skipped} blindSpots=${inventory.blindSpots.length}`);
  for (const spot of inventory.blindSpots) console.log(`BLIND ${spot.id} ${spot.ownerTask} ${spot.title}`);
}
