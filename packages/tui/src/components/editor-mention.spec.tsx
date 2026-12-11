import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { ZetaEditor } from "./editor";

test("@ 补全：输入触发文件候选，Tab 应用路径引用", async () => {
  const setup = await testRender(
    () => (
      <ZetaEditor
        fileSearch={async () => [
          { path: "src/probe-file.ts", kind: "file" as const },
          { path: "src", kind: "directory" as const },
        ]}
        onSubmit={() => {}}
      />
    ),
    { width: 80, height: 20 },
  );
  try {
    await setup.renderOnce();
    setup.mockInput.typeText("look @pro");
    await setup.waitForFrame((frame) => frame.includes("@src/probe-file.ts"));
    expect(setup.captureCharFrame()).toContain("文件");
    setup.mockInput.pressKey("tab" as never);
    await setup.waitForFrame((frame) => frame.includes("@src/probe-file.ts "));
    expect(setup.captureCharFrame()).toContain("@src/probe-file.ts");
  } finally {
    setup.renderer.destroy();
  }
});

test("@ 补全：未注入文件搜索时触发但候选为空且不崩溃", async () => {
  const setup = await testRender(() => <ZetaEditor onSubmit={() => {}} />, { width: 80, height: 20 });
  try {
    await setup.renderOnce();
    setup.mockInput.typeText("look @pro");
    await setup.waitForFrame((frame) => frame.includes("@pro"));
    expect(setup.captureCharFrame()).toContain("@pro");
    expect(setup.captureCharFrame()).not.toContain("src/probe-file.ts");
  } finally {
    setup.renderer.destroy();
  }
});
