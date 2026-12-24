# io-gateway-http

[![version](https://raw.githubusercontent.com/flowscripter/io-gateway-http/badges/version.svg)](https://github.com/flowscripter/io-gateway-http/releases)
[![build](https://github.com/flowscripter/io-gateway-http/actions/workflows/release-bun-library.yml/badge.svg?branch=main)](https://github.com/flowscripter/io-gateway-http/actions/workflows/release-bun-library.yml?query=branch%3Amain+is%3Asuccess)
[![coverage](https://raw.githubusercontent.com/flowscripter/io-gateway-http/badges/coverage.svg)](https://github.com/flowscripter/io-gateway-http/blob/badges/coverage.md)
[![docs](https://raw.githubusercontent.com/flowscripter/io-gateway-http/badges/docs.svg)](https://flowscripter.github.io/io-gateway-http/index.html)
[![license](https://raw.githubusercontent.com/flowscripter/io-gateway-http/badges/license.svg)](https://github.com/flowscripter/io-gateway-http/blob/main/LICENSE)

> Local HTTP gateway serving [pluggable-io-framework](https://github.com/flowscripter/pluggable-io-framework) IOProvider locations to tools that only speak HTTP

## Key Features

- Serves any IOProvider location, so a tool can read from and write to
  `s3:`, `http(s):`, `file:` or a composite provider without knowing about
  them.
- Serves `js` and `native` providers. A `native` provider's `host` payloads
  are copied into the response body and released, and request bodies are
  written to it as `host` payloads pointing at the received bytes. A payload
  in any other memory domain fails the read: a `500` when it is the first
  payload, otherwise an aborted body.
- A read's first chunk is read before the response is sent, so a read that
  fails at once answers with an error status instead of a failed `200` body.
- Listens on a loopback ephemeral port. Access is by grant: each grant has a
  random token as the first path segment (`http://127.0.0.1:<port>/<token>/<path>`),
  so relative references such as HLS playlists, image sequences and segment
  outputs resolve against the grant root with no client configuration.
- A grant is a root (a container or a single entry) plus a scope, `read` or
  `read-write`. Paths are decoded and normalised, and anything that would
  escape the root is rejected.
- Request mapping:
  - `HEAD` reports size, last modified, content type and etag. `Accept-Ranges: bytes` is only
    sent when the handle is range readable.
  - `GET` with a single range (`a-b`, `a-`, `-n`) answers `206`. A single range starting
    at or past the end answers `416` with `Content-Range: bytes */<size>`. A multi-range,
    malformed or inverted (`9-3`) `bytes` range is ignored (RFC 9110), as are other units
    and ranges on entries that are not range readable: the whole entry is served with `200`.
  - `PUT` and `POST` stream the request body to the provider, chunked or not.
  - `DELETE` calls the provider's `delete`.
  - Unbounded sources are streamed as a chunked `200` with `Accept-Ranges: none`.
- Reads are lazy with backpressure, and a client disconnect cancels the
  provider read, so a seek (dropping an open-ended range request and opening a
  new one) does not cost the data it skipped.
- Responses are never capped below the requested range, because curl-based
  clients treat a short `206` as the end of the file.
- `Connection: close` is echoed when the client sends it, and keep-alive is
  supported.
- Transient provider failures are retried by the gateway with [`withRetry`](https://flowscripter.github.io/pluggable-io-framework/functions/withRetry.html),
  including resuming a read part way through, so the client does not see them.
- Every write and delete is recorded per grant. A tool's exit code says
  nothing about whether its uploads committed, so wait for `settled()` and take
  success or failure from the results.
- Installable as a gateway plugin: the package's default export provides the
  pluggable-io-framework gateway extension point with id `http`, so a host can
  discover and start it from its plugin store without importing this package.

## Usage

```typescript
import {
  DefaultPluginManager,
  NpmPluginRepository,
  registerSharedModules,
} from "@flowscripter/dynamic-plugin-framework";
import { ProviderRegistry } from "@flowscripter/pluggable-io-framework";
import * as ioApi from "@flowscripter/pluggable-io-framework-api";
import { HttpGateway } from "@flowscripter/io-gateway-http";

// before the first plugin is loaded
registerSharedModules({
  "@flowscripter/pluggable-io-framework-api": {
    version: ioApiVersion,
    exports: ioApi,
  },
});
const registry = new ProviderRegistry(
  new DefaultPluginManager([
    new NpmPluginRepository({
      nodeModulesPath: pluginStorePath,
      packageJsonNamespace: "pluggable-io-framework",
    }),
  ]),
);
await registry.discover();

const gateway = HttpGateway.start();

const grant = await gateway.grantLocation(registry, "s3://bucket/media/", {
  scope: "read-write",
});

// pass grant.urlFor("input.mkv") and grant.urlFor("out/playlist.m3u8") to the tool

const results = await grant.settled();
const failed = results.filter((result) => result.error !== undefined);

await grant.revoke();
await gateway.close();
```

`grant(provider, target, options)` serves a provider the caller already owns.
`grantLocation(resolver, location, options)` resolves a provider for the
location (the `js` one when the protocol has both kinds, and the `host`
domain for a `native` one) and disposes it when the grant is revoked.

### As a Plugin

Installed into a host's plugin store, the package provides the
[`PLUGGABLE_IO_FRAMEWORK_GATEWAY_FACTORY_EXTENSION_POINT`](https://flowscripter.github.io/pluggable-io-framework-api/variables/PLUGGABLE_IO_FRAMEWORK_GATEWAY_FACTORY_EXTENSION_POINT.html) extension point under
the `pluggable-io-framework` namespace of its `package.json`. The host
registers its copy of `@flowscripter/pluggable-io-framework-api` as a shared
module (as above), discovers the gateway with a [`GatewayRegistry`](https://flowscripter.github.io/pluggable-io-framework/classes/GatewayRegistry.html) over the
same store, and uses it through the [`IOGateway`](https://flowscripter.github.io/pluggable-io-framework-api/interfaces/IOGateway.html) contract:

```typescript
import { GatewayRegistry } from "@flowscripter/pluggable-io-framework";

// providers: the ProviderRegistry discovered above
const gateways = new GatewayRegistry(
  new DefaultPluginManager([
    new NpmPluginRepository({
      nodeModulesPath: pluginStorePath,
      packageJsonNamespace: "pluggable-io-framework",
    }),
  ]),
);
await gateways.discover();

// no id is needed while one gateway is installed; this one's id is "http"
const gateway = await gateways.startGateway();

const grant = await gateway.grantLocation(providers, "s3://bucket/media/", {
  scope: "read-write",
});

// pass grant.locatorFor("input.mkv") to the tool: a URL, as gateway.locatorKind is "url"

const results = await grant.settled();

await grant.revoke();
await gateway.close();
```

The config passed to `startGateway(id, config)` is validated by the factory's
`configSchema` and takes the same `retry` option as `HttpGateway.start()`.
[`HttpGateway`](https://flowscripter.github.io/io-gateway-http/classes/HttpGateway.html) and [`GatewayGrant`](https://flowscripter.github.io/io-gateway-http/classes/GatewayGrant.html) implement [`IOGateway`](https://flowscripter.github.io/pluggable-io-framework-api/interfaces/IOGateway.html) and [`IOGatewayGrant`](https://flowscripter.github.io/pluggable-io-framework-api/interfaces/IOGatewayGrant.html),
so `locator` and `locatorFor` are `url` and `urlFor`.

### Host Contract

The gateway depends on no IO plugin. It serves whatever protocols the host's
plugins provide, so plugins can be installed or removed without rebuilding
the gateway or the host:

- Providers come from a [`ProviderRegistry`](https://flowscripter.github.io/pluggable-io-framework/classes/ProviderRegistry.html) that discovered the installed IO
  plugins (for example with an [`NpmPluginRepository`](https://flowscripter.github.io/dynamic-plugin-framework/classes/NpmPluginRepository.html) over the host's plugin
  store), passed to `grantLocation`. Nothing that uses the gateway imports an
  IO provider plugin.
- Before `discover()`, the host registers its copy of
  `@flowscripter/pluggable-io-framework-api` with [`registerSharedModules`](https://flowscripter.github.io/dynamic-plugin-framework/functions/registerSharedModules.html)
  from dynamic-plugin-framework. Without it:
  - A plugin that declares the api in its `sharedModules`, as every published
    flowscripter IO plugin does, is rejected at discovery, so its protocol
    has no provider.
  - A plugin that doesn't declare it, installed so that it resolves its own
    copy of the api, is discovered, but its [`PermanentIOError`](https://flowscripter.github.io/pluggable-io-framework-api/classes/PermanentIOError.html) and
    [`TransientIOError`](https://flowscripter.github.io/pluggable-io-framework-api/classes/TransientIOError.html) are not the host's classes. A missing entry answers
    `500` instead of `404`, and transient failures are not retried.

## Further Details

- [Development](./README/development.md)
- [API Documentation](https://flowscripter.github.io/io-gateway-http/index.html)

## Design Records

- [Architecture decision records](design/adr/) for decisions specific to this repo
- [Change specs and plans](design/changes/) from the agentic development workflow

## License

MIT © Flowscripter
