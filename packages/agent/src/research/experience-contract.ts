/**
 * ExperienceStore 契约统一（T-32 / IF-22，observability.md §7 SE-M3）。
 *
 * 文档契约 query() 返回 AsyncIterable<Evidence>，而既有实现/消费者用数组 .map()。
 * 兼容方案：新增 queryAsync()（AsyncIterable 流式检索）与 experienceKey coeffect，
 * 保留 query() 数组结果——旧调用零回归，新契约可 import 可测。
 *
 * 两类压缩区分（SE-M2）：对话上下文可压；evidence store 禁止有损摘要——
 * queryAsync 逐条原样 yield（不截断 trace、不摘要），RedactorPlugin 只脱敏不裁剪。
 */
import { defineKey, type CoeffectKey } from "@zeta-agent/framework";
import type {
  ExperienceEntry,
  ExperienceQuery,
  ExperienceQueryWithTransfer,
  ExperienceStore,
  ScopedExperienceLibrary,
} from "./experience";

/** 经验库 coeffect key：ctx.set(experienceKey, store) 旁路注入，不进 Σ。 */
export const experienceKey: CoeffectKey<ExperienceStore> = defineKey<ExperienceStore>("@zeta-agent/research", "experience");
/** scoped library key（按 realm/domain/mode 隔离的只读视图）。 */
export const experienceLibraryKey: CoeffectKey<ScopedExperienceLibrary> = defineKey<ScopedExperienceLibrary>("@zeta-agent/research", "experience-library");

/** 契约查询选项：kind 收窄为文档三类 + 旧 kind 字符串兼容。 */
export type ContractQueryKind = "code" | "score" | "trace" | (string & {});

export interface ContractQuery {
  readonly candidate?: string;
  readonly kind?: ContractQueryKind;
  readonly regex?: string;
}

/** 把数组 query 适配为 AsyncIterable（旧 store 无需改造即可满足新契约）。 */
export function queryAsync(store: ExperienceStore, criteria: ContractQuery): AsyncIterable<ExperienceEntry> {
  const legacy: ExperienceQuery = {
    ...(criteria.candidate === undefined ? {} : { candidate: criteria.candidate }),
    ...(criteria.kind === undefined ? {} : { kind: criteria.kind }),
    ...(criteria.regex === undefined ? {} : { regex: criteria.regex }),
  };
  const results = store.query(legacy);
  return (async function* () {
    for (const entry of results) {
      // 原样 yield：不做有损摘要（SE-M2 evidence 禁止压缩）。
      yield entry;
    }
  })();
}

/** scoped library 的 AsyncIterable 适配（保留 transferable/before 等既有筛选语义）。 */
export function queryLibraryAsync(
  library: ScopedExperienceLibrary,
  criteria: ExperienceQueryWithTransfer
): AsyncIterable<ExperienceEntry> {
  const results = library.query(criteria);
  return (async function* () {
    for (const entry of results) yield entry;
  })();
}

/** 契约层 diff 投影：既有 ExperienceDiff 已含 a/b/scoreDelta/codeChanged。 */
export function contractDiff(library: ScopedExperienceLibrary, a: string, b: string): {
  readonly a: string;
  readonly b: string;
  readonly code: string;
  readonly result: string;
} {
  const diff = library.diff(a, b);
  const left = library.get(a);
  const right = library.get(b);
  return {
    a,
    b,
    code: left?.code ?? "",
    result: JSON.stringify({
      scoreDelta: diff.scoreDelta,
      codeChanged: diff.codeChanged,
      rightCode: right?.code ?? "",
    }),
  };
}
