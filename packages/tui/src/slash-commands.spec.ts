import { describe, expect, test } from "bun:test";
import {
  availableSlashCommands,
  availableSlashRows,
  decideSlashRun,
  expandSlashCommands,
  isSlashAvailable,
  parseSlashInput,
  renderSlashCommandTable,
  resolveSlashCommand,
  slashNames,
  SLASH_COMMAND_TABLE,
  type SlashAction,
  type SlashCommandEntry,
} from "./slash-commands";

const SPEC_NAMES = [
  "sessions", "resume", "continue", "new", "clear", "open", "projects", "project",
  "models", "agents", "usage", "mcps", "variants", "thinking", "effort", "speed", "fast",
  "connect", "login", "auth", "highlights", "settings", "status", "update", "pair", "web",
  "restart", "reload", "debug", "themes", "help", "exit", "quit", "q", "rename", "timeline",
  "find", "fork", "compact", "undo", "redo", "copy", "export", "terminal", "diff", "plugins",
  "stats", "btw", "worktrees", "skills", "cd", "editor",
] as const;

const EXTENSION_NAMES = ["model", "theme", "stash", "stash-pop", "stash-list", "queue", "queue-drop"] as const;

function entry(name: string): SlashCommandEntry {
  const found = resolveSlashCommand(name);
  if (found === undefined) throw new Error("missing command " + name);
  return found;
}

describe("斜杠命令词表", () => {
  test("正式名与别名全局唯一且为小写连字符词形", () => {
    const seen = new Set<string>();
    for (const command of SLASH_COMMAND_TABLE) {
      for (const name of slashNames(command)) {
        expect(name).toMatch(/^[a-z0-9][a-z0-9-]*$/);
        expect(seen.has(name)).toBe(false);
        seen.add(name);
      }
    }
  });

  test("规格词表与扩展命令全部可解析", () => {
    for (const name of [...SPEC_NAMES, ...EXTENSION_NAMES]) {
      expect(entry(name)).toBeDefined();
    }
    expect(entry("model").name).toBe("models");
    expect(entry("theme").name).toBe("themes");
  });

  test("每个条目有分组、描述与执行类别，未接入的能力带有原因", () => {
    for (const command of SLASH_COMMAND_TABLE) {
      expect(command.group.length).toBeGreaterThan(0);
      expect(command.description.length).toBeGreaterThan(0);
      if (command.action === "unavailable") expect(command.unsupported).toBeDefined();
    }
  });

  test("执行类别覆盖词表使用的全部取值", () => {
    const used = new Set<SlashAction>(SLASH_COMMAND_TABLE.map((command) => command.action));
    expect(used.has("help")).toBe(true);
    expect(used.has("unavailable")).toBe(true);
    expect(used.has("host")).toBe(true);
    expect(used.has("cd")).toBe(true);
  });

  test("别名与正式名解析到同一条目", () => {
    expect(entry("resume")).toBe(entry("sessions"));
    expect(entry("q")).toBe(entry("exit"));
    expect(entry("fast")).toBe(entry("speed"));
    expect(resolveSlashCommand("不存在")).toBeUndefined();
  });
});

describe("斜杠输入解析", () => {
  test("仅第一字符为斜杠时解析", () => {
    expect(parseSlashInput("你好").kind).toBe("none");
    expect(parseSlashInput(" /help").kind).toBe("none");
    expect(parseSlashInput("").kind).toBe("none");
    expect(parseSlashInput("/").kind).toBe("none");
  });

  test("正式名、别名与参数", () => {
    const canonical = parseSlashInput("/models");
    expect(canonical.kind).toBe("command");
    if (canonical.kind === "command") {
      expect(canonical.entry.name).toBe("models");
      expect(canonical.argument).toBe("");
    }
    const alias = parseSlashInput("/login https://example.test key");
    expect(alias.kind).toBe("command");
    if (alias.kind === "command") {
      expect(alias.entry.name).toBe("connect");
      expect(alias.name).toBe("login");
      expect(alias.argument).toBe("https://example.test key");
    }
    const colon = parseSlashInput("/cd:C:/tmp");
    expect(colon.kind).toBe("command");
    if (colon.kind === "command") expect(colon.argument).toBe("C:/tmp");
  });

  test("未知命令保留名字与参数", () => {
    const parsed = parseSlashInput("/nope 参数");
    expect(parsed).toEqual({ kind: "unknown", name: "nope", argument: "参数" });
  });
});

describe("执行判定", () => {
  test("无参数命令带尾随文字时按普通消息发送", () => {
    expect(decideSlashRun(entry("clear"), "")).toBe("run");
    expect(decideSlashRun(entry("clear"), "这不是命令")).toBe("passthrough");
  });

  test("声明参数的命令可直接提交", () => {
    expect(decideSlashRun(entry("cd"), "C:/tmp")).toBe("run");
    expect(decideSlashRun(entry("rename"), "新标题")).toBe("run");
    expect(decideSlashRun(entry("rename"), "")).toBe("run");
    expect(decideSlashRun(entry("models"), "某个模型")).toBe("run");
  });

  test("必填参数缺失时给出专门提示", () => {
    expect(decideSlashRun(entry("cd"), "   ")).toBe("missing-argument");
    expect(entry("cd").argumentMissingMessage).toBe("需要目录");
  });
});

describe("可用性与补全行", () => {
  test("按能力条件过滤", () => {
    expect(isSlashAvailable(entry("timeline"), {})).toBe(false);
    expect(isSlashAvailable(entry("timeline"), { session: true })).toBe(true);
    expect(isSlashAvailable(entry("variants"), {})).toBe(false);
    // 能力存在但宿主未接入时仍不进入补全，避免给出无法执行的条目。
    expect(isSlashAvailable(entry("variants"), { variants: true })).toBe(false);
    expect(isSlashAvailable(entry("find"), { find: true })).toBe(true);
    expect(isSlashAvailable(entry("help"), {})).toBe(true);
    expect(isSlashAvailable(entry("agents"), {})).toBe(false);
  });

  test("只有可用条目进入补全，正式名与别名各一行且按名排序", () => {
    const rows = availableSlashRows({});
    const names = rows.map((row) => row.name);
    expect(names).toContain("help");
    expect(names).toContain("q");
    expect(names).toContain("quit");
    expect(names).toContain("exit");
    expect(names).not.toContain("timeline");
    expect([...names].sort((a, b) => a.localeCompare(b))).toEqual(names);
    expect(new Set(names).size).toBe(names.length);
    expect(rows.every((row) => row.aliases === undefined)).toBe(true);
  });

  test("会话能力打开后会话命令出现", () => {
    const names = availableSlashRows({ session: true, find: true }).map((row) => row.name);
    expect(names).toContain("timeline");
    expect(names).toContain("find");
    expect(names).toContain("undo");
    expect(names).toContain("copy");
  });

  test("参数提示随别名行一起展示", () => {
    const rows = availableSlashRows({ session: true });
    const model = rows.find((row) => row.name === "model");
    expect(model?.argumentHint).toBe("[model]");
    expect(availableSlashCommands({}).some((command) => command.name === "agents")).toBe(false);
  });

  test("插件命令的别名展开且去重", () => {
    const rows = expandSlashCommands([
      { name: "custom", aliases: ["c"], description: "自定义", argumentHint: "[x]" },
      { name: "another" },
    ]);
    expect(rows.map((row) => row.name)).toEqual(["custom", "c", "another"]);
    expect(rows[1]?.description).toBe("自定义");
    expect(rows[1]?.argumentHint).toBe("[x]");
  });
});

describe("命令对照表", () => {
  test("覆盖整张词表并可逐项检索", () => {
    const table = renderSlashCommandTable();
    const lines = table.split("\n");
    expect(lines).toHaveLength(SLASH_COMMAND_TABLE.length + 2);
    for (const command of SLASH_COMMAND_TABLE) {
      expect(table).toContain("`/" + command.name + "`");
      for (const alias of command.aliases ?? []) expect(table).toContain("`/" + alias + "`");
      if (command.argumentHint !== undefined) expect(table).toContain(command.argumentHint);
    }
    expect(table).toContain("（扩展）");
    expect(table).toContain("转发宿主");
    expect(table).toContain("需要已打开会话");
  });

  test("可只渲染指定条目", () => {
    const table = renderSlashCommandTable([entry("cd")]);
    expect(table.split("\n")).toHaveLength(3);
    expect(table).toContain("参数校验；宿主未接入目录切换");
  });
});
