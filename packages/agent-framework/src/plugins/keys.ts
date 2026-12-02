import { defineKey } from "@zeta-agent/framework";
import type { PluginRegistry } from "./registry";

/** 插件贡献注册表的单一 coeffect 键：每类贡献只有一个宿主拥有的注册中心。 */
export const SECTION_REGISTRY_KEY = defineKey<PluginRegistry<{ readonly text: string }>>("@zeta-agent/plugins", "section-registry");
export const WRAP_REGISTRY_KEY = defineKey<PluginRegistry<unknown>>("@zeta-agent/plugins", "wrap-registry");
export const TASK_REGISTRY_KEY = defineKey<PluginRegistry<unknown>>("@zeta-agent/plugins", "task-registry");
export const SERVICE_REGISTRY_KEY = defineKey<PluginRegistry<unknown>>("@zeta-agent/plugins", "service-registry");
export const TOOL_REGISTRY_KEY = defineKey<PluginRegistry<unknown>>("@zeta-agent/plugins", "tool-registry");
export const LOADOUT_REGISTRY_KEY = defineKey<PluginRegistry<unknown>>("@zeta-agent/plugins", "loadout-registry");

export const PLUGIN_CONTRIBUTION_KEYS = [
  SECTION_REGISTRY_KEY,
  WRAP_REGISTRY_KEY,
  TASK_REGISTRY_KEY,
  SERVICE_REGISTRY_KEY,
  TOOL_REGISTRY_KEY,
  LOADOUT_REGISTRY_KEY,
] as const;
