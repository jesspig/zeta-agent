/**
 * 命令面板词表：斜杠词表、宿主命令与内核命令按 id 去重合并。
 */
import type { Command } from "./command-palette";
import type { KeymapKernel } from "./keymap-kernel";
import type { SlashCommand } from "./slash";

interface PaletteDeps {
  readonly catalog: () => readonly SlashCommand[];
  readonly hostCommands?: readonly { readonly id: string; readonly title: string }[];
  readonly kernel: KeymapKernel;
}

export function buildPaletteCommands(deps: PaletteDeps): readonly Command[] {
  const rows: Command[] = deps.catalog().map((command) => ({
    id: command.name,
    title: `${command.name} — ${command.description ?? ""}`,
  }));
  const seen = new Set(rows.map((row) => row.id));
  for (const entry of deps.hostCommands ?? []) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    rows.push(entry);
  }
  for (const command of deps.kernel.commands.all()) {
    if (seen.has(command.id)) continue;
    seen.add(command.id);
    const shortcuts = deps.kernel.commands.shortcuts(command.id);
    rows.push({ id: command.id, title: command.title, ...(shortcuts.length > 0 ? { shortcuts } : {}) });
  }
  return rows;
}