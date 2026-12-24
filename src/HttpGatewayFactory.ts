import type { IOGatewayFactory } from "@flowscripter/pluggable-io-framework-api";
import { z } from "zod";
import { HttpGateway, type HttpGatewayOptions } from "./HttpGateway.ts";

const httpGatewayOptionsSchema: z.ZodType<HttpGatewayOptions> = z.object({
  retry: z
    .object({
      maxRetries: z.number().int().nonnegative(),
      backoffMs: z
        .custom<(attempt: number) => number>(
          (value) => typeof value === "function",
          "backoffMs must be a function",
        )
        .optional(),
      onGap: z.enum(["continue", "fail"]).optional(),
    })
    .optional(),
});

/** The gateway factory io-gateway-http provides through its plugin, id `http`. */
export const httpGatewayFactory: IOGatewayFactory<HttpGatewayOptions> = {
  id: "http",
  locatorKind: "url",
  configSchema: z
    .optional(httpGatewayOptionsSchema)
    .transform((options) => options ?? {}),
  start(config) {
    return Promise.resolve(HttpGateway.start(config));
  },
};
