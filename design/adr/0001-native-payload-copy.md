# 0001: Native Payloads Cross the Gateway as Copies on Read and Pointers on Write

- **Status:** Proposed
- **Date:** 2026-12-10

## Context

The gateway serves `native` providers as well as `js` ones (io-gateway-http#31). HTTP bodies in Bun are JS `Uint8Array` chunks, so every native payload has to cross into or out of the JS heap. A native writable handle may also offer `BufferProvider` leases, but that capability is optional.

## Decision

- Reads: each `host` payload is copied into a new `Uint8Array` and released at once. The stream stays pull-based, and cancelling the response cancels the native stream.
- Writes: each request chunk is written to the handle's stream as a `host` payload pointing at the chunk's bytes, held until the sink releases it. Leases are not used.
- A payload in any other domain fails the response.
- `grantLocation` asks the resolver for the `host` domain and no kind, so the `js` provider is chosen when a protocol has both.

## Consequences

- Every native writable works, not only those that are `BufferProvider`s. A sink that copies into its own queue, as io-plugin-filesystem-native does, makes one copy per write.
- A read copy is made even when a zero-copy view would be possible, so the gateway never holds native memory after a chunk is enqueued.
- Device-domain providers (`cuda:0` and similar) are not served.
