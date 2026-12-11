import type { EventBus, EventName } from "./events";
import type { Events } from "./types";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Expect<T extends true> = T;
type NotAssignable<From, To> = [From] extends [To] ? false : true;

declare module "./types" {
  interface Events {
    "test:ok": string;
    "test:bad": number;
  }
}

declare const bus: EventBus;

bus.emit("test:ok", "value");
bus.emit("test:bad", 1);

type _UndeclaredEventExcluded = Expect<Equal<"not-declared" extends EventName ? true : false, false>>;
type _DeclaredEventIncluded = Expect<Equal<"test:ok" extends EventName ? true : false, true>>;
type _PayloadMismatchExcluded = Expect<Equal<NotAssignable<string, Events["test:bad"]>, true>>;
type _PayloadMatchesDeclaration = Expect<Equal<Events["test:bad"], number>>;
