import { describe, expect, it } from "vitest";
import {
  createSafeFetch,
  type ResolvedAddress,
  type Resolver,
  SafeFetchError,
  safeFetch,
  type Transport,
  type TransportRequest,
} from "../src/index.js";

const PUBLIC: ResolvedAddress = { address: "93.184.216.34", family: 4 };

function fakeDns(table: Record<string, ResolvedAddress[]>) {
  const calls: string[] = [];
  const resolve: Resolver = async (host) => {
    calls.push(host);
    const found = table[host];
    if (!found) throw new Error("ENOTFOUND");
    return found;
  };
  return { resolve, calls };
}

async function* chunks(...parts: (string | Uint8Array)[]) {
  for (const p of parts) yield typeof p === "string" ? new TextEncoder().encode(p) : p;
}

function fakeTransport(
  respond: (req: TransportRequest) => {
    status?: number;
    headers?: Record<string, string>;
    body?: AsyncIterable<Uint8Array>;
  },
) {
  const requests: TransportRequest[] = [];
  const transport: Transport = async (req) => {
    requests.push(req);
    const r = respond(req);
    return { status: r.status ?? 200, headers: r.headers ?? {}, body: r.body ?? chunks("ok") };
  };
  return { transport, requests };
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof SafeFetchError) return e.code;
    throw e;
  }
  return "no error";
}

describe("safeFetch: what is allowed", () => {
  it("connects to the checked address, keeps the host name, and returns the body", async () => {
    const dns = fakeDns({ "hooks.example.com": [PUBLIC] });
    const t = fakeTransport(() => ({
      status: 201,
      headers: { "Content-Type": "application/json" },
      body: chunks('{"a":', "1}"),
    }));
    const res = await safeFetch(
      "https://hooks.example.com:8443/path?x=1",
      { method: "post", headers: { "x-test": "1" }, body: "hello" },
      { resolve: dns.resolve, transport: t.transport },
    );
    expect(res.status).toBe(201);
    expect(res.headers["content-type"]).toBe("application/json");
    expect(res.text()).toBe('{"a":1}');
    expect(res.json()).toEqual({ a: 1 });
    expect(dns.calls).toEqual(["hooks.example.com"]); // resolved once
    const req = t.requests[0];
    expect(req?.address).toBe("93.184.216.34");
    expect(req?.family).toBe(4);
    expect(req?.url.host).toBe("hooks.example.com:8443");
    expect(req?.method).toBe("POST");
    expect(req?.headers["x-test"]).toBe("1");
    expect(req?.headers["content-length"]).toBe("5");
    expect(new TextDecoder().decode(req?.body)).toBe("hello");
  });
  it("accepts a public IP literal without DNS", async () => {
    const dns = fakeDns({});
    const t = fakeTransport(() => ({}));
    await safeFetch("https://93.184.216.34/", {}, { resolve: dns.resolve, transport: t.transport });
    await safeFetch("https://[2606:4700:4700::1111]/", {}, { resolve: dns.resolve, transport: t.transport });
    expect(dns.calls).toEqual([]);
    expect(t.requests.map((r) => [r.address, r.family])).toEqual([
      ["93.184.216.34", 4],
      ["2606:4700:4700::1111", 6],
    ]);
  });
  it("pins the first address when there are several public ones", async () => {
    const dns = fakeDns({ "a.example": [PUBLIC, { address: "2606:4700:4700::1111", family: 6 }] });
    const t = fakeTransport(() => ({}));
    await safeFetch("https://a.example/", {}, { resolve: dns.resolve, transport: t.transport });
    expect(t.requests[0]?.address).toBe("93.184.216.34");
  });
  it("createSafeFetch binds the fakes", async () => {
    const dns = fakeDns({ "a.example": [PUBLIC] });
    const t = fakeTransport(() => ({ body: chunks("bound") }));
    const f = createSafeFetch({ resolve: dns.resolve, transport: t.transport });
    expect((await f("https://a.example/")).text()).toBe("bound");
  });
});

describe("safeFetch: what is refused", () => {
  it("refuses non-https and odd URLs before any DNS", async () => {
    const dns = fakeDns({ "a.example": [PUBLIC] });
    const t = fakeTransport(() => ({}));
    const deps = { resolve: dns.resolve, transport: t.transport };
    expect(await code(safeFetch("http://a.example/", {}, deps))).toBe("not_https");
    expect(await code(safeFetch("ftp://a.example/", {}, deps))).toBe("not_https");
    expect(await code(safeFetch("file:///etc/passwd", {}, deps))).toBe("not_https");
    expect(await code(safeFetch("not a url", {}, deps))).toBe("invalid_url");
    expect(await code(safeFetch("https://user:pw@a.example/", {}, deps))).toBe("invalid_url");
    expect(dns.calls).toEqual([]);
    expect(t.requests).toEqual([]);
  });
  it.each([
    ["127.0.0.1"],
    ["10.0.0.5"],
    ["192.168.1.10"],
    ["172.16.0.1"],
    ["169.254.169.254"],
    ["100.64.0.1"],
    ["224.0.0.1"],
    ["0.0.0.0"],
    ["::1"],
    ["fd00:ec2::254"],
    ["fc00::1"],
    ["fe80::1"],
    ["ff02::1"],
    ["::ffff:127.0.0.1"],
  ])("refuses a host that resolves to %s", async (address) => {
    const dns = fakeDns({ "evil.example": [{ address, family: address.includes(":") ? 6 : 4 }] });
    const t = fakeTransport(() => ({}));
    expect(
      await code(safeFetch("https://evil.example/", {}, { resolve: dns.resolve, transport: t.transport })),
    ).toBe("blocked_address");
    expect(t.requests).toEqual([]);
  });
  it("refuses the whole host when any one answer is private", async () => {
    const dns = fakeDns({ "mixed.example": [PUBLIC, { address: "10.0.0.1", family: 4 }] });
    const t = fakeTransport(() => ({}));
    expect(
      await code(safeFetch("https://mixed.example/", {}, { resolve: dns.resolve, transport: t.transport })),
    ).toBe("blocked_address");
    expect(t.requests).toEqual([]);
  });
  it("refuses private IP literals, including tricky spellings the URL parser normalises", async () => {
    const dns = fakeDns({});
    const t = fakeTransport(() => ({}));
    for (const url of [
      "https://127.0.0.1/",
      "https://2130706433/", // 127.0.0.1 as one number
      "https://0x7f.1/",
      "https://[::1]/",
      "https://[::ffff:169.254.169.254]/",
      "https://169.254.169.254/latest/meta-data",
    ]) {
      expect(await code(safeFetch(url, {}, { resolve: dns.resolve, transport: t.transport }))).toBe(
        "blocked_address",
      );
    }
    expect(t.requests).toEqual([]);
  });
  it("reports DNS failure and empty answers", async () => {
    const dns = fakeDns({ "empty.example": [] });
    const t = fakeTransport(() => ({}));
    const deps = { resolve: dns.resolve, transport: t.transport };
    expect(await code(safeFetch("https://missing.example/", {}, deps))).toBe("dns_failed");
    expect(await code(safeFetch("https://empty.example/", {}, deps))).toBe("dns_failed");
  });
  it("does not follow redirects", async () => {
    const dns = fakeDns({ "a.example": [PUBLIC] });
    for (const status of [301, 302, 303, 307, 308]) {
      const t = fakeTransport(() => ({ status, headers: { location: "https://169.254.169.254/" } }));
      expect(
        await code(safeFetch("https://a.example/", {}, { resolve: dns.resolve, transport: t.transport })),
      ).toBe("redirect");
      expect(t.requests).toHaveLength(1);
    }
  });
  it("a rebinding resolver cannot change the address after the check", async () => {
    // The resolver answers differently on the 2nd call. We must only ever call it once.
    let calls = 0;
    const resolve: Resolver = async () => {
      calls += 1;
      return calls === 1 ? [PUBLIC] : [{ address: "127.0.0.1", family: 4 }];
    };
    const t = fakeTransport(() => ({}));
    await safeFetch("https://rebind.example/", {}, { resolve, transport: t.transport });
    expect(calls).toBe(1);
    expect(t.requests[0]?.address).toBe(PUBLIC.address);
  });
});

describe("safeFetch: limits", () => {
  const dns = fakeDns({ "a.example": [PUBLIC] });
  it("refuses when content-length is over the limit, without reading", async () => {
    let read = false;
    const t = fakeTransport(() => ({
      headers: { "Content-Length": "5000" },
      body: (async function* () {
        read = true;
        yield new Uint8Array(1);
      })(),
    }));
    expect(
      await code(
        safeFetch(
          "https://a.example/",
          { maxResponseBytes: 1000 },
          { resolve: dns.resolve, transport: t.transport },
        ),
      ),
    ).toBe("too_large");
    expect(read).toBe(false);
  });
  it("stops reading when a body without content-length goes over the limit", async () => {
    let produced = 0;
    const t = fakeTransport(() => ({
      body: (async function* () {
        for (let i = 0; i < 100; i += 1) {
          produced += 1;
          yield new Uint8Array(100);
        }
      })(),
    }));
    expect(
      await code(
        safeFetch(
          "https://a.example/",
          { maxResponseBytes: 450 },
          { resolve: dns.resolve, transport: t.transport },
        ),
      ),
    ).toBe("too_large");
    expect(produced).toBeLessThan(10);
  });
  it("allows a body of exactly the limit", async () => {
    const t = fakeTransport(() => ({ body: chunks(new Uint8Array(300), new Uint8Array(200)) }));
    const res = await safeFetch(
      "https://a.example/",
      { maxResponseBytes: 500 },
      { resolve: dns.resolve, transport: t.transport },
    );
    expect(res.body.byteLength).toBe(500);
  });
  it("has a default limit of 1 MiB", async () => {
    const t = fakeTransport(() => ({ body: chunks(new Uint8Array(1024 * 1024 + 1)) }));
    expect(
      await code(safeFetch("https://a.example/", {}, { resolve: dns.resolve, transport: t.transport })),
    ).toBe("too_large");
  });
  it("times out when the transport never answers", async () => {
    const t: Transport = (req) =>
      new Promise((_, reject) => req.signal.addEventListener("abort", () => reject(new Error("aborted"))));
    expect(
      await code(safeFetch("https://a.example/", { timeoutMs: 20 }, { resolve: dns.resolve, transport: t })),
    ).toBe("timeout");
  });
  it("times out when the body stalls", async () => {
    const t = fakeTransport(() => ({
      body: (async function* () {
        yield new TextEncoder().encode("start");
        await new Promise(() => {});
      })(),
    }));
    expect(
      await code(
        safeFetch("https://a.example/", { timeoutMs: 20 }, { resolve: dns.resolve, transport: t.transport }),
      ),
    ).toBe("timeout");
  });
  it("times out when DNS hangs", async () => {
    const resolve: Resolver = () => new Promise(() => {});
    const t = fakeTransport(() => ({}));
    expect(
      await code(safeFetch("https://slow.example/", { timeoutMs: 20 }, { resolve, transport: t.transport })),
    ).toBe("timeout");
    expect(t.requests).toEqual([]);
  });
  it("turns a transport error into a network error", async () => {
    const t: Transport = async () => {
      throw new Error("ECONNRESET");
    };
    expect(await code(safeFetch("https://a.example/", {}, { resolve: dns.resolve, transport: t }))).toBe(
      "network",
    );
  });
  it("turns a body read error into a network error", async () => {
    const t = fakeTransport(() => ({
      body: (async function* () {
        yield new Uint8Array(1);
        throw new Error("socket hang up");
      })(),
    }));
    expect(
      await code(safeFetch("https://a.example/", {}, { resolve: dns.resolve, transport: t.transport })),
    ).toBe("network");
  });
});
