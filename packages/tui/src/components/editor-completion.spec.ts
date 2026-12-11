import { describe, expect, test } from "bun:test";
import { createRoot } from "solid-js";
import { createEditorCompletion } from "./editor-completion";

type EditorCompletion = ReturnType<typeof createEditorCompletion>;
type EditorCompletionOptions = Parameters<typeof createEditorCompletion>[0];

const commands = [
  { name: "model", description: "选择模型", argumentHint: "<provider/model>" },
  { name: "theme", description: "切换主题" },
  { name: "help", description: "显示帮助" },
];

async function withCompletion<T>(
  options: Partial<EditorCompletionOptions>,
  run: (completion: EditorCompletion) => Promise<T> | T,
): Promise<T> {
  let result!: T;
  await createRoot(async (dispose) => {
    const completion = createEditorCompletion({
      commands: () => commands,
      separator: "/",
      ...options,
    });
    try {
      result = await run(completion);
    } finally {
      dispose();
    }
  });
  return result;
}

const tick = () => Bun.sleep(0);

describe("T-25 补全状态机：斜杠命令", () => {
  test("打开、循环导航与选择：带参数命令回车只插入，无参数命令回车提交", async () => {
    await withCompletion({}, (completion) => {
      completion.update("/");
      expect(completion.state()).toMatchObject({ open: true, kind: "command", selected: 0 });
      expect(completion.state().items.map((item) => item.id)).toEqual(["/model", "/theme", "/help"]);
      completion.previous();
      expect(completion.state().selected).toBe(2);
      completion.next();
      expect(completion.state().selected).toBe(0);

      expect(completion.apply("/", false)).toEqual({ text: "/model ", handled: true });
      expect(completion.apply("/", true)).toEqual({ text: "/model ", handled: true });

      completion.select(1);
      expect(completion.apply("/", true)).toEqual({ text: "", handled: true, submitText: "/theme" });
      expect(completion.apply("/", false)).toEqual({ text: "/theme ", handled: true });
    });
  });

  test("无匹配时仍打开并显示空态；关闭后清空", async () => {
    await withCompletion({}, (completion) => {
      completion.update("/zzz");
      expect(completion.state().open).toBe(true);
      expect(completion.state().items).toEqual([]);
      expect(completion.state().emptyText).toBe("无匹配命令");
      completion.close();
      expect(completion.state()).toMatchObject({ open: false, kind: null, items: [] });
    });
  });
});

describe("T-25 补全状态机：@ 提及", () => {
  test("异步文件搜索：先显示搜索中，完成后按来源顺序合并", async () => {
    await withCompletion(
      {
        mentionSources: () => ({ skills: ["review"], agents: [{ name: "lead" }] }),
        fileSearch: async () => [{ path: "src/a.ts", kind: "file" }],
      },
      async (completion) => {
        completion.update("look @");
        expect(completion.state().searching).toBe(true);
        expect(completion.state().emptyText).toBe("搜索中");
        await tick();
        expect(completion.state().items.map((item) => item.id)).toEqual(["@review", "@lead", "@src/a.ts"]);
        expect(completion.state().searching).toBe(false);
      },
    );
  });

  test("输入代次守卫：旧搜索晚到不覆盖新结果", async () => {
    const resolvers = new Map<string, (items: { path: string; kind: "file" }[]) => void>();
    await withCompletion(
      {
        fileSearch: (query) =>
          new Promise((resolve) => {
            resolvers.set(query, resolve);
          }),
      },
      async (completion) => {
        completion.update("@a");
        completion.update("@ab");
        resolvers.get("a")?.([{ path: "ab-old.ts", kind: "file" }]);
        resolvers.get("ab")?.([{ path: "ab-new.ts", kind: "file" }]);
        await tick();
        expect(completion.state().items.map((item) => item.id)).toEqual(["@ab-new.ts"]);
      },
    );
  });

  test("搜索失败：显示可重试提示，不崩溃", async () => {
    await withCompletion(
      { fileSearch: async () => { throw new Error("boom"); } },
      async (completion) => {
        completion.update("@x");
        await tick();
        expect(completion.state().failed).toBe(true);
        expect(completion.state().items).toEqual([]);
        expect(completion.state().emptyText).toBe("搜索失败，可继续输入重试");
      },
    );
  });

  test("应用芯片：行号范围保留，技能重复不插入", async () => {
    await withCompletion(
      { fileSearch: async () => [{ path: "file.ts", kind: "file" }] },
      async (completion) => {
        completion.update("x @file.ts#12-34");
        await tick();
        expect(completion.apply("x @file.ts#12-34", false).text).toBe("x @file.ts#12-34 ");
      },
    );
    await withCompletion(
      { mentionSources: () => ({ skills: ["review"] }) },
      async (completion) => {
        completion.update("use @review and @re");
        await tick();
        const result = completion.apply("use @review and @re", false);
        expect(result).toEqual({ text: "use @review and @re", handled: true });
      },
    );
  });

  test("最多显示 10 行候选", async () => {
    await withCompletion(
      { fileSearch: async () => Array.from({ length: 30 }, (_, index) => ({ path: `f${index}.ts`, kind: "file" as const })) },
      async (completion) => {
        completion.update("@");
        await tick();
        expect(completion.state().items).toHaveLength(10);
      },
    );
  });
});

describe("T-25 补全状态机：/cd 目录", () => {
  test("最近目录在前，Tab 进入下一级并保持打开，回车关闭", async () => {
    await withCompletion(
      {
        recentDirectories: () => ["dir/a", "dir/b"],
        directorySearch: async () => ["dir/a", "src"],
      },
      async (completion) => {
        completion.update("/cd ");
        await tick();
        expect(completion.state().kind).toBe("directory");
        expect(completion.state().items.map((item) => item.primary)).toEqual(["dir/a", "dir/b", "src"]);
        expect(completion.state().items[0]?.recent).toBe(true);
        expect(completion.apply("/cd ", false)).toEqual({ text: "dir/a/", handled: true, keepOpen: true });
        expect(completion.apply("/cd ", true)).toEqual({ text: "dir/a", handled: true, keepOpen: false });
      },
    );
  });

  test("最近目录删除需二次确认，移动选择取消确认", async () => {
    const removed: string[] = [];
    await withCompletion(
      {
        recentDirectories: () => ["dir/a", "dir/b"],
        directorySearch: async () => [],
        removeRecentDirectory: (path) => removed.push(path),
      },
      async (completion) => {
        completion.update("/cd ");
        await tick();
        expect(completion.deleteSelected()).toBe("armed");
        expect(completion.state().confirmDelete).toBe("dir/a");
        completion.next();
        expect(completion.state().confirmDelete).toBeNull();
        expect(completion.deleteSelected()).toBe("armed");
        expect(completion.state().confirmDelete).toBe("dir/b");
        expect(completion.deleteSelected()).toBe("deleted");
        expect(removed).toEqual(["dir/b"]);
        expect(completion.state().items.map((item) => item.primary)).toEqual(["dir/a"]);
        expect(completion.deleteSelected()).toBe("armed");
      },
    );
  });

  test("查询非空时不显示最近目录", async () => {
    await withCompletion(
      {
        recentDirectories: () => ["dir/a"],
        directorySearch: async (query) => (query === "src" ? ["src", "src/util"] : []),
      },
      async (completion) => {
        completion.update("/cd src");
        await tick();
        expect(completion.state().items.map((item) => item.primary)).toEqual(["src", "src/util"]);
        expect(completion.state().items.every((item) => item.recent !== true)).toBe(true);
      },
    );
  });
});
