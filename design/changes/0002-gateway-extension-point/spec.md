# Make the Gateway a Plugin (Gateway Extension Point)

Refs flowscripter/io-gateway-http#43

## Problem

IO providers are plugins: a host installs them into a plugin store and discovers them through the `pluggable-io-framework` provider-factory extension point, so they can be swapped after compile time (io-gateway-http#41, spec `design/changes/0001-io-plugin-discovery/spec.md`, option E). The gateway is not. A host that wants to hand a native tool a location it can open has to import `HttpGateway` from io-gateway-http, so the gateway is fixed at compile time. A second gateway, such as a future io-gateway-fuse that serves a location as a mounted path, could only be offered by depending on both packages.

This change adds a gateway extension point to the IO framework, makes io-gateway-http a plugin that provides it, and lets a host discover and start a gateway from its plugin store the same way it discovers IO providers.

Context today (`main` of each repo):

- `pluggable-io-framework-api` declares two extension points, provider-factory and payload-converter. `ProviderRegistry` in `pluggable-io-framework` discovers both through a `dynamic-plugin-framework` `PluginManager`.
- io-gateway-http is a library: `HttpGateway.start(options)`, `grant(provider, target, options)`, `grantLocation(resolver, location, options)`, and a `GatewayGrant` with `urlFor(path)`, `settled()` and `revoke()`. Its `package.json` declares no extension points.
- flowscripter-io-cli discovers IO providers from its store (`createProviderRegistry`) and registers its copy of `pluggable-io-framework-api` as a shared module (`registerSharedIOApi`). It does not use the gateway. The gateway's planned consumers are the tool runner and the ffprobe, exiftool and mediainfo command plugins (pluggable-io-framework#20 Part 2, #63, #64, #65), none of which exist yet.

## Acceptance criteria

1. `pluggable-io-framework-api` exports a gateway extension point constant and the gateway contract that a plugin implements through it. The contract names no HTTP type: a gateway can be started, can grant a location (through a `ProviderResolver`) with a `read` or `read-write` scope, gives the locator string a tool opens for a path inside a grant, reports the write and delete results of a grant once they settle, and can revoke a grant and close. (Nick's criterion 1, part 1.)
2. io-gateway-http is a plugin that provides that extension point: its `package.json` declares it under the `pluggable-io-framework` namespace, and the gateway it provides answers every request the current tests check (HEAD, ranged and full GET, 416, PUT/POST, DELETE, 404 for a missing entry, retried transient errors) exactly as `HttpGateway` does today. (Nick's criterion 1, part 2.)
3. A test installs io-gateway-http and an IO provider plugin into a temp plugin store, discovers both with `pluggable-io-framework` from a host that does not import io-gateway-http, starts the gateway, grants a `file:` location and reads and writes an entry over HTTP through the locator. (Nick's criterion 2.)
4. (proposed) flowscripter-io-cli discovers gateway plugins from its own plugin store alongside IO providers, so `flowscripter-io-cli plugin:add @flowscripter/io-gateway-http` makes the gateway available to the CLI with no dependency on io-gateway-http in its published `package.json`. A functional test in flowscripter-io-cli shows it.
5. (proposed) The direct library use stays as it is: `HttpGateway`, `grant`, `grantLocation`, `GatewayGrant` and their options are exported and behave unchanged, and the README Usage example still works. No major release of io-gateway-http.
6. (proposed) When more than one gateway is installed, the host chooses one by an identifier the gateway declares (for io-gateway-http, `http`); with one installed, discovery returns it without the host naming it. Two installed gateways with the same identifier fail discovery with an error naming both, as two provider factories for the same protocol and kind do today.
7. (proposed) Error mapping holds across the plugin boundary: a discovered gateway, loaded by a host that registers `pluggable-io-framework-api` as a shared module, still answers 404 for a missing entry and retries transient provider errors.
8. (proposed) The READMEs of io-gateway-http and pluggable-io-framework-api describe the gateway extension point and how a host discovers and starts a gateway, and the pluggable-io-framework README describes gateway discovery.

## Non-goals

- Changing the gateway's HTTP behaviour or the `grantLocation` resolver API (io-gateway-http#41 keeps them).
- Building io-gateway-fuse or any other second gateway.
- Building the tool runner, a CLI `exec` command or the ffprobe, exiftool and mediainfo command plugins (pluggable-io-framework#20, #63, #64, #65). They will take the gateway from the host, but that is their own work.
- A user-facing gateway command in flowscripter-io-cli (see Open questions).
- Changing the IO provider plugins or `dynamic-plugin-framework`.

## Affected repos

From the current repo graph: io-gateway-http depends on `pluggable-io-framework` and `pluggable-io-framework-api` and has no dependents. `pluggable-io-framework-api` is depended on by `pluggable-io-framework`, flowscripter-io-cli, io-gateway-http, example-host-webapp and the four IO plugins. `pluggable-io-framework` is depended on by flowscripter-io-cli, io-gateway-http and io-plugin-filesystem-native.

- **pluggable-io-framework-api**: gains the extension point constant and the gateway contract (AC1). Additive, a minor release, released first.
- **pluggable-io-framework**: discovers gateway plugins through a `PluginManager` and applies the identifier rules (AC6). Additive.
- **io-gateway-http** (home): implements the contract, declares the extension point and keeps its library API (AC2, AC3, AC5, AC7). It takes the api and framework releases above.
- **flowscripter-io-cli**: the host. Discovers gateways from its store (AC4). It already registers the api as a shared module, which AC7 relies on. io-gateway-http becomes at most a devDependency, for the functional test.
- Bump only, no code change: io-plugin-filesystem, io-plugin-filesystem-native, io-plugin-http, io-plugin-s3 and example-host-webapp, which pick up the new api release through the scheduled dependency check. The four IO plugins take the api as a peer dependency, so the minor release needs nothing from them.
- Not affected: dynamic-plugin-framework (`PluginManager`, `NpmPluginRepository` and `registerSharedModules` already cover a new extension point).

The `flowscripter/docs` requirements (`design/requirements.md`, `design/domain-model-concepts.md`) do not mention the gateway or native tool integration, so this change neither follows nor contradicts them.

## Open questions

1. **Where does gateway discovery live in pluggable-io-framework?** Either `ProviderRegistry.discover()` also collects gateway factories, or a separate `GatewayRegistry` over the same `PluginManager`. Recommended: a separate registry. `ProviderRegistry` is the `ProviderResolver` handed to every provider, and a gateway is a consumer of providers, not one of them; keeping them apart also lets a host that never serves a tool skip loading gateway plugins.
2. **How general is the contract?** A FUSE gateway's locator is a local path and an HTTP gateway's is a URL. Recommended: the contract returns a locator string plus a declared locator kind (`url` or `path`), matching what `getNativeLocator` returns for providers, so a tool runner can substitute either into a tool's arguments. HTTP-only options (port, hostname) stay in io-gateway-http's own start options, passed as an opaque config object through the extension point.
3. **Should flowscripter-io-cli get a user-facing command now (for example `serve <location>`, printing the URL and serving until interrupted)?** Recommended: no. AC4 wires discovery into the host and proves it with a test; the first user of the gateway in the CLI is the `exec` command of pluggable-io-framework#20 Part 2, which should define what the user sees. Drop AC4 instead if you want the CLI untouched until then.
4. **Order with io-gateway-http#47.** #47 (the #41 work package) rewrites the gateway tests to discover IO plugins from a store and adds the shared-api test that AC7 builds on. Recommended: this change's io-gateway-http work starts after #47 merges, and reuses its plugin-store fixture for AC3.
5. **Does io-gateway-http keep `pluggable-io-framework` as a dependency once it is a plugin?** It uses `withRetry` from it. Recommended: yes, as a normal dependency; only `pluggable-io-framework-api` needs to be a peer dependency and shared module, because only the api carries the classes checked with `instanceof` across the boundary.
