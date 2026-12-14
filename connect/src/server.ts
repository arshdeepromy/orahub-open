// OraHub Connect: products raise and follow support cases here; help desk changes go back to the
// product as signed events. Products never hold a help desk token and can only reach their own group.
import { createHmac, timingSafeEqual } from "node:crypto";
import { PRODUCT_KEY_HEADER, SIGNATURE_HEADER, signedRequestText } from "@orahub/contracts";
import {
  createRateLimiter,
  type SafeFetchOptions,
  type SafeFetchResponse,
  signBody,
  verifySignature,
} from "@orahub/http";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import * as z from "zod";
import { CATEGORIES, isPrivateHttpUrl, type ProductConfig } from "./config.js";
import { type Helpdesk, HelpdeskError, type Ticket } from "./zammad.js";

export const EVENT_HEADER = "X-OraHub-Event";
export const PREFIX = "/connect";

export interface Product extends Omit<ProductConfig, "secret" | "webhookSecret"> {
  secret: string;
  webhookSecret: string;
}

export interface Deps {
  helpdesk: Helpdesk;
  /** Products with their secrets already opened. */
  products: Product[];
  /** Secret the help desk signs its webhooks with. */
  helpdeskWebhookSecret: string;
  /** The integration user: its own articles are never echoed back. */
  integrationUserId: number;
  safeFetch: (url: string, options?: SafeFetchOptions) => Promise<SafeFetchResponse>;
  /** For http://<private IPv4> product addresses only; see isPrivateHttpUrl. */
  privateFetch: (url: string, options?: SafeFetchOptions) => Promise<{ status: number }>;
  now: () => Date;
  log?: (line: string) => void;
}

const CreateCase = z.object({
  productRef: z.string().trim().min(1).max(60),
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(20_000),
  category: z.enum(CATEGORIES),
  priority: z.enum(["low", "normal", "high", "urgent"]).default("normal"),
  customer: z.object({
    ref: z.string().trim().min(1).max(100),
    email: z.email().max(200),
    name: z.string().trim().max(100).default(""),
  }),
  /** Staff-only details: page, app version, platform, chat transcript. */
  details: z.string().max(50_000).optional(),
});

/** Named details (device, network, user): short label -> short value. */
const Facts = z
  .record(z.string().trim().min(1).max(40), z.union([z.string().max(500), z.number(), z.boolean()]))
  .refine((r) => Object.keys(r).length <= 30, "at most 30 details")
  .default({});

const NewIncident = z.object({
  /** Same incident, same ref: while its ticket is open, repeats join it instead of opening a new one. */
  ref: z.string().trim().min(1).max(120),
  title: z.string().trim().min(1).max(200),
  /** What happened, in plain words. */
  summary: z.string().trim().min(1).max(20_000),
  severity: z.enum(["critical", "high", "medium", "low"]),
  /** Where the alert came from, e.g. the monitoring tool and its rule. */
  source: z.string().trim().min(1).max(200),
  detectedAt: z.iso.datetime({ offset: true }),
  environment: z.enum(["cloud", "on_prem", "hybrid", "unknown"]).default("unknown"),
  /** The product or service the device belongs to, when known. */
  product: z.string().trim().max(80).default(""),
  device: Facts,
  network: Facts,
  user: Facts,
  /** What was already done about it (blocked, quarantined, people told, nothing yet). */
  actionsTaken: z.array(z.string().trim().min(1).max(500)).max(30).default([]),
  /** How many times the alert fired since the last report (the sender may group repeats). */
  count: z.number().int().min(1).max(1_000_000).default(1),
  /** Staff-only raw details, e.g. the alert as the tool gave it. */
  details: z.string().max(50_000).optional(),
});
type NewIncident = z.infer<typeof NewIncident>;

const ENVIRONMENT_NAMES: Record<NewIncident["environment"], string> = {
  cloud: "Cloud",
  on_prem: "On-premises",
  hybrid: "Hybrid",
  unknown: "Unknown",
};

/** "Label: value" lines, or "Not known". */
export function factLines(facts: Record<string, string | number | boolean>): string {
  const lines = Object.entries(facts)
    .filter(([, v]) => v !== "")
    .map(([k, v]) => `${k}: ${v}`);
  return lines.length ? lines.join("\n") : "Not known";
}

export function incidentBody(i: NewIncident): string {
  const actions = i.actionsTaken.length ? i.actionsTaken.map((a) => `- ${a}`).join("\n") : "- Nothing yet";
  return [
    i.summary,
    "",
    `Severity: ${i.severity}`,
    `Detected: ${i.detectedAt}`,
    `Source: ${i.source}`,
    `Environment: ${ENVIRONMENT_NAMES[i.environment]}`,
    ...(i.product ? [`Product: ${i.product}`] : []),
    ...(i.count > 1 ? [`Times seen: ${i.count}`] : []),
    "",
    "Device",
    factLines(i.device),
    "",
    "Network",
    factLines(i.network),
    "",
    "User",
    factLines(i.user),
    "",
    "Actions already taken",
    actions,
  ].join("\n");
}

/** At most one "seen again" note per incident in this time; repeats in between only raise the count. */
export const REPEAT_NOTE_MS = 15 * 60_000;
/** Outcomes that mean "not a threat": the same alert later only counts on the closed ticket. */
const NOT_A_THREAT = new Set(["false_positive", "expected"]);

const Message = z.object({ body: z.string().trim().min(1).max(20_000) });
const Confirm = z.object({ fixed: z.boolean(), comment: z.string().trim().max(2_000).default("") });

type Env = { Variables: { product: Product; body: string } };

function caseView(product: Product, t: Ticket) {
  return { id: t.id, number: t.number, productRef: t.productRef, state: t.state, product: product.code };
}

export function hubSignatureOk(secret: string, header: string | undefined, body: string): boolean {
  if (!secret || !header?.startsWith("sha1=")) return false;
  const given = Buffer.from(header.slice(5), "hex");
  const expected = createHmac("sha1", secret).update(body).digest();
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function createApp(deps: Deps) {
  const app = new Hono<Env>().basePath(PREFIX);
  const limiter = createRateLimiter({ limit: 300, windowMs: 60_000 });
  const log = deps.log ?? ((line: string) => console.log(line));
  const seenDeliveries = new Set<string>();
  // Incident ref -> open ticket and when its last note was added. The search index can lag behind a
  // ticket just made, so this keeps repeats that arrive close together on one ticket.
  const openIncidents = new Map<string, { ticketId: number; lastNote: number }>();
  const incidentLocks = new Map<string, Promise<unknown>>();

  /** Runs one incident at a time per ref, so two copies of one alert cannot open two tickets. */
  function oneAtATime<T>(key: string, work: () => Promise<T>): Promise<T> {
    const before = incidentLocks.get(key) ?? Promise.resolve();
    const run = before.then(work, work);
    const tail = run.catch(() => {});
    incidentLocks.set(key, tail);
    tail.then(() => {
      if (incidentLocks.get(key) === tail) incidentLocks.delete(key);
    });
    return run;
  }

  app.onError((error, c) => {
    if (error instanceof z.ZodError)
      return c.json(
        {
          error: "Some fields are missing or not valid.",
          code: "invalid",
          issues: error.issues.map((i) => i.path.join(".")),
        },
        400,
      );
    if (error instanceof SyntaxError) return c.json({ error: "The body is not JSON.", code: "invalid" }, 400);
    if (error instanceof HelpdeskError && error.status === 404)
      return c.json({ error: "Not found.", code: "not_found" }, 404);
    log(`error ${c.req.method} ${c.req.path}: ${(error as Error).message}`);
    return c.json({ error: "OraHub could not do that right now. Try again.", code: "unavailable" }, 502);
  });

  app.get("/healthz", (c) => c.json({ ok: true }));

  // Product API: signature first, nothing else is looked at for an unsigned request.
  const signed = createMiddleware<Env>(async (c, next) => {
    const keyId = c.req.header(PRODUCT_KEY_HEADER) ?? "";
    const product = deps.products.find((p) => p.keyId === keyId && p.enabled);
    const body = await c.req.text();
    const url = new URL(c.req.url);
    const check = product
      ? verifySignature({
          secret: product.secret,
          header: c.req.header(SIGNATURE_HEADER),
          body: signedRequestText(c.req.method, `${url.pathname}${url.search}`, body),
          nowSeconds: Math.floor(deps.now().getTime() / 1000),
        })
      : { ok: false as const };
    if (!product || !check.ok) return c.json({ error: "Bad signature.", code: "bad_signature" }, 401);
    if (!limiter.hit(product.code).allowed)
      return c.json({ error: "Too many requests.", code: "rate_limited" }, 429);
    c.set("product", product);
    c.set("body", body);
    await next();
  });
  app.use("/v1/*", signed);

  const json = (text: string): unknown => (text ? JSON.parse(text) : {});

  /** The ticket, only when it is in the product's own group. Anything else looks like "not found". */
  async function ownTicket(product: Product, rawId: string): Promise<Ticket> {
    const id = Number(rawId);
    if (!Number.isSafeInteger(id) || id <= 0) throw new HelpdeskError(404, "not found");
    const ticket = await deps.helpdesk.getTicket(id);
    if (ticket.groupId !== (await deps.helpdesk.groupId(product.group)))
      throw new HelpdeskError(404, "not found");
    return ticket;
  }

  app.post("/v1/ping", (c) => c.json({ ok: true, product: c.get("product").code }));

  app.post("/v1/cases", async (c) => {
    const product = c.get("product");
    const input = CreateCase.parse(json(c.get("body")));
    // Sent again after a lost answer, or already imported: hand back the ticket that exists.
    const existing = await deps.helpdesk.findByProductRef(product.group, input.productRef);
    if (existing) return c.json(caseView(product, existing), 200);
    const ticket = await deps.helpdesk.createTicket({
      title: input.title,
      body: input.body,
      group: product.group,
      category: input.category,
      priority: input.priority,
      productRef: input.productRef,
      customer: input.customer,
      internalNote: input.details
        ? `From ${product.name} (${input.productRef}). Details from the product:\n\n${input.details}`
        : undefined,
    });
    log(`${product.code} case ${input.productRef} -> ticket ${ticket.number}`);
    return c.json(caseView(product, ticket), 201);
  });

  app.post("/v1/incidents", async (c) => {
    const product = c.get("product");
    if (!product.incidents)
      return c.json({ error: "This key may not raise incidents.", code: "not_allowed" }, 403);
    const input = NewIncident.parse(json(c.get("body")));
    const key = `${product.code}:${input.ref}`;
    return oneAtATime(key, async () => {
      const nowMs = deps.now().getTime();
      let known = openIncidents.get(key);
      let previous: Ticket | null = null;
      if (known) {
        const t = await deps.helpdesk.getTicket(known.ticketId).catch(() => null);
        if (!t || t.state === "closed") known = undefined;
      }
      if (!known) {
        const match = await deps.helpdesk.findIncident(product.group, input.ref);
        previous = match.previous;
        if (match.open) known = { ticketId: match.open.id, lastNote: 0 };
        else if (previous && NOT_A_THREAT.has(previous.outcome ?? "")) {
          // Staff closed it as not a threat: count it there and stay quiet (no new ticket, no bot).
          await deps.helpdesk.recordRepeat(previous.id, input.count, input.detectedAt);
          return c.json(
            { ...caseView(product, previous), ref: input.ref, repeated: true, suppressed: true },
            200,
          );
        }
      }
      if (known) {
        const addNote = nowMs - known.lastNote >= REPEAT_NOTE_MS;
        await deps.helpdesk.recordRepeat(
          known.ticketId,
          input.count,
          input.detectedAt,
          addNote
            ? `Seen again${input.count > 1 ? ` (${input.count} times)` : ""}, latest at ${input.detectedAt}.\n\n${incidentBody(input)}`
            : undefined,
        );
        openIncidents.set(key, { ticketId: known.ticketId, lastNote: addNote ? nowMs : known.lastNote });
        const ticket = await deps.helpdesk.getTicket(known.ticketId);
        return c.json({ ...caseView(product, ticket), ref: input.ref, repeated: true }, 200);
      }
      const notes = [
        previous ? `The same incident was seen before in ticket ${previous.number}.` : "",
        input.details ? `Details from ${product.name}:\n\n${input.details}` : "",
      ].filter(Boolean);
      const ticket = await deps.helpdesk.createIncident({
        group: product.group,
        ref: input.ref,
        title: input.title,
        body: incidentBody(input),
        severity: input.severity,
        source: input.source,
        environment: input.environment,
        product: input.product,
        device: factLines(input.device),
        network: factLines(input.network),
        user: factLines(input.user),
        actions: input.actionsTaken.length ? input.actionsTaken.join("\n") : "Nothing yet",
        detectedAt: input.detectedAt,
        count: input.count,
        reporter: {
          ref: product.code,
          email: `${product.code.toLowerCase()}-alerts@orahub.invalid`,
          name: `${product.name} alerts`,
        },
        internalNote: notes.length ? notes.join("\n\n") : undefined,
      });
      openIncidents.set(key, { ticketId: ticket.id, lastNote: nowMs });
      if (openIncidents.size > 5_000) openIncidents.delete(openIncidents.keys().next().value as string);
      log(`${product.code} incident ${input.ref} -> ticket ${ticket.number}`);
      return c.json({ ...caseView(product, ticket), ref: input.ref, repeated: false }, 201);
    });
  });

  app.get("/v1/cases/:id", async (c) => {
    const product = c.get("product");
    const ticket = await ownTicket(product, c.req.param("id"));
    return c.json({ ...caseView(product, ticket), messages: await deps.helpdesk.publicArticles(ticket.id) });
  });

  app.post("/v1/cases/:id/messages", async (c) => {
    const product = c.get("product");
    const ticket = await ownTicket(product, c.req.param("id"));
    const input = Message.parse(json(c.get("body")));
    const article = await deps.helpdesk.addCustomerMessage(
      ticket.id,
      await deps.helpdesk.customerIdOf(ticket.id),
      input.body,
    );
    // A customer reply on a closed or waiting case opens it again.
    if (ticket.state !== "open" && ticket.state !== "new") await deps.helpdesk.setState(ticket.id, "open");
    return c.json({ id: article.id }, 201);
  });

  app.post("/v1/cases/:id/confirm", async (c) => {
    const product = c.get("product");
    const ticket = await ownTicket(product, c.req.param("id"));
    const input = Confirm.parse(json(c.get("body")));
    const line = input.fixed ? "The customer confirmed it is fixed." : "The customer says it is not fixed.";
    await deps.helpdesk.addCustomerMessage(
      ticket.id,
      await deps.helpdesk.customerIdOf(ticket.id),
      input.comment ? `${line}\n\n${input.comment}` : line,
    );
    await deps.helpdesk.setState(ticket.id, input.fixed ? "closed" : "open");
    return c.json({ ok: true });
  });

  // Help desk webhooks (private network only; the public proxy never forwards /connect/helpdesk/).
  async function deliver(product: Product, type: string, payload: Record<string, unknown>): Promise<boolean> {
    if (!product.webhookUrl) return true; // Not set up yet: nothing to deliver.
    const body = JSON.stringify({ type, ...payload, sentAt: deps.now().toISOString() });
    // A product on the private network (set only by an admin, checked in config) skips the public-only fetch.
    const fetcher = isPrivateHttpUrl(product.webhookUrl) ? deps.privateFetch : deps.safeFetch;
    const response = await fetcher(product.webhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [SIGNATURE_HEADER]: signBody(product.webhookSecret, body, Math.floor(deps.now().getTime() / 1000)),
        [EVENT_HEADER]: type,
      },
      body,
      timeoutMs: 10_000,
      maxResponseBytes: 64 * 1024,
    });
    const ok = response.status >= 200 && response.status < 300;
    log(`${product.code} ${type} -> ${response.status}`);
    return ok;
  }

  async function productForTicket(ticket: Ticket): Promise<Product | null> {
    for (const p of deps.products) {
      if (!p.enabled) continue;
      if ((await deps.helpdesk.groupId(p.group)) === ticket.groupId) return p;
    }
    return null;
  }

  app.post("/helpdesk/events/:kind", async (c) => {
    const raw = await c.req.text();
    if (!hubSignatureOk(deps.helpdeskWebhookSecret, c.req.header("x-hub-signature"), raw))
      return c.json({ error: "Bad signature." }, 401);
    const delivery = c.req.header("x-zammad-delivery") ?? "";
    if (delivery && seenDeliveries.has(delivery)) return c.json({ ok: true, duplicate: true });
    const kind = c.req.param("kind");
    const data = JSON.parse(raw) as { ticket?: { id?: unknown }; article?: { id?: unknown } | null };
    const ticketId = Number(data.ticket?.id);
    if (!Number.isSafeInteger(ticketId) || ticketId <= 0) return c.json({ ok: true, skipped: "no ticket" });

    // Never trust the payload's content: read the ticket and article again from the help desk.
    const ticket = await deps.helpdesk.getTicket(ticketId);
    const product = await productForTicket(ticket);
    if (!product) return c.json({ ok: true, skipped: "not a product group" });
    const view = caseView(product, ticket);

    let ok = true;
    if (kind === "message") {
      const articleId = Number(data.article?.id);
      if (!Number.isSafeInteger(articleId) || articleId <= 0)
        return c.json({ ok: true, skipped: "no article" });
      const article = await deps.helpdesk.getArticle(articleId);
      if (
        article.ticketId !== ticket.id ||
        article.internal ||
        article.from !== "staff" ||
        article.createdById === deps.integrationUserId
      )
        return c.json({ ok: true, skipped: "not a staff reply" });
      ok = await deliver(product, "case.message", {
        id: `message-${article.id}`,
        case: view,
        message: {
          id: article.id,
          body: article.body,
          authorName: article.authorName,
          createdAt: article.createdAt,
        },
      });
    } else if (kind === "status") {
      ok = await deliver(product, "case.status", {
        id: `status-${ticket.id}-${ticket.state}-${ticket.updatedAt}`,
        case: view,
      });
    } else {
      return c.json({ error: "Unknown event." }, 404);
    }
    // A failed delivery answers 502 so the help desk sends the webhook again later.
    if (!ok) return c.json({ error: "The product did not accept the event." }, 502);
    if (delivery) {
      seenDeliveries.add(delivery);
      if (seenDeliveries.size > 5_000) seenDeliveries.delete(seenDeliveries.values().next().value as string);
    }
    return c.json({ ok: true });
  });

  return app;
}
