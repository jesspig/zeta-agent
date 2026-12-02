import { existsSync, realpathSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";

const WORKER_FILE = "eval-worker.mjs";

/** worker 始终从随包路径解析；调用方 cwd 不能替换被加载的 worker。 */
export function workerPath(): string {
  const candidate = fileURLToPath(new URL(`./${WORKER_FILE}`, import.meta.url));
  if (!existsSync(candidate)) throw new Error("PLUGIN_WORKER_NOT_FOUND");
  try {
    const resolved = realpathSync(candidate);
    if (basename(resolved) !== WORKER_FILE) throw new Error("PLUGIN_WORKER_NOT_FOUND");
    return resolved;
  } catch (error) {
    if (error instanceof Error && error.message === "PLUGIN_WORKER_NOT_FOUND") throw error;
    throw new Error("PLUGIN_WORKER_NOT_FOUND");
  }
}
