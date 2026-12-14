// Post-quantum TLS for every outgoing connection (GitHub, products, build agent, SSO, email).
// Hybrid ML-KEM (X25519MLKEM768, NIST FIPS 203) is offered first, so a recorded connection cannot be
// decrypted later by a quantum computer. Servers that do not support it yet fall back to X25519.
// Needs Node 26+ (OpenSSL 3.5+); older runtimes are refused at start.
import tls from "node:tls";

/** Preferred key exchange groups, in order. */
export const TLS_GROUPS = "X25519MLKEM768:X25519:P-256";
export const TLS_MIN_VERSION = "TLSv1.2" as const;

export function opensslSupportsMlKem(version: string = process.versions.openssl ?? ""): boolean {
  const [major = 0, minor = 0] = version.split(".").map((part) => Number.parseInt(part, 10));
  return major > 3 || (major === 3 && minor >= 5);
}

/** Call once at start, before any connection. Throws on a runtime without ML-KEM. */
export function applyTlsPolicy(): void {
  const nodeMajor = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
  if (nodeMajor < 26 || !opensslSupportsMlKem())
    throw new Error(
      `OraHub needs Node 26 or later (OpenSSL 3.5+) for post-quantum TLS; this is Node ${process.versions.node} with OpenSSL ${process.versions.openssl}.`,
    );
  tls.DEFAULT_ECDH_CURVE = TLS_GROUPS;
  tls.DEFAULT_MIN_VERSION = TLS_MIN_VERSION;
}
