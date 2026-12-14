# How OraHub works

## The idea

One support desk for many products. A customer never has to find a separate help site: they press
"Help & support" inside the product, write what is wrong, and later get the answer in the same place.
Behind the scenes every case lands in OraHub, in the queue of that product.

## A case, step by step

1. **The customer asks for help** in a product. The product sends the case to OraHub Connect
   (`POST /connect/v1/cases`), signed with the product's own key.
2. **OraHub files it.** Connect opens a ticket in the product's group. Ora Assistant gives it a category
   (question, technical support, bug, feature request or payment issue). A case that arrives in the general
   queue is routed to the right product.
3. **Someone works the case.** A person on the web, or an AI agent over MCP. Notes between staff stay
   internal; only public replies go to the customer.
4. **The customer gets the reply in the product.** Connect sends each public reply back to the product's
   webhook, signed, so the product can show it.
5. **"Is it fixed?"** When the case is solved, the customer is asked. "No" opens the case again.

A product can only reach its own group. The same case sent twice is opened once.

## OraHub with OraBots

[OraBots](https://github.com/arshdeepromy/OraBots) gives you AI teammates with their own computer, memory and
skills. OraHub and OraBots work together like this:

- **OraBots connects to OraHub over MCP** with just the OraHub address (`https://<your-hub>/mcp`). The person
  who sets it up signs in once with SSO. The MCP gateway checks that sign-in and then calls the help desk with
  the bot account's token, which never leaves the OraHub server.
- **A support bot team** answers cases: a lead who reads new cases and hands them on, and helpers for
  questions, technical support, bugs, feature requests and payments. A bug investigator can have its own
  computer to try the problem.
- **The bots wake up on their own.** When a customer writes, OraHub calls an OraBots webhook
  (`helpdesk/orabots-wake.rb`). Only customer messages wake the bot, so bot and staff replies cannot loop.
- **People stay in charge.** Bots see only the groups their account may see (not the security group unless you
  allow it), and every action is in the ticket history.
- OraBots is also a product: its own "Help & support" sends cases to OraHub through Connect.

## OraHub with OraSec

[OraSec](https://github.com/arshdeepromy/orasec-open) is a security operations console. It sends security
alerts to OraHub as **incidents**:

- OraSec has its own Connect key that may raise incidents (`POST /connect/v1/incidents`). Incidents go to the
  Security group, which only the security team can see.
- Each incident says what happened, where the alert came from, the device, the network, the user and what was
  already done. Critical infrastructure alerts (a server or link down) are raised too, and the same ticket is
  told when the alert clears.
- **No floods:** one incident per alert source; repeats are added to the open ticket as notes. Too many new
  incidents in an hour become one "alert flood" incident.
- **A bot investigates first.** A new incident wakes the security bot once. Staff then use the incident
  workflow (`helpdesk/incident-workflow.rb`): stage, outcome (for example "false positive") and close, with
  one-click macros.
- OraHub never sends anything back to OraSec, so nothing done in OraHub can raise a new alert.

## The parts

| Part | Runs as | Reached from |
|---|---|---|
| Zammad (help desk) | official Zammad containers, unchanged | staff web, through the brand proxy |
| Brand proxy (`brand/`) | nginx container in front of Zammad | the internet (through your tunnel or load balancer) |
| OraHub Connect (`connect/`) | Node.js container | products: `/connect/v1/*` only |
| Ora Assistant (`ora-assistant/`) | Node.js container | Zammad only (private network) |
| MCP gateway (`mcp-gateway/`) | Node.js container | AI agents: `/mcp` |

## Security in short

- Products sign every request (HMAC-SHA256 with a time window); keys are stored sealed (AES-256-GCM).
- Help desk events reach Connect only on the private network, never from the internet.
- Webhooks to products go to `https`, or to plain `http` only for private-network addresses.
- Staff sign in with SSO (OpenID Connect with PKCE) and two-factor sign-in is required for staff.
- No settings or secrets in this repository: each server keeps its own, readable only by the service.
