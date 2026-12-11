import type { Disposer } from "@zeta-agent/cordis/types";

export interface Principal {
  readonly userId: string;
  readonly spaceId: string;
  readonly realm: symbol;
}

export interface PrincipalInput {
  readonly userId?: string;
  readonly spaceId?: string;
}

export type PrincipalResolver = (input?: PrincipalInput) => Principal;

export const TENANT_ORIGIN_REQUIRED = "TENANT_ORIGIN_REQUIRED";

export function hasOrigin(input: PrincipalInput | undefined): input is PrincipalInput & { spaceId: string } {
  return typeof input?.spaceId === "string" && input.spaceId.trim().length > 0;
}

export interface PrincipalResolverOptions {
  readonly defaultSpaceId?: string;
  readonly defaultUserId?: string;
  readonly requireOrigin?: boolean;
}

const realmCache = new Map<string, symbol>();

export function realmForSpace(spaceId: string): symbol {
  const cached = realmCache.get(spaceId);
  if (cached !== undefined) return cached;
  const realm = Symbol(`realm:space:${spaceId}`);
  realmCache.set(spaceId, realm);
  return realm;
}

export function createPrincipalResolver(options: PrincipalResolverOptions = {}): PrincipalResolver {
  const requireOrigin = options.requireOrigin ?? true;
  const defaultSpaceId = options.defaultSpaceId ?? "default";
  const defaultUserId = options.defaultUserId ?? "system";
  return (input = {}) => {
    if (requireOrigin && !hasOrigin(input)) throw new Error(TENANT_ORIGIN_REQUIRED);
    const spaceId = hasOrigin(input) ? input.spaceId : defaultSpaceId;
    const userId = input.userId ?? defaultUserId;
    return Object.freeze({ userId, spaceId, realm: realmForSpace(spaceId) });
  };
}

export class RealmScoped<T> {
  private readonly values = new Map<symbol, T>();

  provide(realm: symbol, value: T): Disposer {
    if (this.values.has(realm)) throw new Error("REALM_SCOPE_DUPLICATE");
    this.values.set(realm, value);
    let armed = true;
    return () => {
      if (!armed) return;
      armed = false;
      if (this.values.get(realm) === value) this.values.delete(realm);
    };
  }

  get(realm: symbol): T | undefined {
    return this.values.get(realm);
  }

  has(realm: symbol): boolean {
    return this.values.has(realm);
  }

  require(realm: symbol): T {
    const value = this.values.get(realm);
    if (value === undefined) throw new Error("REALM_SCOPE_MISSING");
    return value;
  }

  disposeRealm(realm: symbol): void {
    this.values.delete(realm);
  }

  dispose(): void {
    this.values.clear();
  }
}
