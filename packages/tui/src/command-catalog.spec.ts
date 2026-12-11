import { describe, expect, test } from "bun:test";
import {
  CatalogConflictError,
  SEARCH_THRESHOLD,
  commandMatchScore,
  createCommandCatalog,
  type CatalogCommand,
  type CatalogQueryContext,
} from "./command-catalog";

const commands: readonly CatalogCommand[] = [
  {
    id: "session.new",
    title: "新建会话",
    group: "会话",
    contexts: ["session"],
    shortcuts: ["leader+n"],
    suggest: (ctx) => ctx.onSessionPage === true,
  },
  {
    id: "session.list",
    title: "会话列表",
    group: "会话",
    contexts: ["session"],
    shortcuts: ["leader+o"],
    suggest: (ctx) => ctx.hasSessions === true,
  },
  { id: "model.list", title: "选择模型", group: "模型", shortcuts: ["leader+m"], suggest: true },
  { id: "settings.open", title: "打开设置", group: "设置", shortcuts: ["leader+s"], suggest: true },
  { id: "theme.switch", title: "切换主题", group: "外观", shortcuts: ["leader+t"] },
  { id: "tabs.close", title: "关闭标签", group: "标签", contexts: ["tabs"], shortcuts: ["leader+w"], footer: false },
  { id: "panel.open", title: "打开面板", group: "右栏", contexts: ["panel"] },
  { id: "hidden.secret", title: "隐藏命令", group: "应用", hidden: true },
];

const base: CatalogQueryContext = { context: "global" };

describe("T-36 统一命令目录", () => {
  test("注册、查询与重复 id 冲突", () => {
    const catalog = createCommandCatalog(commands);
    expect(catalog.all()).toHaveLength(commands.length);
    expect(catalog.resolve("model.list")?.title).toBe("选择模型");
    expect(catalog.resolve("missing")).toBeUndefined();
    expect(() => createCommandCatalog([commands[0] as CatalogCommand, commands[0] as CatalogCommand])).toThrow(CatalogConflictError);
  });

  test("可达性受上下文与启用条件约束，标签上下文继承会话命令", () => {
    const catalog = createCommandCatalog(commands);
    const tabs = catalog.reachable({ context: "tabs" });
    expect(tabs.map((command) => command.id)).toContain("tabs.close");
    expect(tabs.map((command) => command.id)).toContain("session.new");
    expect(tabs.map((command) => command.id)).not.toContain("panel.open");
    expect(catalog.reachable({ context: "panel" }).map((command) => command.id)).toContain("panel.open");
  });

  test("空查询时建议组置顶，随后按分组排列", () => {
    const catalog = createCommandCatalog(commands);
    const sections = catalog.palette({ context: "session", onSessionPage: true, hasSessions: true });
    expect(sections[0]?.title).toBe("建议");
    expect(sections[0]?.entries.map((entry) => entry.command.id)).toEqual(["session.new", "session.list", "model.list", "settings.open"]);
    expect(sections.slice(1).map((section) => section.title)).toEqual(["外观"]);
    const hidden = catalog.palette({ context: "global" }).flatMap((section) => section.entries.map((entry) => entry.command.id));
    expect(hidden).not.toContain("hidden.secret");
  });

  test("搜索后平铺结果，不复制建议组；阈值 0.7", () => {
    const catalog = createCommandCatalog(commands);
    const sections = catalog.palette({ context: "session", onSessionPage: true }, "model");
    expect(sections.map((section) => section.title)).toEqual(["结果"]);
    expect(sections[0]?.entries[0]?.command.id).toBe("model.list");
    expect(commandMatchScore("model", commands[2] as CatalogCommand)).toBeGreaterThanOrEqual(SEARCH_THRESHOLD);
    expect(commandMatchScore("zzz", commands[2] as CatalogCommand)).toBeLessThan(SEARCH_THRESHOLD);
    expect(catalog.palette({ context: "global" }, "zzz")).toEqual([]);
  });

  test("标题权重高于分组，分组高于补充文本", () => {
    const title = commandMatchScore("模型", { id: "x", title: "模型", group: "其它" });
    const group = commandMatchScore("模型", { id: "x", title: "其它", group: "模型" });
    const extra = commandMatchScore("模型", { id: "x", title: "其它", group: "其它", keywords: ["模型"] });
    expect(title).toBeGreaterThan(group);
    expect(group).toBeGreaterThan(extra);
    expect(extra).toBeGreaterThanOrEqual(SEARCH_THRESHOLD);
  });

  test("帮助按上下文分区并排除隐藏命令", () => {
    const catalog = createCommandCatalog(commands);
    const sections = catalog.help({ context: "tabs" });
    expect(sections.map((section) => section.id)).toEqual(["global", "session", "tabs"]);
    const ids = sections.flatMap((section) => section.entries.map((entry) => entry.id));
    expect(ids).toContain("tabs.close");
    expect(ids).not.toContain("hidden.secret");
    expect(ids).not.toContain("panel.open");
  });

  test("footer 提示只取可达、有快捷键且未禁用的命令", () => {
    const catalog = createCommandCatalog(commands);
    const hints = catalog.footerHints({ context: "session" }, 2);
    expect(hints.map((hint) => hint.id)).toEqual(["session.new", "session.list"]);
    expect(catalog.footerHints({ context: "tabs" }).map((hint) => hint.id)).not.toContain("tabs.close");
  });

  test("which-key 展示前缀后续键", () => {
    const catalog = createCommandCatalog(commands);
    const entries = catalog.whichKey("leader+", { context: "session" });
    expect(entries.map((entry) => entry.key)).toContain("n");
    expect(entries.map((entry) => entry.key)).toContain("m");
    expect(catalog.whichKey("", { context: "session" })).toEqual([]);
  });

  test("覆盖率报告标出没有任何提示渠道的命令", () => {
    const catalog = createCommandCatalog(commands);
    const report = catalog.coverage();
    expect(report.total).toBe(commands.length);
    expect(report.missing).toEqual(["hidden.secret"]);
    expect(report.covered).toBe(commands.length - 1);
    expect(report.percent).toBeLessThan(100);
    const full = createCommandCatalog(commands.filter((command) => command.hidden !== true)).coverage();
    expect(full.percent).toBe(100);
    expect(full.missing).toEqual([]);
  });

  test("启用条件为假的命令不进入面板与帮助", () => {
    const catalog = createCommandCatalog([
      { id: "speed", title: "速度", group: "模型", enabled: (ctx) => ctx.connected === true },
    ]);
    expect(catalog.palette({ context: "global" })).toEqual([]);
    expect(catalog.palette({ context: "global", connected: true })[0]?.entries[0]?.command.id).toBe("speed");
    expect(catalog.help({ context: "global" })).toEqual([]);
    expect(catalog.help({ context: "global", connected: true })).toHaveLength(1);
  });
});
