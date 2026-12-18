# Plan: Discovered IO Plugins Instead of Hard-Coded Dependencies

Refs flowscripter/io-gateway-http#41

Spec: [spec.md](spec.md). Nick approved option B and the recommended answers to the open questions on io-gateway-http#42, and accepted the proposed criteria 3 to 6. Open questions 5 and 6 are now flowscripter/.github#209 and io-gateway-http#43, outside this change.

The whole change is one work package in io-gateway-http. The published API, `src/` and `index.ts` don't change. AC6 is a comment on pluggable-io-framework#20, made as a step of that package rather than as a separate repo change.

## Work packages

### WP1: io-gateway-http: discover the IO plugins from a plugin store in the tests

- **Repo:** flowscripter/io-gateway-http
- **Covers:** AC1, AC2, AC3, AC4, AC5, AC6
- **Commit type:** `docs` for the squash title (`docs: discover IO plugins from a plugin store`), so the patch release republishes the README with the host contract (AC5) on npm. Everything else in the PR is tests and devDependencies. The gateway has no dependents, so the release cascades nowhere.
- **Blocked by:** io-gateway-http#32 (outside this plan). #32 bumps the four plugin devDependencies to the npm-built releases, deletes `tests/fixtures/untypedPlugins.d.ts` and adds the 404-after-DELETE assertions in the same test files this package rewrites. Its tests are on the unpushed local branch `test/32-typed-plugins`, and it waits on the release of io-plugin-filesystem-native#67. WP1 starts from `main` after #32 is merged.

What changes:

1. **`package.json`.** Add `@flowscripter/dynamic-plugin-framework` to `devDependencies` (for `NpmPluginRepository`, `DefaultPluginManager` and `registerSharedModules`). The four IO plugins stay in `devDependencies` only, as the source of what the tests install into a store. `dependencies`, `peerDependencies` and `optionalDependencies` gain nothing (AC1).
2. **`tests/fixtures/pluginStore.ts` (new).** `createPluginStore(packages)` makes a temp folder laid out like a plugin store (`<tmp>/node_modules/@flowscripter/<name>`), symlinks each named package from this repo's `node_modules`, and returns a `ProviderRegistry` over `new DefaultPluginManager([new NpmPluginRepository({ nodeModulesPath, packageJsonNamespace: "pluggable-io-framework" })])` after `discover()`, plus a cleanup function. Same pattern as `tests/fixtures/pluginStore.ts` in flowscripter-io-cli, without the CLI's env var. A symlinked plugin resolves `pluggable-io-framework-api` through its real path, so it shares this repo's copy.
3. **`tests/HttpGateway.test.ts`.** Drop the `@flowscripter/io-plugin-filesystem` and `@flowscripter/io-plugin-http` imports. "serves the local filesystem" grants `file:` locations with `grantLocation(registry, ...)` over a store holding io-plugin-filesystem. The io-plugin-http client of "HttpGateway with io-plugin-http as the client" comes from `registry.createProviderForLocation(url)` over a store holding io-plugin-http; the provider served there stays the in-repo `MemoryProvider`, which is a fixture, not an IO plugin.
4. **`tests/FilesystemNative.test.ts`.** Drop the plugin imports. Each comparison runs the same requests against two grants made with `grantLocation`, one from a store holding only io-plugin-filesystem and one from a store holding only io-plugin-filesystem-native, with the same test code for both (AC3). With only the native plugin in the store the registry's default kind for `file` is `native`, and `grantLocation` asks for the `host` domain. The DELETE and 404-after-DELETE tests from #32 keep their assertions and switch to these grants. The client-disconnect test wraps the provider in a spy: it gets the provider through `grantLocation` with a small `ProviderResolver` that delegates to the discovered registry and wraps the provider it returns.
5. **`tests/integration/s3.integration.test.ts`.** Drop the `S3IOProvider` import. A `ProviderResolver` delegates `createProviderForLocation` to a registry over a store holding io-plugin-s3, passing a structured `s3` location with the `S3_TEST_*` endpoint and credentials, because an `s3://` string can't carry an endpoint and `grantLocation` takes a string. The grant still goes through `grantLocation`, and the provider still comes from discovery.
6. **`tests/SharedApi.test.ts` and `tests/fixtures/sharedApiHost.ts` (new, AC4).** A fixture plugin package under `tests/fixtures/plugins/failing-io-plugin/` (a `package.json` declaring the `pluggable-io-framework` provider-factory extension point, and a factory whose provider throws `PermanentIOError` for a missing entry and `TransientIOError` a set number of times before it succeeds). The host script copies the fixture, and a real copy (not a symlink) of `pluggable-io-framework-api` under the fixture's own `node_modules`, into a temp store, so the plugin resolves its own copy of the api. It then discovers it, grants a location with `grantLocation`, and reports the status for a missing entry and the number of attempts for a transient failure. The test runs the host script in a child `bun` process twice, because `registerSharedModules` is process-global and can't be undone inside one `bun test` run:
   - with `registerSharedModules({ "@flowscripter/pluggable-io-framework-api": { exports: api } })` before discovery: expects 404 and a retried transient error that succeeds (AC4);
   - without it: records what happens. If it answers 500 and doesn't retry, the test asserts that, as the documented failure mode, and confirms the flowscripter-io-cli gap (see step 9). If it answers 404 anyway, the test asserts that, and the README states that registration isn't needed for this layout.
7. **`README.md` (AC5).** Under Usage, a host contract subsection: providers come from a `ProviderRegistry` that discovered the installed plugins and is passed to `grantLocation`; the host calls `registerSharedModules` for `@flowscripter/pluggable-io-framework-api` before `discover()`, with what goes wrong without it (from step 6). The Usage example shows the registry being built. Run the api-doc-links tool for any new symbol links.
8. **AC1 check.** A test reads `package.json` and asserts that no `@flowscripter/io-plugin-*` package is in `dependencies`, `peerDependencies` or `optionalDependencies`, and that no file under `src/` or `index.ts` imports one.
9. **Comments, not code.** When the PR is opened:
   - Post a comment on pluggable-io-framework#20 recording for Part 4 that the ffprobe, exiftool and mediainfo command plugins take the host's discovered `ProviderRegistry` (and pass it to `grantLocation`), and import no IO provider plugin (AC6). Link the spec.
   - Only if step 6 shows the 500 and no retry without registration: open a Bug on flowscripter-io-cli saying that `createProviderRegistry` doesn't call `registerSharedModules`, with the test as evidence and `Refs flowscripter/io-gateway-http#41`, and add it to the board. That bug is a separate issue, not part of this change.

Tests to add: `tests/fixtures/pluginStore.ts`, the swap comparison in `tests/FilesystemNative.test.ts`, `tests/SharedApi.test.ts` with its fixture plugin and host script, and the `package.json` and import check. Existing tests keep every assertion they have after #32 (AC2).

## Cross-repo testing

Not needed. WP1 changes only io-gateway-http and uses released packages: the four IO plugins at the versions #32 bumps them to, and `dynamic-plugin-framework` at its current release. No upstream work is unreleased.

## Cascade

None. io-gateway-http has no dependents in the repo graph, so the WP1 patch release is the end product. The scheduled `check-bun-dependencies` run keeps pulling plugin releases into the devDependencies, now through the plugin store rather than direct imports.

## Distillation

- `README.md`: the host contract (step 7).
- `.claude/CLAUDE.md`: replace the notes about direct plugin construction and `untypedPlugins.d.ts` with the store fixture, the AC4 child-process test and why it runs in a child process, and the `ProviderResolver` wrapper for S3 and the spy.
- `design/adr/0002-providers-from-host-registry.md` (new): the gateway never depends on an IO plugin; providers come from the host's discovered registry, and the host registers `pluggable-io-framework-api` as a shared module. Add it to `design/adr/README.md`.

## Risks

- **Shared module registration may not reach a plugin's own copy.** `registerSharedModules` uses a Bun virtual module keyed by specifier. If it doesn't apply to an import from inside a nested `node_modules`, AC4's registered case fails. Then the gap is in dynamic-plugin-framework, not here: stop, report it on io-gateway-http#41 with the test, and ask Nick before widening the change.
- **Native kind selection.** AC3 relies on the registry choosing `native` for `file` when only io-plugin-filesystem-native is in the store. If its default kind doesn't work that way, pass the kind explicitly through a delegating `ProviderResolver`, as for S3.
- **#32 timing.** WP1 can't start until #32 is merged, which waits on the release of io-plugin-filesystem-native#67.
