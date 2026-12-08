import { describe, expect, test } from "bun:test";
import {
  atLeastWidth,
  displayWidth,
  graphemeDisplayWidth,
  padToWidth,
  takeWidth,
  truncateRuns,
  truncateToWidth,
} from "./display-width";

describe("T-22 终端显示宽度（CJK/emoji/组合符）", () => {
  test("CJK 与全角按 2 列，ASCII 按 1 列，组合符不占列", () => {
    expect(displayWidth("hello")).toBe(5);
    expect(displayWidth("你好世界")).toBe(8);
    expect(displayWidth("ＡＢ")).toBe(4);
    expect(displayWidth("é")).toBe(1);
    expect(graphemeDisplayWidth("👍🏽")).toBe(2);
  });

  test("宽度下限收敛：默认不低于 1，可显式提高最小值", () => {
    expect(atLeastWidth(0)).toBe(1);
    expect(atLeastWidth(80)).toBe(80);
    expect(atLeastWidth(5, 20)).toBe(20);
  });

  test("emoji 组合、肤色、keycap 与旗帜按字素簇整体计 2 列", () => {
    expect(displayWidth("a👍🏽b")).toBe(4);
    expect(displayWidth("1️⃣")).toBe(2);
    expect(displayWidth("🇨🇳")).toBe(2);
    expect(displayWidth("👨‍👩‍👧")).toBe(2);
    expect(displayWidth("❤️")).toBe(2);
  });

  test("截断按显示列且不切断字素簇，省略号计入总宽", () => {
    expect(takeWidth("你好世界abc", 5)).toBe("你好");
    expect(truncateToWidth("你好世界abc", 6)).toBe("你好…");
    expect(displayWidth(truncateToWidth("你好世界abc", 6))).toBeLessThanOrEqual(6);
    expect(truncateToWidth("a👍🏽bc", 3)).toBe("a…");
    expect(truncateToWidth("abc", 10)).toBe("abc");
    expect(padToWidth("你好", 5)).toBe("你好 ");
  });

  test("样式 run 逐段截断后总宽不越界，并标记确实丢字", () => {
    const runs = [
      { text: "你好世界", token: "text" },
      { text: "abc", token: "accent" },
    ];
    const fitted = truncateRuns(runs, 5);
    expect(fitted.truncated).toBe(true);
    expect(displayWidth(fitted.runs.map((run) => run.text).join(""))).toBeLessThanOrEqual(5);
    expect(fitted.runs[0]?.text).toBe("你好");
    expect(fitted.runs[1]?.text).toBe("a");
    expect(truncateRuns(runs, 20).truncated).toBe(false);
  });
});
