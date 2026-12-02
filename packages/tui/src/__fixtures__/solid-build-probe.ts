const solid = await import("solid-js");
process.stdout.write((solid.createMemo.toString().includes("Owner = createOwner()") ? "SERVER" : "CLIENT") + "\n");
