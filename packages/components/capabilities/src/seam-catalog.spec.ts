import { describe, expect, test } from "bun:test";
import {
  createSeam,
  provide,
  resolve,
  resolveOptional,
  seamCatalog,
  validateSeamCatalog,
} from "./index";

/**
 * T-38 / AC-38：伪 seam 被识别（无 provider/consumer 即失败）；分层配置可导出（CLI 参数另测）。
 */

describe("T-38 seam catalog 校验", () => {
  test("provide/resolve 递增 providers/consumers 计数", () => {
    const seam = createSeam<number>("test", "counter", "service");
    const before = seamCatalog().find((e) => e.role === "service" && e.providers === 0 && e.consumers === 0);
    expect(before).toBeDefined();
    const stop = provide(seam, 42);
    expect(resolve(seam)).toBe(42);
    expect(resolveOptional(seam)).toBe(42);
    const entry = seamCatalog().find((e) => e.role === "service" && e.providers === 1 && e.consumers >= 2);
    expect(entry).toBeDefined();
    stop();
  });

  test("校验门禁：只登记无 provider/consumer 的伪 seam 被识别", () => {
    const phantom = createSeam("test", "phantom-" + Date.now(), "phantom-role");
    const problems = validateSeamCatalog();
    expect(problems.some((p) => p.includes(String(phantom.id.description)) && p.includes("SEAM_NO_PROVIDER"))).toBe(true);
    expect(problems.some((p) => p.includes(String(phantom.id.description)) && p.includes("SEAM_NO_CONSUMER"))).toBe(true);
    // 登记但真正 provide+resolve 的 seam 不出现在问题里
    const real = createSeam<number>("test", "real-" + Date.now(), "real-role");
    const stop = provide(real, 1);
    resolve(real);
    expect(validateSeamCatalog().some((p) => p.includes(String(real.id.description)))).toBe(false);
    stop();
  });

  test("resolve 失败不得递增 consumers（失败关闭不造假）", () => {
    const seam = createSeam<string>("test", "unprovided-" + Date.now(), "missing");
    expect(() => resolve(seam)).toThrow(/SEAM_NOT_PROVIDED/);
    expect(validateSeamCatalog().some((p) => p.includes(String(seam.id.description)) && p.includes("SEAM_NO_CONSUMER"))).toBe(true);
  });
});
