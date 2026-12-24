import { cp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { IOGateway } from "@flowscripter/pluggable-io-framework-api";
import { HttpGateway } from "../../index.ts";
import {
  createStoreFolder,
  discoverGateways,
  discoverPlugins,
  IO_API_PACKAGE,
  linkPackage,
  registerSharedIOApi,
  repoNodeModules,
  repoRoot,
} from "./pluginStore.ts";

/**
 * Run as `bun sharedApiHost.ts [register] [plugin]`. Installs the
 * failing-io-plugin fixture into a temp store with a real copy of the IO API
 * under its own `node_modules`, so it resolves its own copy unless the host
 * registers the api as a shared module. With `plugin`, the gateway is this
 * package copied into the store the same way and discovered from it, rather
 * than `HttpGateway` imported by the host. Prints a JSON report of what the
 * gateway answers.
 */
const register = process.argv.includes("register");
const asPlugin = process.argv.includes("plugin");
const retry = { maxRetries: 2, backoffMs: () => 0 };
const nodeModulesPath = await createStoreFolder();
const pluginPath = join(nodeModulesPath, "failing-io-plugin");
try {
  await cp(join(import.meta.dir, "plugins", "failing-io-plugin"), pluginPath, {
    recursive: true,
  });
  await cp(
    join(repoNodeModules, IO_API_PACKAGE),
    join(pluginPath, "node_modules", IO_API_PACKAGE),
    {
      recursive: true,
      dereference: true,
    },
  );
  await linkPackage(nodeModulesPath, "zod");
  if (asPlugin) {
    const gatewayPath = join(
      nodeModulesPath,
      "@flowscripter",
      "io-gateway-http",
    );
    for (const entry of ["index.ts", "src", "package.json"]) {
      await cp(join(repoRoot, entry), join(gatewayPath, entry), {
        recursive: true,
      });
    }
    await cp(
      join(repoNodeModules, IO_API_PACKAGE),
      join(gatewayPath, "node_modules", IO_API_PACKAGE),
      { recursive: true, dereference: true },
    );
    await linkPackage(nodeModulesPath, "@flowscripter/pluggable-io-framework");
  }
  if (register) {
    registerSharedIOApi();
  }
  const registry = await discoverPlugins(nodeModulesPath);
  const gateway: IOGateway = asPlugin
    ? await (
        await discoverGateways(nodeModulesPath)
      ).startGateway("http", {
        retry,
      })
    : HttpGateway.start({ retry });
  try {
    const grant = await gateway.grantLocation(registry, "failing://root", {
      scope: "read",
    });
    const missing = await fetch(grant.locatorFor("missing"), {
      method: "HEAD",
    });
    const flaky = await fetch(grant.locatorFor("flaky"), { method: "HEAD" });
    const { state } = (await import(join(pluginPath, "index.ts"))) as {
      state: { attempts: number };
    };
    console.log(
      JSON.stringify({
        missing: missing.status,
        flaky: flaky.status,
        attempts: state.attempts,
      }),
    );
  } catch (error) {
    console.log(JSON.stringify({ error: (error as Error).message }));
  } finally {
    await gateway.close();
  }
} finally {
  await rm(dirname(nodeModulesPath), { recursive: true, force: true });
}
