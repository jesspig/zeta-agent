import { describe, expect, test } from "bun:test";
import { createEventStream } from "../runtime/agent";
import { createSessionSurface, createRecap, type SemanticRecap } from "./surface";
import { createCompactionListener, createOffloader, createMemoryWorkspaceStore } from "./offload";

const RECAP: SemanticRecap = createRecap({
  objective: "x",
  establishedFacts: [],
  appliedChanges: [],
  verification: [],
  deadEnds: [],
  remainingPlan: [],
});

describe("T-18 压缩条件提交", () => {
  test("等待 offload 期间 surface 变化时放弃旧区间替换", async () => {
    const surface = createSessionSurface();
    surface.append({ role: "user", content: "A" });
    surface.append({ role: "user", content: "B" });
    surface.append({ role: "user", content: "C" });
    const originalFirst = surface.entries()[0];

    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const offloader = {
      offload: async () => { await gate; return "workspace:///bump"; },
      retrieve: async () => undefined,
    };
    const stream = createEventStream();
    const listener = createCompactionListener({
      budget: { totalContextLimit: 1000, compactionThreshold: 20 },
      surface,
      offloader,
      countTokens: () => 50,
      buildRecap: () => RECAP,
      persist: () => {},
    });
    stream.subscribe(listener);
    const pending = stream.emit({ type: "agent_end", messages: [] });

    surface.replace({
      start: 0,
      end: 1,
      recap: RECAP,
      uris: ["workspace:///other"],
      threshold: 20,
      preTokenCount: 50,
    });
    release();
    await pending;

    const entries = surface.entries();
    const uris = entries.filter((e) => e.kind === "recap").flatMap((e) => (e as { uris: readonly string[] }).uris);
    expect(uris).toContain("workspace:///other");
    expect(uris).not.toContain("workspace:///bump");
  });
});
