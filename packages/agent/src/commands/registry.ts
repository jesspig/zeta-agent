/** 命令规格：仅由具备真实后端的调用方注册；空 handler 在注册时被拒绝。 */
export type CommandCategory = "model" | "session" | "export" | "runtime" | "custom";

export interface CommandSpec {
  readonly name: string;
  readonly description: string;
  readonly category: CommandCategory;
  readonly handler: (context: CommandContext) => void | Promise<void>;
}

export interface CommandContext {
  readonly name: string;
  readonly args: readonly string[];
  readonly raw: string;
}

export interface ParsedCommand {
  readonly name: string;
  readonly args: readonly string[];
  readonly raw: string;
}

export interface CommandResult {
  readonly ok: boolean;
  readonly name: string;
  readonly args: readonly string[];
  readonly error?: string;
}

export interface CommandRegistry {
  /** 解析并执行一条命令输入（以 / 开头）。 */
  execute(input: string): Promise<CommandResult>;
  /** 注册带后端实现的命令，返回幂等 disposer；可覆盖同名命令。 */
  register(spec: CommandSpec): () => void;
  /** 当前已注册的命令规格（空表起步，不含占位目录项）。 */
  list(): readonly CommandSpec[];
}

/** 解析斜杠命令：支持 `/name arg1 arg2` 与 `/name:arg1` 两种形式。 */
export function parseCommand(input: string): ParsedCommand | undefined {
  if (typeof input !== "string") return undefined;
  const trimmed = input.trim();
  if (!trimmed.startsWith("/")) return undefined;
  const body = trimmed.slice(1);
  let name: string;
  let rest: string;
  const colon = body.indexOf(":");
  if (colon >= 0) {
    name = body.slice(0, colon);
    rest = body.slice(colon + 1);
  } else {
    const space = body.search(/\s/);
    if (space < 0) {
      name = body;
      rest = "";
    } else {
      name = body.slice(0, space);
      rest = body.slice(space + 1);
    }
  }
  if (name.length === 0) return undefined;
  const args = rest.trim().length === 0 ? [] : rest.trim().split(/\s+/);
  return { name, args, raw: trimmed };
}

/** 创建统一命令注册表：只容纳真实注册的后端命令，不再预置空 handler 目录。 */
export function createCommandRegistry(): CommandRegistry {
  const specs = new Map<string, CommandSpec>();

  return {
    async execute(input) {
      const parsed = parseCommand(input);
      if (parsed === undefined) {
        return { ok: false, name: "", args: [], error: "INVALID_COMMAND" };
      }
      const spec = specs.get(parsed.name);
      if (spec === undefined) {
        return { ok: false, name: parsed.name, args: parsed.args, error: "UNKNOWN_COMMAND" };
      }
      await spec.handler({ name: parsed.name, args: parsed.args, raw: parsed.raw });
      return { ok: true, name: parsed.name, args: parsed.args };
    },
    register(spec) {
      if (typeof spec?.name !== "string" || spec.name.length === 0) {
        throw new Error("command.register: name required");
      }
      if (typeof spec.handler !== "function") {
        throw new Error("command.register: handler required");
      }
      specs.set(spec.name, spec);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        if (specs.get(spec.name) === spec) specs.delete(spec.name);
      };
    },
    list() {
      return [...specs.values()];
    },
  };
}
