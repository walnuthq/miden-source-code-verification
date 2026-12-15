import express from "express";
import { request } from "miden-source-code-verification-test-utils";
import { errorHandler } from "miden-source-code-verification-utils/http-errors";
import { describe, expect, it, vi } from "vitest";

import compileRouter from "../src/routes/compile.ts";
import verifyRouter from "../src/routes/verify.ts";
import { useFakeTool } from "./fake-tool.ts";

// What the routes do with the roots `miden-assemble` couldn't resolve
// (docs/adr/0015-a-verified-project-holds-its-code.md), in-process with fake
// tools. The verifier runs with the cache dir as its cwd, which the host lacks.
vi.mock("../src/lib/constants.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/constants.ts")>()),
  MIDEN_CLIENT_CACHE_DIR: (await import("node:os")).tmpdir(),
}));

const app = express()
  .use(express.json({ limit: "1mb" }))
  .use(compileRouter)
  .use(verifyRouter)
  .use(errorHandler);

const files = {
  "miden-project.toml": '[package]\nname = "counter"\nversion = "0.1.0"\n',
  "counter.masm": "pub proc get_count\nend\n",
};

const root = (digit: number) => `0x${String(digit).repeat(64)}`;

// The tools, for a project that builds into the package `0x01` and leaves
// `unresolved` unresolved (no such key when undefined), and a note whose
// script is `script`.
const useFakeTools = (unresolved: string[] | undefined, script = "Custom(0x01)") => {
  const built = { built: true, builtWith: "", rendered: "", diagnostics: [], unresolved };
  useFakeTool("miden-assemble", `#!/bin/sh\n: > "$3"\necho '${JSON.stringify(built)}'\n`);
  useFakeTool(
    "miden-package-metadata",
    `#!/bin/sh\necho '{"commitment":"0x01","kind":"note","manifest":{}}'\n`,
  );
  useFakeTool(
    "miden-verifier",
    `#!/bin/sh\necho '${JSON.stringify({ type: "note", code: "0x02", script })}'\n`,
  );
};

const verify = () =>
  request(app).post("/verify").send({ files, networkId: "mtst", resourceId: "0x03" });

describe("a package that matches, with a root the project doesn't hold", () => {
  useFakeTools([root(1), root(2)]);

  it("is a 400 that names the roots", async () => {
    const res = await verify();

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: `the project doesn't hold the code of these procedures, invoked by MAST root: ${root(1)}, ${root(2)}. Add the project that defines them as a path dependency.`,
    });
  });

  it("still compiles, and the answer doesn't carry the roots", async () => {
    const res = await request(app).post("/compile").send({ files });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ built: true, commitment: "0x01" });
    expect(res.body).not.toHaveProperty("unresolved");
  });
});

describe("a package that matches, with more roots than the answer lists", () => {
  useFakeTools([1, 2, 3, 4, 5, 6, 7].map(root));

  it("names five and counts the rest", async () => {
    const res = await verify();

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: `the project doesn't hold the code of these procedures, invoked by MAST root: ${[1, 2, 3, 4, 5].map(root).join(", ")} and 2 more. Add the project that defines them as a path dependency.`,
    });
  });
});

describe("a package that doesn't match, with a root the project doesn't hold", () => {
  useFakeTools([root(1)], "Custom(0x09)");

  it("answers that it isn't verified", async () => {
    const res = await verify();

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ verified: false });
    expect(res.body).not.toHaveProperty("unresolved");
  });
});

describe("a package that matches and holds its code", () => {
  useFakeTools([]);

  it("is verified, without the list in the answer", async () => {
    const res = await verify();

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ verified: true, root: "0x02" });
    expect(res.body).not.toHaveProperty("unresolved");
  });
});

describe("an assembler too old to list them", () => {
  useFakeTools(undefined);

  it("is a 500, not a verification", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    expect((await verify()).status).toBe(500);
  });
});
