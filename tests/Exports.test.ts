import { describe, expect, test } from "bun:test";
import type { Plugin } from "@flowscripter/dynamic-plugin-framework/plugin";
import {
  PLUGGABLE_IO_FRAMEWORK_GATEWAY_FACTORY_EXTENSION_POINT,
  type ProviderResolver,
} from "@flowscripter/pluggable-io-framework-api";
import plugin, {
  GatewayGrant,
  HttpGateway,
  httpGatewayFactory,
} from "../index.ts";
import packageJson from "../package.json" with { type: "json" };
import { bytesOf, MemoryProvider } from "./fixtures/MemoryProvider.ts";

describe("exports", () => {
  test("the library API stays exported", () => {
    expect(typeof HttpGateway.start).toBe("function");
    expect(typeof GatewayGrant).toBe("function");
  });

  test("the default export is a plugin for the gateway extension point", async () => {
    const { extensionDescriptors, sharedModules } = plugin as Plugin;
    expect(extensionDescriptors.map((d) => d.extensionPoint)).toEqual([
      PLUGGABLE_IO_FRAMEWORK_GATEWAY_FACTORY_EXTENSION_POINT,
    ]);
    expect(await extensionDescriptors[0]!.factory.create()).toBe(
      httpGatewayFactory,
    );
    expect(sharedModules).toEqual({
      "@flowscripter/pluggable-io-framework-api":
        packageJson.peerDependencies[
          "@flowscripter/pluggable-io-framework-api"
        ],
    });
    expect(packageJson["pluggable-io-framework"].extensionPoints).toEqual([
      PLUGGABLE_IO_FRAMEWORK_GATEWAY_FACTORY_EXTENSION_POINT,
    ]);
  });

  test("the factory validates its config", () => {
    expect(httpGatewayFactory.id).toBe("http");
    expect(httpGatewayFactory.locatorKind).toBe("url");
    expect(httpGatewayFactory.configSchema.parse(undefined)).toEqual({});
    const backoffMs = () => 0;
    expect(
      httpGatewayFactory.configSchema.parse({
        retry: { maxRetries: 1, backoffMs },
      }),
    ).toEqual({ retry: { maxRetries: 1, backoffMs } });
    expect(() =>
      httpGatewayFactory.configSchema.parse({ retry: { maxRetries: -1 } }),
    ).toThrow();
    expect(() =>
      httpGatewayFactory.configSchema.parse({
        retry: { maxRetries: 1, backoffMs: 5 },
      }),
    ).toThrow();
  });

  test("the README library usage works", async () => {
    const provider = new MemoryProvider();
    provider.files.set("root/movie.mp4", bytesOf(10));
    const providers: ProviderResolver = {
      async createProviderForLocation() {
        return { provider, target: { kind: "container", key: "root" } };
      },
    };
    const gateway = HttpGateway.start();
    try {
      const grant = await gateway.grantLocation(providers, "mem://root", {
        scope: "read-write",
      });
      const response = await fetch(grant.urlFor("movie.mp4"));
      expect(response.status).toBe(200);
      expect(await grant.settled()).toEqual([]);
      await grant.revoke();
    } finally {
      await gateway.close();
    }
  });
});
