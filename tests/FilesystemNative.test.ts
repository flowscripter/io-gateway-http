import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FilesystemIOProvider } from "@flowscripter/io-plugin-filesystem";
import {
  NativeFilesystemIOProvider,
  nativeFilesystemConfigSchema,
} from "@flowscripter/io-plugin-filesystem-native";
import { HttpGateway } from "../index.ts";
import { bytesOf } from "./fixtures/MemoryProvider.ts";

const size = 3 * 1024 * 1024 + 17;
let dir: string;
let gateway: HttpGateway;

interface Observed {
  readonly status: number;
  readonly headers: Record<string, string | null>;
  readonly body: Uint8Array;
}

async function observe(response: Response): Promise<Observed> {
  const headers: Record<string, string | null> = {};
  for (const name of ["content-range", "accept-ranges", "content-type"]) {
    headers[name] = response.headers.get(name);
  }
  return { status: response.status, headers, body: new Uint8Array(await response.arrayBuffer()) };
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "gateway-native-"));
  gateway = HttpGateway.start();
});

afterAll(async () => {
  await gateway.close();
  await rm(dir, { recursive: true, force: true });
});

describe("HttpGateway serving io-plugin-filesystem-native", () => {
  const native = () => new NativeFilesystemIOProvider(nativeFilesystemConfigSchema.parse({}));

  async function grants(name: string) {
    const root = await mkdtemp(join(dir, `${name}-`));
    const js = join(root, "js");
    const nat = join(root, "native");
    for (const path of [js, nat]) {
      await Bun.write(join(path, "media.bin"), bytesOf(size));
    }
    return {
      js: gateway.grant(
        new FilesystemIOProvider(),
        { kind: "container", key: js },
        {
          scope: "read-write",
        },
      ),
      native: gateway.grant(native(), { kind: "container", key: nat }, { scope: "read-write" }),
      js_root: js,
      native_root: nat,
    };
  }

  test("HEAD and GET (full, ranged and unsatisfiable) match the js filesystem provider", async () => {
    const { js, native: nat } = await grants("read");
    const requests: Array<[string, RequestInit]> = [
      ["media.bin", { method: "HEAD" }],
      ["media.bin", {}],
      ["media.bin", { headers: { range: "bytes=1048570-2097160" } }],
      ["media.bin", { headers: { range: "bytes=-100" } }],
      ["media.bin", { headers: { range: "bytes=100-" } }],
      ["media.bin", { headers: { range: `bytes=${size}-` } }],
      ["missing.bin", {}],
    ];
    for (const [path, init] of requests) {
      const expected = await observe(await fetch(js.urlFor(path), init));
      const actual = await observe(await fetch(nat.urlFor(path), init));
      expect({ path, init, ...actual }).toEqual({ path, init, ...expected });
    }
    const ranged = await fetch(nat.urlFor("media.bin"), { headers: { range: "bytes=5-9" } });
    expect(ranged.status).toBe(206);
    expect(new Uint8Array(await ranged.arrayBuffer())).toEqual(
      new Uint8Array(bytesOf(size).slice(5, 10)),
    );
  });

  test("PUT writes the same file as the js filesystem provider", async () => {
    const { js, native: nat, js_root, native_root } = await grants("write");
    const body = new Uint8Array(bytesOf(2 * 1024 * 1024 + 3));
    const expected = await fetch(js.urlFor("out/up.bin"), { method: "PUT", body });
    const actual = await fetch(nat.urlFor("out/up.bin"), { method: "PUT", body });
    expect(actual.status).toBe(expected.status);
    expect(await readFile(join(native_root, "out/up.bin"))).toEqual(
      await readFile(join(js_root, "out/up.bin")),
    );
    expect((await nat.settled()).map((result) => result.error)).toEqual([undefined]);
  });

  test("DELETE removes the file and records the result", async () => {
    const { native: nat, native_root } = await grants("delete");
    const path = join(native_root, "gone.bin");
    await writeFile(path, "x");
    const response = await fetch(nat.urlFor("gone.bin"), { method: "DELETE" });
    expect(response.status).toBe(204);
    expect(await Bun.file(path).exists()).toBe(false);
    expect(await nat.settled()).toEqual([{ operation: "delete", path: "gone.bin" }]);
  });

  for (const provider of ["js", "native"] as const) {
    test(`after DELETE a ${provider} filesystem file answers 404 to HEAD, GET and DELETE`, async () => {
      const all = await grants(`gone-${provider}`);
      const grant = all[provider];
      const url = grant.urlFor("media.bin");
      expect((await fetch(url, { method: "DELETE" })).status).toBe(204);
      expect((await fetch(url, { method: "HEAD" })).status).toBe(404);
      expect((await fetch(url)).status).toBe(404);
      expect((await fetch(url, { headers: { range: "bytes=0-9" } })).status).toBe(404);
      expect((await fetch(url, { method: "DELETE" })).status).toBe(404);
    });
  }

  test("a client disconnect cancels the native read", async () => {
    const { native_root } = await grants("cancel");
    await Bun.write(join(native_root, "huge.bin"), new Uint8Array(64 * 1024 * 1024));
    const provider = native();
    const cancelled: unknown[] = [];
    const spy = (stream: ReadableStream) => {
      const reader = stream.getReader();
      return new ReadableStream(
        {
          pull: async (controller) => {
            const { done, value } = await reader.read();
            if (done) controller.close();
            else controller.enqueue(value);
          },
          cancel: (reason) => {
            cancelled.push(reason);
            return reader.cancel(reason);
          },
        },
        { highWaterMark: 0 },
      );
    };
    const spied = Object.assign(Object.create(provider), {
      getReadableStream: async (path: string) => {
        const handle = await provider.getReadableStream(path);
        return {
          ...handle,
          stream: spy(handle.stream as ReadableStream),
          readRange: async (start: number, end: number) =>
            spy(await (handle as never as RangeOpener).readRange(start, end)),
        };
      },
    }) as NativeFilesystemIOProvider;
    const grant = gateway.grant(spied, { kind: "container", key: native_root }, { scope: "read" });
    const response = await fetch(grant.urlFor("huge.bin"), { headers: { range: "bytes=0-" } });
    const reader = response.body!.getReader();
    await reader.read();
    const before = cancelled.length;
    await reader.cancel();
    await Bun.sleep(100);
    expect(cancelled.length).toBeGreaterThan(before);
  });
});

interface RangeOpener {
  readRange(start: number, end: number): Promise<ReadableStream>;
}
