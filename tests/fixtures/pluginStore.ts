import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  DefaultPluginManager,
  NpmPluginRepository,
  registerSharedModules,
} from "@flowscripter/dynamic-plugin-framework";
import {
  GatewayRegistry,
  ProviderRegistry,
} from "@flowscripter/pluggable-io-framework";
import * as ioApi from "@flowscripter/pluggable-io-framework-api";
// The package's `exports` do not list package.json, so it is imported by path.
import ioApiPackageJson from "../../node_modules/@flowscripter/pluggable-io-framework-api/package.json" with { type: "json" };

export const IO_API_PACKAGE = "@flowscripter/pluggable-io-framework-api";

/** This repo's `node_modules`, where the IO plugin devDependencies are installed. */
export const repoNodeModules = resolve(
  import.meta.dir,
  "..",
  "..",
  "node_modules",
);

export interface PluginStore {
  readonly registry: ProviderRegistry;
  readonly nodeModulesPath: string;
  cleanup(): Promise<void>;
}

/**
 * Supplies this repo's copy of the IO API to every plugin which imports it,
 * as a host does. Process-global and idempotent.
 */
export function registerSharedIOApi(): void {
  registerSharedModules({
    [IO_API_PACKAGE]: { version: ioApiPackageJson.version, exports: ioApi },
  });
}

function pluginManagerFor(nodeModulesPath: string): DefaultPluginManager {
  const repository = new NpmPluginRepository({
    nodeModulesPath,
    packageJsonNamespace: "pluggable-io-framework",
  });
  return new DefaultPluginManager([repository]);
}

/** A `ProviderRegistry` that has discovered the plugins installed in `nodeModulesPath`. */
export async function discoverPlugins(
  nodeModulesPath: string,
): Promise<ProviderRegistry> {
  const registry = new ProviderRegistry(pluginManagerFor(nodeModulesPath));
  await registry.discover();
  return registry;
}

/** A `GatewayRegistry` that has discovered the gateways installed in `nodeModulesPath`. */
export async function discoverGateways(
  nodeModulesPath: string,
): Promise<GatewayRegistry> {
  const registry = new GatewayRegistry(pluginManagerFor(nodeModulesPath));
  await registry.discover();
  return registry;
}

/** A temp folder laid out like a plugin store, `<tmp>/node_modules`. */
export async function createStoreFolder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "io-gateway-http-plugins-"));
  const nodeModulesPath = join(root, "node_modules");
  await mkdir(nodeModulesPath);
  return nodeModulesPath;
}

/** Symlinks an installed package of this repo into a store folder. */
export async function linkPackage(
  nodeModulesPath: string,
  name: string,
): Promise<void> {
  const target = join(nodeModulesPath, name);
  await mkdir(dirname(target), { recursive: true });
  await symlink(join(repoNodeModules, name), target, "junction");
}

/** This repo's root, which is the io-gateway-http package. */
export const repoRoot = resolve(import.meta.dir, "..", "..");

/** Symlinks this repo into a store folder as `@flowscripter/io-gateway-http`. */
export async function linkGatewayPackage(
  nodeModulesPath: string,
): Promise<void> {
  const target = join(nodeModulesPath, "@flowscripter", "io-gateway-http");
  await mkdir(dirname(target), { recursive: true });
  await symlink(repoRoot, target, "junction");
}

/**
 * Installs the named packages from this repo's `node_modules` into a new
 * temp plugin store as symlinks, as `plugin:add` would, registers the IO API
 * as a shared module and discovers the store. A symlinked plugin resolves
 * the IO API through its real path, so it shares this repo's copy.
 */
export async function createPluginStore(
  packages: readonly string[],
): Promise<PluginStore> {
  const nodeModulesPath = await createStoreFolder();
  for (const name of packages) {
    await linkPackage(nodeModulesPath, name);
  }
  registerSharedIOApi();
  return {
    registry: await discoverPlugins(nodeModulesPath),
    nodeModulesPath,
    cleanup: () =>
      rm(dirname(nodeModulesPath), { recursive: true, force: true }),
  };
}
