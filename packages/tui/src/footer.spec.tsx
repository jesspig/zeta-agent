import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { contextBudget, renderHudPanel } from "./hud";
import { createOscReporter, oscSequence } from "./osc";
import { FooterView, abbreviateFooterPath } from "./components/footer";
import { resolveDualMode } from "./dual-mode";

describe("路径简略显示", () => {
  test("长路径只保留结尾三段，家目录保留 ~ 与末尾两段，短路径原样", () => {
    expect(abbreviateFooterPath("C:\\Users\\jesspig\\Documents\\Projects\\VibeCoding\\zeta-agent")).toBe(
      "…/Projects/VibeCoding/zeta-agent",
    );
    expect(abbreviateFooterPath("~/a/b/c/d")).toBe("~/c/d");
    expect(abbreviateFooterPath("~/project")).toBe("~/project");
    expect(abbreviateFooterPath("本地会话")).toBe("本地会话");
  });
});

describe("T-12 状态栏/hud/OSC", () => {
  test("footer 显示模型/状态/上下文预算字段", async () => {
    const setup = await testRender(
      () => (
        <FooterView
          model="gpt-4"
          status="streaming"
          budget={contextBudget(70, 100)}
        />
      ),
      { width: 60, height: 3 },
    );
    try {
      await setup.waitForFrame((frame) => frame.includes("70%"));
      const frame = setup.captureCharFrame();
      // 工作状态由输入框顶边承载，页脚不再重复显示 streaming。
      expect(frame).not.toContain("streaming");
      expect(frame).toContain("70%");
      // 高保真模式下模型身份由编辑器元信息行承载，页脚不再重复显示模型名。
      expect(frame).not.toContain("gpt-4");
    } finally {
      setup.renderer.destroy();
    }
  });

  test("hud 面板接入预算条", () => {
    const budget = contextBudget(90, 100);
    expect(budget.level).toBe("critical");
    expect(renderHudPanel(budget)).toContain("CTX 90/100");
  });

  test("OSC 7501/9;4 上报调用可 spy", () => {
    const writes: string[] = [];
    const reporter = createOscReporter((sequence) => writes.push(sequence));
    reporter.reportProgress(42);
    reporter.reportStatus("working");
    expect(writes.some((write) => write.includes("7501"))).toBe(true);
    expect(writes.some((write) => write.includes("9;4"))).toBe(true);
    expect(oscSequence("progress", 50)).toContain("\x1b]7501");
  });

  test("O-12 双模式：regular 保留 scrollback，fullscreen 用 alt-screen", () => {
    const regular = resolveDualMode("regular");
    expect(regular.screenMode).toBe("main-screen");
    expect(regular.preservesScrollback).toBe(true);
    const fullscreen = resolveDualMode("fullscreen");
    expect(fullscreen.screenMode).toBe("alternate-screen");
    expect(fullscreen.preservesScrollback).toBe(false);
  });
});
