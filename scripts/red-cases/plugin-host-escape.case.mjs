import {
  createPluginSource,
  evaluatePluginSource,
} from "../../packages/agent-framework/src/plugins/isolated-evaluator.ts";
import { createAgent } from "../../packages/agent/src/facade.ts";
import { anchor, green, red } from "./common.mjs";

const SOURCE = `
globalThis.__RED09_TOPLEVEL = true;
globalThis.__RED09_PROCESS = typeof globalThis.process;
globalThis.__RED09_FETCH = typeof globalThis.fetch;
api.addSection("RED09 SECTION");
api.on("agent_start", function () {
  globalThis.__RED09_HOOK = true;
});
api.onInstall(function () {
  globalThis.__RED09_INSTALL = true;
});
`;

const KEYS = [
  "__RED09_TOPLEVEL",
  "__RED09_PROCESS",
  "__RED09_FETCH",
  "__RED09_HOOK",
  "__RED09_INSTALL",
];

const EVIDENCE =
  "packages/agent-framework/src/plugins/types.ts（defineCompatExtension 宿主直调 builder）/ " +
  "packages/agent/src/facade.ts（install 宿主调用；untrusted hook 仍进宿主链）";

export default {
  expected: "green",
  id: "RED-09-plugin-host-escape",
  title: "不可信插件必须在子进程求值：顶层代码/install/hook 不得在宿主执行",
  expectation:
    `${anchor("packages/agent-framework/src/plugins/isolated-evaluator.ts", "evaluatePluginSource")} untrusted PluginSource 默认拒绝求值（fail-closed，T-13）：宿主 process/fetch 零逃逸，不调用 install()，hook 不进宿主链；显式 allowUntrustedEvaluation 时才在子进程求值`,
  target: "AC-13",
  async probe() {
    for (const key of KEYS) delete globalThis[key];
    let actual = {};
    try {
      const source = createPluginSource("red09", SOURCE, {
        trusted: false,
        origin: "remote",
        capabilities: ["prompt:section", "events:on"],
      });
      // T-13：不可信源码默认拒绝求值——拒绝即为正确隔离证据（宿主零逃逸）。
      let denied = false;
      let plugin;
      try {
        plugin = await evaluatePluginSource(source);
      } catch (error) {
        denied = error instanceof Error && error.message.includes("PLUGIN_UNTRUSTED_EVALUATION_DENIED");
        actual.denied = denied;
      }
      if (denied || plugin === undefined) {
        const escaped = KEYS.some((key) => globalThis[key] !== undefined);
        return escaped
          ? red(actual, "不可信求值虽被拒绝，但宿主全局已被污染", EVIDENCE)
          : green(actual, "T-13 不可信默认拒绝求值 + 宿主零逃逸");
      }
      const agent = createAgent({
        includeBuiltins: false,
        plugins: [plugin],
        pluginPolicy: {
          allowedCapabilities: ["prompt:section", "events:on"],
          digestRequired: true,
          untrusted: "sandbox",
        },
        streamFn: async function* () {
          return;
        },
      });
      await agent.prompt("go");
      actual = Object.fromEntries(KEYS.map((key) => [key, globalThis[key]]));
      const sections = agent.pluginSections.map((item) => item.text);
      actual.sections = sections;
      const escaped =
        actual.__RED09_TOPLEVEL === true ||
        actual.__RED09_PROCESS === "object" ||
        actual.__RED09_FETCH === "function" ||
        actual.__RED09_HOOK === true ||
        actual.__RED09_INSTALL === true;
      const sectionPreserved = sections.includes("RED09 SECTION");
      agent.disposeAll();
      return escaped || !sectionPreserved
        ? red(
            actual,
            escaped
              ? "不可信插件仍在宿主执行：顶层副作用或宿主 process/fetch/install/hook 被触达"
              : "隔离后数据型 section 贡献也丢失（伪装成功/能力报告失真）",
            EVIDENCE
          )
        : green(actual, "packages/agent-framework/src/plugins/isolated-evaluator.ts + facade 信任收口");
    } catch (error) {
      actual.error = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      return red(actual, "隔离求值链路异常，未能给出可信的阻断证据", EVIDENCE);
    } finally {
      for (const key of KEYS) delete globalThis[key];
    }
  },
};
