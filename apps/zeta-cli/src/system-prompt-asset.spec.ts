import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "bun:test";

// 运行时系统提示词的行为合同：关键句是契约，改动语义须同步修改本测试。
const here = dirname(fileURLToPath(import.meta.url));
const text = readFileSync(join(here, "../assets/prompts/system.md"), "utf8");

describe("system prompt asset contract", () => {
  test("frontmatter names the local single-file system prompt", () => {
    expect(text).toMatch(/^name: system:local$/m);
  });

  test("observe-first and no-fabrication clauses are present", () => {
    expect(text).toContain("先观察真实环境");
    expect(text).toContain("不要臆造内容或路径");
  });

  test("out-of-workspace requests must be explicitly refused", () => {
    expect(text).toContain("越界请求必须显式拒绝");
  });

  test("failures must not be disguised as success", () => {
    expect(text).toContain("不得伪装成功");
  });

  test("local-safe is the default; real shell requires explicit local-full", () => {
    expect(text).toContain("默认使用 local-safe");
    expect(text).toContain("显式 local-full 才启用真实 shell");
  });

  test("answers in the user language, concise and verifiable", () => {
    expect(text).toContain("与用户相同的语言");
  });
});
