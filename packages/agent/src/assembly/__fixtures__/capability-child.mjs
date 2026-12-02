const token = process.env.ZETA_CAPABILITY_TOKEN ?? "";
process.stdout.write(JSON.stringify({
  token,
  cwd: process.cwd(),
  confined: process.env.ZETA_CAPABILITY_CONFINED === "1",
}));
