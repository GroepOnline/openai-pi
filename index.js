// Stable Pi entry point and public helpers.
// The compiled Pi loader maps host imports at the extension entry point.
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import activate from "./src/hosts/pi/extension.js";
export { registerAccounts } from "./src/hosts/pi/extension.js";
export default function extension(pi) { return activate(pi,builtinProviders); }
export { identity } from "./src/providers/openai/identity.js";
export { parseProviderNames, formatProviderName } from "./src/hosts/pi/names.js";
export { loadConfig, saveConfig } from "./src/providers/openai/config.js";
export { promptCacheTiers } from "./src/providers/openai/slot.js";
export { liveQuota } from "./src/providers/openai/live.js";
export { footerText } from "./src/providers/openai/footer.js";
export { headerWindows, rankAccountsByHeadroom } from "./src/providers/openai/quota.js";
export { windowSize, resetLabel } from "./src/core/windows.js";
