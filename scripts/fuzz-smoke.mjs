#!/usr/bin/env bun
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  runAssemblyProfile,
  runRpcFrame,
  runSbomLockfile,
  runSsePayloads,
} from "./lib/fuzz-targets.ts";

const here = dirname(fileURLToPath(import.meta.url));
const seedBook = JSON.parse(readFileSync(join(here, "fuzz", "seeds.json"), "utf8"));

const targetOrder = ["rpcFrame", "sbomLockfile", "assemblyProfile", "ssePayloads"];
const categoryOrder = ["success", "declared-error", "undeclared-error"];
const runners = {
  rpcFrame: (input) => runRpcFrame(input),
  sbomLockfile: (input) => runSbomLockfile(input),
  assemblyProfile: (input) => runAssemblyProfile(input),
  ssePayloads: (input) => runSsePayloads(input, 0),
};

let failed = false;
for (const target of targetOrder) {
  const seeds = [...(seedBook[target] ?? [])].sort((a, b) => a.id.localeCompare(b.id));
  const counts = { success: 0, "declared-error": 0, "undeclared-error": 0 };
  const samples = { success: [], "declared-error": [], "undeclared-error": [] };
  const mismatches = [];
  for (const seed of seeds) {
    const outcome = await runners[target](seed.input);
    counts[outcome.status] += 1;
    if (samples[outcome.status].length < 2) samples[outcome.status].push(seed.id);
    if (outcome.status !== seed.expect) {
      mismatches.push(seed.id + ": got " + outcome.status + " expect " + seed.expect);
    }
  }
  console.log(
    "target=" + target +
      " total=" + seeds.length +
      " success=" + counts.success +
      " declared-error=" + counts["declared-error"] +
      " undeclared-error=" + counts["undeclared-error"],
  );
  for (const category of categoryOrder) {
    const sampleText = samples[category].length > 0 ? samples[category].join(", ") : "(none)";
    console.log("  sample " + category + ": " + sampleText);
  }
  for (const mismatch of mismatches) {
    console.log("  mismatch " + mismatch);
  }
  if (seeds.length < 10 || counts["undeclared-error"] > 0 || mismatches.length > 0) {
    failed = true;
  }
}
console.log(failed ? "FUZZ_SMOKE=FAIL" : "FUZZ_SMOKE=PASS");
process.exit(failed ? 1 : 0);
