import { expect, test } from "bun:test";
import { DIALOG_REGISTRY, dialogCommands, dialogsByCategory, findDialog, registeredDialogIds } from "./dialog-registry";
import { dialogCommandIds } from "./dialog-keymap";

test("对话框登记：id 唯一、分类完整、命令可解析", () => {
  const ids = registeredDialogIds();
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids).toContain("permission");
  expect(ids).toContain("command-palette");
  expect(findDialog("connect")?.title).toBe("连接 API");
  expect(findDialog("missing")).toBeUndefined();
  const categories = dialogsByCategory();
  const total = [...categories.values()].reduce((sum, list) => sum + list.length, 0);
  expect(total).toBe(DIALOG_REGISTRY.length);
  const known = new Set(dialogCommandIds());
  for (const command of dialogCommands()) {
    if (command.startsWith("dialog.") || command.startsWith("permission.")) {
      expect(known.has(command as never)).toBe(true);
    }
  }
});
