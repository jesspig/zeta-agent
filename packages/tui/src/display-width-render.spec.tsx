import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import type { AgentEvent } from "@zeta-agent/agent";
import { displayWidth } from "./display-width";
import { contextBudget } from "./hud";
import { createSignal, type EventSource } from "./signal";
import { ThemeProvider } from "./theme-context";
import { FooterView } from "./components/footer";
import { MarkdownContent } from "./components/markdown";
import { Transcript } from "./components/transcript";

const WIDE = "你好世界中文内容很长很长很长👍🏽很长很长很长很长";
const MD = "# " + WIDE + "\n\n" + WIDE + "\n\n" + "```ts\nconst 变量 = \"" + WIDE + "\"\n```";

function rows(frame: string): string[] {
  return frame.split("\n").slice(0, -1).filter((line) => line.trim().length > 0);
}

function eventSource(): EventSource {
  const signal = createSignal<AgentEvent | null>(null);
  return {
    subscribe(listener) {
      return signal.subscribe((event) => {
        if (event !== null) listener(event);
      });
    },
  };
}

test("T-22 footer 40 列：中文/emoji 按显示宽度截断，行宽不越界", async () => {
  const setup = await testRender(
    () => (
      <FooterView
        model={WIDE}
        status="streaming"
        budget={contextBudget(50, 100)}
        pwd={`/repo/${WIDE}`}
        home="/repo"
        branch={WIDE}
        session={WIDE}
      />
    ),
    { width: 40, height: 3 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("ctx 50%"));
    const rendered = rows(setup.captureCharFrame());
    expect(rendered.length).toBeGreaterThan(0);
    for (const line of rendered) expect(displayWidth(line)).toBeLessThanOrEqual(40);
    expect(rendered.some((line) => line.includes("…"))).toBe(true);
  } finally {
    setup.renderer.destroy();
  }
});

test("T-22 markdown/code 40 列：中文/emoji 按显示宽度截断，不换行溢出", async () => {
  const setup = await testRender(
    () => (
      <MarkdownContent
        content={MD}
      />
    ),
    { width: 40, height: 10 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("…"));
    const rendered = rows(setup.captureCharFrame());
    for (const line of rendered) expect(displayWidth(line)).toBeLessThanOrEqual(40);
    expect(setup.captureCharFrame()).toContain("[ts]");
  } finally {
    setup.renderer.destroy();
  }
});

test("T-22 transcript 40 列：用户消息含中文/emoji 时显示宽度不越界", async () => {
  const setup = await testRender(
    () => (
      <ThemeProvider initial="dark">
        <Transcript source={eventSource()} cwd="/repo" initialMessages={[{ role: "user", content: WIDE }]} />
      </ThemeProvider>
    ),
    { width: 40, height: 12 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("…"));
    const rendered = rows(setup.captureCharFrame());
    expect(rendered.length).toBeGreaterThan(0);
    for (const line of rendered) expect(displayWidth(line)).toBeLessThanOrEqual(40);
  } finally {
    setup.renderer.destroy();
  }
});
