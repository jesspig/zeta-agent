import { describe, expect, test } from "bun:test";
import { createSignal } from "solid-js";
import { testRender } from "@opentui/solid";
import { ThemeProvider } from "../../theme-context";
import {
  ListDialog,
  buildListRows,
  filterListOptions,
  moveCursor,
  optionScore,
  pageCursor,
  sectionCursor,
  type ListAction,
  type ListOption,
} from "./list-dialog";

const OPTIONS: readonly ListOption[] = [
  { value: "alpha", title: "Alpha", category: "一", description: "first" },
  { value: "beta", title: "Beta", category: "一", description: "second" },
  { value: "gamma", title: "Gamma", category: "二", description: "third" },
];

function renderDialog(props: {
  options?: readonly ListOption[];
  onSelect?: (option: ListOption) => void;
  onCancel?: () => void;
  actions?: readonly ListAction[];
  locked?: boolean;
  current?: string;
  asyncSearch?: (query: string) => Promise<readonly ListOption[]>;
  width?: number;
}) {
  return testRender(
    () => (
      <ThemeProvider initial="dark">
        <ListDialog
          title="列表探针"
          options={props.options ?? OPTIONS}
          onSelect={props.onSelect ?? (() => {})}
          onCancel={props.onCancel ?? (() => {})}
          actions={props.actions}
          locked={props.locked}
          current={props.current}
          asyncSearch={props.asyncSearch}
          width={props.width ?? 60}
        />
      </ThemeProvider>
    ),
    { width: 80, height: 24 },
  );
}

describe("列表模型", () => {
  test("加权分数：标题 > 分类 > 补充文本", () => {
    const byTitle: ListOption = { value: "x", title: "Alpha" };
    const byCategory: ListOption = { value: "y", title: "zzz", category: "Alpha" };
    const byExtra: ListOption = { value: "z", title: "zzz", searchText: "Alpha" };
    const title = optionScore("alpha", byTitle);
    const category = optionScore("alpha", byCategory);
    const extra = optionScore("alpha", byExtra);
    expect(title).toBeGreaterThan(category);
    expect(category).toBeGreaterThan(extra);
    expect(optionScore("qqq", byTitle)).toBe(-1);
  });

  test("搜索排除禁用项，空查询保留全部", () => {
    const options: ListOption[] = [
      { value: "a", title: "Alpha" },
      { value: "b", title: "Alphabet", disabled: true },
    ];
    expect(filterListOptions("", options).length).toBe(2);
    expect(filterListOptions("alp", options).map((option) => option.value)).toEqual(["a"]);
  });

  test("上下环绕与不环绕", () => {
    expect(moveCursor(0, -1, 3)).toBe(2);
    expect(moveCursor(2, 1, 3)).toBe(0);
    expect(moveCursor(0, -1, 3, false)).toBe(0);
    expect(moveCursor(2, 1, 3, false)).toBe(2);
    expect(moveCursor(0, 1, 0)).toBe(0);
  });

  test("翻页 10 项并环绕", () => {
    expect(pageCursor(0, 1, 25)).toBe(10);
    expect(pageCursor(20, 1, 25)).toBe(5);
    expect(pageCursor(0, -1, 25)).toBe(15);
    expect(pageCursor(0, 1, 4)).toBe(2);
  });

  test("分区导航跳到相邻分区首项并环绕", () => {
    expect(sectionCursor(OPTIONS, 0, 1)).toBe(2);
    expect(sectionCursor(OPTIONS, 2, 1)).toBe(0);
    expect(sectionCursor(OPTIONS, 0, -1)).toBe(2);
    expect(sectionCursor(OPTIONS, 1, 1)).toBe(2);
  });

  test("分组行、搜索扁平化与建议复制", () => {
    const grouped = buildListRows(OPTIONS, false, true);
    expect(grouped.map((row) => (row.kind === "group" ? `#${row.category}` : row.option.value))).toEqual([
      "#一",
      "alpha",
      "beta",
      "#二",
      "gamma",
    ]);
    const flat = buildListRows(OPTIONS, true, true);
    expect(flat.every((row) => row.kind === "option")).toBe(true);
    const suggested = buildListRows(OPTIONS, false, true, ["beta"]);
    expect(suggested[0]).toMatchObject({ kind: "group", category: "建议" });
    expect(suggested[1]).toMatchObject({ kind: "option", option: { value: "beta" }, index: 1 });
    expect(suggested.filter((row) => row.kind === "option" && row.option.value === "beta").length).toBe(2);
  });
});

describe("列表对话框交互", () => {
  test("当前值存在时选中并滚到可视区中央", async () => {
    const many: ListOption[] = Array.from({ length: 40 }, (_, i) => ({ value: `v${i}`, title: `Option ${i}` }));
    const setup = await renderDialog({ options: many, current: "v20" });
    try {
      await setup.waitForFrame((frame) => frame.includes("Option 20"));
      const frame = setup.captureCharFrame();
      expect(frame).toContain("> Option 20");
      expect(frame).toContain("Option 17");
      expect(frame).toContain("Option 22");
    } finally {
      setup.renderer.destroy();
    }
  });

  test("输入即时过滤，清空后恢复", async () => {
    const setup = await renderDialog({});
    try {
      await setup.waitForFrame((frame) => frame.includes("Alpha"));
      setup.mockInput.typeText("gam");
      await setup.waitForFrame((frame) => !frame.includes("Alpha") && frame.includes("Gamma"));
      setup.mockInput.pressBackspace();
      setup.mockInput.pressBackspace();
      setup.mockInput.pressBackspace();
      await setup.waitForFrame((frame) => frame.includes("Alpha"));
    } finally {
      setup.renderer.destroy();
    }
  });

  test("上下首尾环绕，Home/End 跳转", async () => {
    const setup = await renderDialog({});
    try {
      await setup.waitForFrame((frame) => frame.includes("> Alpha"));
      setup.mockInput.pressArrow("up");
      await setup.waitForFrame((frame) => frame.includes("> Gamma"));
      setup.mockInput.pressArrow("down");
      await setup.waitForFrame((frame) => frame.includes("> Alpha"));
      await setup.mockInput.pressKeys(["END"]);
      await setup.waitForFrame((frame) => frame.includes("> Gamma"));
      await setup.mockInput.pressKeys(["HOME"]);
      await setup.waitForFrame((frame) => frame.includes("> Alpha"));
    } finally {
      setup.renderer.destroy();
    }
  });

  test("无数据与无匹配是两种空态", async () => {
    const empty = await renderDialog({ options: [] });
    try {
      await empty.waitForFrame((frame) => frame.includes("暂无内容"));
    } finally {
      empty.renderer.destroy();
    }
    const noMatch = await renderDialog({});
    try {
      await noMatch.waitForFrame((frame) => frame.includes("Alpha"));
      noMatch.mockInput.typeText("zzz");
      await noMatch.waitForFrame((frame) => frame.includes("无匹配项"));
    } finally {
      noMatch.renderer.destroy();
    }
  });

  test("异步搜索：加载态、过期响应被丢弃", async () => {
    const pending: { query: string; resolve: (items: readonly ListOption[]) => void }[] = [];
    const asyncSearch = (query: string) =>
      new Promise<readonly ListOption[]>((resolve) => {
        pending.push({ query, resolve });
      });
    const setup = await renderDialog({ asyncSearch });
    try {
      await setup.waitForFrame((frame) => frame.includes("Alpha"));
      setup.mockInput.typeText("a");
      await setup.waitForFrame((frame) => frame.includes("搜索中"));
      setup.mockInput.typeText("b");
      await setup.waitForFrame(() => pending.length === 2);
      const ab = pending[1]!;
      const a = pending[0]!;
      ab.resolve([{ value: "ab", title: "结果 AB" }]);
      await setup.waitForFrame((frame) => frame.includes("结果 AB"));
      a.resolve([{ value: "a", title: "过期结果 A" }]);
      await Bun.sleep(30);
      expect(setup.captureCharFrame()).not.toContain("过期结果 A");
    } finally {
      setup.renderer.destroy();
    }
  });

  test("异步搜索失败显示错误，继续输入可重试", async () => {
    let calls = 0;
    const asyncSearch = async (query: string): Promise<readonly ListOption[]> => {
      calls += 1;
      if (calls === 1) throw new Error("network");
      return [{ value: query, title: `重试成功 ${query}` }];
    };
    const setup = await renderDialog({ asyncSearch });
    try {
      await setup.waitForFrame((frame) => frame.includes("Alpha"));
      setup.mockInput.typeText("x");
      await setup.waitForFrame((frame) => frame.includes("搜索失败"));
      setup.mockInput.typeText("y");
      await setup.waitForFrame((frame) => frame.includes("重试成功 xy"));
    } finally {
      setup.renderer.destroy();
    }
  });

  test("锁定后回车与动作无效", async () => {
    const selected: string[] = [];
    const ran: string[] = [];
    const actions: readonly ListAction[] = [
      { id: "kill", key: "ctrl+d", label: "删除", run: (option) => { ran.push(option?.value ?? "none"); } },
    ];
    const setup = await renderDialog({ locked: true, actions, onSelect: (option) => selected.push(option.value) });
    try {
      await setup.waitForFrame((frame) => frame.includes("列表已锁定"));
      setup.mockInput.pressEnter();
      setup.mockInput.pressKey("d" as never, { ctrl: true } as never);
      await setup.renderOnce();
      expect(selected).toEqual([]);
      expect(ran).toEqual([]);
    } finally {
      setup.renderer.destroy();
    }
  });

  test("动作快捷键作用于选中项，禁用动作无效果", async () => {
    const ran: string[] = [];
    const actions: readonly ListAction[] = [
      { id: "del", key: "ctrl+d", label: "删除", run: (option) => { ran.push(`del:${option?.value}`); } },
      { id: "off", key: "ctrl+u", label: "禁用项", disabled: true, run: () => { ran.push("off"); } },
    ];
    const setup = await renderDialog({ actions });
    try {
      await setup.waitForFrame((frame) => frame.includes("> Alpha"));
      setup.mockInput.pressKey("d" as never, { ctrl: true } as never);
      await setup.waitForFrame(() => ran.length === 1);
      setup.mockInput.pressKey("u" as never, { ctrl: true } as never);
      await setup.renderOnce();
      expect(ran).toEqual(["del:alpha"]);
      expect(setup.captureCharFrame()).toContain("删除 ctrl+d");
    } finally {
      setup.renderer.destroy();
    }
  });

  test("鼠标悬停移动选中，点击提交", async () => {
    const selected: string[] = [];
    const setup = await renderDialog({ onSelect: (option) => selected.push(option.value) });
    try {
      await setup.waitForFrame((frame) => frame.includes("Alpha"));
      // 对话框宽 60 居中于 80：x 10..70；顶部从 24/4=6 起：搜索 7，选项 8、9、10。
      // 分组头占用一行：Alpha 在 y=9，Beta 在 y=10。
      await setup.mockMouse.moveTo(20, 10);
      await setup.waitForFrame((frame) => frame.includes("> Beta"));
      await setup.mockMouse.click(20, 10);
      await setup.waitForFrame(() => selected.length === 1);
      expect(selected).toEqual(["beta"]);
    } finally {
      setup.renderer.destroy();
    }
  });

  test("数据刷新按值保持选择", async () => {
    const [options, setOptions] = createSignal<readonly ListOption[]>([
      { value: "a", title: "A" },
      { value: "b", title: "B" },
      { value: "c", title: "C" },
    ]);
    const selected: string[] = [];
    const setup = await testRender(
      () => (
        <ThemeProvider initial="dark">
          <ListDialog
            title="刷新"
            options={options()}
            onSelect={(option) => selected.push(option.value)}
            onCancel={() => {}}
            width={60}
          />
        </ThemeProvider>
      ),
      { width: 80, height: 24 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("> A"));
      setup.mockInput.pressArrow("down");
      setup.mockInput.pressArrow("down");
      await setup.waitForFrame((frame) => frame.includes("> C"));
      setOptions([
        { value: "x", title: "X" },
        { value: "c", title: "C" },
        { value: "a", title: "A" },
      ]);
      await setup.waitForFrame((frame) => frame.includes("> C") && frame.includes("X") && frame.includes("A"));
      setup.mockInput.pressEnter();
      await setup.waitForFrame(() => selected.length === 1);
      expect(selected).toEqual(["c"]);
    } finally {
      setup.renderer.destroy();
    }
  });

  test("数千行列表过滤在预算内且只渲染可视窗口", async () => {
    const many: ListOption[] = Array.from({ length: 5000 }, (_, i) => ({
      value: `m${i}`,
      title: `模型 ${i}`,
      category: i % 7 === 0 ? "七" : "普通",
      searchText: `model-${i}`,
    }));
    const started = performance.now();
    const filtered = filterListOptions("模型 49", many);
    const elapsed = performance.now() - started;
    expect(filtered.length).toBeGreaterThan(0);
    expect(elapsed).toBeLessThan(250);
    const setup = await renderDialog({ options: many, current: "m4999" });
    try {
      await setup.waitForFrame((frame) => frame.includes("模型 4999"));
      expect(setup.captureCharFrame()).toContain("> 模型 4999");
    } finally {
      setup.renderer.destroy();
    }
  });
});
