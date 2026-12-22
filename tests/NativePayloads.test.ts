import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  PayloadKind,
  type ProviderResolver,
} from "@flowscripter/pluggable-io-framework-api";
import { HttpGateway } from "../index.ts";
import { bytesOf } from "./fixtures/MemoryProvider.ts";
import { NativeMemoryProvider } from "./fixtures/NativeMemoryProvider.ts";

const retry = { maxRetries: 2, backoffMs: () => 0 };
let gateway: HttpGateway;
let provider: NativeMemoryProvider;
const movie = bytesOf(1_000_000);

beforeEach(() => {
  gateway = HttpGateway.start({ retry });
  provider = new NativeMemoryProvider();
  provider.memory.files.set("root/movie.mp4", movie);
});

afterEach(async () => {
  await gateway.close();
});

describe("HttpGateway with a native provider", () => {
  test("HEAD, full GET and range GET copy native payloads and release them", async () => {
    const grant = gateway.grant(
      provider,
      { kind: "container", key: "root" },
      { scope: "read" },
    );
    const url = grant.urlFor("movie.mp4");
    const head = await fetch(url, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("1000000");
    expect(head.headers.get("accept-ranges")).toBe("bytes");

    const full = await fetch(url);
    expect(full.status).toBe(200);
    expect(new Uint8Array(await full.arrayBuffer())).toEqual(
      new Uint8Array(movie),
    );

    const ranged = await fetch(url, { headers: { range: "bytes=10-19" } });
    expect(ranged.status).toBe(206);
    expect(ranged.headers.get("content-range")).toBe("bytes 10-19/1000000");
    expect(new Uint8Array(await ranged.arrayBuffer())).toEqual(
      movie.slice(10, 20),
    );

    const past = await fetch(url, { headers: { range: "bytes=2000000-" } });
    expect(past.status).toBe(416);
    expect(past.headers.get("content-range")).toBe("bytes */1000000");

    expect(provider.issued).toBeGreaterThan(0);
    expect(provider.released).toBe(provider.issued);
  });

  test("a client disconnect cancels the native read", async () => {
    provider.memory.files.set("root/huge.bin", bytesOf(64 * 1024 * 1024));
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
    expect(provider.memory.cancelled).toBe(2);
    expect(provider.memory.chunksPulled).toBeLessThan(256);
    expect(provider.released).toBe(provider.issued);
  });

  test("PUT writes the request body as native payloads and DELETE deletes", async () => {
    const grant = gateway.grant(
      provider,
      { kind: "container", key: "root" },
      { scope: "read-write" },
    );
    const body = new Uint8Array(bytesOf(300_000));
    const put = await fetch(grant.urlFor("out.bin"), { method: "PUT", body });
    expect(put.status).toBe(201);
    expect(provider.memory.files.get("root/out.bin")).toEqual(body);

    const empty = await fetch(grant.urlFor("empty.bin"), { method: "PUT" });
    expect(empty.status).toBe(201);
    expect(provider.memory.files.get("root/empty.bin")).toEqual(
      new Uint8Array(0),
    );

    expect(
      (await fetch(grant.urlFor("out.bin"), { method: "DELETE" })).status,
    ).toBe(204);
    expect(provider.memory.files.has("root/out.bin")).toBe(false);
    expect(await grant.settled()).toEqual([
      { operation: "write", path: "out.bin" },
      { operation: "write", path: "empty.bin" },
      { operation: "delete", path: "out.bin" },
    ]);
  });

  test("a payload outside the host domain answers 500 and is released", async () => {
    provider.domain = "cuda:0";
    const grant = gateway.grant(
      provider,
      { kind: "container", key: "root" },
      { scope: "read" },
    );
    const full = await fetch(grant.urlFor("movie.mp4"));
    expect(full.status).toBe(500);
    await full.arrayBuffer();
    const range = await fetch(grant.urlFor("movie.mp4"), {
      headers: { Range: "bytes=10-99" },
    });
    expect(range.status).toBe(500);
    await range.arrayBuffer();
    expect(provider.issued).toBeGreaterThan(0);
    expect(provider.released).toBe(provider.issued);
  });

  test("grantLocation asks for the host domain and serves a native provider", async () => {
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
    expect(provider.kind).toBe(PayloadKind.Native);
    expect(
      (await fetch(grant.urlFor("movie.mp4"), { method: "HEAD" })).status,
    ).toBe(200);
    await grant.revoke();
    expect(provider.memory.disposed).toBe(true);
  });
});
