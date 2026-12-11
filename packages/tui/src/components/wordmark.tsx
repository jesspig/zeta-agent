import { For, Show } from "solid-js";
import { TextAttributes } from "@opentui/core";
import { useTerminalDimensions } from "@opentui/solid";
import { useTheme } from "../theme-context";

/**
 * 品牌字标：按既定图案排布的方块字形（# 为方块单元，七行高、每字八列），按宽度分三档组合。
 * 宽 ≥44：左右双段并排；宽 22–43：上下叠排；宽小于 22：只显后段；高小于 12：隐藏。
 * 图案由全空分隔列切分为四个等宽字块，双段拼接后与原图案逐列一致。
 */
const GLYPHS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  z: ["########", "     ## ", "    ##  ", "   ##   ", "  ##    ", " ##     ", "########"],
  e: ["########", "##      ", "##      ", "######  ", "##      ", "##      ", "########"],
  t: ["########", "   ##   ", "   ##   ", "   ##   ", "   ##   ", "   ##   ", "   ##   "],
  a: ["   ###   ", "  ## ##  ", " ##   ## ", "#########", "##     ##", "##     ##", "##     ##"],
});

function segmentRows(word: string): readonly string[] {
  const letters = [...word].map((ch) => GLYPHS[ch] ?? GLYPHS.z!);
  return letters[0]!.map((_, row) => letters.map((glyph) => glyph[row]!).join(" "));
}

function GlyphRow(props: { readonly row: string; readonly fg: string; readonly bold: boolean }) {
  return (
    <box flexDirection="row" height={1}>
      <For each={[...props.row]}>
        {(cell) => (
          <text fg={props.fg} attributes={props.bold ? TextAttributes.BOLD : undefined}>
            {cell === "#" ? "█" : " "}
          </text>
        )}
      </For>
    </box>
  );
}

export function Wordmark() {
  const theme = useTheme();
  const dimensions = useTerminalDimensions();
  const left = segmentRows("ze");
  const right = segmentRows("ta");
  const tier = () => {
    const { width, height } = dimensions();
    if (height < 12) return "hidden";
    if (width >= 44) return "both";
    if (width >= 22) return "stacked";
    return "right";
  };
  return (
    <Show when={tier() !== "hidden"} fallback={<box height={0} />}>
      <Show when={tier() === "both"}>
        {( ) => (
          <box flexDirection="column">
            <For each={left}>
              {(row, index) => (
                <box flexDirection="row" height={1}>
                  <GlyphRow row={row} fg={theme.color("muted")} bold={false} />
                  <text> </text>
                  <GlyphRow row={right[index()]!} fg={theme.color("accent")} bold={true} />
                </box>
              )}
            </For>
          </box>
        )}
      </Show>
      <Show when={tier() === "stacked"}>
        {() => (
          <box flexDirection="column">
            <For each={left}>{(row) => <GlyphRow row={row} fg={theme.color("muted")} bold={false} />}</For>
            <For each={right}>{(row) => <GlyphRow row={row} fg={theme.color("accent")} bold={true} />}</For>
          </box>
        )}
      </Show>
      <Show when={tier() === "right"}>
        {() => (
          <box flexDirection="column">
            <For each={right}>{(row) => <GlyphRow row={row} fg={theme.color("accent")} bold={true} />}</For>
          </box>
        )}
      </Show>
    </Show>
  );
}
