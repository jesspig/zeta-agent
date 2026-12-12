import { fuzzyScore } from "./completion";

export interface SlashCommand {
  readonly name: string;
  readonly description?: string;
  readonly argumentHint?: string;
  /** 等价别名；补全列表为每个别名单独成行。 */
  readonly aliases?: readonly string[];
}

export interface SlashQuery {
  readonly prefix: string;
}

export function slashQuery(text: string): SlashQuery | null {
  if (text.length === 0 || !text.startsWith("/")) return null;
  if (text.includes("\n")) return null;
  if (/\s/.test(text)) return null;
  if (text.slice(1).includes("/")) return null;
  return { prefix: text.slice(1) };
}

export function filterSlashCommands(
  commands: readonly SlashCommand[],
  prefix: string,
): readonly SlashCommand[] {
  const query = prefix.toLowerCase();
  if (query.length === 0) return commands;
  return commands
    .map((command) => ({
      command,
      score: fuzzyScore(query, command.name.toLowerCase()),
    }))
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => b.score - a.score || a.command.name.localeCompare(b.command.name))
    .map((entry) => entry.command);
}

export function applySlashCommand(item: Pick<SlashCommand, "name">): string {
  return `/${item.name} `;
}

export function slashCommandLabel(command: SlashCommand): string {
  return `/${command.name}`;
}

export function slashCommandDescription(command: SlashCommand): string | undefined {
  const hint = command.argumentHint;
  const description = command.description ?? "";
  if (hint !== undefined && hint.length > 0) {
    return description.length > 0 ? `${hint} — ${description}` : hint;
  }
  return description.length > 0 ? description : undefined;
}
