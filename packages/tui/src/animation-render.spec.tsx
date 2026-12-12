import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { Loader } from "./components/loader";

test("T-39 关闭动画时 Loader 显示静态省略号且保留文字", async () => {
  const setup = await testRender(() => <Loader label="加载中" animations={false} />, { width: 40, height: 3 });
  try {
    await setup.waitForFrame((frame) => frame.includes("加载中"));
    const frame = setup.captureCharFrame();
    expect(frame).toContain("…");
    expect(frame).toContain("加载中");
  } finally {
    setup.renderer.destroy();
  }
});
