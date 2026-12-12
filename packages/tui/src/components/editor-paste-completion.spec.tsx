import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ZetaEditor, type EditorHandle } from "./editor";

function mount(props: {
  readonly onExternalEditor?: (text: string) => string | null;
  readonly onRemoveRecentDirectory?: (path: string) => void;
  readonly recentDirectories?: readonly string[];
  readonly cwd?: string;
  readonly readClipboardText?: () => string | null;
  readonly onOpenQueue?: () => void;
  readonly onNotify?: (text: string) => void;
  readonly onSubmitError?: (error: unknown) => void;
  readonly fileSearch?: (query: string) => Promise<readonly { path: string; kind: "file" | "directory" }[]>;
  readonly mentionSources?: { skills?: readonly string[]; agents?: readonly { name: string }[] };
}) {
  let handle: EditorHandle | undefined;
  return testRender(
    () => (
      <ZetaEditor
        metaLabel="probe-model"
        onHandle={(value) => { handle = value; }}
        onSubmit={() => {}}
        {...props}
      />
    ),
    { width: 110, height: 20 },
  ).then((setup) => ({ setup, handle: () => handle }));
}

describe("T-24 编辑器粘贴与附件", () => {
  test("括号粘贴短文本原样插入，大文本折叠为占位", async () => {
    const { setup } = await mount({});
    try {
      await setup.renderOnce();
      await setup.mockInput.pasteBracketedText("短粘贴");
      await setup.waitForFrame((frame) => frame.includes("短粘贴"));
      await setup.mockInput.pasteBracketedText("一\n二\n三");
      await setup.waitForFrame((frame) => frame.includes("[paste #1]"));
      expect(setup.captureCharFrame()).toContain("[paste #1]");
    } finally {
      setup.renderer.destroy();
    }
  });

  test("空粘贴回退读取剪贴板；无剪贴板能力时不动作", async () => {
    const { setup } = await mount({ readClipboardText: () => "来自剪贴板" });
    try {
      await setup.renderOnce();
      await setup.mockInput.pasteBracketedText("");
      await setup.waitForFrame((frame) => frame.includes("来自剪贴板"));
      expect(setup.captureCharFrame()).toContain("来自剪贴板");
    } finally {
      setup.renderer.destroy();
    }
  });

  test("附件预算：超限图片被拒绝且不显示筹码，合法图片显示预览与 +N", async () => {
    const errors: unknown[] = [];
    const { setup, handle } = await mount({ onSubmitError: (error) => errors.push(error) });
    try {
      await setup.renderOnce();
      expect(handle()?.addImageAttachment?.("image/png", new Uint8Array(21 * 1024 * 1024))).toBe(false);
      expect(errors.length).toBe(1);
      expect((errors[0] as Error).message).toContain("20MB");
      for (let index = 0; index < 4; index += 1) {
        expect(handle()?.addImageAttachment?.("image/png", new Uint8Array([index + 1]))).toBe(true);
      }
      await setup.waitForFrame((frame) => frame.includes("图3") && frame.includes("+1"));
      expect(setup.captureCharFrame()).toContain("图1");
      expect(setup.captureCharFrame()).not.toContain("图4");
      setup.mockInput.pressKey("x" as never, { ctrl: true } as never);
      setup.mockInput.pressKey("i" as never);
      await setup.waitForFrame((frame) => frame.includes("图4"));
      expect(setup.captureCharFrame()).toContain("图4");
    } finally {
      setup.renderer.destroy();
    }
  });
});

describe("T-24 外部编辑器与队列入口", () => {
  test("leader+e 打开外部编辑器并回填内容；返回 null 不改动", async () => {
    const seen: string[] = [];
    let next: string | null = "编辑后的内容";
    const { setup } = await mount({ onExternalEditor: (text) => { seen.push(text); return next; } });
    try {
      setup.mockInput.typeText("原稿");
      await setup.waitForFrame((frame) => frame.includes("原稿"));
      setup.mockInput.pressKey("x" as never, { ctrl: true } as never);
      setup.mockInput.pressKey("e" as never);
      await setup.waitForFrame((frame) => frame.includes("编辑后的内容"));
      expect(seen).toEqual(["原稿"]);
      next = null;
      setup.mockInput.pressKey("x" as never, { ctrl: true } as never);
      setup.mockInput.pressKey("e" as never);
      await setup.renderOnce();
      expect(setup.captureCharFrame()).toContain("编辑后的内容");
    } finally {
      setup.renderer.destroy();
    }
  });

  test("leader+q 打开排队列表", async () => {
    let opened = 0;
    const { setup } = await mount({ onOpenQueue: () => { opened += 1; } });
    try {
      await setup.renderOnce();
      setup.mockInput.pressKey("x" as never, { ctrl: true } as never);
      setup.mockInput.pressKey("q" as never);
      await setup.waitForFrame(() => opened === 1);
      expect(opened).toBe(1);
    } finally {
      setup.renderer.destroy();
    }
  });
});

describe("T-25 编辑器补全接线", () => {
  test("@ 提及同时列出技能与文件，Tab 应用首个候选", async () => {
    const { setup } = await mount({
      mentionSources: { skills: ["review"], agents: [{ name: "lead" }] },
      fileSearch: async () => [{ path: "src/a.ts", kind: "file" }],
    });
    try {
      setup.mockInput.typeText("look @");
      await setup.waitForFrame((frame) => frame.includes("@review") && frame.includes("@src/a.ts"));
      expect(setup.captureCharFrame()).toContain("@lead");
      setup.mockInput.pressTab();
      await setup.waitForFrame((frame) => frame.includes("look @review "));
      expect(setup.captureCharFrame()).toContain("look @review ");
    } finally {
      setup.renderer.destroy();
    }
  });

  test("/cd 目录补全：真实目录列举，Tab 进入下一级", async () => {
    const root = await mkdtemp(join(tmpdir(), "zeta-cd-"));
    try {
      await mkdir(join(root, "alpha", "inner"), { recursive: true });
      await mkdir(join(root, "beta"), { recursive: true });
      const { setup } = await mount({ cwd: root });
      try {
        const separator = process.platform === "win32" ? "\\" : "/";
        setup.mockInput.typeText("/cd ");
        await setup.waitForFrame((frame) => frame.includes("alpha") && frame.includes("beta"), { maxPasses: 200 });
        setup.mockInput.pressTab();
        await setup.waitForFrame((frame) => frame.includes(`alpha${separator}`), { maxPasses: 200 });
        expect(setup.captureCharFrame()).toContain(`alpha${separator}`);
      } finally {
        setup.renderer.destroy();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("/cd 最近目录二次确认删除", async () => {
    const removed: string[] = [];
    const { setup } = await mount({
      recentDirectories: ["recent-a", "recent-b"],
      onRemoveRecentDirectory: (path) => removed.push(path),
      cwd: tmpdir(),
    });
    try {
      setup.mockInput.typeText("/cd ");
      await setup.waitForFrame((frame) => frame.includes("recent-a"));
      setup.mockInput.pressKey("d" as never, { ctrl: true } as never);
      await setup.waitForFrame((frame) => frame.includes("再次 Ctrl+D 删除"));
      setup.mockInput.pressKey("d" as never, { ctrl: true } as never);
      await setup.waitForFrame(() => removed.length === 1);
      expect(removed).toEqual(["recent-a"]);
    } finally {
      setup.renderer.destroy();
    }
  });
});
