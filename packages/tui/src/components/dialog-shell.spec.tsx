import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { SelectDialog } from "./selectors/selectors";

test("对话框壳：选择框居中呈现且标题与选项可见", async () => {
  const setup = await testRender(
    () => (
      <SelectDialog
        title="主题壳探针"
        options={[
          { value: "dark", label: "深色探针" },
          { value: "light", label: "浅色探针" },
        ]}
        onSelect={() => {}}
        onCancel={() => {}}
      />
    ),
    { width: 80, height: 24 },
  );
  try {
    await setup.waitForFrame((frame) => frame.includes("深色探针"));
    const frame = setup.captureCharFrame();
    const rows = frame.split("\n");
    const titleRow = rows.findIndex((line) => line.includes("主题壳探针"));
    expect(titleRow).toBeGreaterThanOrEqual(3);
    expect(titleRow).toBeLessThanOrEqual(12);
    expect(frame).toContain("浅色探针");
  } finally {
    setup.renderer.destroy();
  }
});

test("对话框壳：Esc 触发取消回调", async () => {
  let cancelled = false;
  const setup = await testRender(
    () => (
      <SelectDialog
        title="主题壳探针"
        options={[{ value: "dark", label: "深色探针" }]}
        onSelect={() => {}}
        onCancel={() => {
          cancelled = true;
        }}
      />
    ),
    { width: 80, height: 24 },
  );
  try {
    await setup.renderOnce();
    await setup.mockInput.pressKeys(["\x1b"], 30);
    await setup.waitForFrame(() => cancelled);
    expect(cancelled).toBe(true);
  } finally {
    setup.renderer.destroy();
  }
});
