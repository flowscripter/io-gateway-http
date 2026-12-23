import { cp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { HttpGateway } from "../../index.ts";
import {
  createStoreFolder,
  discoverPlugins,
  IO_API_PACKAGE,
  linkPackage,
  registerSharedIOApi,
  repoNodeModules,
} from "./pluginStore.ts";

/**
 * Run as `bun sharedApiHost.ts [register]`. Installs the failing-io-plugin
 * fixture into a temp store with a real copy of the IO API under its own
 * `node_modules`, so it resolves its own copy unless the host registers the
 * api as a shared module. Prints a JSON report of what the gateway answers.
 */
const register = process.argv[2] === "register";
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
  if (register) {
    registerSharedIOApi();
  }
  const registry = await discoverPlugins(nodeModulesPath);
  const gateway = HttpGateway.start({
    retry: { maxRetries: 2, backoffMs: () => 0 },
  });
  try {
    const grant = await gateway.grantLocation(registry, "failing://root", {
      scope: "read",
    });
    const missing = await fetch(grant.urlFor("missing"), { method: "HEAD" });
    const flaky = await fetch(grant.urlFor("flaky"), { method: "HEAD" });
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
