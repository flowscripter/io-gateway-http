import { PLUGGABLE_IO_FRAMEWORK_GATEWAY_FACTORY_EXTENSION_POINT } from "@flowscripter/pluggable-io-framework-api";
import type {
  ExtensionDescriptor,
  ExtensionFactory,
  Plugin,
} from "@flowscripter/dynamic-plugin-framework/plugin";
import { httpGatewayFactory } from "./HttpGatewayFactory.ts";
import packageJson from "../package.json" with { type: "json" };

const API_PACKAGE = "@flowscripter/pluggable-io-framework-api";

const httpGatewayExtensionFactory: ExtensionFactory = {
  create: () => Promise.resolve(httpGatewayFactory),
};

const httpGatewayExtensionDescriptor: ExtensionDescriptor = {
  extensionPoint: PLUGGABLE_IO_FRAMEWORK_GATEWAY_FACTORY_EXTENSION_POINT,
  factory: httpGatewayExtensionFactory,
};

const httpGatewayPlugin: Plugin = {
  extensionDescriptors: [httpGatewayExtensionDescriptor],
  // The range is the package.json peer dependency; tsc copies package.json into dist/.
  sharedModules: { [API_PACKAGE]: packageJson.peerDependencies[API_PACKAGE] },
};

export default httpGatewayPlugin;
