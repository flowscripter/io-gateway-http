import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type {
  GatewayRegistry,
  ProviderRegistry,
} from "@flowscripter/pluggable-io-framework";
import {
  createStoreFolder,
  discoverGateways,
  discoverPlugins,
  linkGatewayPackage,
  linkPackage,
  registerSharedIOApi,
} from "./fixtures/pluginStore.ts";

describe("io-gateway-http installed in a plugin store", () => {
  let nodeModulesPath: string;
  let providers: ProviderRegistry;
  let gateways: GatewayRegistry;
  let dir: string;

  beforeAll(async () => {
    nodeModulesPath = await createStoreFolder();
    await linkPackage(nodeModulesPath, "@flowscripter/io-plugin-filesystem");
    await linkGatewayPackage(nodeModulesPath);
    registerSharedIOApi();
    providers = await discoverPlugins(nodeModulesPath);
    gateways = await discoverGateways(nodeModulesPath);
    dir = await mkdtemp(join(tmpdir(), "gateway-plugin-"));
  });

  afterAll(async () => {
    await rm(dirname(nodeModulesPath), { recursive: true, force: true });
    await rm(dir, { recursive: true, force: true });
  });

  test("is discovered as the gateway with id http", () => {
    expect(gateways.getIds()).toEqual(["http"]);
    expect(gateways.getFactory().locatorKind).toBe("url");
  });

  test("starts without an id, then reads and writes a file: location over HTTP", async () => {
    await writeFile(join(dir, "a.txt"), "hello gateway");
    const gateway = await gateways.startGateway();
    try {
      expect(gateway.locatorKind).toBe("url");
      const grant = await gateway.grantLocation(providers, `file://${dir}`, {
        scope: "read-write",
      });
      expect(grant.locator).toStartWith("http://127.0.0.1:");
      const read = await fetch(grant.locatorFor("a.txt"));
      expect(read.status).toBe(200);
      expect(await read.text()).toBe("hello gateway");
      const write = await fetch(grant.locatorFor("b.txt"), {
        method: "PUT",
        body: "written",
      });
      expect(write.status).toBe(201);
      expect(await grant.settled()).toEqual([
        { operation: "write", path: "b.txt" },
      ]);
      expect(await readFile(join(dir, "b.txt"), "utf8")).toBe("written");
      await grant.revoke();
      expect((await fetch(grant.locatorFor("a.txt"))).status).toBe(404);
    } finally {
      await gateway.close();
    }
  });

  test("this test does not import io-gateway-http", async () => {
    const source = await Bun.file(import.meta.path).text();
    expect(source).not.toMatch(/from "\.\.\/(index\.ts|src\/)/);
    expect(source).not.toMatch(/from "@flowscripter\/io-gateway-http"/);
  });
});
