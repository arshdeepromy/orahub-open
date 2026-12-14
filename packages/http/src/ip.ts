import { isIP } from "node:net";

// Decides if an IP address may be called from the server. Everything that is not clearly
// public internet is refused: private, loopback, link-local, CGNAT, multicast, IPv6 unique-local,
// reserved ranges and cloud metadata addresses.

export type BlockReason =
  | "unspecified"
  | "loopback"
  | "private"
  | "link-local"
  | "cgnat"
  | "multicast"
  | "unique-local"
  | "metadata"
  | "documentation"
  | "reserved"
  | "invalid";

const METADATA_V4 = new Set(["169.254.169.254", "100.100.100.200", "168.63.129.16"]);

function v4ToInt(a: number, b: number, c: number, d: number): number {
  return ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
}

function cidr4(text: string, reason: BlockReason): { base: number; mask: number; reason: BlockReason } {
  const [ip = "", bits = "32"] = text.split("/");
  const [a = 0, b = 0, c = 0, d = 0] = ip.split(".").map(Number);
  const n = Number(bits);
  const mask = n === 0 ? 0 : (0xffffffff << (32 - n)) >>> 0;
  return { base: (v4ToInt(a, b, c, d) & mask) >>> 0, mask, reason };
}

const V4_RULES = [
  cidr4("0.0.0.0/8", "unspecified"),
  cidr4("10.0.0.0/8", "private"),
  cidr4("100.64.0.0/10", "cgnat"),
  cidr4("127.0.0.0/8", "loopback"),
  cidr4("169.254.0.0/16", "link-local"),
  cidr4("172.16.0.0/12", "private"),
  cidr4("192.0.0.0/24", "reserved"),
  cidr4("192.0.2.0/24", "documentation"),
  cidr4("192.88.99.0/24", "reserved"),
  cidr4("192.168.0.0/16", "private"),
  cidr4("198.18.0.0/15", "reserved"),
  cidr4("198.51.100.0/24", "documentation"),
  cidr4("203.0.113.0/24", "documentation"),
  cidr4("224.0.0.0/4", "multicast"),
  cidr4("240.0.0.0/4", "reserved"),
];

function classifyV4Int(n: number): BlockReason | null {
  const text = `${n >>> 24}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`;
  if (METADATA_V4.has(text)) return "metadata";
  for (const rule of V4_RULES) {
    if ((n & rule.mask) >>> 0 === rule.base) return rule.reason;
  }
  return null;
}

/** Eight 16-bit groups of an IPv6 address, or null. */
export function parseIPv6(input: string): number[] | null {
  let text = input;
  if (text.includes("%")) return null; // zone ids are never valid for a public target
  if (isIP(text) !== 6) return null;
  // Replace a dotted IPv4 tail with two hex groups.
  const dot = text.lastIndexOf(".");
  if (dot !== -1) {
    const colon = text.lastIndexOf(":");
    const parts = text
      .slice(colon + 1)
      .split(".")
      .map(Number);
    if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return null;
    const [a = 0, b = 0, c = 0, d = 0] = parts;
    text = `${text.slice(0, colon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  let groups: string[];
  if (halves.length === 2) {
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return null;
    groups = [...head, ...Array<string>(missing).fill("0"), ...tail];
  } else {
    groups = head;
  }
  if (groups.length !== 8) return null;
  const out = groups.map((g) => (/^[0-9a-fA-F]{1,4}$/.test(g) ? Number.parseInt(g, 16) : Number.NaN));
  return out.some(Number.isNaN) ? null : out;
}

function embeddedV4(hi: number, lo: number): number {
  return v4ToInt(hi >> 8, hi & 255, lo >> 8, lo & 255);
}

function classifyV6(g: number[]): BlockReason | null {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = g;
  const firstFiveZero = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  if (firstFiveZero && g5 === 0 && g6 === 0 && g7 === 0) return "unspecified";
  if (firstFiveZero && g5 === 0 && g6 === 0 && g7 === 1) return "loopback";
  // IPv4-mapped (::ffff:a.b.c.d): judged as the IPv4 address.
  if (firstFiveZero && g5 === 0xffff) return classifyV4Int(embeddedV4(g6, g7)) ?? null;
  // NAT64: judged as the embedded IPv4 address.
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return classifyV4Int(embeddedV4(g6, g7)) ?? null;
  }
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 1) return "reserved"; // local-use NAT64
  // The rest of ::/8 (IPv4-compatible ::/96 and others). NAT64 is handled above.
  if ((g0 & 0xff00) === 0) {
    return "reserved";
  }
  // 6to4 2002::/16: judged as the embedded IPv4 address.
  if (g0 === 0x2002) return classifyV4Int(embeddedV4(g1, g2)) ?? null;
  if (g0 === 0x2001 && g1 === 0) return "reserved"; // Teredo
  if (g0 === 0x2001 && g1 === 0x0db8) return "documentation";
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return "reserved"; // discard-only
  if (
    g0 === 0xfd00 &&
    g1 === 0x0ec2 &&
    g2 === 0 &&
    g3 === 0 &&
    g4 === 0 &&
    g5 === 0 &&
    g6 === 0 &&
    g7 === 0x254
  ) {
    return "metadata"; // AWS IPv6 metadata
  }
  if ((g0 & 0xfe00) === 0xfc00) return "unique-local";
  if ((g0 & 0xffc0) === 0xfe80) return "link-local";
  if ((g0 & 0xffc0) === 0xfec0) return "private"; // site-local, deprecated
  if ((g0 & 0xff00) === 0xff00) return "multicast";
  // Only 2000::/3 is global unicast. Everything else is not for us.
  if ((g0 & 0xe000) !== 0x2000) return "reserved";
  return null;
}

/** Returns why the address is refused, or null when it is a normal public address. */
export function blockedReason(address: string): BlockReason | null {
  const family = isIP(address);
  if (family === 4) {
    const [a = 0, b = 0, c = 0, d = 0] = address.split(".").map(Number);
    return classifyV4Int(v4ToInt(a, b, c, d));
  }
  if (family === 6) {
    const groups = parseIPv6(address);
    return groups ? classifyV6(groups) : "invalid";
  }
  return "invalid";
}

export function isPublicAddress(address: string): boolean {
  return blockedReason(address) === null;
}
