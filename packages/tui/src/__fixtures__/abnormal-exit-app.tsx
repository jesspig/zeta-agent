import { renderTui } from "../runtime";

const handle = await renderTui({
  title: "zeta",
  messages: [],
  onExit() {},
});
try {
  await new Promise((resolve) => setTimeout(resolve, 400));
  throw new Error("ABNORMAL_FIXTURE");
} catch {
  await handle.destroy();
  process.exit(1);
}
