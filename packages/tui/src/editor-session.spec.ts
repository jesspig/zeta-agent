import { describe, expect, test } from "bun:test";
import { createRoot, createSignal } from "solid-js";
import { createPromptHistory } from "./editor-history";
import { createDraftController, createDraftStore, type DraftSnapshot } from "./draft-store";
import { createFollowUpQueue } from "./components/editor-state";
import type { EditorHandle } from "./components/editor-state";
import type { ImageAttachment } from "./attachments";

const nextTick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("T-23 输入历史", () => {
  test("上翻下翻恢复模式与草稿，重复项折叠，容量上限", () => {
    const history = createPromptHistory(3);
    history.push("普通一", false);
    history.push("shell 一", true);
    history.push("普通二");
    history.push("普通二");
    expect(history.entries().map((entry) => entry.text)).toEqual(["普通一", "shell 一", "普通二"]);

    expect(history.previous({ text: "当前草稿", shell: true })).toEqual({ text: "普通二", shell: false });
    expect(history.previous()).toEqual({ text: "shell 一", shell: true });
    expect(history.previous()).toEqual({ text: "普通一", shell: false });
    expect(history.previous()).toEqual({ text: "普通一", shell: false });
    expect(history.next()).toEqual({ text: "shell 一", shell: true });
    expect(history.next()).toEqual({ text: "普通二", shell: false });
    expect(history.next()).toEqual({ text: "当前草稿", shell: true });
    expect(history.next()).toBeNull();
    expect(history.currentDraft()).toBeNull();

    history.push("普通三");
    history.push("普通四");
    expect(history.entries().map((entry) => entry.text)).toEqual(["普通二", "普通三", "普通四"]);
    expect(history.size).toBe(3);
    expect(createPromptHistory().previous()).toBeNull();
  });
});

describe("T-23 草稿、暂存与队列", () => {
  function setup() {
    const queue = createFollowUpQueue();
    const [text, setText] = createSignal("");
    const [attachments, setAttachments] = createSignal<readonly ImageAttachment[]>([]);
    const [shell, setShell] = createSignal(false);
    const [key, setKey] = createSignal("session-a");
    const [pending, setPending] = createSignal<DraftSnapshot | undefined>(undefined);
    const notices: string[] = [];
    const opened: string[] = [];
    const handle: EditorHandle = {
      value: () => text(),
      setValue: (value) => setText(value),
      onKey: () => false,
      snapshotAttachments: () => attachments(),
      restoreAttachments: (atts) => setAttachments([...atts]),
      isShellMode: () => shell(),
      setShellMode: (value) => setShell(value),
      queueEntries: () => queue.entries(),
      takeQueuedAt: (index) => queue.removeAt(index),
      dropQueuedAt: (index) => queue.removeAt(index) !== undefined,
    };
    const drafts = createDraftController({
      draftKey: key,
      editorText: () => text(),
      editorHandle: () => handle,
      editorMountSeq: () => 0,
      pendingRestore: pending,
      setPendingRestore: setPending,
      notify: (message) => notices.push(message),
      openSelector: (kind) => opened.push(kind),
    });
    return { queue, text, setText, attachments, setAttachments, shell, setShell, key, setKey, pending, notices, opened, drafts, handle };
  }

  test("草稿按会话键隔离，切换会话不串数据", async () => {
    await createRoot(async (dispose) => {
      const ctx = setup();
      try {
        ctx.setText("会话 A 草稿");
        ctx.setAttachments([{ kind: "image", mimeType: "image/png", dataBase64: "AQID", name: "a.png" }]);
        await nextTick();
        ctx.setKey("session-b");
        await nextTick();
        expect(ctx.text()).toBe("");
        expect(ctx.attachments()).toEqual([]);
        ctx.setText("会话 B 草稿");
        await nextTick();
        ctx.setKey("session-a");
        await nextTick();
        expect(ctx.text()).toBe("会话 A 草稿");
        expect(ctx.attachments().length).toBe(1);
        expect(ctx.drafts.store.load("session-b")?.text).toBe("会话 B 草稿");
      } finally {
        dispose();
      }
    });
  });

  test("暂存保存文本、附件与模式，取回恢复模式，列表按下标移除", async () => {
    await createRoot(async (dispose) => {
      const ctx = setup();
      try {
        ctx.setText("待暂存");
        ctx.setShell(true);
        ctx.drafts.stashCurrent();
        expect(ctx.text()).toBe("");
        expect(ctx.shell()).toBe(false);
        expect(ctx.drafts.store.stashCount()).toBe(1);

        ctx.drafts.popStash();
        expect(ctx.text()).toContain("待暂存");
        expect(ctx.shell()).toBe(true);

        ctx.setText("");
        ctx.setShell(false);
        ctx.drafts.stashCurrent();
        expect(ctx.notices.at(-1)).toBe("没有可暂存的草稿");

        ctx.setText("第二条");
        ctx.drafts.stashCurrent();
        expect(ctx.drafts.stashOptions().length).toBe(1);
        ctx.drafts.handleDialogSelect("stash", "0");
        expect(ctx.pending()?.text).toContain("第二条");
        expect(ctx.drafts.store.stashCount()).toBe(0);
      } finally {
        dispose();
      }
    });
  });

  test("队列：查看、撤销最早项、取回指定项，空队列给出提示", async () => {
    await createRoot(async (dispose) => {
      const ctx = setup();
      try {
        ctx.drafts.openQueue();
        expect(ctx.notices.at(-1)).toBe("队列为空");
        ctx.queue.enqueue("最早");
        ctx.queue.enqueue("其次");
        ctx.queue.enqueue("最后");
        ctx.drafts.openQueue();
        expect(ctx.opened).toEqual(["queue"]);
        expect(ctx.drafts.queueOptions().map((option) => option.label)).toEqual(["最早", "其次", "最后"]);

        ctx.drafts.dropFirstQueued();
        expect(ctx.queue.entries()).toEqual(["其次", "最后"]);
        expect(ctx.notices.at(-1)).toContain("剩余 2");

        ctx.drafts.handleDialogSelect("queue", "1");
        expect(ctx.queue.entries()).toEqual(["其次"]);
        expect(ctx.pending()?.text).toContain("最后");
      } finally {
        dispose();
      }
    });
  });

  test("草稿存储：空快照删除键，暂存快照是隔离拷贝", () => {
    const store = createDraftStore();
    const snapshot = { text: "甲", attachments: [], shell: true };
    store.save("k", snapshot);
    const loaded = store.load("k");
    expect(loaded?.shell).toBe(true);
    store.stash(snapshot);
    snapshot.text = "被改";
    expect(store.stashList()[0]?.text).toBe("甲");
    store.save("k", { text: "", attachments: [] });
    expect(store.load("k")).toBeUndefined();
  });
});
