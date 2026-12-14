# OraHub

OraHub is a support desk for software products and AI agents. Customers ask for help inside the product they
already use. Every case lands in one place, sorted by product. People and AI agents answer the cases, and the
customer sees the replies back in their product.

It is free and open source (AGPL-3.0).

> **Where it comes from.** OraHub is built on [Zammad](https://github.com/zammad/zammad), an open-source help
> desk (© the Zammad Foundation and contributors, AGPL-3.0). OraHub runs Zammad **unchanged** and adds its own
> parts around it. OraHub is **not** made, endorsed or supported by the Zammad Foundation or Zammad GmbH.
> "Zammad" is a trademark of the Zammad Foundation and is used here only to say where the software comes from.

## What OraHub adds

| Part | Folder | What it does |
|---|---|---|
| OraHub Connect | `connect/` | A small, signed API. Each product raises cases, reads replies and asks "Is it fixed?" with its own key. Monitoring tools can raise security incidents. |
| Ora Assistant | `ora-assistant/` | Lets the help desk's AI features (summaries, writing help, auto-sorting) use the AI model you choose. |
| MCP gateway | `mcp-gateway/` | Lets AI agents (for example OraBots) work cases over MCP. People sign in with your SSO; the agent never sees the help desk token. |
| Look and feel | `brand/` | OraHub name, logo and colours, added by a small proxy. The help desk itself is not changed. |
| Set-up scripts | `helpdesk/` | Queues per product, security incident fields and workflow, and the "wake the bot" webhook. |
| Public site | `site/` | The OraHub web pages (static), with the container that serves them. |
| Deploy files | `deploy/` | Compose files that add the parts above to a standard Zammad Docker install. |

## How it works

```
 Customer in a product ──► OraHub Connect ──► help desk (one queue per product)
        ▲                                         │
        └──── replies and "Is it fixed?" ◄────────┤
                                                  ├──► staff (web, SSO sign-in)
 Monitoring tool (e.g. OraSec) ──► incidents ─────┤
                                                  └──► AI agents (OraBots) over MCP
```

More in [docs/how-it-works.md](docs/how-it-works.md).

## Install

You need a Linux server with Docker and at least 6 GB of memory. Step-by-step: [docs/install.md](docs/install.md).

## Licence

- OraHub's own code in this repository: GNU AGPL-3.0 only ([LICENSE](LICENSE)).
- Zammad: GNU AGPL-3.0, from its own repository. This repository does not contain or change Zammad's code.
- What you may and may not do, in plain words: [docs/licensing.md](docs/licensing.md).
- Other notices: [NOTICE.md](NOTICE.md).

If you run OraHub for other people over a network, the AGPL asks you to offer them the source code of what you
run, including your own changes. The licence page that OraHub serves (`/orahub-brand/licences.html`) does this;
point it at your own copy if you change anything.

## Security

Please report security problems privately, see [SECURITY.md](SECURITY.md).
