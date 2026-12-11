import type { ObjectTelemetry } from "@zeta-agent/framework";

interface TelemetryActivation {
  readonly sink: ObjectTelemetry;
}

export async function activateTelemetry(): Promise<TelemetryActivation> {
  const { createObjectTelemetry } = await import("@zeta-agent/framework");
  const sink = createObjectTelemetry();
  sink.emit({ ts: Date.now(), kind: "serve", detail: "zeta telemetry activated" });
  return { sink };
}
