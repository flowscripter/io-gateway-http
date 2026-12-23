import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import { join } from "node:path";
import packageJson from "../package.json" with { type: "json" };

const root = join(import.meta.dir, "..");
const ioPlugin = /^@flowscripter\/io-plugin-/;

describe("IO plugins", () => {
  test("are not dependencies, peer dependencies or optional dependencies", () => {
    const manifest = packageJson as Record<
      string,
      Record<string, string> | unknown
    >;
    for (const field of [
      "dependencies",
      "peerDependencies",
      "optionalDependencies",
    ]) {
      const names = Object.keys(
        (manifest[field] as Record<string, string> | undefined) ?? {},
      );
      expect({
        field,
        plugins: names.filter((name) => ioPlugin.test(name)),
      }).toEqual({
        field,
        plugins: [],
      });
    }
  });

  test("are not imported by src/ or index.ts", async () => {
    const importers: string[] = [];
    for await (const file of new Glob("{index.ts,src/**/*.ts}").scan(root)) {
      const source = await Bun.file(join(root, file)).text();
      if (/["']@flowscripter\/io-plugin-/.test(source)) {
        importers.push(file);
      }
    }
    expect(importers).toEqual([]);
  });
});
