import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type IOGateway,
  type IOGatewayGrant,
  type IOProvider,
  type LocationTarget,
  PayloadKind,
  type ProviderResolver,
  toWebReadableStream,
} from "@flowscripter/pluggable-io-framework-api";
import { HttpGateway } from "../index.ts";
import { bytesOf, MemoryProvider } from "./fixtures/MemoryProvider.ts";
import {
  createPluginStore,
  createStoreFolder,
  discoverGateways,
  linkGatewayPackage,
  type PluginStore,
  registerSharedIOApi,
} from "./fixtures/pluginStore.ts";

const retry = { maxRetries: 2, backoffMs: () => 0 };
let gateway: HttpGateway;
let provider: MemoryProvider;

beforeEach(() => {
  gateway = HttpGateway.start({ retry });
  provider = new MemoryProvider();
  provider.files.set("root/movie.mp4", bytesOf(1_000_000));
});

afterEach(async () => {
  await gateway.close();
});

describe("HttpGateway", () => {
  test("serves on a loopback ephemeral port under a random token", async () => {
    const a = gateway.grant(
      provider,
      { kind: "container", key: "root" },
      { scope: "read" },
    );
    const b = gateway.grant(
      provider,
      { kind: "container", key: "root" },
      { scope: "read" },
    );
    expect(a.url).toStartWith("http://127.0.0.1:");
    expect(a.url).not.toBe(b.url);
    const response = await fetch(a.urlFor("movie.mp4"), { method: "HEAD" });
    expect(response.headers.get("content-length")).toBe("1000000");
  });

  test("unknown tokens and revoked grants are 404", async () => {
    const grant = gateway.grant(
      provider,
      { kind: "container", key: "root" },
      { scope: "read" },
    );
    expect((await fetch(`${gateway.origin}/nope/movie.mp4`)).status).toBe(404);
    await grant.revoke();
    expect((await fetch(grant.urlFor("movie.mp4"))).status).toBe(404);
  });

  test("path traversal is rejected", async () => {
    const grant = gateway.grant(
      provider,
      { kind: "container", key: "root" },
      { scope: "read" },
    );
    const url = new URL(grant.urlFor("movie.mp4"));
    const response = await fetch(
      `${url.origin}${url.pathname.replace("movie.mp4", "a%2F..%2Fb")}`,
    );
    expect(response.status).toBe(403);
    expect((await fetch(`${gateway.origin}/`)).status).toBe(400);
  });

  test("a pattern target cannot be granted", () => {
    expect(() =>
      gateway.grant(
        provider,
        { kind: "pattern", containerKey: "root", pattern: "*" },
        { scope: "read" },
      ),
    ).toThrow(TypeError);
  });

  test("grantLocation resolves a provider and owns it", async () => {
    const requested: unknown[] = [];
    const resolver: ProviderResolver = {
      async createProviderForLocation(location, opts) {
        requested.push(location, opts);
        return { provider, target: { kind: "container", key: "root" } };
      },
    };
    const grant = await gateway.grantLocation(resolver, "mem://root", {
      scope: "read",
    });
    expect(requested).toEqual(["mem://root", { domain: "host" }]);
    expect(
      (await fetch(grant.urlFor("movie.mp4"), { method: "HEAD" })).status,
    ).toBe(200);
    await grant.revoke();
    expect(provider.disposed).toBe(true);
  });

  test("grantLocation disposes the provider when the grant is rejected", async () => {
    const resolver: ProviderResolver = {
      async createProviderForLocation() {
        return {
          provider: provider as IOProvider,
          target: {
            kind: "pattern",
            containerKey: "root",
            pattern: "*",
          } as LocationTarget,
        };
      },
    };
    await expect(
      gateway.grantLocation(resolver, "mem://", { scope: "read" }),
    ).rejects.toThrow(TypeError);
    expect(provider.disposed).toBe(true);
  });

  test("a client disconnect cancels the provider read lazily", async () => {
    provider.files.set("root/huge.bin", bytesOf(64 * 1024 * 1024));
    const grant = gateway.grant(
      provider,
      { kind: "container", key: "root" },
      { scope: "read" },
    );
    const response = await fetch(grant.urlFor("huge.bin"), {
      headers: { range: "bytes=0-" },
    });
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();
    await Bun.sleep(100);
    expect(provider.cancelled).toBe(2);
    expect(provider.chunksPulled).toBeLessThan(256);
  });

  test("Connection: close is echoed and the socket is closed", async () => {
    const grant = gateway.grant(
      provider,
      { kind: "container", key: "root" },
      { scope: "read" },
    );
    const url = new URL(grant.urlFor("movie.mp4"));
    let received = "";
    const closed = Promise.withResolvers<void>();
    const socket = await Bun.connect({
      hostname: url.hostname,
      port: Number(url.port),
      socket: {
        data(_socket, data) {
          received += data.toString();
        },
        close() {
          closed.resolve();
        },
        error() {},
      },
    });
    socket.write(
      `HEAD ${url.pathname} HTTP/1.1\r\nHost: ${url.host}\r\nConnection: close\r\n\r\n`,
    );
    await closed.promise;
    expect(received.toLowerCase()).toContain("connection: close");
  });

  test("keep-alive serves several requests on one connection", async () => {
    const grant = gateway.grant(
      provider,
      { kind: "container", key: "root" },
      { scope: "read" },
    );
    const url = new URL(grant.urlFor("movie.mp4"));
    let received = "";
    const socket = await Bun.connect({
      hostname: url.hostname,
      port: Number(url.port),
      socket: {
        data(_socket, data) {
          received += data.toString();
        },
        error() {},
      },
    });
    const head = `HEAD ${url.pathname} HTTP/1.1\r\nHost: ${url.host}\r\n\r\n`;
    socket.write(head);
    socket.write(head);
    await Bun.sleep(200);
    socket.end();
    expect(received.match(/HTTP\/1\.1 200/g)?.length).toBe(2);
  });

  test("ffmpeg-style chunked upload commits and is reported by settled", async () => {
    const grant = gateway.grant(
      provider,
      { kind: "container", key: "root" },
      { scope: "read-write" },
    );
    const chunks = async function* () {
      yield new Uint8Array([1, 2]);
      yield new Uint8Array([3]);
    };
    const response = await fetch(grant.urlFor("out.mkv"), {
      method: "PUT",
      body: new ReadableStream({
        async start(controller) {
          for await (const chunk of chunks()) controller.enqueue(chunk);
          controller.close();
        },
      }),
      // @ts-expect-error Bun streams request bodies without a declared length
      duplex: "half",
    });
    expect(response.status).toBe(201);
    expect(await grant.settled()).toEqual([
      { operation: "write", path: "out.mkv" },
    ]);
    expect(provider.files.get("root/out.mkv")).toEqual(
      new Uint8Array([1, 2, 3]),
    );
  });

  test("close waits for in-flight writes before stopping", async () => {
    const grant = gateway.grant(
      provider,
      { kind: "container", key: "root" },
      { scope: "read-write" },
    );
    let finish!: () => void;
    const slow = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1]));
        finish = () => controller.close();
      },
    });
    const upload = fetch(grant.urlFor("slow.bin"), {
      method: "PUT",
      body: slow,
      // @ts-expect-error Bun streams request bodies without a declared length
      duplex: "half",
    });
    await Bun.sleep(50);
    let closed = false;
    const closing = gateway.close().then(() => {
      closed = true;
    });
    await Bun.sleep(50);
    expect(closed).toBe(false);
    finish();
    expect((await upload).status).toBe(201);
    await closing;
    expect(provider.files.get("root/slow.bin")).toEqual(new Uint8Array([1]));
  });
});

describe("HttpGateway close", () => {
  test("closes connections still streaming after the grace period", async () => {
    provider.files.set("root/huge.bin", bytesOf(64 * 1024 * 1024));
    const grant = gateway.grant(
      provider,
      { kind: "container", key: "root" },
      { scope: "read" },
    );
    const response = await fetch(grant.urlFor("huge.bin"));
    await response.body!.getReader().read();
    const start = Date.now();
    await gateway.close(100);
    expect(Date.now() - start).toBeLessThan(1500);
  });
});

describe("HttpGateway with io-plugin-http as the client", () => {
  let httpStore: PluginStore;
  let fsStore: PluginStore;

  beforeAll(async () => {
    httpStore = await createPluginStore(["@flowscripter/io-plugin-http"]);
    fsStore = await createPluginStore(["@flowscripter/io-plugin-filesystem"]);
  });

  afterAll(async () => {
    await httpStore.cleanup();
    await fsStore.cleanup();
  });

  /** The io-plugin-http provider the store's registry creates for `url`. */
  async function clientFor(url: string): Promise<IOProvider> {
    return (await httpStore.registry.createProviderForLocation(url)).provider;
  }

  test("reads, ranges and properties of a memory provider", async () => {
    const grant = gateway.grant(
      provider,
      { kind: "container", key: "root" },
      { scope: "read" },
    );
    const url = grant.urlFor("movie.mp4");
    const client = await clientFor(url);
    const properties = await client.getProperties(url);
    expect(properties.size).toBe(1_000_000);
    expect(properties.contentType).toBe("video/mp4");
    const handle = await client.getReadableStream(url);
    const ranged = await (
      handle as unknown as {
        readRange(start: number, end: number): Promise<ReadableStream>;
      }
    ).readRange(10, 20);
    const bytes = Buffer.concat(
      await Array.fromAsync(
        toWebReadableStream(
          ranged as ReadableStream<never>,
        ) as AsyncIterable<Uint8Array>,
      ),
    );
    expect(new Uint8Array(bytes)).toEqual(bytesOf(1_000_000).slice(10, 20));
  });

  test("writes and deletes through to a memory provider", async () => {
    const grant = gateway.grant(
      provider,
      { kind: "container", key: "root" },
      { scope: "read-write" },
    );
    const url = grant.urlFor("up.bin");
    const client = await clientFor(url);
    const handle = await client.getWritableStream(url);
    const writer = (handle.stream as WritableStream).getWriter();
    await writer.write({
      payload: { kind: PayloadKind.Js, data: new Uint8Array([7, 8]) },
    });
    await writer.close();
    expect(provider.files.get("root/up.bin")).toEqual(new Uint8Array([7, 8]));
    await client.delete!(url);
    expect(provider.files.has("root/up.bin")).toBe(false);
  });

  test("serves the local filesystem", async () => {
    const dir = await mkdtemp(join(tmpdir(), "gateway-"));
    try {
      await writeFile(join(dir, "a.txt"), "hello gateway");
      const grant = await gateway.grantLocation(fsStore.registry, dir, {
        scope: "read-write",
      });
      const url = grant.urlFor("a.txt");
      const client = await clientFor(url);
      expect((await client.getProperties(url)).size).toBe(13);
      const ranged = await fetch(url, { headers: { range: "bytes=6-12" } });
      expect(await ranged.text()).toBe("gateway");
      expect(ranged.status).toBe(206);
      await fetch(grant.urlFor("b.txt"), { method: "PUT", body: "written" });
      expect(await readFile(join(dir, "b.txt"), "utf8")).toBe("written");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

/** The gateway `HttpGateway.start()` gives, and the one discovered from a plugin store holding this package. */
const gatewaySources: ReadonlyArray<
  [string, (store: string) => Promise<IOGateway>]
> = [
  ["HttpGateway.start()", async () => HttpGateway.start({ retry })],
  [
    "a discovered gateway plugin",
    async (store) =>
      (await discoverGateways(store)).startGateway("http", { retry }),
  ],
];

describe.each(gatewaySources)("requests to %s", (_name, startGateway) => {
  const size = 300_000;
  let store: string;
  let source: IOGateway;
  let memory: MemoryProvider;
  let grant: IOGatewayGrant;

  beforeAll(async () => {
    store = await createStoreFolder();
    await linkGatewayPackage(store);
    registerSharedIOApi();
  });

  afterAll(async () => {
    await rm(dirname(store), { recursive: true, force: true });
  });

  beforeEach(async () => {
    source = await startGateway(store);
    memory = new MemoryProvider();
    memory.files.set("root/movie.mp4", bytesOf(size));
    const resolver: ProviderResolver = {
      async createProviderForLocation() {
        return { provider: memory, target: { kind: "container", key: "root" } };
      },
    };
    grant = await source.grantLocation(resolver, "mem://root", {
      scope: "read-write",
    });
  });

  afterEach(async () => {
    await source.close();
  });

  test("HEAD maps properties and advertises ranges", async () => {
    const response = await fetch(grant.locatorFor("movie.mp4"), {
      method: "HEAD",
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-length")).toBe(String(size));
    expect(response.headers.get("accept-ranges")).toBe("bytes");
  });

  test("GET without a range serves the whole entry", async () => {
    const response = await fetch(grant.locatorFor("movie.mp4"));
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(
      new Uint8Array(bytesOf(size)),
    );
  });

  test("GET with a range is a 206", async () => {
    const response = await fetch(grant.locatorFor("movie.mp4"), {
      headers: { range: "bytes=100-199" },
    });
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe(`bytes 100-199/${size}`);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(
      bytesOf(size).slice(100, 200),
    );
  });

  test("an unsatisfiable range is a 416", async () => {
    const response = await fetch(grant.locatorFor("movie.mp4"), {
      headers: { range: `bytes=${size}-` },
    });
    expect(response.status).toBe(416);
    expect(response.headers.get("content-range")).toBe(`bytes */${size}`);
  });

  test("PUT and POST write and are reported by settled", async () => {
    const put = await fetch(grant.locatorFor("a.bin"), {
      method: "PUT",
      body: new Uint8Array([1, 2]),
    });
    const post = await fetch(grant.locatorFor("b.bin"), { method: "POST" });
    expect([put.status, post.status]).toEqual([201, 201]);
    expect(await grant.settled()).toEqual([
      { operation: "write", path: "a.bin" },
      { operation: "write", path: "b.bin" },
    ]);
    expect(memory.files.get("root/a.bin")).toEqual(new Uint8Array([1, 2]));
    expect(memory.files.get("root/b.bin")).toEqual(new Uint8Array());
  });

  test("DELETE removes the entry", async () => {
    const response = await fetch(grant.locatorFor("movie.mp4"), {
      method: "DELETE",
    });
    expect(response.status).toBe(204);
    expect(memory.files.has("root/movie.mp4")).toBe(false);
  });

  test("a missing entry is a 404", async () => {
    const response = await fetch(grant.locatorFor("missing.bin"), {
      method: "HEAD",
    });
    expect(response.status).toBe(404);
  });

  test("transient open failures are retried", async () => {
    memory.failOpens = 2;
    const response = await fetch(grant.locatorFor("movie.mp4"));
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(
      new Uint8Array(bytesOf(size)),
    );
  });
});
