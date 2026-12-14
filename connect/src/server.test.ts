import { createHmac } from "node:crypto";
import { PRODUCT_KEY_HEADER, SIGNATURE_HEADER, signedRequestText } from "@orahub/contracts";
import { type SafeFetchOptions, signBody, verifySignature } from "@orahub/http";
import { describe, expect, it } from "vitest";
import { isPrivateHttpUrl, parseConfig } from "./config.js";
import { createPrivateFetch } from "./private-fetch.js";
import { createApp, type Deps, factLines, incidentBody, type Product, REPEAT_NOTE_MS } from "./server.js";
import {
  type Article,
  type Helpdesk,
  HelpdeskError,
  htmlToText,
  type NewIncident,
  type NewTicket,
  plainState,
  type Ticket,
} from "./zammad.js";

const NOW = new Date("2026-12-08T04:00:00Z");
const nowSeconds = Math.floor(NOW.getTime() / 1000);

const flw: Product = {
  code: "FLW",
  name: "OraFlows",
  group: "OraFlows",
  enabled: true,
  incidents: false,
  keyId: "flw_abcdefgh",
  secret: "flw-secret",
  webhookUrl: "https://flw.example.com/hub/events",
  webhookSecret: "flw-hook",
};
const sgn: Product = {
  ...flw,
  code: "SGN",
  name: "OraSign",
  group: "OraSign",
  keyId: "sgn_abcdefgh",
  secret: "sgn-secret",
  webhookUrl: "https://sgn.example.com/e",
  webhookSecret: "sgn-hook",
};
const sec: Product = {
  ...flw,
  code: "SEC",
  name: "OraSec",
  group: "Security",
  incidents: true,
  keyId: "sec_abcdefgh",
  secret: "sec-secret",
  webhookUrl: "",
  webhookSecret: "sec-hook",
};

type StoredArticle = Article & { ticketId: number; internal: boolean; createdById: number };

function fakeHelpdesk() {
  const groups: Record<string, number> = { OraFlows: 7, OraSign: 3, Security: 8 };
  const tickets = new Map<number, Ticket & { customerId: number; incidentRef?: string }>();
  const articles = new Map<number, StoredArticle>();
  const created: NewTicket[] = [];
  const incidents: NewIncident[] = [];
  const repeats: Array<{ ticketId: number; count: number; note?: string }> = [];
  const notes: Array<[number, string]> = [];
  const states: Array<[number, string]> = [];
  let next = 100;
  const helpdesk: Helpdesk = {
    async groupId(name) {
      const id = groups[name];
      if (!id) throw new HelpdeskError(500, "no group");
      return id;
    },
    async findOrCreateCustomer() {
      return 50;
    },
    async createTicket(t) {
      created.push(t);
      const id = next++;
      const ticket = {
        id,
        number: `35${id}`,
        title: t.title,
        groupId: groups[t.group] ?? 0,
        state: "new" as const,
        productRef: t.productRef,
        category: t.category,
        createdAt: "",
        updatedAt: "u1",
        customerId: 50,
      };
      tickets.set(id, ticket);
      return ticket;
    },
    async findByProductRef(group, productRef) {
      return (
        [...tickets.values()].find((t) => t.productRef === productRef && t.groupId === groups[group]) ?? null
      );
    },
    async getTicket(id) {
      const t = tickets.get(id);
      if (!t) throw new HelpdeskError(404, "nf");
      return t;
    },
    async publicArticles(ticketId) {
      return [...articles.values()].filter((a) => a.ticketId === ticketId && !a.internal);
    },
    async addCustomerMessage(ticketId, _customerId, body) {
      const a = {
        id: next++,
        ticketId,
        internal: false,
        createdById: 8,
        from: "customer" as const,
        authorName: "Cus",
        body,
        createdAt: "",
      };
      articles.set(a.id, a);
      return a;
    },
    async addInternalNote(ticketId, body) {
      notes.push([ticketId, body]);
    },
    async createIncident(i) {
      incidents.push(i);
      const id = next++;
      const ticket = {
        id,
        number: `35${id}`,
        title: i.title,
        groupId: groups[i.group] ?? 0,
        state: "new" as const,
        productRef: null,
        category: null,
        createdAt: "",
        updatedAt: "u1",
        customerId: 60,
        incidentRef: i.ref,
      };
      tickets.set(id, ticket);
      if (i.internalNote) notes.push([id, i.internalNote]);
      return ticket;
    },
    async findIncident(group, ref) {
      const hits = [...tickets.values()]
        .filter((t) => t.incidentRef === ref && t.groupId === groups[group])
        .sort((a, b) => b.id - a.id);
      return {
        open: hits.find((t) => t.state !== "closed") ?? null,
        previous: hits.find((t) => t.state === "closed") ?? null,
      };
    },
    async recordRepeat(ticketId, count, _lastSeen, note) {
      repeats.push({ ticketId, count, note });
    },
    async setState(ticketId, state) {
      states.push([ticketId, state]);
    },
    async customerIdOf() {
      return 50;
    },
    async getArticle(id) {
      const a = articles.get(id);
      if (!a) throw new HelpdeskError(404, "nf");
      return a;
    },
  };
  return { helpdesk, tickets, articles, created, states, incidents, repeats, notes };
}

function setup(options: { status?: number; products?: Product[]; now?: () => Date } = {}) {
  const hd = fakeHelpdesk();
  const sent: Array<{ url: string; options: SafeFetchOptions }> = [];
  const sentPrivate: Array<{ url: string; options: SafeFetchOptions }> = [];
  const deps: Deps = {
    helpdesk: hd.helpdesk,
    products: options.products ?? [flw, sgn],
    helpdeskWebhookSecret: "hub-secret",
    integrationUserId: 8,
    now: options.now ?? (() => NOW),
    log: () => {},
    safeFetch: async (url, opts = {}) => {
      sent.push({ url, options: opts });
      const status = options.status ?? 200;
      return { status, headers: {}, body: new Uint8Array(), text: () => "", json: () => ({}) };
    },
    privateFetch: async (url, opts = {}) => {
      sentPrivate.push({ url, options: opts });
      return { status: options.status ?? 200 };
    },
  };
  return { app: createApp(deps), hd, sent, sentPrivate };
}

function signed(product: Product, method: string, path: string, body?: unknown) {
  const text = body === undefined ? "" : JSON.stringify(body);
  return new Request(`http://connect${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      [PRODUCT_KEY_HEADER]: product.keyId,
      [SIGNATURE_HEADER]: signBody(product.secret, signedRequestText(method, path, text), nowSeconds),
    },
    body: method === "GET" ? undefined : text,
  });
}

function hubEvent(kind: string, payload: unknown, secret = "hub-secret") {
  const body = JSON.stringify(payload);
  return new Request(`http://connect/connect/helpdesk/events/${kind}`, {
    method: "POST",
    headers: {
      "x-hub-signature": `sha1=${createHmac("sha1", secret).update(body).digest("hex")}`,
      "x-zammad-delivery": `d-${Math.random()}`,
    },
    body,
  });
}

const newCase = {
  productRef: "SUP-000123",
  title: "Invoice PDF is blank",
  body: "When I download an invoice the PDF is empty.",
  category: "bug",
  customer: { ref: "user-1", email: "pat@example.com", name: "Pat Lee" },
  details: "page=/invoices",
};

describe("product API", () => {
  it("refuses unsigned, wrongly signed and unknown-key requests", async () => {
    const { app } = setup();
    expect((await app.request("/connect/v1/ping", { method: "POST" })).status).toBe(401);
    const bad = signed(flw, "POST", "/connect/v1/ping");
    bad.headers.set(SIGNATURE_HEADER, signBody("wrong", "x", nowSeconds));
    expect((await app.fetch(bad)).status).toBe(401);
    const other = signed({ ...flw, keyId: "nope_12345678" }, "POST", "/connect/v1/ping");
    expect((await app.fetch(other)).status).toBe(401);
    expect((await app.fetch(signed(flw, "POST", "/connect/v1/ping"))).status).toBe(200);
    const off = setup({ products: [{ ...flw, enabled: false }] });
    expect((await off.app.fetch(signed(flw, "POST", "/connect/v1/ping"))).status).toBe(401);
  });

  it("a signature for one path cannot be used on another", async () => {
    const { app } = setup();
    const req = signed(flw, "POST", "/connect/v1/ping");
    const moved = new Request("http://connect/connect/v1/cases", {
      method: "POST",
      headers: req.headers,
      body: "",
    });
    expect((await app.fetch(moved)).status).toBe(401);
  });

  it("creates a ticket in the product's own group only", async () => {
    const { app, hd } = setup();
    const res = await app.fetch(signed(flw, "POST", "/connect/v1/cases", newCase));
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      number: "35100",
      productRef: "SUP-000123",
      state: "new",
      product: "FLW",
    });
    expect(hd.created[0]).toMatchObject({ group: "OraFlows", category: "bug", priority: "normal" });
    expect(hd.created[0]?.internalNote).toContain("page=/invoices");
  });

  it("sending the same case again returns the ticket that exists", async () => {
    const { app, hd } = setup();
    expect((await app.fetch(signed(flw, "POST", "/connect/v1/cases", newCase))).status).toBe(201);
    const again = await app.fetch(signed(flw, "POST", "/connect/v1/cases", newCase));
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ number: "35100" });
    // The same reference from another product is that product's own case.
    expect((await app.fetch(signed(sgn, "POST", "/connect/v1/cases", newCase))).status).toBe(201);
    expect(hd.created).toHaveLength(2);
  });

  it("refuses a bad category and missing fields", async () => {
    const { app } = setup();
    const res = await app.fetch(signed(flw, "POST", "/connect/v1/cases", { ...newCase, category: "other" }));
    expect(res.status).toBe(400);
    expect((await app.fetch(signed(flw, "POST", "/connect/v1/cases", { title: "x" }))).status).toBe(400);
  });

  it("another product's ticket looks like it does not exist", async () => {
    const { app } = setup();
    const created = (await (await app.fetch(signed(flw, "POST", "/connect/v1/cases", newCase))).json()) as {
      id: number;
    };
    expect((await app.fetch(signed(sgn, "GET", `/connect/v1/cases/${created.id}`))).status).toBe(404);
    expect(
      (await app.fetch(signed(sgn, "POST", `/connect/v1/cases/${created.id}/messages`, { body: "hi" })))
        .status,
    ).toBe(404);
    expect(
      (await app.fetch(signed(sgn, "POST", `/connect/v1/cases/${created.id}/confirm`, { fixed: true })))
        .status,
    ).toBe(404);
    expect((await app.fetch(signed(flw, "GET", "/connect/v1/cases/abc"))).status).toBe(404);
    expect((await app.fetch(signed(flw, "GET", `/connect/v1/cases/${created.id}`))).status).toBe(200);
  });

  it("customer replies reopen the case; confirm closes or reopens it", async () => {
    const { app, hd } = setup();
    const created = (await (await app.fetch(signed(flw, "POST", "/connect/v1/cases", newCase))).json()) as {
      id: number;
    };
    const t = hd.tickets.get(created.id);
    if (t) t.state = "confirm";
    expect(
      (
        await app.fetch(
          signed(flw, "POST", `/connect/v1/cases/${created.id}/messages`, { body: "Still broken" }),
        )
      ).status,
    ).toBe(201);
    expect(hd.states).toEqual([[created.id, "open"]]);
    expect(
      (await app.fetch(signed(flw, "POST", `/connect/v1/cases/${created.id}/confirm`, { fixed: true })))
        .status,
    ).toBe(200);
    expect(hd.states.at(-1)).toEqual([created.id, "closed"]);
    const view = (await (await app.fetch(signed(flw, "GET", `/connect/v1/cases/${created.id}`))).json()) as {
      messages: Article[];
    };
    expect(view.messages.map((m) => m.body)).toEqual(["Still broken", "The customer confirmed it is fixed."]);
  });
});

describe("help desk events", () => {
  async function withTicket() {
    const s = setup();
    const res = await s.app.fetch(signed(flw, "POST", "/connect/v1/cases", newCase));
    const { id } = (await res.json()) as { id: number };
    return { ...s, id };
  }

  it("refuses a bad help desk signature", async () => {
    const { app, id } = await withTicket();
    expect((await app.fetch(hubEvent("status", { ticket: { id } }, "wrong"))).status).toBe(401);
  });

  it("sends a staff reply to the product, signed, as plain text", async () => {
    const { app, hd, sent, id } = await withTicket();
    hd.articles.set(500, {
      id: 500,
      ticketId: id,
      internal: false,
      createdById: 3,
      from: "staff",
      authorName: "Sam",
      body: "Fixed now.",
      createdAt: "t",
    });
    const res = await app.fetch(
      hubEvent("message", { ticket: { id, title: "planted" }, article: { id: 500, body: "<b>planted</b>" } }),
    );
    expect(res.status).toBe(200);
    expect(sent).toHaveLength(1);
    const body = String(sent[0]?.options.body);
    expect(JSON.parse(body)).toMatchObject({
      type: "case.message",
      case: { id, productRef: "SUP-000123" },
      message: { body: "Fixed now.", authorName: "Sam" },
    });
    const header = sent[0]?.options.headers?.[SIGNATURE_HEADER];
    expect(verifySignature({ secret: "flw-hook", header, body, nowSeconds }).ok).toBe(true);
    expect(sent[0]?.url).toBe(flw.webhookUrl);
  });

  it("a product on the private network gets its events by the private route only", async () => {
    const vpn = { ...flw, webhookUrl: "http://192.168.50.10:8996/api/v2/support/hub/events" };
    const s = setup({ products: [vpn, sgn] });
    const res = await s.app.fetch(signed(vpn, "POST", "/connect/v1/cases", newCase));
    const { id } = (await res.json()) as { id: number };
    expect((await s.app.fetch(hubEvent("status", { ticket: { id } }))).status).toBe(200);
    expect(s.sent).toHaveLength(0);
    expect(s.sentPrivate.map((x) => x.url)).toEqual([vpn.webhookUrl]);
  });

  it("never passes on internal notes, customer messages or its own articles", async () => {
    const { app, hd, sent, id } = await withTicket();
    hd.articles.set(501, {
      id: 501,
      ticketId: id,
      internal: true,
      createdById: 3,
      from: "staff",
      authorName: "D",
      body: "x",
      createdAt: "",
    });
    hd.articles.set(502, {
      id: 502,
      ticketId: id,
      internal: false,
      createdById: 50,
      from: "customer",
      authorName: "P",
      body: "x",
      createdAt: "",
    });
    hd.articles.set(503, {
      id: 503,
      ticketId: id,
      internal: false,
      createdById: 8,
      from: "staff",
      authorName: "O",
      body: "x",
      createdAt: "",
    });
    hd.articles.set(504, {
      id: 504,
      ticketId: id + 99,
      internal: false,
      createdById: 3,
      from: "staff",
      authorName: "D",
      body: "x",
      createdAt: "",
    });
    for (const article of [501, 502, 503, 504]) {
      expect(
        (await app.fetch(hubEvent("message", { ticket: { id }, article: { id: article } }))).status,
      ).toBe(200);
    }
    expect(sent).toHaveLength(0);
  });

  it("sends state changes, and skips tickets outside product groups", async () => {
    const { app, hd, sent, id } = await withTicket();
    expect((await app.fetch(hubEvent("status", { ticket: { id } }))).status).toBe(200);
    expect(JSON.parse(String(sent[0]?.options.body))).toMatchObject({
      type: "case.status",
      case: { state: "new" },
    });
    hd.tickets.set(900, {
      id: 900,
      number: "1",
      title: "",
      groupId: 8,
      state: "open",
      productRef: null,
      category: null,
      createdAt: "",
      updatedAt: "",
      customerId: 1,
    });
    expect((await app.fetch(hubEvent("status", { ticket: { id: 900 } }))).status).toBe(200);
    expect(sent).toHaveLength(1);
  });

  it("answers 502 when the product does not accept, so the help desk tries again", async () => {
    const s = setup({ status: 500 });
    const { id } = (await (await s.app.fetch(signed(flw, "POST", "/connect/v1/cases", newCase))).json()) as {
      id: number;
    };
    expect((await s.app.fetch(hubEvent("status", { ticket: { id } }))).status).toBe(502);
  });
});

describe("helpers", () => {
  it("turns staff HTML into text without markup", () => {
    expect(
      htmlToText(
        "<p>Hi Pat,</p><p>Fixed &amp; live.<br>Thanks</p><script>alert(1)</script><img src=x onerror=y>",
      ),
    ).toBe("Hi Pat,\nFixed & live.\nThanks");
  });

  it("maps help desk states to plain states", () => {
    expect(["new", "open", "pending reminder", "pending close", "closed", "merged"].map(plainState)).toEqual([
      "new",
      "open",
      "waiting",
      "confirm",
      "closed",
      "closed",
    ]);
  });

  it("refuses a config where two products share a group", () => {
    const p = { code: "FLW", name: "A", group: "G", keyId: "flw_12345678", secret: "s", webhookSecret: "w" };
    expect(() =>
      parseConfig({
        masterKeyFile: "/k",
        helpdesk: { url: "http://h" },
        products: [p, { ...p, code: "SGN" }],
      }),
    ).toThrow(/two products/);
    expect(() =>
      parseConfig({
        masterKeyFile: "/k",
        helpdesk: { url: "http://h" },
        products: [{ ...p, webhookUrl: "http://x" }],
      }),
    ).toThrow();
  });

  it("allows plain http only to a private IPv4 address", async () => {
    expect(isPrivateHttpUrl("http://192.168.50.10:8996/e")).toBe(true);
    expect(isPrivateHttpUrl("http://10.0.0.5/e")).toBe(true);
    expect(isPrivateHttpUrl("http://172.20.1.1/e")).toBe(true);
    for (const bad of [
      "https://192.168.50.10/e",
      "http://8.8.8.8/e",
      "http://127.0.0.1/e",
      "http://169.254.169.254/latest",
      "http://internal.example/e",
      "http://u:p@10.0.0.5/e",
      "http://[fd00::1]/e",
    ])
      expect(isPrivateHttpUrl(bad), bad).toBe(false);
    await expect(createPrivateFetch(async () => new Response())("http://8.8.8.8/e")).rejects.toThrow();
    const seen: Array<RequestInit | undefined> = [];
    const pf = createPrivateFetch(async (_u, init) => {
      seen.push(init);
      return new Response("ok", { status: 202 });
    });
    expect((await pf("http://10.0.0.5/e", { method: "POST", body: "{}" })).status).toBe(202);
    expect(seen[0]?.redirect).toBe("manual");
  });
});

const incident = {
  ref: "wazuh:5712:web-1:203.0.113.9",
  title: "Break-in attempt on web-1",
  summary: "Many failed SSH sign-ins from one address.",
  severity: "high",
  source: "Wazuh rule 5712 (level 10)",
  detectedAt: "2026-12-08T03:59:00Z",
  environment: "on_prem",
  product: "Dev Box",
  device: { Name: "web-1", IP: "192.168.50.20", OS: "Ubuntu 26.04" },
  network: { "Source IP": "203.0.113.9", "Destination port": 22 },
  user: { Account: "root" },
  actionsTaken: ["Security team told by phone notification"],
  details: '{"rule":{"id":"5712"}}',
};

describe("incidents", () => {
  it("only a key allowed to raise incidents can", async () => {
    const { app } = setup({ products: [flw, sec] });
    const res = await app.fetch(signed(flw, "POST", "/connect/v1/incidents", incident));
    expect(res.status).toBe(403);
    expect((await app.fetch(signed(sec, "POST", "/connect/v1/incidents", { title: "x" }))).status).toBe(400);
  });

  it("opens an incident ticket in the key's own group with every detail", async () => {
    const { app, hd } = setup({ products: [flw, sec] });
    const res = await app.fetch(signed(sec, "POST", "/connect/v1/incidents", incident));
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ product: "SEC", ref: incident.ref, repeated: false });
    const made = hd.incidents[0];
    expect(made).toMatchObject({
      group: "Security",
      severity: "high",
      environment: "on_prem",
      source: "Wazuh rule 5712 (level 10)",
      network: "Source IP: 203.0.113.9\nDestination port: 22",
      user: "Account: root",
      actions: "Security team told by phone notification",
      reporter: { email: "sec-alerts@orahub.invalid" },
    });
    expect(made?.body).toContain("Environment: On-premises");
    expect(made?.body).toContain("Device\nName: web-1");
    expect(made?.internalNote).toContain('"5712"');
  });

  it("repeats join the open ticket, with at most one note per quarter hour", async () => {
    let now = NOW.getTime();
    const { app, hd } = setup({ products: [sec], now: () => new Date(now) });
    const first = (await (
      await app.fetch(signed(sec, "POST", "/connect/v1/incidents", incident))
    ).json()) as {
      id: number;
    };
    const again = await app.fetch(signed(sec, "POST", "/connect/v1/incidents", { ...incident, count: 4 }));
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ id: first.id, repeated: true });
    now += REPEAT_NOTE_MS;
    const later = new Request(signed(sec, "POST", "/connect/v1/incidents", incident));
    later.headers.set(
      SIGNATURE_HEADER,
      signBody(
        sec.secret,
        signedRequestText("POST", "/connect/v1/incidents", JSON.stringify(incident)),
        Math.floor(now / 1000),
      ),
    );
    expect((await app.fetch(later)).status).toBe(200);
    expect(hd.incidents).toHaveLength(1);
    expect(hd.repeats.map((r) => [r.count, Boolean(r.note)])).toEqual([
      [4, false],
      [1, true],
    ]);
  });

  it("copies sent at the same moment open one ticket", async () => {
    const { app, hd } = setup({ products: [sec] });
    const results = await Promise.all(
      [1, 2, 3].map(() => app.fetch(signed(sec, "POST", "/connect/v1/incidents", incident))),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 201]);
    expect(hd.incidents).toHaveLength(1);
  });

  it("after the ticket is closed the same alert opens a new one that points to the old one", async () => {
    const { app, hd } = setup({ products: [sec] });
    const first = (await (
      await app.fetch(signed(sec, "POST", "/connect/v1/incidents", incident))
    ).json()) as {
      id: number;
      number: string;
    };
    const t = hd.tickets.get(first.id);
    if (t) t.state = "closed";
    expect((await app.fetch(signed(sec, "POST", "/connect/v1/incidents", incident))).status).toBe(201);
    expect(hd.incidents).toHaveLength(2);
    expect(hd.incidents[1]?.internalNote).toContain(`seen before in ticket ${first.number}`);
  });

  it("an alert closed as false positive or expected only counts on the closed ticket", async () => {
    for (const outcome of ["false_positive", "expected"]) {
      const { app, hd } = setup({ products: [sec] });
      const first = (await (
        await app.fetch(signed(sec, "POST", "/connect/v1/incidents", incident))
      ).json()) as { id: number };
      const t = hd.tickets.get(first.id);
      if (t) Object.assign(t, { state: "closed", outcome });
      const again = await app.fetch(signed(sec, "POST", "/connect/v1/incidents", { ...incident, count: 3 }));
      expect(again.status).toBe(200);
      expect(await again.json()).toMatchObject({ id: first.id, repeated: true, suppressed: true });
      expect(hd.incidents).toHaveLength(1);
      expect(hd.repeats.map((r) => [r.ticketId, r.count, Boolean(r.note)])).toEqual([[first.id, 3, false]]);
      expect(hd.tickets.get(first.id)?.state).toBe("closed");
    }
  });

  it("writes Not known for missing details and Nothing yet for no actions", () => {
    expect(factLines({})).toBe("Not known");
    const body = incidentBody({
      ...incident,
      severity: "low",
      environment: "unknown",
      device: {},
      network: {},
      user: {},
      actionsTaken: [],
      count: 1,
    } as Parameters<typeof incidentBody>[0]);
    expect(body).toContain("User\nNot known");
    expect(body).toContain("- Nothing yet");
  });
});
