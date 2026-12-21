# Plan: Make the Gateway a Plugin (Gateway Extension Point)

Refs flowscripter/io-gateway-http#43

Spec: [spec.md](spec.md). Nick approved the spec PR (io-gateway-http#48) without answering its five open questions, so this plan takes each recommended answer as accepted:

1. Gateway discovery is a separate `GatewayRegistry` in pluggable-io-framework, not part of `ProviderRegistry`.
2. The contract returns a locator string plus a declared locator kind (`url` or `path`). HTTP-only options stay in io-gateway-http's start options and pass through the extension point as an opaque config object.
3. flowscripter-io-cli gets no user-facing gateway command now. AC4 stays: the CLI gains gateway discovery, shown by tests.
4. The io-gateway-http work starts after io-gateway-http#47 (PR #51) merges, and reuses its plugin-store fixture and shared-api host.
5. io-gateway-http keeps `pluggable-io-framework` as a normal dependency. Only `pluggable-io-framework-api` becomes a peer dependency and a shared module.

The proposed criteria AC4 to AC8 are accepted with the spec.

## Work packages

### WP1: pluggable-io-framework-api: the gateway extension point and contract

- **Repo:** flowscripter/pluggable-io-framework-api
- **Covers:** AC1, AC8 (api README)
- **Commit type:** `feat: add the gateway extension point and contract` (minor release, additive)
- **Blocked by:** none

What changes:

1. **`src/gateway/IOGateway.ts` (new).** All types, no runtime code except the constant:
   - `PLUGGABLE_IO_FRAMEWORK_GATEWAY_FACTORY_EXTENSION_POINT = "@flowscripter/pluggable-io-framework/gateway-factory"`, with TSDoc matching the provider-factory constant.
   - `type IOGatewayScope = "read" | "read-write"` and `type IOGatewayLocatorKind = "url" | "path"`.
   - `interface IOGatewayWriteResult { operation: "write" | "delete"; path: string; error?: unknown }` (the shape of io-gateway-http's `WriteResult` today).
   - `interface IOGatewayGrant { readonly locator: string; locatorFor(path: string): string; settled(): Promise<readonly IOGatewayWriteResult[]>; revoke(): Promise<void> }`. `locator` is the root (container or single entry); `locatorFor` is for a path below a container root and throws for an entry root.
   - `interface IOGateway { readonly locatorKind: IOGatewayLocatorKind; grantLocation(resolver: ProviderResolver, location: string, options: { scope: IOGatewayScope }): Promise<IOGatewayGrant>; close(): Promise<void> }`. The grant owns the provider it resolves, as `HttpGateway.grantLocation` does.
   - `interface IOGatewayFactory<TConfig = unknown> { readonly id: string; readonly locatorKind: IOGatewayLocatorKind; readonly configSchema: ZodType<TConfig>; start(config?: TConfig): Promise<IOGateway> }`. `id` is what a host chooses by (AC6). The contract names no HTTP type (AC1).
2. **`index.ts`.** `export * from "./src/gateway/IOGateway.ts";`
3. **Tests.** `tests/gateway/IOGateway.test.ts`: the constant's value, and a fake factory and gateway over an in-memory resolver (from `tests/fixtures/exampleProvider.ts`) that compile against the interfaces and round-trip grant, `locatorFor`, `settled`, `revoke` and `close`.
4. **`README.md`.** A `## Gateways` section after `## Native Locators`: what a gateway is (the fallback when `getNativeLocator` gives `undefined`), the extension point constant, the contract, and the locator kinds. Run the api-doc-links tool for the new symbols.

### WP2: pluggable-io-framework: gateway discovery

- **Repo:** flowscripter/pluggable-io-framework
- **Covers:** AC6, AC8 (framework README)
- **Commit type:** `feat: discover gateway plugins` (minor release, additive)
- **Blocked by:** WP1

What changes:

1. **`package.json`.** Bump `@flowscripter/pluggable-io-framework-api` to the WP1 release.
2. **`src/registry/GatewayRegistry.ts` (new).** `class GatewayRegistry` over a `PluginManager`, the same shape as `ProviderRegistry`:
   - `discover()`: `registerExtensions` and `getRegisteredExtensions` for the gateway extension point, instantiate each factory once. Two factories with the same `id` fail with `Gateways "<handle a>" and "<handle b>" both provide id "<id>"`, as for a provider (protocol, kind) clash.
   - `getIds(): string[]` (sorted) and `getFactory(id?: string): IOGatewayFactory`. With `id`, that factory or an error listing the installed ids. Without `id`: the only factory when exactly one is installed, otherwise an error (none installed, or several, listing the ids so the host names one).
   - `startGateway(id?: string, config?: unknown): Promise<IOGateway>`: `getFactory(id)`, then `configSchema.parse(config)` and `start`.
   - It does not touch provider discovery, so a host that never serves a tool never loads a gateway plugin.
3. **`index.ts`.** Export `GatewayRegistry`.
4. **Tests.** `tests/fixtures/fakeFactories.ts`: a `makeFakeGatewayFactory({ id })`, and `makeFakePluginManager` takes an optional list of gateway factories under the new extension point. `tests/registry/GatewayRegistry.test.ts`: one installed and no id given returns it; two installed with an id chooses it; two installed with no id fails listing both ids; an unknown id fails; two with the same id fail discovery naming both handles; `startGateway` validates the config; provider discovery over the same fake manager is unaffected.
5. **`README/plugins.md` and `README.md`.** `## Extension Points` lists the gateway extension point; `## Discovery` describes `GatewayRegistry` and the id rules. The README key-concepts list mentions it in one line.

### WP3: io-gateway-http: the gateway as a plugin

- **Repo:** flowscripter/io-gateway-http (home)
- **Covers:** AC2, AC3, AC5, AC7, AC8 (gateway README)
- **Commit type:** `feat: provide the gateway as a plugin` (minor release; the library API only gains exports, AC5)
- **Blocked by:** WP1, WP2, and io-gateway-http#47 (PR #51, outside this plan)

What changes:

1. **`package.json`.**
   - Move `@flowscripter/pluggable-io-framework-api` from `dependencies` to `peerDependencies` (range: the WP1 release, `^3.<minor>.0`) and keep it in `devDependencies`.
   - Bump `@flowscripter/pluggable-io-framework` (still in `dependencies`) to the WP2 release.
   - Add `@flowscripter/dynamic-plugin-framework` to `peerDependencies` as `"*"`, as the IO plugins do; #47 already adds it to `devDependencies`.
   - Add `"pluggable-io-framework": { "extensionPoints": ["@flowscripter/pluggable-io-framework/gateway-factory"] }` (AC2).
2. **`src/HttpGatewayFactory.ts` (new).** `httpGatewayFactory: IOGatewayFactory<HttpGatewayOptions>` with `id: "http"`, `locatorKind: "url"`, a `configSchema` for `HttpGatewayOptions` (`retry` optional), and `start` calling `HttpGateway.start(config)`.
3. **`src/HttpGatewayPlugin.ts` (new).** A `Plugin` (types from `@flowscripter/dynamic-plugin-framework/plugin`) with one `ExtensionDescriptor` for the gateway extension point whose factory resolves to `httpGatewayFactory`, and `sharedModules: { "@flowscripter/pluggable-io-framework-api": packageJson.peerDependencies[...] }`, the same pattern as io-plugin-filesystem's `FilesystemPlugin.ts`.
4. **`src/HttpGateway.ts`.** `HttpGateway implements IOGateway`: add `readonly locatorKind = "url"`. `grantLocation` and `close(graceMs?)` already match; `GrantOptions.scope` becomes `IOGatewayScope`. `grant()`, `origin` and `start()` stay.
5. **`src/token/GatewayGrant.ts`.** `GatewayGrant implements IOGatewayGrant`: `locator` returns `url`, `locatorFor(path)` returns `urlFor(path)`. `GrantScope` becomes an alias of `IOGatewayScope`, and `WriteResult` in `src/token/WriteTracker.ts` an alias of `IOGatewayWriteResult`, so both exported names stay (AC5).
6. **`index.ts`.** `export { default } from "./src/HttpGatewayPlugin.ts";` and `export { httpGatewayFactory } from "./src/HttpGatewayFactory.ts";`. Every current export stays.
7. **Tests.**
   - `tests/GatewayPlugin.test.ts` (AC3): a store from #47's `createStoreFolder`/`linkPackage` holding io-plugin-filesystem and this repo itself (symlink the repo root as `@flowscripter/io-gateway-http`; its `bun` export is `index.ts`). The test imports only `pluggable-io-framework`, `pluggable-io-framework-api` and `dynamic-plugin-framework`: it discovers providers with `discoverPlugins` and the gateway with a `GatewayRegistry` over the same store, calls `startGateway()` with no id, grants a `file:` temp folder `read-write`, GETs and PUTs an entry through `locatorFor`, checks the file on disk and `settled()`, then revokes and closes. A static check in the same file asserts it has no import from `../index.ts` or `../src/`.
   - `tests/HttpGateway.test.ts` (AC2): the request cases (HEAD, ranged and full GET, 416, PUT/POST, DELETE, 404 for a missing entry, retried transient errors) run twice through a `describe.each` over two gateway sources: `HttpGateway.start()` and the discovered gateway from the store above, both granting with `grantLocation` over the `MemoryProvider` fixture through a `ProviderResolver`. No assertion changes.
   - `tests/SharedApi.test.ts` and `tests/fixtures/sharedApiHost.ts` from #47 (AC7): the host script also copies this package (`index.ts`, `src/`, `package.json`) into the temp store with a real copy of `pluggable-io-framework-api` under its own `node_modules`, discovers the gateway with `GatewayRegistry`, and serves the failing fixture plugin through it. With the api registered as a shared module: 404 for the missing entry and a retried transient error that succeeds.
   - `tests/Exports.test.ts` (AC5): `HttpGateway`, `GatewayGrant`, and a default export whose extension descriptor names the gateway extension point. The README Usage example compiles as a test (or is copied into one) and runs.
   - #47's `tests/PluginDependencies.test.ts` keeps passing: no IO plugin in `dependencies`, `peerDependencies` or `optionalDependencies`.
8. **`README.md`.** Key Features gains "installable as a gateway plugin"; Usage gains a "As a plugin" subsection: install into a plugin store, register the api as a shared module, discover with `GatewayRegistry`, `startGateway()`, `grantLocation`, `locatorFor`. The direct library example stays. Run the api-doc-links tool.

### WP4: flowscripter-io-cli: discover gateway plugins

- **Repo:** flowscripter/flowscripter-io-cli
- **Covers:** AC4
- **Commit type:** `chore: discover gateway plugins from the plugin store` (patch release: no user-facing command, per open question 3, but the released binary carries the new framework and api)
- **Blocked by:** WP1, WP2, WP3

What changes:

1. **`package.json`.** Bump `@flowscripter/pluggable-io-framework-api` and `@flowscripter/pluggable-io-framework` to the WP1 and WP2 releases. The api bump matters: the gateway plugin's `sharedModules` range is the WP1 minor, and a host whose registered api is older rejects it. Add `@flowscripter/io-gateway-http` (WP3 release) to `devDependencies` only.
2. **`src/util/gatewayRegistry.ts` (new).** `createGatewayRegistry(nodeModulesPath = getPluginsNodeModulesPath())`: a `GatewayRegistry` over the same `NpmPluginRepository` setup as `createProviderRegistry`, after `discover()`. `cli()` does not call it yet: no command serves a tool, and the first one (`exec`, pluggable-io-framework#20 Part 2) takes the registry from here. That keeps the CLI from loading gateway plugins on every run (open question 1).
3. **Tests.**
   - `tests/fixtures/pluginStore.ts`: an `installGatewayPlugin` next to `installFilesystemPlugin` (symlink the devDependency, `registerSharedIOApi()`).
   - `tests/util/gatewayRegistry.test.ts`: with io-gateway-http and io-plugin-filesystem in a temp store, `createGatewayRegistry` finds id `http`, starts it, grants a `file:` folder through the provider registry and reads an entry over HTTP. An empty store gives a registry with no ids.
   - `tests/PackageJson.test.ts` (or an extra case in an existing test): `@flowscripter/io-gateway-http` is not in `dependencies`, `peerDependencies` or `optionalDependencies`.
   - `functional_tests/features/plugin.feature`: a scenario that runs `plugin:add @flowscripter/io-gateway-http`, then checks the plugin store contains it and that `list` on a temp folder still exits 0 with the gateway installed (its package uses the same `pluggable-io-framework` namespace, so provider discovery must skip it).
4. **`README.md`.** Under `## Provider Plugins`, one paragraph: gateway plugins such as io-gateway-http can be installed with `plugin:add` and are discovered for the commands that serve native tools; no command uses one yet.

## Cross-repo testing

No repo in this plan has a prerelease channel: `release-bun-library` and `release-bun-executable` release only from `main`, so there is no `@next`. Each package starts once its blockers are released, and its PR tests against published versions:

- **WP1:** self-contained.
- **WP2:** uses the released WP1 api.
- **WP3:** starts after WP1 and WP2 are released and #47 is merged; its PR uses both releases.
- **WP4:** starts after WP3 is released; the bun tests use the io-gateway-http devDependency and the functional test installs it from npm with `plugin:add`.

While developing, an implementer may `bun link` an unreleased upstream build in the agent worktree, but removes the link before pushing: the PR's `bun.lock` must point at released versions.

## Cascade

- **WP1 release (api minor):** WP2, WP3 and WP4 take it as part of their own work. The scheduled `check-bun-dependencies` run opens bump PRs in the other dependents: io-plugin-filesystem, io-plugin-filesystem-native, io-plugin-http, io-plugin-s3 (devDependency only; their `^3.1.0` peer range already covers it) and example-host-webapp. None of these block this change.
- **WP2 release (framework minor):** WP3 and WP4 take it. io-plugin-filesystem-native gets a scheduled bump PR.
- **WP3 release (io-gateway-http minor):** no dependents in the repo graph. WP4 adds it as a devDependency.
- **WP4 release (flowscripter-io-cli patch):** the end product. The release workflow publishes the executable and the Homebrew and winget updates as for any release.

## Distillation

- **WP1:** api `README.md` `## Gateways`; `.claude/CLAUDE.md` notes the gateway contract file, that `locatorFor` throws for an entry root, and that renaming contract members is an api major.
- **WP2:** framework `README/plugins.md` and `README.md`; `.claude/CLAUDE.md` notes `GatewayRegistry` and its id rules; `design/adr/0002-separate-gateway-registry.md` (new, listed in `design/adr/README.md`): gateways are discovered by their own registry because a gateway consumes providers and is not one, so provider-only hosts never load gateway plugins.
- **WP3:** `README.md` "As a plugin"; `.claude/CLAUDE.md` notes the plugin entry, the api peer dependency, the two-source `describe.each`, and that the AC3 test must not import the package itself; `design/adr/0003-gateway-plugin-and-library.md` (new, in `design/adr/README.md`): io-gateway-http is both a library and a gateway plugin, the api is a peer dependency and shared module, `pluggable-io-framework` stays a dependency.
- **WP4:** `README.md` paragraph; `.claude/CLAUDE.md` notes `createGatewayRegistry`, that `cli()` doesn't call it yet and why, and the api-version coupling with the gateway's `sharedModules` range.

## Risks

- **#47 timing.** WP3 can't start until PR #51 merges. WP1 and WP2 don't depend on it.
- **Api moves to a peer dependency in io-gateway-http.** A library user's installed api must satisfy the new peer range (the WP1 minor). Bun and npm 7+ install peers, so this is a minor release, but a consumer pinned to an older api gets a peer warning. No flowscripter repo depends on io-gateway-http today.
- **Shared module reach for the copied gateway in AC7.** The copied gateway resolves `pluggable-io-framework` from the store, and that package imports the api too. If `registerSharedModules` doesn't redirect that nested import, `withRetry`'s `instanceof TransientIOError` check sees the wrong class and transient errors aren't retried. If the test shows that, stop and report it on io-gateway-http#43 before widening the change: the fix would be in `dynamic-plugin-framework` or in how the framework is installed in a store.
- **Self-symlink in AC3.** Symlinking the repo root into the store means its imports resolve through this repo's `node_modules`. If `NpmPluginRepository` or Bun rejects a package whose real path is the test's own repo, copy `index.ts`, `src/` and `package.json` instead, as the AC7 host does.
