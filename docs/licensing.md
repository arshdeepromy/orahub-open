# Licensing in plain words

OraHub = Zammad (unchanged) + OraHub's own parts. This page says what the rules are for each.
It is a guide, not legal advice.

## The two licences that matter

| What | Licence | Who owns it |
|---|---|---|
| Zammad, the help desk inside OraHub | GNU AGPL-3.0 (version 3 only) | The Zammad Foundation and contributors |
| OraHub's own parts (this repository) | GNU AGPL-3.0 (version 3 only) | OraFlows Limited and contributors |

## What is allowed

- **Use Zammad for free**, for any purpose, also for a business and also to support paying customers.
- **Rebrand it.** Our own name (OraHub), logo and colours on top of Zammad are fine. Zammad's own rules even ask
  that other products do *not* use the name Zammad as their name.
- **Say where it comes from.** Plain text like "OraHub is built on Zammad" is fine and is in fact needed:
  Zammad asks that it is always clear to customers that we do not make Zammad ourselves.
- **Add our own programs around it** (Connect, Ora Assistant, MCP gateway). They talk to Zammad over its
  normal API and run in their own containers.
- **Sell services** around OraHub (set-up, hosting, support), as long as we follow the AGPL and do not call
  ourselves "Zammad" experts or partners.
- **Publish screenshots** of OraHub, including the parts of the screen that come from Zammad.

## What is required

1. **Keep the licence.** Ship the AGPL-3.0 text (the `LICENSE` file) and keep Zammad's copyright notices.
   Do not remove copyright lines from any file that has them.
2. **Offer the source code to everyone who uses OraHub over the network** (AGPL section 13). OraHub does this
   with the "Licences and source code" link on the sign-in page. It points to Zammad's exact version and to
   this repository.
3. **Share our changes under the same licence.** Anything that changes or runs inside Zammad (the brand
   script that changes the screen in the browser, the set-up scripts that run inside Zammad) must be AGPL.
   To keep it simple, everything in this repository is AGPL-3.0.
4. **Keep the source offer up to date.** When we change OraHub, the public repository must have the same code
   that runs on the servers. When Zammad is upgraded, update the version on the licences page.
5. **Say it comes with no warranty.** The licences page and `NOTICE.md` do this.

## What is not allowed

- **Using "Zammad" in our product, company or domain name** (for example "OraHub Zammad" or
  "zammad.oraflows.co.nz"). Not allowed by the Zammad trademark policy.
- **Using the Zammad logo** as part of OraHub's look, on our pages as branding, or in ads.
- **Using "Zammad" in advertising**, including search ads and ad keywords.
- **Saying or suggesting that Zammad made, approved or supports OraHub**, or that we are a Zammad partner.
- **Hiding where OraHub comes from** so that it looks like we wrote the whole help desk. The licences page
  and the public pages must keep the "built on Zammad" line.
- **Keeping our changes secret** while running them for users. Every change that runs in production must be
  published in this repository.
- **Removing the licence, copyright or warranty notices.**
- **Adding extra limits** for people who get OraHub from us (for example "no commercial use"). The AGPL does
  not allow that.

## Our own parts: could they have a different licence?

OraHub Connect, Ora Assistant and the MCP gateway are separate programs that only talk to Zammad over the
network, so the law would allow a different licence (for example MIT) for them. We still use AGPL-3.0 for the
whole repository because it is one rule for everything and it matches Zammad. The brand script and the
set-up scripts change or run inside Zammad, so they must stay AGPL.

## Secrets and private data

None of the files here hold keys, passwords, server addresses or customer data. Each server keeps its own
settings in files outside the repository (see `deploy/examples/` for the shape, with placeholders).

## Sources

- Zammad licence (AGPL-3.0): https://github.com/zammad/zammad/blob/stable/LICENSE
- Zammad trademark policy: https://zammad-foundation.org/policy/
- "Is it allowed to offer Zammad services?": https://support.zammad.com/help/en-us/59-license/154-is-it-allowed-to-offer-zammad-services
- AGPL-3.0 text and FAQ: https://www.gnu.org/licenses/agpl-3.0.html
