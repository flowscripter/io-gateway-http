import { ptr, toArrayBuffer } from "bun:ffi";
import {
  HOST_DOMAIN,
  type Item,
  type NativePayload,
  PayloadKind,
} from "@flowscripter/pluggable-io-framework-api";

function copyPayload(payload: NativePayload): Uint8Array {
  try {
    if (payload.domain !== HOST_DOMAIN) {
      throw new TypeError(
        `The gateway can only read "${HOST_DOMAIN}" payloads, not "${payload.domain}"`,
      );
    }
    if (payload.length === 0) {
      return new Uint8Array(0);
    }
    return new Uint8Array(
      toArrayBuffer(payload.ptr as never, 0, payload.length),
    ).slice();
  } finally {
    payload.release();
  }
}

/**
 * A `js` view of a native `host` stream: each payload is copied into a JS
 * buffer and released. Items are read only when pulled, and cancelling the
 * returned stream cancels the native one.
 */
export function copyFromNative(
  source: ReadableStream<Item<PayloadKind.Native>>,
): ReadableStream<Item<PayloadKind.Js>> {
  const reader = source.getReader();
  return new ReadableStream<Item<PayloadKind.Js>>(
    {
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        controller.enqueue({
          attributes: value.attributes,
          payload: { kind: PayloadKind.Js, data: copyPayload(value.payload) },
        });
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
}

/**
 * Native `host` items pointing at the bytes of a `js` stream. Each payload
 * keeps its `Uint8Array` referenced until the sink releases it. Empty chunks
 * are skipped, since they have no address.
 */
export function pointToJs(
  source: ReadableStream<Item<PayloadKind.Js>>,
): ReadableStream<Item<PayloadKind.Native>> {
  const reader = source.getReader();
  return new ReadableStream<Item<PayloadKind.Native>>(
    {
      async pull(controller) {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            controller.close();
            return;
          }
          const { data } = value.payload;
          if (data.byteLength === 0) {
            continue;
          }
          const holder: { data?: Uint8Array } = { data };
          controller.enqueue({
            attributes: value.attributes,
            payload: {
              kind: PayloadKind.Native,
              domain: HOST_DOMAIN,
              ptr: ptr(data),
              length: data.byteLength,
              release() {
                holder.data = undefined;
              },
            },
          });
          return;
        }
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
}
