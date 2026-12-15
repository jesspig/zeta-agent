import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "bun:test";
import { BUILTIN_PLUGINS } from "./builtins";

// 内置技能索引与装配清单的一致性合同：文内工具集合必须等于代码登记的工具集合。
const here = dirname(fileURLToPath(import.meta.url));
const text = readFileSync(
  join(here, "../../../../apps/zeta-cli/assets/skills/builtins/SKILL.md"),
  "utf8",
);
const toolLines = text.split("\n").filter((line) => line.startsWith("- "));
const tick = String.fromCharCode(96);
const tickPattern = new RegExp(tick + "([a-z][a-z0-9-]*)" + tick, "g");
const mentionedTools = toolLines
  .flatMap((line) => [...line.matchAll(tickPattern)].map((match) => match[1]))
  .sort();
const registeredTools = BUILTIN_PLUGINS.filter((plugin) => plugin.kind === "tool")
  .map((plugin) => plugin.name)
  .sort();

describe("builtins SKILL asset consistency", () => {
  test("frontmatter names the builtins skill", () => {
    expect(text).toMatch(/^name: builtins$/m);
  });

  test("mentioned tool set equals registered builtin tools", () => {
    expect(mentionedTools).toEqual(registeredTools);
  });

  test("file tools are stated available by default in local-safe", () => {
    for (const line of toolLines) {
      if (line.includes(tick + "read" + tick) || line.includes(tick + "write" + tick)) {
        expect(line).toContain("local-safe 默认可用");
      }
    }
  });

  test("shell tools are stated local-full only; unsupported is not disguised", () => {
    const shellLine = toolLines.find((line) => line.includes(tick + "bash" + tick));
    expect(shellLine).toContain("仅 local-full");
    expect(text).toContain("不会伪装成 active");
  });
});
