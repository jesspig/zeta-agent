import { describe, expect, test } from "bun:test";
import { createOverlayRouter } from "./overlay-routing";

function routerAt(initial: "home" | "session" = "home", historyLimit?: number) {
  const route = { value: initial };
  const router = createOverlayRouter({
    route: () => route.value,
    ...(historyLimit === undefined ? {} : { historyLimit }),
  });
  return { router, route };
}

describe("覆盖层路由", () => {
  test("进入与退出：条目可见，重复关闭无副作用", () => {
    const { router } = routerAt();
    const entry = router.enter("reconnect");
    expect(entry).toBeDefined();
    expect(router.has("reconnect")).toBe(true);
    expect(router.find("reconnect")?.id).toBe(entry?.id);
    expect(router.visible().map((item) => item.kind)).toEqual(["reconnect"]);
    expect(router.exit(entry?.id ?? -1)).toBe(true);
    expect(router.has("reconnect")).toBe(false);
    expect(router.exit(entry?.id ?? -1)).toBe(false);
    expect(router.stack()).toEqual([]);
  });

  test("非对话框覆盖层不暂停底层交互，对话框类暂停并在退出后恢复", () => {
    const { router } = routerAt();
    for (const kind of ["startup-loading", "reconnect", "migration", "theme-error", "update-notification"] as const) {
      router.enter(kind);
      expect(router.blocking()).toBe(false);
    }
    router.enter("update-dialog");
    expect(router.blocking()).toBe(true);
    expect(router.exitKind("update-dialog")).toBe(1);
    expect(router.blocking()).toBe(false);
  });

  test("叠加：非对话框全部可见，对话框只显示最顶层且后进入者替换前者", () => {
    const { router } = routerAt();
    for (const kind of ["reconnect", "migration", "theme-error", "update-notification"] as const) router.enter(kind);
    expect(router.visible().map((item) => item.kind)).toEqual([
      "reconnect",
      "migration",
      "theme-error",
      "update-notification",
    ]);
    const first = router.enter("update-dialog");
    expect(router.topModal()?.id).toBe(first?.id);
    expect(router.visible().filter((item) => item.kind === "update-dialog")).toHaveLength(1);
    const second = router.enter("version-highlight");
    expect(router.topModal()?.id).toBe(second?.id);
    expect(router.stack().some((item) => item.kind === "update-dialog")).toBe(false);
    expect(router.visible().filter((item) => item.kind === "version-highlight")).toHaveLength(1);
  });

  test("快速切换：反复打开与关闭后栈为空，编号不复用", () => {
    const { router } = routerAt();
    const ids = new Set<number>();
    for (let index = 0; index < 20; index += 1) {
      const entry = router.enter(index % 2 === 0 ? "update-dialog" : "version-highlight");
      expect(entry).toBeDefined();
      ids.add(entry?.id ?? -1);
      expect(router.exit(entry?.id ?? -1)).toBe(true);
    }
    expect(ids.size).toBe(20);
    expect(router.stack()).toEqual([]);
    expect(router.blocking()).toBe(false);
  });

  test("路由清理：离开首页退出首页专用层，其它覆盖层保留且路由不被覆盖层改写", () => {
    const { router, route } = routerAt("home");
    expect(router.enter("version-highlight")).toBeDefined();
    router.enter("reconnect");
    route.value = "session";
    expect(router.syncRoute()).toBe(1);
    expect(router.has("version-highlight")).toBe(false);
    expect(router.has("reconnect")).toBe(true);
    expect(router.route()).toBe("session");
    route.value = "home";
    expect(router.syncRoute()).toBe(0);
    // 路由回来不自动重开：进入是显式动作。
    expect(router.has("version-highlight")).toBe(false);
  });

  test("首页专用层在非首页无法进入", () => {
    const { router } = routerAt("session");
    expect(router.enter("version-highlight")).toBeUndefined();
    expect(router.stack()).toEqual([]);
  });

  test("会话删除时只退出绑定该会话的覆盖层", () => {
    const { router } = routerAt();
    router.enter("reconnect", { sessionId: "s1" });
    router.enter("migration", { sessionId: "s2" });
    router.enter("theme-error");
    expect(router.exitSession("s1")).toBe(1);
    expect(router.has("reconnect")).toBe(false);
    expect(router.has("migration")).toBe(true);
    expect(router.has("theme-error")).toBe(true);
    expect(router.exitSession("s1")).toBe(0);
  });

  test("版本历史：已提示版本不再出现，历史上限保留最新项", () => {
    const { router } = routerAt();
    const first = router.enter("update-notification", { payload: { version: "1.0.0" } });
    expect(first).toBeDefined();
    router.markVersionSeen("1.0.0");
    router.exit(first?.id ?? -1);
    expect(router.enter("update-notification", { payload: { version: "1.0.0" } })).toBeUndefined();
    expect(router.enter("update-notification", { payload: { version: "1.0.1" } })).toBeDefined();

    const capped = routerAt("home", 3).router;
    for (const version of ["a", "b", "c", "d"]) capped.markVersionSeen(version);
    expect(capped.seenVersions()).toEqual(["b", "c", "d"]);
    expect(capped.seenVersion("a")).toBe(false);
    expect(capped.seenVersion("d")).toBe(true);
  });

  test("释放后清空全部条目", () => {
    const { router } = routerAt();
    router.enter("reconnect");
    router.enter("update-dialog");
    router.dispose();
    expect(router.stack()).toEqual([]);
    expect(router.blocking()).toBe(false);
  });
});
