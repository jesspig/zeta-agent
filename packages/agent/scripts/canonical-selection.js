export function pickCanonicalMakerEntry(entries, canonical, makerPrefix, bareOf) {
  const makerEntries = entries.filter((e) => e.providerId === makerPrefix);
  const canonBare = bareOf(canonical);
  return makerEntries.find((e) => bareOf(e.modelKey) === canonBare)
    ?? makerEntries.find((e) => e.modelKey === canonical)
    ?? makerEntries[0];
}
