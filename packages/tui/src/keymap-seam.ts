/**
 * 键位库接入 seam。
 *
 * 业务模块只依赖本文件导出的类型与能力，不直接 import 键位库。
 * 这里固定跨库边界：键位实例、层、命令、绑定与 Solid 适配。
 */
import type { CliRenderer, KeyEvent, Renderable } from "@opentui/core"
import type { Binding, Command, CommandContext, Layer } from "@opentui/keymap"
import { Keymap } from "@opentui/keymap"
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
