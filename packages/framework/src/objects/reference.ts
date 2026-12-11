export type ReferenceState = "live" | "loading" | "failed" | "denied" | "ended";

export interface ReferenceSnapshot<T> {
  readonly state: ReferenceState;
  readonly value: T | undefined;
  readonly error?: unknown;
  readonly reason?: string;
  readonly generation: number;
}

export interface ReferenceHandle<T> {
  snapshot(): ReferenceSnapshot<T>;
  readonly ready: Promise<void>;
  release(): void;
  readonly released: boolean;
}

export interface Reference<T> {
  readonly state: ReferenceState;
  readonly value: T | undefined;
  readonly error?: unknown;
  readonly reason?: string;
  readonly generation: number;
  readonly released: boolean;
  readonly ready: Promise<void>;
  release(): void;
}

export function createReference<T>(handle: ReferenceHandle<T>): Reference<T> {
  return {
    get state() {
      return handle.snapshot().state;
    },
    get value() {
      return handle.snapshot().value;
    },
    get error() {
      return handle.snapshot().error;
    },
    get reason() {
      return handle.snapshot().reason;
    },
    get generation() {
      return handle.snapshot().generation;
    },
    get released() {
      return handle.released;
    },
    get ready() {
      return handle.ready;
    },
    release() {
      handle.release();
    },
  };
}
