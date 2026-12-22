import { ptr, toArrayBuffer } from "bun:ffi";
import {
  type EntryProperties,
  type IOProvider,
  type Item,
  isRangeReadable,
  PayloadKind,
  type StreamHandle,
} from "@flowscripter/pluggable-io-framework-api";
import { MemoryProvider } from "./MemoryProvider.ts";

type NativeItem = Item<PayloadKind.Native>;

/**
 * A native provider over a `MemoryProvider`: reads yield native payloads
 * pointing at copies of the memory chunks, and writes copy native payloads
 * back. Counts payloads released by the gateway and by the provider.
 */
export class NativeMemoryProvider implements IOProvider<PayloadKind.Native> {
  readonly kind = PayloadKind.Native;
  readonly memory = new MemoryProvider();
  domain = "host";
  issued = 0;
  released = 0;

  async [Symbol.asyncDispose](): Promise<void> {
    await this.memory[Symbol.asyncDispose]();
  }

  getProperties(path: string): Promise<EntryProperties> {
    return this.memory.getProperties(path);
  }

  delete(path: string): Promise<void> {
    return this.memory.delete(path);
  }

  async getReadableStream(
    path: string,
  ): Promise<StreamHandle<PayloadKind.Native>> {
    const handle = await this.memory.getReadableStream(path);
    const native: StreamHandle<PayloadKind.Native> = {
      kind: PayloadKind.Native,
      bounded: handle.bounded,
      stream: this.#toNative(
        handle.stream as ReadableStream<Item<PayloadKind.Js>>,
      ),
    };
    if (!isRangeReadable(handle)) {
      return native;
    }
    return {
      ...native,
      readRange: async (start: number, end: number) =>
        this.#toNative(await handle.readRange(start, end)),
    } as StreamHandle<PayloadKind.Native>;
  }

  async getWritableStream(
    path: string,
  ): Promise<StreamHandle<PayloadKind.Native>> {
    const handle = await this.memory.getWritableStream(path);
    const writer = (
      handle.stream as WritableStream<Item<PayloadKind.Js>>
    ).getWriter();
    return {
      kind: PayloadKind.Native,
      stream: new WritableStream<NativeItem>({
        async write(item) {
          const { ptr: address, length } = item.payload;
          const data = new Uint8Array(
            toArrayBuffer(address as never, 0, length),
          ).slice();
          item.payload.release();
          await writer.write({ payload: { kind: PayloadKind.Js, data } });
        },
        close: () => writer.close(),
        abort: (reason) => writer.abort(reason),
      }),
    };
  }

  #toNative(
    source: ReadableStream<Item<PayloadKind.Js>>,
  ): ReadableStream<NativeItem> {
    const reader = source.getReader();
    let cancelled = false;
    return new ReadableStream<NativeItem>(
      {
        pull: async (controller) => {
          const { done, value } = await reader.read();
          // A chunk read after a cancel would be dropped by the cancelled stream, so it is never issued.
          if (cancelled) {
            return;
          }
          if (done) {
            controller.close();
            return;
          }
          const holder: { data?: Uint8Array } = { data: value.payload.data };
          let released = false;
          this.issued += 1;
          controller.enqueue({
            payload: {
              kind: PayloadKind.Native,
              domain: this.domain,
              ptr: ptr(value.payload.data),
              length: value.payload.data.byteLength,
              release: () => {
                if (!released) {
                  released = true;
                  holder.data = undefined;
                  this.released += 1;
                }
              },
            },
          });
        },
        cancel: (reason) => {
          cancelled = true;
          return reader.cancel(reason);
        },
      },
      { highWaterMark: 0 },
    );
  }
}
