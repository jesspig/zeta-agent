import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const roots = ["packages", "apps"];
const exts = new Set([".ts", ".tsx", ".mjs"]);
const excluded = /node_modules|[\\/]dist[\\/]|[\\/]\.turbo[\\/]|\.generated\.|\.spec\.|\.test\.|-tests\.|fixture|red-cases|generate-models-dev/;
const allowFetch = new Set([
  "packages/components/security/src/egress.ts",
  "packages/components/security/src/credentials.ts",
  "packages/framework/src/objects/link.ts",
  "packages/deploy/src/daemon.ts",
]);

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const rel = relative(process.cwd(), full).split(sep).join("/");
    if (excluded.test(rel)) continue;
    if (statSync(full).isDirectory()) walk(full, out);
    else if (exts.has(full.slice(full.lastIndexOf(".")))) out.push({ full, rel });
  }
  return out;
}

const files = roots.flatMap((root) => walk(root));
const violations = [];
for (const { full, rel } of files) {
  const text = readFileSync(full, "utf8");
  if (/\bfetch\s*\(/.test(text) && !allowFetch.has(rel)) {
    violations.push({ file: rel, rule: "no-direct-fetch", note: "出站必须经 egress gateway" });
  }
  if (rel === "packages/agent/src/assembly/profile-policy.ts" && /state\s*:\s*["']active["']/.test(text)) {
    violations.push({ file: rel, rule: "capability-state-from-probe", note: "能力状态不得由策略声明写死为 active" });
  }
  if (/evaluatePermissionPolicy\s*\(/.test(text) && rel !== "packages/agent/src/facade/permission.ts" && rel !== "packages/agent/src/plugins/permissions/policy.ts") {
    violations.push({ file: rel, rule: "single-permission-decision", note: "策略求值只允许在唯一裁决入口" });
  }
  if (/createApprovalBroker\s*\(/.test(text) && rel !== "packages/agent/src/assembly/control-plane.ts" && rel !== "packages/agent/src/plugins/permissions/approval.ts") {
    violations.push({ file: rel, rule: "single-approval-broker", note: "审批 broker 只能由 control-plane 创建" });
  }
}

if (violations.length > 0) {
  console.error("FAIL check-architecture-roots");
  for (const item of violations) console.error(`  ${item.rule}: ${item.file} — ${item.note}`);
  process.exit(1);
}
console.log(`PASS check-architecture-roots：${files.length} 个生产文件无根因回归`);
