import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { ZetaApp } from "./runtime"

const SIZES = [
  [44, 20],
  [60, 24],
  [80, 24],
  [120, 40],
] as const

const messages = [{ role: "user" as const, content: "断点矩阵探针" }]

for (const [width, height] of SIZES) {
  test(`断点 ${width}x${height}：渲染、内容可见、resize 后可继续渲染`, async () => {
    const setup = await testRender(
      () => <ZetaApp title="zeta" messages={messages} onPush={() => {}} onSubmit={() => {}} onExit={() => {}} />,
      { width, height },
    )
    try {
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain("断点矩阵探针")
      setup.resize(width + 8, height + 4)
      await setup.renderOnce()
      expect(setup.captureCharFrame()).toContain("断点矩阵探针")
    } finally {
      setup.renderer.destroy()
    }
  })
}

test("性能：大量消息首帧与按键往返在预算内", async () => {
  const many = Array.from({ length: 80 }, (_, index) => ({
    role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
    content: `消息 ${index} 内容用于测量长转录渲染`,
  }))
  const setup = await testRender(
    () => <ZetaApp title="zeta" messages={many} onPush={() => {}} onSubmit={() => {}} onExit={() => {}} />,
    { width: 120, height: 40 },
  )
  try {
    const firstFrameStart = performance.now()
    await setup.renderOnce()
    const firstFrameMs = performance.now() - firstFrameStart
    expect(setup.captureCharFrame()).toContain("消息 79")
    const keyStart = performance.now()
    setup.mockInput.typeText("x")
    await setup.renderOnce()
    const keyMs = performance.now() - keyStart
    console.log("MEASURE firstFrameMs=" + firstFrameMs.toFixed(1) + " keyMs=" + keyMs.toFixed(1))
    expect(firstFrameMs).toBeLessThan(5000)
    expect(keyMs).toBeLessThan(1000)
  } finally {
    setup.renderer.destroy()
  }
})
