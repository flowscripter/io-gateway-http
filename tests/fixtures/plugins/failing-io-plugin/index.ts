import {
  type EntryProperties,
  type IOProvider,
  type IOProviderFactory,
  PayloadKind,
  PermanentIOError,
  PLUGGABLE_IO_FRAMEWORK_PROVIDER_FACTORY_EXTENSION_POINT,
  TransientIOError,
} from "@flowscripter/pluggable-io-framework-api";
import { z } from "zod";

/** Failures `flaky` answers with before it succeeds, and the attempts made on it. */
export const state = { transientFailures: 2, attempts: 0 };

const unsupported = () => Promise.reject(new PermanentIOError("unsupported"));

/**
 * A `failing:` provider whose `missing` entry throws `PermanentIOError` and
 * whose `flaky` entry throws `TransientIOError` a set number of times before
 * it succeeds. Both errors are this plugin's own api copy's classes.
 */
const provider = {
  kind: PayloadKind.Js,
  async getProperties(path: string): Promise<EntryProperties> {
    if (path === "root/flaky") {
      state.attempts++;
      if (state.attempts <= state.transientFailures) {
        throw new TransientIOError("flaky");
      }
      return {
        size: 0,
        lastModified: undefined,
        isContainer: false,
        properties: {},
      };
    }
    throw new PermanentIOError(`missing ${path}`);
  },
  async getReadableStream() {
    return {
      kind: PayloadKind.Js,
      stream: new ReadableStream({ start: (c) => c.close() }),
    };
  },
  getWritableStream: unsupported,
  async [Symbol.asyncDispose]() {},
} as unknown as IOProvider<PayloadKind.Js>;

const factory: IOProviderFactory<
  Record<string, never>,
  PayloadKind.Js,
  Record<string, never>
> = {
  protocol: "failing",
  kind: PayloadKind.Js,
  configSchema: z.object({}),
  locationSchema: z.object({}),
  propertySchema: z.object({}),
  settablePropertySchema: z.object({}),
  parseLocationString: () => ({}),
  toProviderInputs: () => ({
    config: {},
    target: { kind: "container", key: "root" },
  }),
  createProvider: async () => provider,
};

export default {
  extensionDescriptors: [
    {
      extensionPoint: PLUGGABLE_IO_FRAMEWORK_PROVIDER_FACTORY_EXTENSION_POINT,
      factory: { create: async () => factory },
    },
  ],
};
