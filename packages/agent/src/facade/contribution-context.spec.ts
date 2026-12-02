import { describe, expect, test } from "bun:test";
import { SECTION_REGISTRY_KEY, TOOL_REGISTRY_KEY } from "@zeta-agent/agent-framework/plugins/keys";
import { createContributionContext } from "./contribution-context";

describe("插件贡献 coeffect 注册", () => {
  test("六类注册表由 per-agent Context 提供，视图反映真实注册与撤销", async () => {
    const realm = Symbol.for("zeta:test:contribution-context");
    const cc = createContributionContext(realm);
    try {
      expect(cc.context.get(SECTION_REGISTRY_KEY)).toBe(cc.registries.section);
      expect(cc.context.get(TOOL_REGISTRY_KEY)).toBe(cc.registries.tool);
      const stop = cc.registries.section.register({ name: "probe", value: { text: "hello" }, realm });
      expect(cc.views.section.get("probe")?.text).toBe("hello");
      expect(cc.views.section.keys()).toContain("probe");
      stop();
      expect(cc.views.section.get("probe")).toBeUndefined();
    } finally {
      await cc.fiber.remove();
      await cc.context.dispose();
    }
  });
});
