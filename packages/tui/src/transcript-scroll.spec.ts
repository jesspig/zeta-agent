import { describe, expect, test } from "bun:test";
import {
  beginHome,
  closeFind,
  completeBackfill,
  completeHome,
  contentChanged,
  createInitialScroll,
  entriesAppended,
  failBackfill,
  failHome,
  findAt,
  jumpToLatest,
  layoutOf,
  modeOf,
  nearTop,
  navigateTo,
  prependHistory,
  requestBackfill,
  resize,
  restoreMount,
  revealTail,
  scrollHalfPage,
  scrollLines,
  scrollPage,
  scrollToLast,
  scrollToOffset,
  topIndex,
} from "./transcript-scroll";

const tall = (count = 100, height = 1) => layoutOf(Array.from({ length: count }, () => height));

describe("T-26 转录滚动状态机", () => {
  test("初始贴底跟随；内容不足一屏时上滚仍保持跟随", () => {
    const layout = tall(5);
    const state = createInitialScroll(layout, 10);
    expect(state.followBottom).toBe(true);
    expect(modeOf(state)).toBe("follow");
    expect(state.scrollTop).toBe(0);
    const up = scrollLines(state, layout, 10, -3);
    expect(up.followBottom).toBe(true);
    expect(up.scrollTop).toBe(0);
  });

  test("离底后跟随关闭，行/半页/翻页按方向移动，跳转最新恢复跟随", () => {
    const layout = tall();
    const viewport = 10;
    const atBottom = createInitialScroll(layout, viewport);
    expect(atBottom.scrollTop).toBe(90);
    const up = scrollLines(atBottom, layout, viewport, -1);
    expect(up.scrollTop).toBe(89);
    expect(up.followBottom).toBe(false);
    expect(modeOf(up)).toBe("detached");
    expect(scrollPage(up, layout, viewport, -1).scrollTop).toBe(81);
    expect(scrollPage(up, layout, viewport, 1).scrollTop).toBe(90);
    expect(scrollHalfPage(up, layout, viewport, -1).scrollTop).toBe(84);
    expect(scrollHalfPage(up, layout, viewport, 1).scrollTop).toBe(90);
    const latest = jumpToLatest(up, layout, viewport);
    expect(latest.scrollTop).toBe(90);
    expect(latest.followBottom).toBe(true);
  });

  test("滚动边界被夹紧，非法偏移报错", () => {
    const layout = tall();
    const state = createInitialScroll(layout, 10);
    expect(scrollLines(state, layout, 10, 999).scrollTop).toBe(90);
    expect(scrollLines(state, layout, 10, -999).scrollTop).toBe(0);
    expect(() => scrollToOffset(state, layout, 10, Number.NaN)).toThrow();
  });

  test("流式追加：跟随者贴底，离底者视口不动", () => {
    const before = tall(50);
    const viewport = 10;
    const following = createInitialScroll(before, viewport);
    const grown = tall(60);
    const stillFollowing = contentChanged(following, grown, viewport);
    expect(stillFollowing.scrollTop).toBe(50);
    expect(stillFollowing.followBottom).toBe(true);

    const detached = scrollLines(following, before, viewport, -20);
    expect(detached.scrollTop).toBe(20);
    const afterGrowth = contentChanged(detached, grown, viewport);
    expect(afterGrowth.scrollTop).toBe(20);
    expect(afterGrowth.followBottom).toBe(false);
  });

  test("内容缩短不自动回底；仍在底部时才恢复跟随", () => {
    const layout = tall();
    const viewport = 10;
    const detached = scrollLines(createInitialScroll(layout, viewport), layout, viewport, -5);
    const shorter = tall(98);
    const next = contentChanged(detached, shorter, viewport);
    expect(next.scrollTop).toBe(85);
    expect(next.followBottom).toBe(false);
    const clampedToBottom = contentChanged(detached, tall(95), viewport);
    expect(clampedToBottom.scrollTop).toBe(85);
    expect(clampedToBottom.followBottom).toBe(true);
    const atBottom = scrollToLast(detached, shorter, viewport);
    const shrunk = contentChanged(atBottom, tall(90), viewport);
    expect(shrunk.followBottom).toBe(true);
    expect(shrunk.scrollTop).toBe(80);
  });

  test("尺寸变化清除导航与查找定位，并按距底部距离重算", () => {
    const layout = tall();
    const viewport = 10;
    const navigated = navigateTo(createInitialScroll(layout, viewport), layout, viewport, 50);
    const found = findAt(navigated, layout, viewport, 60);
    const resized = resize(found, layout, viewport, layout, 20);
    expect(resized.navTarget).toBeUndefined();
    expect(resized.findTarget).toBeUndefined();
    expect(resized.scrollTop).toBe(45);
  });

  test("接近顶部时按批回填；进行中合并请求；失败保持窗口可重试", () => {
    const layout = tall(200);
    const viewport = 10;
    const initial = createInitialScroll(layout, viewport);
    expect(initial.mount).toEqual({ start: 160, end: 200 });
    const scrolledUp = scrollToOffset(initial, layout, viewport, 5);
    expect(nearTop(scrolledUp, layout, viewport)).toBe(true);
    const request = requestBackfill(scrolledUp);
    expect(request).toBeDefined();
    expect(request!.range).toEqual({ start: 100, end: 160 });
    expect(request!.state.backfilling).toBe(true);
    expect(requestBackfill(request!.state)).toBeUndefined();
    const failed = failBackfill(request!.state);
    expect(failed.backfilling).toBe(false);
    expect(failed.mount.start).toBe(100);
    expect(requestBackfill(failed)).toBeDefined();
    const done = completeBackfill(request!.state);
    expect(done.mount.start).toBe(100);
  });

  test("首页跳转：加载中提示，成功停顶部并全量挂载，失败恢复视口", () => {
    const layout = tall();
    const viewport = 10;
    const detached = scrollLines(createInitialScroll(layout, viewport), layout, viewport, -30);
    const loading = beginHome(detached);
    expect(modeOf(loading)).toBe("home");
    const done = completeHome(loading, layout, viewport);
    expect(done.scrollTop).toBe(0);
    expect(done.mount).toEqual({ start: 0, end: 100 });
    expect(done.followBottom).toBe(false);
    const failed = failHome(loading);
    expect(failed.scrollTop).toBe(detached.scrollTop);
    expect(failed.homeLoading).toBe(false);
  });

  test("导航定位把目标对齐顶部并全量挂载；手动滚动清除定位并恢复预算", () => {
    const layout = tall();
    const viewport = 10;
    const navigated = navigateTo(createInitialScroll(layout, viewport), layout, viewport, 42);
    expect(navigated.scrollTop).toBe(42);
    expect(navigated.navTarget).toBe(42);
    expect(navigated.mount).toEqual({ start: 0, end: 100 });
    expect(topIndex(navigated, layout)).toBe(42);
    const manual = scrollLines(navigated, layout, viewport, 1);
    expect(manual.navTarget).toBeUndefined();
    const restored = restoreMount(manual, layout, viewport);
    expect(restored.mount.end - restored.mount.start).toBeLessThan(100);
    expect(navigateTo(navigated, layout, viewport, -1)).toBe(navigated);
  });

  test("查找定位居中；关闭后保留视口并恢复预算", () => {
    const layout = tall(200);
    const viewport = 10;
    const found = findAt(createInitialScroll(layout, viewport), layout, viewport, 100);
    expect(found.scrollTop).toBe(95);
    expect(found.findTarget).toBe(100);
    const closed = closeFind(found, layout, viewport);
    expect(closed.findTarget).toBeUndefined();
    expect(closed.scrollTop).toBe(95);
    expect(closed.mount.end - closed.mount.start).toBeLessThan(200);
  });

  test("尾部揭示与追加窗口：跟随者窗口贴尾且不小于首批", () => {
    const layout = tall();
    const state = createInitialScroll(layout, 10);
    const revealed = revealTail(state, layout);
    expect(revealed).toBe(state);
    const appended = entriesAppended({ ...state, mount: { start: 90, end: 100 } }, layout);
    expect(appended.mount).toEqual({ start: 60, end: 100 });
  });

  test("历史前置：按插入高度补偿，保持原首行位置", () => {
    const layout = tall(120);
    const viewport = 10;
    const detached = scrollToOffset(createInitialScroll(layout, viewport), layout, viewport, 40);
    const prepended = prependHistory(detached, layout, viewport, { index: 60, offsetWithin: 0 }, 20);
    expect(prepended.scrollTop).toBe(60);
    expect(prepended.followBottom).toBe(false);
  });
});
