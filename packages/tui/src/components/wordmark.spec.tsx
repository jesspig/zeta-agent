import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { Wordmark } from "./wordmark";

function nonEmptyRows(frame: string): number {
  return frame.split("\n").filter((line) => line.trim().length > 0).length;
}

async function renderWordmark(width: number, height: number): Promise<string> {
  const setup = await testRender(() => <Wordmark />, { width, height });
  try {
    await setup.renderOnce();
    return setup.captureCharFrame();
  } finally {
    setup.renderer.destroy();
  }
}

test("字标三档：宽 ≥44 双段并排占七行", async () => {
  const frame = await renderWordmark(60, 20);
  expect(frame).toContain("█");
  expect(nonEmptyRows(frame)).toBe(7);
});

test("字标三档：宽 22–43 上下叠排占十四行", async () => {
  const frame = await renderWordmark(30, 24);
  expect(frame).toContain("█");
  expect(nonEmptyRows(frame)).toBe(14);
});

test("字标三档：宽小于 22 只显后段七行", async () => {
  const frame = await renderWordmark(18, 20);
  expect(frame).toContain("█");
  expect(nonEmptyRows(frame)).toBe(7);
});

test("字标三档：高小于 12 隐藏", async () => {
  const frame = await renderWordmark(60, 10);
  expect(frame).not.toContain("█");
});
