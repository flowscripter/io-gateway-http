import { describe, expect, test } from "bun:test";
import { join } from "node:path";

/**
 * `registerSharedModules` is process-global, so each case runs the host
 * script in its own `bun` process.
 */
async function runHost(...args: string[]): Promise<unknown> {
  const child = Bun.spawn(
    ["bun", join(import.meta.dir, "fixtures", "sharedApiHost.ts"), ...args],
    {
      stdout: "pipe",
      stderr: "inherit",
    },
  );
  const output = await new Response(child.stdout).text();
  expect(await child.exited).toBe(0);
  return JSON.parse(output.trim().split("\n").at(-1)!);
}

describe("a plugin that resolves its own copy of pluggable-io-framework-api", () => {
  test("gets 404 for a missing entry and its transient errors retried when the host registers the api", async () => {
    expect(await runHost("register")).toEqual({
      missing: 404,
      flaky: 200,
      attempts: 3,
    });
  });

  test("answers 500 and is not retried when the host does not register the api", async () => {
    expect(await runHost()).toEqual({ missing: 500, flaky: 500, attempts: 1 });
  });

  test("gets 404 and retries through a gateway discovered from the store when the host registers the api", async () => {
    expect(await runHost("register", "plugin")).toEqual({
      missing: 404,
      flaky: 200,
      attempts: 3,
    });
  });
});
