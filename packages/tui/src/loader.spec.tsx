import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { Loader, SPINNER_FRAMES } from "./components/loader";

describe("T-08 动效：spinner", () => {
  test("spinner 帧序列：10 帧 braille", () => {
    expect(SPINNER_FRAMES).toEqual(["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]);
  });

  test("Loader 渲染初始 spinner 帧与标签", async () => {
    const setup = await testRender(() => <Loader label="加载中" />, { width: 40, height: 3 });
    try {
      await setup.waitForFrame((frame) => frame.includes("加载中"));
      const frame = setup.captureCharFrame();
      expect(frame).toContain("⠋");
      expect(frame).toContain("加载中");
    } finally {
      setup.renderer.destroy();
    }
  });

});
