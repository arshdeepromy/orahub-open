import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyTlsPolicy, opensslSupportsMlKem, TLS_GROUPS } from "../src/tls-policy.js";

// A throwaway self-signed certificate made for this run only (no key is kept in the repository).
function throwawayCertificate(): { cert: Buffer; key: Buffer } {
  const dir = mkdtempSync(join(tmpdir(), "orahub-tls-"));
  try {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:P-256",
        "-nodes",
        "-keyout",
        join(dir, "key.pem"),
        "-out",
        join(dir, "cert.pem"),
        "-days",
        "1",
        "-subj",
        "/CN=localhost",
      ],
      { stdio: "ignore" },
    );
    return { cert: readFileSync(join(dir, "cert.pem")), key: readFileSync(join(dir, "key.pem")) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const { cert, key } = throwawayCertificate();

describe("post-quantum TLS policy", () => {
  const saved = { curve: tls.DEFAULT_ECDH_CURVE, min: tls.DEFAULT_MIN_VERSION };
  let server: tls.Server;
  let port = 0;

  beforeAll(async () => {
    applyTlsPolicy();
    // A server that accepts only the hybrid post-quantum group: the handshake fails without it.
    server = tls.createServer({ cert, key, ecdhCurve: "X25519MLKEM768", minVersion: "TLSv1.3" }, (s) =>
      s.end(),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as { port: number }).port;
  });

  afterAll(() => {
    server.close();
    tls.DEFAULT_ECDH_CURVE = saved.curve;
    tls.DEFAULT_MIN_VERSION = saved.min;
  });

  it("knows which OpenSSL versions have ML-KEM", () => {
    expect(opensslSupportsMlKem("3.5.0")).toBe(true);
    expect(opensslSupportsMlKem("4.1.0")).toBe(true);
    expect(opensslSupportsMlKem("3.0.15+quic")).toBe(false);
    expect(opensslSupportsMlKem("")).toBe(false);
  });

  it("offers hybrid ML-KEM first by default", () => {
    expect(tls.DEFAULT_ECDH_CURVE).toBe(TLS_GROUPS);
    expect(TLS_GROUPS.split(":")[0]).toBe("X25519MLKEM768");
  });

  it("agrees on X25519MLKEM768 with a post-quantum-only server", async () => {
    const group = await new Promise<string | undefined>((resolve, reject) => {
      const socket = tls.connect({ host: "127.0.0.1", port, servername: "localhost", ca: cert }, () => {
        const info = socket.getEphemeralKeyInfo() as { name?: string };
        socket.end();
        resolve(info.name);
      });
      socket.on("error", reject);
    });
    expect(group).toBe("X25519MLKEM768");
  });
});
