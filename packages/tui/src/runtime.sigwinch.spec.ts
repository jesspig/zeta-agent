import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { subscribeHostResize } from "./runtime";


test("T-18 多实例订阅/退订：listener 数量精确恢复到基线，无残留", () => {
  const before = process.listenerCount("SIGWINCH");
  const offFirst = subscribeHostResize(() => {});
  expect(process.listenerCount("SIGWINCH")).toBe(before + 1);
  const offSecond = subscribeHostResize(() => {});
  expect(process.listenerCount("SIGWINCH")).toBe(before + 2);

  offFirst();
  expect(process.listenerCount("SIGWINCH")).toBe(before + 1);
  offSecond();
  expect(process.listenerCount("SIGWINCH")).toBe(before);

  offFirst();
  expect(process.listenerCount("SIGWINCH")).toBe(before);
});

test("T-18 resize 上报使用订阅时的 stdout 尺寸（宿主 PTY 尺寸路径）", () => {
  const samples: Array<number | undefined>[] = [];
  const off = subscribeHostResize((width, height) => samples.push([width, height]));
  try {
    process.emit("SIGWINCH");
    expect(samples).toHaveLength(1);
    expect(samples[0]?.[0]).toBe(process.stdout.columns);
    expect(samples[0]?.[1]).toBe(process.stdout.rows);
  } finally {
    off();
  }
  process.emit("SIGWINCH");
  expect(samples).toHaveLength(1);
});

test("T-18 静态守护：renderTui 经 subscribeHostResize 订阅并在 cleanup 退订", () => {
  const source = readFileSync(new URL("./runtime.tsx", import.meta.url), "utf8");
  expect(source.includes("const offHostResize = subscribeHostResize(reportResize);")).toBe(true);
  expect(source.includes("offHostResize();")).toBe(true);
  expect(/process\.on\(\s*["']SIGWINCH["']\s*,\s*\(\)/.test(source)).toBe(false);
  expect(/process\.off\(\s*["']SIGWINCH["']\s*,\s*reportResizeFromRenderer\s*\)/.test(source)).toBe(false);
});
