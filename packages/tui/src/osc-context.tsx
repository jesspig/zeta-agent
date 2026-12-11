import { createContext, useContext, type ParentProps } from "solid-js";
import { createOscReporter, type OscReporter } from "./osc";

const NOOP_REPORTER = createOscReporter(() => {});

const OscContext = createContext<OscReporter>(NOOP_REPORTER);

interface OscProviderProps extends ParentProps {
  readonly reporter: OscReporter;
}

export function OscProvider(props: OscProviderProps) {
  return <OscContext.Provider value={props.reporter}>{props.children}</OscContext.Provider>;
}

export function useOsc(): OscReporter {
  return useContext(OscContext) ?? NOOP_REPORTER;
}
