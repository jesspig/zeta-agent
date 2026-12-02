import { anchor } from "./common.mjs";

/** RED-04：原始 18 条之一；研究轨收敛后生产模块已删除，按 needs-fixture 如实记录，不伪造 RED。 */
export default {
  id: "RED-04-research-pipeline-seal-transfer",
  expected: "green",
  title: "pipeline 签发的晋升授权不能被低阶 promote 复用",
  expectation: `${anchor("packages/agent/src/research/promotion.ts", "promote")} pipeline 已消费的 candidate seal 再交给裸 promote() 时必须拒绝（授权不可转移/不可重放）`,
  needsFixture: "研究轨已收敛，packages/agent/src/research/promotion.ts 与裸 promote 入口从生产代码移除；当前工作树没有可调用入口，写探测只会得到 BROKEN。原始期望与实际见 scripts/red-cases/RED-LOG.md；恢复该能力后再补可执行 probe。",
  evidence: "scripts/red-cases/RED-LOG.md",
};
