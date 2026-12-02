import { createContext, defineComponent, type Context } from "@zeta-agent/framework";
import { createPluginRegistry, type PluginRegistry } from "@zeta-agent/agent-framework";
import {
  LOADOUT_REGISTRY_KEY,
  PLUGIN_CONTRIBUTION_KEYS,
  SECTION_REGISTRY_KEY,
  SERVICE_REGISTRY_KEY,
  TASK_REGISTRY_KEY,
  TOOL_REGISTRY_KEY,
  WRAP_REGISTRY_KEY,
} from "@zeta-agent/agent-framework/plugins/keys";

/** 只读视图：公共 getter 需要的 get/keys/values 全部来自 committed registry 快照。 */
export interface RegistryView<T> {
  get(name: string): T | undefined;
  keys(): readonly string[];
  values(): readonly T[];
}

export function registryView<T>(registry: PluginRegistry<T>, realm: symbol): RegistryView<T> {
  return {
    get: (name) => registry.resolve(name, realm),
    keys: () => registry.snapshot(realm).map((slot) => slot.name),
    values: () => registry.snapshot(realm).map((slot) => slot.value),
  };
}

/**
 * 每个 Agent 一个独立 framework Context：六类插件贡献注册表由 coeffect 提供方拥有，
 * 不再是 facade 自建的裸 Map。写入仍经 PluginRegistry 的 realm/order/required 语义。
 */
export function createContributionContext(realm: symbol) {
  const context: Context = createContext({ uid: "zeta:agent:contribution-registries" });
  const section = createPluginRegistry<{ readonly text: string }>({ defaultRealm: realm });
  const wrap = createPluginRegistry<unknown>({ defaultRealm: realm });
  const task = createPluginRegistry<unknown>({ defaultRealm: realm });
  const service = createPluginRegistry<unknown>({ defaultRealm: realm });
  const tool = createPluginRegistry<unknown>({ defaultRealm: realm });
  const loadout = createPluginRegistry<{ readonly tool: unknown; readonly dispose: () => void }>({ defaultRealm: realm });
  const component = defineComponent({
    name: "zeta:agent:contribution-registries",
    version: "1",
    provide: PLUGIN_CONTRIBUTION_KEYS as any,
    apply: (ctx) => {
      const stops = [
        ctx.provide(SECTION_REGISTRY_KEY, section as any),
        ctx.provide(WRAP_REGISTRY_KEY, wrap),
        ctx.provide(TASK_REGISTRY_KEY, task),
        ctx.provide(SERVICE_REGISTRY_KEY, service),
        ctx.provide(TOOL_REGISTRY_KEY, tool),
        ctx.provide(LOADOUT_REGISTRY_KEY, loadout),
      ];
      return () => { for (const stop of [...stops].reverse()) stop(); };
    },
  });
  const fiber = context.use(component);
  return {
    context,
    fiber,
    realm,
    registries: { section, wrap, task, service, tool, loadout },
    views: {
      section: registryView(section, realm),
      wrap: registryView(wrap, realm),
      task: registryView(task, realm),
      service: registryView(service, realm),
      tool: registryView(tool, realm),
      loadout: {
        get: (name: string) => loadout.resolve(name, realm)?.tool,
        keys: () => loadout.snapshot(realm).map((slot) => slot.name),
        values: () => loadout.snapshot(realm).map((slot) => slot.value.tool),
      },
    },
  };
}

export type ContributionContext = ReturnType<typeof createContributionContext>;
