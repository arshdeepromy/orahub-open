// The help desk adapter: the only file that knows the help desk's REST API. Calls go to its internal
// address on the private network with the integration user's token.
import type { Category } from "./config.js";

export class HelpdeskError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "HelpdeskError";
    this.status = status;
  }
}

export type Priority = "low" | "normal" | "high" | "urgent";

const PRIORITY_NAMES: Record<Priority, string> = {
  low: "1 low",
  normal: "2 normal",
  high: "3 high",
  urgent: "3 high",
};

export type TicketState = "new" | "open" | "waiting" | "confirm" | "closed";

/** Help desk state names to the plain states products see. */
export function plainState(name: string | undefined | null): TicketState {
  switch ((name ?? "").toLowerCase()) {
    case "new":
      return "new";
    case "pending reminder":
      return "waiting";
    case "pending close":
      return "confirm";
    case "closed":
    case "merged":
    case "removed":
      return "closed";
    default:
      return "open";
  }
}

export interface Ticket {
  id: number;
  number: string;
  title: string;
  groupId: number;
  state: TicketState;
  productRef: string | null;
  category: string | null;
  /** Incidents only: how staff closed it (false_positive, expected, true_positive, duplicate). */
  outcome?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Article {
  id: number;
  from: "customer" | "staff";
  authorName: string;
  body: string;
  createdAt: string;
}

export interface Customer {
  ref: string;
  email: string;
  name: string;
}

export interface NewTicket {
  title: string;
  body: string;
  group: string;
  category: Category;
  priority: Priority;
  productRef: string;
  customer: Customer;
  /** Staff-only note added after the first message (environment, chat transcript). */
  internalNote?: string;
}

export type Severity = "critical" | "high" | "medium" | "low";

const SEVERITY_PRIORITY: Record<Severity, string> = {
  critical: "3 high",
  high: "3 high",
  medium: "2 normal",
  low: "1 low",
};

/** An incident as the help desk stores it: a ticket of type Incident with the incident_* attributes. */
export interface NewIncident {
  group: string;
  ref: string;
  title: string;
  body: string;
  severity: Severity;
  source: string;
  environment: string;
  product: string;
  device: string;
  network: string;
  user: string;
  actions: string;
  detectedAt: string;
  count: number;
  /** Who the ticket belongs to: the monitoring tool's own customer account. */
  reporter: Customer;
  internalNote?: string;
}

export interface IncidentMatch {
  /** The open ticket that already holds this incident, if any. */
  open: Ticket | null;
  /** The newest closed ticket with the same incident, if any. */
  previous: Ticket | null;
}

type Json = Record<string, unknown>;

/** Turns help desk HTML into plain text. Products show text only, never HTML from staff. */
export function htmlToText(html: string): string {
  return html
    .replace(/<\s*(script|style)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
    .replace(/<\s*br\s*\/?>/gi, "\n")
    .replace(/<\s*\/\s*(p|div|li|tr|h[1-6]|blockquote)\s*>/gi, "\n")
    .replace(/<\s*li[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function splitName(name: string): { firstname: string; lastname: string } {
  const clean = name.trim().replace(/\s+/g, " ").slice(0, 100);
  const space = clean.indexOf(" ");
  if (space < 0) return { firstname: clean, lastname: "" };
  return { firstname: clean.slice(0, space), lastname: clean.slice(space + 1) };
}

export function toTicket(raw: Json, stateNames: Map<number, string>): Ticket {
  const stateName = typeof raw.state === "string" ? raw.state : stateNames.get(Number(raw.state_id));
  return {
    id: Number(raw.id),
    number: String(raw.number ?? ""),
    title: String(raw.title ?? ""),
    groupId: Number(raw.group_id),
    state: plainState(stateName),
    productRef: typeof raw.product_ref === "string" && raw.product_ref ? raw.product_ref : null,
    category: typeof raw.category === "string" && raw.category ? raw.category : null,
    outcome: typeof raw.incident_outcome === "string" && raw.incident_outcome ? raw.incident_outcome : null,
    createdAt: String(raw.created_at ?? ""),
    updatedAt: String(raw.updated_at ?? ""),
  };
}

export function toArticle(raw: Json): Article {
  const body = String(raw.body ?? "");
  const html = String(raw.content_type ?? "").includes("html");
  const sender = String(raw.sender ?? "");
  const from = String(raw.from ?? "");
  return {
    id: Number(raw.id),
    from: sender === "Customer" ? "customer" : "staff",
    // Staff show by first name only; the address part of "Name <email>" is never passed on.
    authorName:
      from
        .replace(/<[^>]*>/g, "")
        .replace(/"/g, "")
        .trim()
        .split(" ")[0] ?? "",
    body: html ? htmlToText(body) : body.trim(),
    createdAt: String(raw.created_at ?? ""),
  };
}

export interface Helpdesk {
  groupId(name: string): Promise<number>;
  findOrCreateCustomer(customer: Customer, productName: string): Promise<number>;
  createTicket(ticket: NewTicket): Promise<Ticket>;
  /** A ticket in this group that already carries the product's reference, or null. */
  findByProductRef(group: string, productRef: string): Promise<Ticket | null>;
  getTicket(id: number): Promise<Ticket>;
  publicArticles(ticketId: number): Promise<Article[]>;
  addCustomerMessage(ticketId: number, customerId: number, body: string): Promise<Article>;
  addInternalNote(ticketId: number, body: string): Promise<void>;
  setState(ticketId: number, state: "open" | "closed"): Promise<void>;
  customerIdOf(ticketId: number): Promise<number>;
  /** An article as the help desk stores it, with what is needed to decide whether a product sees it. */
  getArticle(id: number): Promise<Article & { ticketId: number; internal: boolean; createdById: number }>;
  createIncident(incident: NewIncident): Promise<Ticket>;
  /** Tickets in this group that carry the incident reference. */
  findIncident(group: string, ref: string): Promise<IncidentMatch>;
  /** The same incident was seen again: raise its count and last-seen time, and add the note when given. */
  recordRepeat(ticketId: number, count: number, lastSeen: string, note?: string): Promise<void>;
}

export function createHelpdesk(baseUrl: string, token: string, fetcher: typeof fetch = fetch): Helpdesk {
  const base = `${baseUrl.replace(/\/$/, "")}/api/v1`;
  const groups = new Map<string, number>();
  let stateNames: Map<number, string> | null = null;

  async function call(method: string, path: string, body?: unknown): Promise<unknown> {
    const response = await fetcher(`${base}${path}`, {
      method,
      headers: {
        Authorization: `Token token=${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
    });
    const text = await response.text();
    if (!response.ok) {
      let detail = text.slice(0, 200);
      try {
        const parsed = JSON.parse(text) as Json;
        if (typeof parsed.error === "string") detail = parsed.error;
      } catch {}
      throw new HelpdeskError(
        response.status,
        `Help desk ${method} ${path.split("?")[0]} failed (${response.status}): ${detail}`,
      );
    }
    return text ? JSON.parse(text) : null;
  }

  async function states(): Promise<Map<number, string>> {
    if (stateNames) return stateNames;
    const list = (await call("GET", "/ticket_states")) as Json[];
    stateNames = new Map(list.map((s) => [Number(s.id), String(s.name)]));
    return stateNames;
  }

  return {
    async groupId(name) {
      const known = groups.get(name);
      if (known) return known;
      const list = (await call("GET", "/groups")) as Json[];
      for (const g of list) groups.set(String(g.name), Number(g.id));
      const id = groups.get(name);
      if (!id) throw new HelpdeskError(500, `Group ${name} was not found.`);
      return id;
    },

    async findOrCreateCustomer(customer, productName) {
      const email = customer.email.trim().toLowerCase();
      const found = (await call(
        "GET",
        `/users/search?query=${encodeURIComponent(`email:"${email}"`)}&limit=5`,
      )) as Json[];
      const exact = found.find((u) => String(u.email ?? "").toLowerCase() === email);
      if (exact) return Number(exact.id);
      try {
        const created = (await call("POST", "/users", {
          ...splitName(customer.name || email.split("@")[0] || "Customer"),
          email,
          roles: ["Customer"],
          note: `${productName} customer ${customer.ref}`.slice(0, 250),
        })) as Json;
        return Number(created.id);
      } catch (error) {
        // Created at the same moment by another request, or the search index was behind: look again.
        if (error instanceof HelpdeskError && error.status === 422) {
          const again = (await call(
            "GET",
            `/users/search?query=${encodeURIComponent(`email:"${email}"`)}&limit=5`,
          )) as Json[];
          const hit = again.find((u) => String(u.email ?? "").toLowerCase() === email);
          if (hit) return Number(hit.id);
        }
        throw error;
      }
    },

    async createTicket(t) {
      const customerId = await this.findOrCreateCustomer(t.customer, t.group);
      const raw = (await call("POST", "/tickets", {
        title: t.title,
        group: t.group,
        customer_id: customerId,
        priority: PRIORITY_NAMES[t.priority],
        category: t.category,
        product_ref: t.productRef,
        article: {
          subject: t.title,
          body: t.body,
          content_type: "text/plain",
          type: "web",
          sender: "Customer",
          internal: false,
          origin_by_id: customerId,
        },
      })) as Json;
      const ticket = toTicket(raw, await states());
      if (t.internalNote) await this.addInternalNote(ticket.id, t.internalNote);
      return ticket;
    },

    async findByProductRef(group, productRef) {
      const query = `product_ref:"${productRef.replace(/["\\]/g, "")}" AND group.name:"${group}"`;
      const list = (await call(
        "GET",
        `/tickets/search?query=${encodeURIComponent(query)}&limit=5&expand=true`,
      )) as Json[];
      const groupId = await this.groupId(group);
      const hit = list.find((t) => t.product_ref === productRef && Number(t.group_id) === groupId);
      return hit ? toTicket(hit, await states()) : null;
    },

    async getTicket(id) {
      return toTicket((await call("GET", `/tickets/${id}`)) as Json, await states());
    },

    async publicArticles(ticketId) {
      const list = (await call("GET", `/ticket_articles/by_ticket/${ticketId}`)) as Json[];
      return list.filter((a) => a.internal === false).map(toArticle);
    },

    async addCustomerMessage(ticketId, customerId, body) {
      const raw = (await call("POST", "/ticket_articles", {
        ticket_id: ticketId,
        body,
        content_type: "text/plain",
        type: "web",
        sender: "Customer",
        internal: false,
        origin_by_id: customerId,
      })) as Json;
      return toArticle(raw);
    },

    async addInternalNote(ticketId, body) {
      await call("POST", "/ticket_articles", {
        ticket_id: ticketId,
        body,
        content_type: "text/plain",
        type: "note",
        sender: "System",
        internal: true,
      });
    },

    async setState(ticketId, state) {
      await call("PUT", `/tickets/${ticketId}`, { state });
    },

    async getArticle(id) {
      const raw = (await call("GET", `/ticket_articles/${id}`)) as Json;
      return {
        ...toArticle(raw),
        ticketId: Number(raw.ticket_id),
        internal: raw.internal !== false,
        createdById: Number(raw.created_by_id),
      };
    },

    async customerIdOf(ticketId) {
      const raw = (await call("GET", `/tickets/${ticketId}`)) as Json;
      return Number(raw.customer_id);
    },

    async createIncident(i) {
      const customerId = await this.findOrCreateCustomer(i.reporter, i.group);
      const raw = (await call("POST", "/tickets", {
        title: i.title,
        group: i.group,
        customer_id: customerId,
        priority: SEVERITY_PRIORITY[i.severity],
        type: "Incident",
        incident_ref: i.ref,
        incident_severity: i.severity,
        incident_source: i.source,
        incident_environment: i.environment,
        incident_product: i.product,
        incident_device: i.device,
        incident_network: i.network,
        incident_user: i.user,
        incident_actions: i.actions,
        incident_detected_at: i.detectedAt,
        incident_last_seen: i.detectedAt,
        incident_count: i.count,
        incident_stage: "triage",
        // A system message, not a customer message: no auto reply, and only the incident trigger wakes a bot.
        article: {
          subject: i.title,
          body: i.body,
          content_type: "text/plain",
          type: "note",
          sender: "System",
          internal: false,
        },
      })) as Json;
      const ticket = toTicket(raw, await states());
      if (i.internalNote) await this.addInternalNote(ticket.id, i.internalNote);
      return ticket;
    },

    async findIncident(group, ref) {
      const query = `incident_ref:"${ref.replace(/["\\]/g, "")}" AND group.name:"${group}"`;
      const list = (await call(
        "GET",
        `/tickets/search?query=${encodeURIComponent(query)}&limit=20&expand=true`,
      )) as Json[];
      const groupId = await this.groupId(group);
      const names = await states();
      const hits = list
        .filter((t) => t.incident_ref === ref && Number(t.group_id) === groupId)
        .map((t) => toTicket(t, names))
        .sort((a, b) => b.id - a.id);
      return {
        open: hits.find((t) => t.state !== "closed") ?? null,
        previous: hits.find((t) => t.state === "closed") ?? null,
      };
    },

    async recordRepeat(ticketId, count, lastSeen, note) {
      const raw = (await call("GET", `/tickets/${ticketId}`)) as Json;
      const before = Number(raw.incident_count) || 1;
      await call("PUT", `/tickets/${ticketId}`, {
        incident_count: before + count,
        incident_last_seen: lastSeen,
      });
      if (note) await this.addInternalNote(ticketId, note);
    },
  };
}
