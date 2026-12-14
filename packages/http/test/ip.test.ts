import { describe, expect, it } from "vitest";
import { blockedReason, isPublicAddress, parseIPv6 } from "../src/index.js";

describe("blockedReason IPv4", () => {
  const cases: [string, string][] = [
    ["0.0.0.0", "unspecified"],
    ["0.1.2.3", "unspecified"],
    ["10.0.0.1", "private"],
    ["10.255.255.255", "private"],
    ["172.16.0.1", "private"],
    ["172.31.255.255", "private"],
    ["192.168.1.1", "private"],
    ["127.0.0.1", "loopback"],
    ["127.255.255.254", "loopback"],
    ["169.254.1.1", "link-local"],
    ["169.254.169.254", "metadata"],
    ["100.100.100.200", "metadata"],
    ["168.63.129.16", "metadata"],
    ["100.64.0.1", "cgnat"],
    ["100.127.255.255", "cgnat"],
    ["224.0.0.1", "multicast"],
    ["239.255.255.255", "multicast"],
    ["240.0.0.1", "reserved"],
    ["255.255.255.255", "reserved"],
    ["192.0.0.192", "reserved"],
    ["198.18.0.1", "reserved"],
    ["192.0.2.5", "documentation"],
    ["198.51.100.5", "documentation"],
    ["203.0.113.5", "documentation"],
  ];
  it.each(cases)("%s is refused as %s", (ip, reason) => {
    expect(blockedReason(ip)).toBe(reason);
    expect(isPublicAddress(ip)).toBe(false);
  });
  it.each([
    "8.8.8.8",
    "1.1.1.1",
    "172.15.255.255",
    "172.32.0.1",
    "100.63.255.255",
    "100.128.0.1",
    "169.253.1.1",
    "11.0.0.1",
    "223.255.255.255",
  ])("%s is public", (ip) => {
    expect(blockedReason(ip)).toBeNull();
    expect(isPublicAddress(ip)).toBe(true);
  });
});

describe("blockedReason IPv6", () => {
  const cases: [string, string][] = [
    ["::", "unspecified"],
    ["::1", "loopback"],
    ["0:0:0:0:0:0:0:1", "loopback"],
    ["fc00::1", "unique-local"],
    ["fd12:3456::1", "unique-local"],
    ["fd00:ec2::254", "metadata"],
    ["fe80::1", "link-local"],
    ["febf::1", "link-local"],
    ["fec0::1", "private"],
    ["ff02::1", "multicast"],
    ["ff00::", "multicast"],
    ["::ffff:127.0.0.1", "loopback"],
    ["::ffff:7f00:1", "loopback"],
    ["::ffff:10.1.2.3", "private"],
    ["::ffff:169.254.169.254", "metadata"],
    ["::ffff:100.64.0.1", "cgnat"],
    ["::127.0.0.1", "reserved"],
    ["::2", "reserved"],
    ["64:ff9b::7f00:1", "loopback"],
    ["64:ff9b::a9fe:a9fe", "metadata"],
    ["64:ff9b:1::1", "reserved"],
    ["2002:7f00:1::", "loopback"],
    ["2002:0a00:0001::", "private"],
    ["2001::1", "reserved"],
    ["2001:db8::1", "documentation"],
    ["100::1", "reserved"],
    ["4000::1", "reserved"],
    ["1::1", "reserved"],
  ];
  it.each(cases)("%s is refused as %s", (ip, reason) => {
    expect(blockedReason(ip)).toBe(reason);
  });
  it.each([
    "2606:4700:4700::1111",
    "2001:4860:4860::8888",
    "::ffff:8.8.8.8",
    "64:ff9b::808:808",
    "2002:0808:0808::1",
  ])("%s is public", (ip) => {
    expect(blockedReason(ip)).toBeNull();
  });
});

describe("blockedReason bad input", () => {
  it.each(["", "example.com", "1.2.3", "1.2.3.4.5", "256.1.1.1", "fe80::1%eth0", "gggg::1", "localhost"])(
    "%j is invalid",
    (v) => {
      expect(blockedReason(v)).toBe("invalid");
    },
  );
});

describe("parseIPv6", () => {
  it("expands compressed and dotted forms", () => {
    expect(parseIPv6("::1")).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
    expect(parseIPv6("1::")).toEqual([1, 0, 0, 0, 0, 0, 0, 0]);
    expect(parseIPv6("1:2:3:4:5:6:7:8")).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(parseIPv6("::ffff:1.2.3.4")).toEqual([0, 0, 0, 0, 0, 0xffff, 0x102, 0x304]);
  });
  it("rejects zone ids and non addresses", () => {
    expect(parseIPv6("fe80::1%1")).toBeNull();
    expect(parseIPv6("nope")).toBeNull();
  });
});
