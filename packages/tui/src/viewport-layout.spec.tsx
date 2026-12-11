import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { displayWidth } from "./display-width";
import { ZetaApp, ZetaFrame } from "./runtime";
import { ViewportLayout } from "./components/layout-view";

function lineAt(frame: string, marker: string): number {
  const index = frame.split("\n").findIndex((line) => line.includes(marker));
  if (index < 0) throw new Error(`帧中未找到标记: ${marker}`);
  return index;
}

function rowWidths(frame: string): number[] {
  const lines = frame.split("\n");
  return lines.slice(0, -1).map((line) => line.length);
}

describe("T-02 视口布局重构", () => {
  test("RED-1 ViewportLayout：transcript 在上方且可滚（占据剩余高度），dock 固定停靠在下方", async () => {
    const setup = await testRender(
      () => (
        <ViewportLayout
          transcript={<ZetaFrame title="transcript" lines={["T-ROW-1", "T-ROW-2"]} />}
          dock={
            <box flexDirection="column">
              <text>DOCK-EDITOR</text>
              <text>DOCK-FOOTER</text>
            </box>
          }
        />
      ),
      { width: 30, height: 10 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("T-ROW-1"));
      const frame = setup.captureCharFrame();
      const transcriptRow = lineAt(frame, "T-ROW-1");
      const editorRow = lineAt(frame, "DOCK-EDITOR");
      const footerRow = lineAt(frame, "DOCK-FOOTER");
      expect(transcriptRow).toBeLessThan(editorRow);
      expect(editorRow).toBeLessThan(footerRow);
      expect(footerRow).toBe(9);
      expect(editorRow - transcriptRow).toBeGreaterThan(1);
    } finally {
      setup.renderer.destroy();
    }
  });

  test("RED-2 ViewportLayout：transcript 内容超出高度时保持有界滚动，不挤走 dock", async () => {
    const many = Array.from({ length: 30 }, (_, i) => `LINE-${String(i).padStart(2, "0")}`);
    const setup = await testRender(
      () => (
        <ViewportLayout
          transcript={<ZetaFrame title="transcript" lines={many} />}
          dock={
            <box flexDirection="column">
              <text>DOCK-EDITOR</text>
              <text>DOCK-FOOTER</text>
            </box>
          }
        />
      ),
      { width: 30, height: 8 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("DOCK-EDITOR"));
      const frame = setup.captureCharFrame();
      expect(lineAt(frame, "DOCK-FOOTER")).toBe(7);
      expect(frame).toContain("LINE-29");
      expect(frame).not.toContain("LINE-00");
    } finally {
      setup.renderer.destroy();
    }
  });

  test("RED-3 ViewportLayout：resize 后宽度自适应且逐行不越界（NFR-02）", async () => {
    const setup = await testRender(
      () => (
        <ViewportLayout
          transcript={<ZetaFrame title="transcript" lines={["T-ROW"]} />}
          dock={
            <box flexDirection="column">
              <text>DOCK</text>
            </box>
          }
        />
      ),
      { width: 24, height: 6 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("T-ROW"));
      const before = setup.captureCharFrame();
      expect(rowWidths(before).every((width) => width === 24)).toBe(true);

      setup.resize(40, 6);
      await setup.waitForFrame((frame) => frame.includes("T-ROW"));
      const after = setup.captureCharFrame();
      expect(rowWidths(after).every((width) => width === 40)).toBe(true);
      expect(Math.max(...rowWidths(after))).toBeLessThanOrEqual(40);
    } finally {
      setup.renderer.destroy();
    }
  });

  test("RED-5 ZetaApp 保持功能：消息、编辑器、footer 均落在两层布局中", async () => {
    const setup = await testRender(
      () => (
        <ZetaApp
          title="zeta"
          messages={[
            { role: "user", content: "hello-viewport" },
            { role: "assistant", content: "world-viewport" },
          ]}
          onPush={() => {}}
          onExit={() => {}}
        />
      ),
      { width: 40, height: 14 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("hello-viewport"));
      const frame = setup.captureCharFrame();
      const messageRow = lineAt(frame, "hello-viewport");
      const editorRow = lineAt(frame, "输入消息");
      const footerRow = lineAt(frame, "ctx");
      expect(messageRow).toBeLessThan(editorRow);
      expect(editorRow).toBeLessThan(footerRow);
      expect(Math.max(...rowWidths(frame))).toBeLessThanOrEqual(40);
    } finally {
      setup.renderer.destroy();
    }
  });

  test("RED-6 ZetaApp 提供 source 时富消息列表仍渲染于 transcript 上层", async () => {
    const listeners = new Set<(event: import("@zeta-agent/agent").AgentEvent) => void>();
    const source = {
      subscribe(listener: (event: import("@zeta-agent/agent").AgentEvent) => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
    const emit = (event: import("@zeta-agent/agent").AgentEvent) => {
      for (const listener of [...listeners]) listener(event);
    };
    const setup = await testRender(
      () => (
        <ZetaApp title="zeta" messages={[]} source={source} onPush={() => {}} onExit={() => {}} />
      ),
      { width: 40, height: 14 },
    );
    try {
      const user = { role: "user" as const, content: "source-上层探针" };
      emit({ type: "agent_start" });
      emit({ type: "message_start", message: user });
      emit({ type: "message_end", message: user });
      emit({ type: "agent_end", messages: [user] });
      await setup.waitForFrame((frame) => frame.includes("source-上层探针"));
      const frame = setup.captureCharFrame();
      const idleRow = lineAt(frame, "source-上层探针");
      const footerRow = lineAt(frame, "ctx");
      expect(idleRow).toBeLessThan(footerRow);
    } finally {
      setup.renderer.destroy();
    }
  });
});
test("T-22 width 30：每行按显示宽度等宽，长 transcript 不把 dock 挤出", async () => {
  const many = Array.from({ length: 30 }, (_, index) => `行-${String(index).padStart(2, "0")}-👍🏽-内容溢出测试`);
  const setup = await testRender(
    () => (
      <ViewportLayout
        transcript={<ZetaFrame title="transcript" lines={many} />}
        dock={
          <box flexDirection="column">
            <text>DOCK-EDITOR</text>
            <text>DOCK-FOOTER</text>
          </box>
        }
      />
    ),
    { width: 30, height: 10 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("DOCK-FOOTER"));
    const frame = setup.captureCharFrame();
    const rows = frame.split("\n").slice(0, -1);
    expect(rows.length).toBe(10);
    for (const row of rows) expect(displayWidth(row)).toBe(30);
    expect(lineAt(frame, "DOCK-FOOTER")).toBe(9);
    expect(frame).toContain("行-29");
    expect(frame).not.toContain("行-00");
  } finally {
    setup.renderer.destroy();
  }
});

  test("窄屏（20 列）下每行宽度不超终端宽度且 dock 仍可见", async () => {
    const setup = await testRender(
      () => (
        <ViewportLayout
          transcript={<ZetaFrame title="transcript" lines={["窄屏内容"]} />}
          dock={<text>DOCK</text>}
        />
      ),
      { width: 20, height: 6 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("DOCK"));
      const frame = setup.captureCharFrame();
      expect(rowWidths(frame).every((w) => w <= 20)).toBe(true);
      expect(frame).toContain("DOCK");
    } finally {
      setup.renderer.destroy();
    }
  });

