import type { AgentTool } from "../types";
import type { PluginTool } from "../plugins/types";

export function fromPluginTool<P>(plugin: PluginTool<P>): AgentTool<P> {
  return {
    name: plugin.name,
    ...(plugin.description === undefined ? {} : { label: plugin.description }),
    ...(plugin.outputSchema === undefined ? {} : { outputSchema: plugin.outputSchema as object }),
    execute: plugin.execute,
  };
}
