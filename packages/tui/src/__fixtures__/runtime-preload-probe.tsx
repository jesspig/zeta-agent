import { testRender } from "@opentui/solid";

const setup = await testRender(() => <text>New session started</text>, {
  width: 30,
  height: 4,
});
try {
  await setup.renderOnce();
  const frame = setup.captureCharFrame();
  if (!frame.includes("New session started")) throw new Error(`UNEXPECTED_FRAME: ${frame}`);
  process.stdout.write("RENDER_OK\n");
} finally {
  setup.renderer.destroy();
}
