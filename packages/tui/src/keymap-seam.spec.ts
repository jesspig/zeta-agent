import { describe, expect, test } from "bun:test"
import { registerDefaultKeys } from "@opentui/keymap/addons"
import { createTestKeymap } from "@opentui/keymap/testing"

describe("键位 seam", () => {
  test("层注册、按键分发与注销经由 seam 边界工作", async () => {
    const harness = createTestKeymap()
    try {
      registerDefaultKeys(harness.keymap)
      let runs = 0
      const dispose = harness.keymap.registerLayer({
        commands: [
          {
            name: "seam.ping",
            run: () => {
              runs += 1
              return true
            },
          },
        ],
        bindings: [{ key: "x", cmd: "seam.ping" }],
      })
      harness.host.press("x")
      await Promise.resolve()
      expect(runs).toBe(1)
      dispose()
      harness.host.press("x")
      await Promise.resolve()
      expect(runs).toBe(1)
    } finally {
      harness.cleanup()
    }
  })
})
