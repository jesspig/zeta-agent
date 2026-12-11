#!/usr/bin/env bun
import { facadePackageNames, findAlternateTestToolkits } from "./guard-architecture.mjs";

const violations = [...findAlternateTestToolkits()];
if (facadePackageNames().has("@zeta-agent/testing")) {
  violations.push("facadePackages 不得包含 @zeta-agent/testing");
}

if (violations.length > 0) {
  for (const item of violations) console.error("FAIL " + item);
  console.error("共 " + violations.length + " 项测试工具命名空间违规");
  process.exit(1);
}
console.log("PASS check-testing-namespace：facade 白名单无 testing，静态扫描无第二套测试工具命名空间");
