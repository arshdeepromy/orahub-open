// Delivery to a product on the private network (http://<private IPv4>/...). The address was checked
// when an admin saved it (isPrivateHttpUrl), and is checked again here. No redirects, one deadline,
// and the answer's body is not read beyond its status.
import type { SafeFetchOptions } from "@orahub/http";
import { isPrivateHttpUrl } from "./config.js";

export function createPrivateFetch(fetcher: typeof fetch = fetch) {
  return async (url: string, options: SafeFetchOptions = {}): Promise<{ status: number }> => {
    if (!isPrivateHttpUrl(url)) throw new Error("Not a private-network address.");
    const response = await fetcher(url, {
      method: options.method ?? "GET",
      headers: options.headers,
      body: typeof options.body === "string" ? options.body : options.body && Buffer.from(options.body),
      redirect: "manual",
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
    });
    await response.body?.cancel();
    return { status: response.status };
  };
}
