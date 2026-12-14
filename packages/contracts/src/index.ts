// Wire contract shared by OraHub Connect and the products that talk to it.

/** Signature header: `t=<unix seconds>,v1=<hex hmac-sha256 of "<t>.<signed text>">`. 5 minute window. */
export const SIGNATURE_HEADER = "X-OraHub-Signature";
export const SIGNATURE_TOLERANCE_SECONDS = 300;
/** Which product key signed the request. */
export const PRODUCT_KEY_HEADER = "X-OraHub-Product";

/**
 * What a product signs on each request to OraHub: method, path with query, a newline, then the raw
 * body ("" for GET). Signing the path too means a signed request cannot be replayed on another case.
 */
export function signedRequestText(method: string, pathWithQuery: string, body: string): string {
  return `${method.toUpperCase()} ${pathWithQuery}\n${body}`;
}
