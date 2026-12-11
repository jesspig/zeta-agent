import type { EventBus, EventName, Events } from "@zeta-agent/framework/events";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Expect<T extends true> = T;
type NotAssignable<From, To> = [From] extends [To] ? false : true;

declare module "@zeta-agent/events/types" {
  interface Events {
    "facade:ready": string;
  }
}

declare const bus: EventBus;

bus.emit("facade:ready", "ok");
bus.serial("facade:ready", "ok");
bus.bail("facade:ready", "ok");

type _UndeclaredEventExcluded = Expect<Equal<"facade:unknown" extends EventName ? true : false, false>>;
type _DeclaredEventIncluded = Expect<Equal<"facade:ready" extends EventName ? true : false, true>>;
type _PayloadMismatchExcluded = Expect<Equal<NotAssignable<number, Events["facade:ready"]>, true>>;
type _PayloadMatchesDeclaration = Expect<Equal<Events["facade:ready"], string>>;
