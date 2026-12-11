/**
 * 键位库接入 seam。
 *
 * 业务模块只依赖本文件导出的类型与能力，不直接 import 键位库。
 * 这里固定跨库边界：键位实例、层、命令、绑定与 Solid 适配。
 */
import type { CliRenderer, KeyEvent, Renderable } from "@opentui/core"
import type {
  ActiveBinding,
  ActiveKey,
  Binding,
  Command,
  CommandContext,
  CommandEntry,
  HostMetadata,
  HostPlatform,
  KeyAfterInputContext,
  KeyInputContext,
  KeyLike,
  KeySequencePart,
  KeyStrokeInput,
  Layer,
  NormalizedKeyStroke,
  RunCommandResult,
  StringifyOptions,
  KeymapEvent,
  KeymapHost,
} from "@opentui/keymap"
import { Keymap } from "@opentui/keymap"
import {
  registerBackspacePopsPendingSequence,
  registerCommaBindings,
  registerDefaultKeys,
  registerEnabledFields,
  registerEscapeClearsPendingSequence,
  registerLeader,
  registerMetadataFields,
  registerModBindings,
} from "@opentui/keymap/addons"
import { createDefaultOpenTuiKeymap, createOpenTuiKeymap } from "@opentui/keymap/opentui"
import {
  KeymapProvider as OpenTuiKeymapProvider,
  useBindings as useOpenTuiBindings,
  useKeymap as useOpenTuiKeymap,
  useKeymapSelector as useOpenTuiKeymapSelector,
} from "@opentui/keymap/solid"

export type SeamTarget = Renderable
export type SeamKeyEvent = KeyEvent
export type SeamKeymap = Keymap<SeamTarget, SeamKeyEvent>
export type SeamLayer = Layer<SeamTarget, SeamKeyEvent>
export type SeamCommand = Command<SeamTarget, SeamKeyEvent>
export type SeamBinding = Binding<SeamTarget, SeamKeyEvent>
export type SeamCommandContext = CommandContext<SeamTarget, SeamKeyEvent>
/** 内核模块使用的最小键位实例视图：不绑定具体宿主目标与事件实现。 */
export type KeymapLike = Keymap<any, any>

/** 创建带默认解析器的键位实例，并绑定到给定渲染器。 */
export function createSeamKeymap(renderer: CliRenderer): SeamKeymap {
  return createDefaultOpenTuiKeymap(renderer)
}

/** 创建不带默认解析器的空实例，供需要完全自控的嵌入式场景使用。 */
export function createEmptySeamKeymap(renderer: CliRenderer): SeamKeymap {
  return createOpenTuiKeymap(renderer)
}

export const KeymapProvider = OpenTuiKeymapProvider
export const useKeymap = useOpenTuiKeymap
export const useBindings = useOpenTuiBindings
export const useKeymapSelector = useOpenTuiKeymapSelector

/** 键位实例本体：业务模块经由 seam 构造，不直接接触键位库。 */
export { Keymap }

/** 默认解析器、字段与序列行为所需的通用插件。 */
export {
  registerBackspacePopsPendingSequence,
  registerCommaBindings,
  registerDefaultKeys,
  registerEnabledFields,
  registerEscapeClearsPendingSequence,
  registerLeader,
  registerMetadataFields,
  registerModBindings,
}

export type {
  ActiveBinding,
  ActiveKey,
  Binding,
  Command,
  CommandContext,
  CommandEntry,
  HostMetadata,
  HostPlatform,
  KeyAfterInputContext,
  KeyInputContext,
  KeyLike,
  KeymapEvent,
  KeymapHost,
  KeySequencePart,
  KeyStrokeInput,
  Layer,
  NormalizedKeyStroke,
  RunCommandResult,
  StringifyOptions,
}
