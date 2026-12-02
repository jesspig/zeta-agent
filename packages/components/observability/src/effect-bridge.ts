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
      // 观测是旁路：任何 handler 失败都不得改变 effect 生命周期或阻断其他订阅者。
      for (const handler of [...handlers]) {
        try {
          handler(meta);
        } catch {
          // 单个观测消费者故障被隔离。
        }
      }
    },
  };
}

let activeEffectBridge: EffectBridge | undefined;

/** 安装全局 effect 观测桥，返回恢复上一次安装的逆；传 null 关闭观测。 */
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

/** effect 执行路径读取当前观测桥；未安装时返回 undefined，执行路径直接走无观测分支。 */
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
