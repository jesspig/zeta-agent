import { describe, expect, test } from "bun:test";
import { displayWidth } from "./display-width";
import { resolveKeymapConfig } from "./keymap-config";
import { createPasteRegistry } from "./paste";
import {
  PLATFORM_MATRIX,
  TITLE_LIMIT,
  clearTerminalTitleSequence,
  cjkWidthPolicy,
  createSuspendController,
  currentPlatform,
  defaultCopyMode,
  displayPlatformPath,
  exitTitleSequences,
  formatKeyHint,
  keyboardProtocolSequence,
  modifierLabel,
  mouseReportingEnabled,
  normalizePlatform,
  openExternalCommand,
  pastePathText,
  platformDefaults,
  platformDisplayName,
  platformKeyDefaults,
  resolveCopyMode,
  terminalTitleSequence,
  toHostPlatform,
  truncateTitle,
  type PlatformId,
} from "./platform";

const platforms: readonly PlatformId[] = ["windows", "macos", "linux"];

describe("T-41 平台归一化与命名", () => {
  test("process.platform 与别名归一到三平台", () => {
    expect(normalizePlatform("win32")).toBe("windows");
    expect(normalizePlatform("Windows")).toBe("windows");
    expect(normalizePlatform("darwin")).toBe("macos");
    expect(normalizePlatform("macos")).toBe("macos");
    expect(normalizePlatform("linux")).toBe("linux");
    expect(normalizePlatform(undefined)).toBe("linux");
    expect(platforms).toContain(currentPlatform());
    expect(platforms.map(platformDisplayName)).toEqual(["Windows", "macOS", "Linux"]);
    expect(platforms.map(toHostPlatform)).toEqual(["windows", "macos", "linux"]);
  });

  test("修饰键显示名：逻辑键位相同，只改称呼", () => {
    expect(modifierLabel("windows", "alt")).toBe("Alt");
    expect(modifierLabel("windows", "super")).toBe("Win");
    expect(modifierLabel("macos", "alt")).toBe("Option");
    expect(modifierLabel("macos", "super")).toBe("Command");
    expect(modifierLabel("linux", "alt")).toBe("Alt");
    expect(modifierLabel("linux", "super")).toBe("Super");
    expect(platforms.map((platform) => modifierLabel(platform, "ctrl"))).toEqual(["Ctrl", "Ctrl", "Ctrl"]);
    expect(platforms.map((platform) => modifierLabel(platform, "shift"))).toEqual(["Shift", "Shift", "Shift"]);
  });

  test("同一物理按键在三平台触发同一命令；提示显示本平台名称", () => {
    for (const platform of platforms) {
      const resolved = resolveKeymapConfig({ bindings: platformKeyDefaults(platform).bindings });
      const palette = resolved.bindings.filter((binding) => binding.commandId === "palette.show");
      expect(palette).toHaveLength(1);
      expect(palette[0]?.commandId).toBe("palette.show");
      expect(resolved.bindings.every((binding) => typeof binding.commandId === "string" && binding.commandId.length > 0)).toBe(true);
    }
    expect(formatKeyHint("windows", "super+p")).toBe("Win+P");
    expect(formatKeyHint("macos", "super+p")).toBe("Command+P");
    expect(formatKeyHint("linux", "super+p")).toBe("Super+P");
    expect(formatKeyHint("macos", "meta+enter")).toBe("Option+Enter");
    expect(formatKeyHint("windows", "ctrl+shift+c")).toBe("Ctrl+Shift+C");
  });
});

describe("T-41 平台默认与禁用项", () => {
  test("Windows 禁用挂起，其余平台绑定 ctrl+z", () => {
    const windows = platformKeyDefaults("windows");
    expect(windows.disabled).toContain("app.suspend");
    expect(windows.bindings["app.suspend"]).toBeUndefined();
    for (const platform of ["macos", "linux"] as const) {
      const defaults = platformKeyDefaults(platform);
      expect(defaults.disabled).not.toContain("app.suspend");
      expect(defaults.bindings["app.suspend"]).toBe("ctrl+z");
    }
  });

  test("挂起控制器：Windows 无效果且不报错，POSIX 发送 SIGTSTP", () => {
    const signals: string[] = [];
    const windows = createSuspendController("windows", (signal) => signals.push(signal));
    expect(windows.available()).toBe(false);
    expect(windows.suspend()).toBe(false);
    expect(signals).toEqual([]);
    for (const platform of ["macos", "linux"] as const) {
      const controller = createSuspendController(platform, (signal) => signals.push(signal));
      expect(controller.available()).toBe(true);
      expect(controller.suspend()).toBe(true);
    }
    expect(signals).toEqual(["SIGTSTP", "SIGTSTP"]);
  });

  test("复制默认方式：Windows 手动，其余选中即复制；可配置覆盖", () => {
    expect(defaultCopyMode("windows")).toBe("manual");
    expect(defaultCopyMode("macos")).toBe("selection");
    expect(defaultCopyMode("linux")).toBe("selection");
    expect(resolveCopyMode("windows", "selection")).toBe("selection");
    expect(resolveCopyMode("linux", "manual")).toBe("manual");
    expect(platformKeyDefaults("macos").bindings["copy.selection"]).toBe("super+c");
    expect(platformKeyDefaults("windows").bindings["copy.selection"]).toBe("ctrl+shift+c");
    expect(platformKeyDefaults("macos", { copyMode: "manual" }).bindings["copy.selection"]).toBe("ctrl+shift+c");
  });

  test("鼠标上报默认开启，可配置关闭；现代键盘协议三平台都尝试", () => {
    expect(mouseReportingEnabled()).toBe(true);
    expect(mouseReportingEnabled(false)).toBe(false);
    for (const platform of platforms) {
      expect(platformDefaults(platform).mouseReporting).toBe(true);
      expect(platformDefaults(platform).modernKeyboardProtocol).toBe(true);
      expect(platformDefaults(platform).terminalTitle).toBe(true);
    }
  });

  test("现代键盘协议：Windows 额外请求松开事件", () => {
    expect(keyboardProtocolSequence("windows", true)).toBe("\x1b[>3u");
    expect(keyboardProtocolSequence("macos", true)).toBe("\x1b[>1u");
    expect(keyboardProtocolSequence("linux", true)).toBe("\x1b[>1u");
    for (const platform of platforms) expect(keyboardProtocolSequence(platform, false)).toBe("\x1b[<u");
  });
});

describe("T-41 宽度、路径与粘贴", () => {
  test("CJK 与宽字符在三平台的行宽一致：宽 2、组合 0、歧义 1", () => {
    for (const platform of platforms) {
      expect(cjkWidthPolicy(platform)).toEqual({ wide: 2, combining: 0, ambiguous: 1 });
      expect(displayWidth("中文")).toBe(4);
      expect(displayWidth("a")).toBe(1);
      expect(displayWidth("e\u0301")).toBe(1);
      expect(displayWidth("·")).toBe(1);
    }
  });

  test("路径显示按平台规范化：Windows 盘符反斜杠，POSIX 斜杠", () => {
    expect(displayPlatformPath("windows", "C:/Users/名/file.txt")).toBe("C:\\Users\\名\\file.txt");
    expect(displayPlatformPath("macos", "/Users/名/file.txt")).toBe("/Users/名/file.txt");
    expect(displayPlatformPath("linux", "/tmp\\a\\b")).toBe("/tmp/a/b");
  });

  test("粘贴路径：Windows 保留反斜杠不当作转义；POSIX 转义特殊字符", () => {
    expect(pastePathText("windows", "C:\\Users\\name\\file.txt")).toBe("C:\\Users\\name\\file.txt");
    expect(pastePathText("windows", "C:\\Users\\a b\\file.txt")).toBe('"C:\\Users\\a b\\file.txt"');
    expect(pastePathText("macos", "/tmp/a b")).toBe("/tmp/a\\ b");
    expect(pastePathText("linux", "/tmp/a b")).toBe("/tmp/a\\ b");
  });

  test("多行粘贴换行统一为 LF（三平台一致）", () => {
    for (const platform of platforms) {
      void platform;
      const registry = createPasteRegistry();
      const result = registry.insert("a\r\nb");
      expect(result.kind).toBe("text");
      expect(result.text).toBe("a\nb");
    }
  });
});

describe("T-41 标题、外链与矩阵", () => {
  test("终端标题：截断 40 字符，设置与清空；关闭功能不更新", () => {
    const long = "标".repeat(60);
    expect([...truncateTitle(long)]).toHaveLength(TITLE_LIMIT);
    expect(TITLE_LIMIT).toBe(40);
    const sequence = terminalTitleSequence("windows", "会话标题");
    expect(sequence).toContain("会话标题");
    expect(sequence.startsWith("\x1b]0;")).toBe(true);
    expect(terminalTitleSequence("linux", "x", { enabled: false })).toBe("");
    expect(terminalTitleSequence("linux", "a\u0007b")).not.toContain("\u0007");
    expect(clearTerminalTitleSequence()).toBe("\x1b]0;\x1b\\");
    expect(exitTitleSequences("windows")).toHaveLength(1);
    expect(exitTitleSequences("macos")).toHaveLength(1);
    expect(exitTitleSequences("linux")).toHaveLength(2);
  });

  test("打开外部链接：各平台命令，拒绝非 http/https", () => {
    expect(openExternalCommand("windows", "https://example.com/a")).toEqual({
      command: "cmd",
      args: ["/c", "start", "", "https://example.com/a"],
    });
    expect(openExternalCommand("macos", "https://example.com")).toEqual({ command: "open", args: ["https://example.com"] });
    expect(openExternalCommand("linux", "http://example.com")).toEqual({ command: "xdg-open", args: ["http://example.com"] });
    expect(() => openExternalCommand("linux", "javascript:alert(1)")).toThrow();
    expect(() => openExternalCommand("linux", "not a url")).toThrow();
  });

  test("平台差异表无空白项；差异行必须写理由", () => {
    expect(PLATFORM_MATRIX.length).toBeGreaterThanOrEqual(15);
    const capabilities = new Set<string>();
    for (const row of PLATFORM_MATRIX) {
      expect(capabilities.has(row.capability)).toBe(false);
      capabilities.add(row.capability);
      expect(row.windows.trim().length).toBeGreaterThan(0);
      expect(row.macos.trim().length).toBeGreaterThan(0);
      expect(row.linux.trim().length).toBeGreaterThan(0);
      if (row.verdict === "different") expect((row.reason ?? "").trim().length).toBeGreaterThan(0);
      if (row.verdict === "same") expect(row.reason).toBeUndefined();
      expect(["same", "different"]).toContain(row.verdict);
    }
    expect(capabilities).toContain("挂起与恢复");
    expect(capabilities).toContain("CJK 与宽字符");
    expect(capabilities).toContain("终端标题");
    expect(capabilities).toContain("粘贴");
    expect(capabilities).toContain("鼠标上报");
    expect(capabilities).toContain("修饰键命名");
  });
});
