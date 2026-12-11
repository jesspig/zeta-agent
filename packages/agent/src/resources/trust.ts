export interface TrustGate {
  isTrusted(projectRoot: string): boolean;
  authorize(projectRoot: string): void;
  revoke(projectRoot: string): void;
  trusted(): readonly string[];
}

export function createTrustGate(initial: readonly string[] = []): TrustGate {
  const trustedRoots = new Set<string>(initial.map((root) => normalize(root)));
  return {
    isTrusted(projectRoot) {
      return trustedRoots.has(normalize(projectRoot));
    },
    authorize(projectRoot) {
      trustedRoots.add(normalize(projectRoot));
    },
    revoke(projectRoot) {
      trustedRoots.delete(normalize(projectRoot));
    },
    trusted() {
      return [...trustedRoots];
    },
  };
}

function normalize(root: string): string {
  return root.replace(/[\\/]+$/, "").toLowerCase();
}
