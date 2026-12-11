import { describe, expect, test } from "bun:test";
import { createCredentialVault } from "./vault";

describe("T-35 凭据占位符归属", () => {
  test("另一个 vault 签发的占位符不能被解析", () => {
    const binding = { scheme: "https", host: "api.test" };
    const a = createCredentialVault();
    const b = createCredentialVault();
    const phA = a.issue({ name: "k", binding });
    const phB = b.issue({ name: "k", binding: { scheme: "https", host: "evil.test" } });
    expect(a.bindingOf(phA)).toEqual(binding);
    expect(b.bindingOf(phA)).toBeUndefined();
    expect(a.bindingOf(phB)).toBeUndefined();
  });
});
