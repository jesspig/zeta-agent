import { setActiveEffectObserver, type Disposer, type EffectMeta, type EffectObserver } from "@zeta-agent/cordis";
import type { Span } from "./index";

export interface EffectBridge extends EffectObserver {
  onEffect(handler: (meta: EffectMeta) => void): Disposer;
}

export function createEffectBridge(runId?: string): EffectBridge {
  const handlers = new Set<(meta: EffectMeta) => void>();
  return {
    runId,
    onEffect(handler) {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
    emit(meta) {
      for (const handler of [...handlers]) {
        try {
          handler(meta);
        } catch {
        }
      }
    },
  };
}

let activeEffectBridge: EffectBridge | undefined;

export function setActiveEffectBridge(bridge: EffectBridge | null): Disposer {
  const previous = activeEffectBridge;
  activeEffectBridge = bridge ?? undefined;
  const restoreObserver = setActiveEffectObserver(bridge);
  let armed = true;
  return () => {
    if (!armed) return;
    armed = false;
    restoreObserver();
    activeEffectBridge = previous;
  };
}

export function getActiveEffectBridge(): EffectBridge | undefined {
  return activeEffectBridge;
}

export function spansFromEffectMeta(meta: EffectMeta): Span[] {
  const spans: Span[] = [];

  const visit = (node: EffectMeta, spanId: string, parentId: string | null): void => {
    spans.push({ spanId, parentId, name: node.label });
    node.children.forEach((child, index) => visit(child, `${spanId}.${index}`, spanId));
  };

  visit(meta, "0", null);
  return spans;
}
