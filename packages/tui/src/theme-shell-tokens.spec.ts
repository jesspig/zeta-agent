import { expect, test } from "bun:test";
import { createThemeRegistry } from "./theme";
import { SEMANTIC_TOKENS } from "./theme-generator";

const NEW_TOKENS = [
  "bgRaised",
  "bgAction",
  "bgActionHover",
  "bgActionSelected",
  "borderStrong",
  "syntaxComment",
] as const;

test("外壳令牌：新增六槽位在三套主题中全部解析为六位十六进制色", () => {
  const registry = createThemeRegistry();
  for (const name of ["dark", "light", "system"] as const) {
    const theme = registry.theme(name);
    for (const token of NEW_TOKENS) {
      expect(theme.color(token)).toMatch(/^#[0-9a-fA-F]{6}$/);
    }
  }
});

test("外壳令牌：全部语义令牌在三套主题中无缺省灰回退且总数不超保真上限", () => {
  const registry = createThemeRegistry();
  expect(SEMANTIC_TOKENS.length).toBeLessThanOrEqual(100);
  for (const name of ["dark", "light", "system"] as const) {
    const theme = registry.theme(name);
    for (const token of SEMANTIC_TOKENS) {
      expect(theme.color(token)).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(theme.color(token)).not.toBe("#808080");
    }
  }
});

test("外壳令牌：抬升背景明暗有别且动作三态互不相同", () => {
  const registry = createThemeRegistry();
  const dark = registry.theme("dark");
  const light = registry.theme("light");
  expect(dark.color("bgRaised")).not.toBe(light.color("bgRaised"));
  const actionStates = new Set([
    dark.color("bgAction"),
    dark.color("bgActionHover"),
    dark.color("bgActionSelected"),
  ]);
  expect(actionStates.size).toBe(3);
});
