/**
 * 统一工具契约的兼容投影（T-20 步骤 2）：PluginTool / ToolDescriptor 不再各自
 * 分裂语义——同名字段（name/execute/prepareArguments/executionMode）语义对齐，
 * 投影只做形状搬运。
 *
 * 语义差异如实声明（不强行投影）：
 * - AgentTool.outputSchema 是「机器可读输出形状（不发给模型）」，而
 *   ToolDescriptor.outputSchema 是「输出字段约束（字段名列表）」——用途不同，
 *   互不投影；
 * - PluginTool 的执行天然经隔离子进程 IPC（T-13），无 onUpdate 通道；
 *   executeDetailed 只在宿主进程内工具上承载契约签名。
 */
import type { AgentTool } from "../types";
import type { PluginTool } from "../plugins/types";

/** PluginTool → AgentTool 兼容投影：已发布插件零改造接入统一契约。 */
export function fromPluginTool<P>(plugin: PluginTool<P>): AgentTool<P> {
  return {
    name: plugin.name,
    ...(plugin.description === undefined ? {} : { label: plugin.description }),
    ...(plugin.outputSchema === undefined ? {} : { outputSchema: plugin.outputSchema as object }),
    execute: plugin.execute,
  };
}
