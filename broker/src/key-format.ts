// API-key format check for `settings.set` (docs/PROTOCOL.md). A key is bound
// to a service; a text that cannot be that service's key (a pasted command, a
// key with spaces) is refused before it is stored. The prefixes come from the
// provider data (`keyPrefix`, `rejectPrefix`).

import { serviceFor } from "./provider-data.ts";

/** True when `key` (non-empty; "" means "forget") can be a key for `provider`. */
export function isValidKeyFormat(provider: string, baseUrl: string | undefined, key: string): boolean {
  const trimmed = key.trim();
  const service = serviceFor(provider, baseUrl);
  if (service?.rejectPrefix && trimmed.startsWith(service.rejectPrefix)) return false;
  return trimmed.length > 0 && !/\s/.test(trimmed) && trimmed.startsWith(service?.keyPrefix ?? "");
}
