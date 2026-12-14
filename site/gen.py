#!/usr/bin/env python3
"""Builds the public OraHub site (static HTML) into site/public. Run: python3 site/gen.py"""
import html
import pathlib

OUT = pathlib.Path(__file__).parent / "public"
SITE = "https://orahub.oraflows.co.nz"
GH = "https://github.com/arshdeepromy/orahub-open"

NAV = [("/how-it-works/", "How it works"), ("/orabots/", "With OraBots"), ("/orasec/", "With OraSec"),
       ("/install/", "Install"), ("/licence/", "Licence")]


def page(path, title, desc, body, home=False):
    esc = html.escape
    nav = "".join(f'<a href="{h}"{" class=on" if h == path else ""}>{t}</a>' for h, t in NAV)
    full_title = title if home else f"{title} · OraHub"
    doc = f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{esc(full_title)}</title>
<meta name="description" content="{esc(desc)}">
<link rel="canonical" href="{SITE}{path}"><link rel="icon" href="/favicon.png"><link rel="stylesheet" href="/site.css">
<meta property="og:title" content="{esc(title)}"><meta property="og:description" content="{esc(desc)}">
<meta property="og:image" content="{SITE}/img/og.jpg"><meta property="og:url" content="{SITE}{path}"><meta property="og:type" content="website"><meta name="twitter:card" content="summary_large_image">
</head><body class="{'home' if home else 'doc'}">
<header class="top"><a class="brand" href="/"><img src="/favicon.png" alt="" width="28" height="28"><b>Ora<span>Hub</span></b></a>
<nav>{nav}<a class="gh" href="{GH}" rel="noopener">GitHub</a></nav></header>
<main>{body}</main>
<footer><p>OraHub is free and open source (AGPL-3.0). It is built on the open-source Zammad help desk and is not made, endorsed or supported by the Zammad Foundation or Zammad GmbH.</p>
<p>Every screenshot on this site comes from a test server with invented data: example.com people, made-up invoices and documentation addresses.</p>
<p>&copy; 2026 OraFlows Limited · <a href="{GH}" rel="noopener">Source code</a> · <a href="{GH}/issues" rel="noopener">Issues</a> · <a href="/licence/">Licence</a> · <a href="/security/">Security</a></p></footer>
</body></html>
"""
    target = OUT / path.strip("/") / "index.html" if path != "/" else OUT / "index.html"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(doc)


def shot(img, alt, cap=None):
    c = f"<figcaption>{cap}</figcaption>" if cap else ""
    return f'<figure class="shot"><a href="/img/{img}"><img src="/img/{img}" alt="{html.escape(alt)}" loading="lazy"></a>{c}</figure>'


def doc(title, inner, prev=None, nxt=None):
    pn = ""
    if prev or nxt:
        a = f'<a href="{prev[0]}">&larr; {prev[1]}</a>' if prev else "<span></span>"
        b = f'<a href="{nxt[0]}">{nxt[1]} &rarr;</a>' if nxt else "<span></span>"
        pn = f'<div class="pn">{a}{b}</div>'
    return f'<article class="prose"><h1>{title}</h1>{inner}{pn}</article>'


HOME = f"""<section class="hero">
<h1>One support desk for <em>all your products</em> and AI agents</h1>
<p class="lead">Customers ask for help inside the product they already use. Every case lands in OraHub, in the queue
of that product. People and AI agents answer, and the customer sees the reply back in their product.</p>
<div class="btns"><a class="btn p" href="/install/">Install with Docker</a><a class="btn" href="/how-it-works/">How it works</a><a class="btn" href="{GH}" rel="noopener">View on GitHub</a></div>
<div class="tags"><span>Free and open source</span><span>AGPL-3.0</span><span>Self-hosted</span><span>Works with any MCP agent</span><span>Built on Zammad</span></div>
<div class="heroshot"><a href="/how-it-works/"><img src="/img/queue-hero.webp" alt="OraHub support queue with cases from OraFlows, OraBots, OraSign, OraMail and a security incident"></a></div>
</section>

<section class="band"><h2>What you get</h2><p class="sub">Small teams often run support for each product in a different place. OraHub puts it in one queue.</p>
<div class="feat"><div><span class="k">One queue per product</span><h3>Every case in one place, sorted</h3><p>Each product has its own group and queue. A product can only reach its own cases. Ora Assistant gives every case a category: question, technical support, bug, feature request or payment issue.</p><p><a href="/how-it-works/">A case, step by step &rarr;</a></p></div><div><img src="/img/queue-hero.webp" alt="Support queue" loading="lazy"></div></div>
<div class="feat"><div><span class="k">AI agents</span><h3>Bots answer first, people stay in charge</h3><p>AI agents connect over MCP with only the OraHub address. They read the case, reply or hand it on, and leave notes for staff. Every action is in the case history.</p><p><a href="/orabots/">OraHub with OraBots &rarr;</a></p></div><div><img src="/img/case.webp" alt="A case with replies from a bot and a person" loading="lazy"></div></div>
<div class="feat"><div><span class="k">Security incidents</span><h3>Alerts become incidents your team can close</h3><p>OraSec sends security alerts as incidents into a private Security queue. A bot checks first. Staff set the stage and outcome and close it with one click.</p><p><a href="/orasec/">OraHub with OraSec &rarr;</a></p></div><div><img src="/img/incident.webp" alt="A security incident from OraSec with the bot's findings" loading="lazy"></div></div>
</section>

<section class="band"><h2>Open source, honestly</h2><p class="sub">OraHub runs the open-source Zammad help desk unchanged and adds its own parts around it. All of OraHub's own code is public under the same licence.</p>
<div class="grid">
<a class="card" href="/how-it-works/#connect"><b>OraHub Connect</b><span>Signed API for products: cases, replies, "Is it fixed?", incidents</span></a>
<a class="card" href="/orabots/"><b>MCP gateway</b><span>AI agents sign in with your SSO; the help desk token never leaves the server</span></a>
<a class="card" href="/how-it-works/#assistant"><b>Ora Assistant</b><span>Summaries, writing help and sorting with the AI model you choose</span></a>
<a class="card" href="/licence/"><b>Licence</b><span>AGPL-3.0: what you may and may not do</span></a>
</div>
<div class="cta"><h2>Run it yourself</h2><p>One Linux server with Docker and 6 GB of memory. Your data stays on your server.</p><div class="btns"><a class="btn p" href="/install/">Install guide</a><a class="btn" href="{GH}" rel="noopener">Source code</a></div></div>
</section>"""

HOW = doc("How OraHub works", f"""
<p>Customers never have to find a separate help site. They press <strong>Help &amp; support</strong> inside the product, write what is wrong, and later get the answer in the same place. Behind the scenes every case lands in OraHub.</p>
<h2 id="case">A case, step by step</h2>
<ol>
<li><strong>The customer asks for help</strong> in a product. The product sends the case to OraHub Connect, signed with its own key.</li>
<li><strong>OraHub files it</strong> in that product's queue. Ora Assistant sets the category.</li>
<li><strong>Someone works the case</strong>: a person on the web, or an AI agent over MCP. Notes between staff stay internal.</li>
<li><strong>The customer gets the reply in the product.</strong> Public replies go back to the product, signed.</li>
<li><strong>"Is it fixed?"</strong> When the case is solved, the customer is asked. "No" opens it again.</li>
</ol>
{shot("queue.webp", "Support queue with cases from several products", "One queue, cases from four products and one security incident")}
{shot("case.webp", "A case with the customer's message, a bot reply, an internal note and a staff reply", "The customer, the bot and a person on one case. The striped note is internal.")}
<h2 id="connect">OraHub Connect</h2>
<p>A small API that products use. Each product has its own key and can only reach its own queue. Every request is signed (HMAC-SHA256 with a five minute window), so a request cannot be changed or replayed. The same case sent twice is opened once.</p>
<div class="tbl"><table><thead><tr><th>Call</th><th>What it does</th></tr></thead><tbody>
<tr><td><code>POST /connect/v1/cases</code></td><td>Open a case for a customer</td></tr>
<tr><td><code>GET /connect/v1/cases/:id</code></td><td>Read the case and its public replies</td></tr>
<tr><td><code>POST /connect/v1/cases/:id/messages</code></td><td>The customer writes again</td></tr>
<tr><td><code>POST /connect/v1/cases/:id/confirm</code></td><td>The customer answers "Is it fixed?"</td></tr>
<tr><td><code>POST /connect/v1/incidents</code></td><td>A monitoring tool raises a security incident (only keys allowed to)</td></tr>
</tbody></table></div>
<p>Replies and status changes go back to the product's own webhook, also signed.</p>
<h2 id="assistant">Ora Assistant</h2>
<p>The help desk has AI features: case summaries, writing help and sorting new cases. Ora Assistant connects them to the AI model you choose, with a backup model if the first one fails. Keys stay in a settings file on the server.</p>
<h2 id="sign-in">Sign-in</h2>
<p>Staff sign in with your own single sign-on (OpenID Connect). People cannot sign themselves up: only people you add can sign in, and two-factor sign-in is required for staff.</p>
{shot("sign-in.webp", "OraHub sign-in page", "Sign-in page. The licence and source link is at the bottom right.")}
""", None, ("/orabots/", "With OraBots"))

BOTS = doc("OraHub with OraBots", f"""
<p><a href="https://github.com/arshdeepromy/OraBots" rel="noopener">OraBots</a> gives you AI teammates with their own computer, memory and skills. Together with OraHub they answer support cases.</p>
<h2>Connect in one step</h2>
<p>In OraBots, add an MCP connection with only the OraHub address: <code>https://your-hub/mcp</code>. You sign in once with your SSO. OraHub's MCP gateway checks the sign-in and then talks to the help desk with the bot account's own token, which never leaves the OraHub server.</p>
<h2>A support team of bots</h2>
<div class="tbl"><table><thead><tr><th>Bot</th><th>Does</th></tr></thead><tbody>
<tr><td>Support lead</td><td>Reads every new customer message and hands it to the right helper</td></tr>
<tr><td>Questions helper</td><td>Answers how-to questions</td></tr>
<tr><td>Technical support</td><td>Works through problems with the customer</td></tr>
<tr><td>Bug investigator</td><td>Tries the problem on its own computer and writes what it found for the developers</td></tr>
<tr><td>Feature requests</td><td>Records the request and tells the customer what happens next</td></tr>
<tr><td>Payments helper</td><td>Checks billing questions and hands refunds to a person</td></tr>
</tbody></table></div>
{shot("case.webp", "A case answered first by a bot and then by a person", "The bot answers first. A person confirms the bug and replies when the fix is ready.")}
<h2>Woken up, never looping</h2>
<p>When a customer writes, OraHub calls an OraBots webhook and the support lead starts. Only customer messages wake a bot. Bot and staff replies never do, so bots cannot talk to each other in a loop.</p>
<h2>People stay in charge</h2>
<ul><li>Bots see only the queues their account may see. The Security queue is not one of them unless you allow it.</li>
<li>Internal notes let a bot hand work to staff without the customer seeing it.</li>
<li>Every reply and change shows who made it in the case history.</li></ul>
<p>OraBots is also a product: its own <strong>Help &amp; support</strong> sends cases to OraHub through Connect.</p>
""", ("/how-it-works/", "How it works"), ("/orasec/", "With OraSec"))

SEC = doc("OraHub with OraSec", f"""
<p><a href="https://orasec.oraflows.co.nz/" rel="noopener">OraSec</a> is a free security operations console. It sends security alerts to OraHub as <strong>incidents</strong>, so your team investigates and closes them like any other case.</p>
{shot("incident.webp", "A security incident from OraSec in OraHub with the bot's findings and stage Contained", "An incident from OraSec. The bot's findings are an internal note; the stage is Contained.")}
<h2>What arrives</h2>
<p>Each incident says what happened, how serious it is, where the alert came from, the device, the network, the user and what was already done. Critical infrastructure alerts (a server or link down) are raised too, and the same incident is told when the alert clears.</p>
<h2>Private by default</h2>
<p>Incidents go to the Security queue. Only people who may see the Security group can open them. Customers never see them.</p>
<h2>No floods</h2>
<ul><li>One incident per alert source. Repeats are added to the open incident as notes, with a count.</li>
<li>Too many new incidents in an hour become one "alert flood" incident.</li>
<li>OraHub never sends anything back to OraSec, so nothing done in OraHub can raise a new alert.</li></ul>
<h2>From alert to closed</h2>
<ol><li>A new incident wakes the security bot once. It checks the alert and writes what it found.</li>
<li>Staff set the <strong>stage</strong>: triage, investigating, contained, closed.</li>
<li>To close, pick an <strong>outcome</strong>: real incident (handled), false positive, expected activity or duplicate. One-click macros do this.</li></ol>
<h2>Set up</h2>
<p>In OraHub, give OraSec its own Connect key and allow it to raise incidents (<code>orahub-connect product incidents --code=SEC --allow=true</code>). In OraSec, add the OraHub connector with the OraHub address and that key.</p>
""", ("/orabots/", "With OraBots"), ("/install/", "Install"))

INSTALL = doc("Install OraHub", f"""
<p>You need a Linux server with Docker (Compose v2), 6 GB of memory or more, a domain name, and an OpenID Connect sign-in provider for staff.</p>
<h2>1. Install Zammad with Docker</h2>
<pre><code>sudo git clone https://github.com/zammad/zammad-docker-compose.git /opt/zammad
cd /opt/zammad &amp;&amp; sudo cp .env.dist .env   # pin VERSION</code></pre>
<h2>2. Add OraHub</h2>
<pre><code>sudo git clone {GH}.git /opt/zammad/local/orahub
cd /opt/zammad/local/orahub &amp;&amp; npm ci &amp;&amp; npm run build</code></pre>
<p>Add the OraHub compose files to <code>COMPOSE_FILE</code> in <code>/opt/zammad/.env</code>. Only the brand proxy is needed; the other parts are optional.</p>
<h2>3. Settings</h2>
<p>Each part reads one settings file outside the repository. The shapes, with placeholders, are in <code>deploy/examples/</code>. Never commit them.</p>
<h2>4. Start and set up</h2>
<pre><code>cd /opt/zammad &amp;&amp; sudo docker compose up -d
# then run helpdesk/first-setup.rb and helpdesk/orahub-queues.rb</code></pre>
<h2>5. Put it online</h2>
<p>Point your tunnel or load balancer at <code>127.0.0.1:8480</code>. Help desk events stay on the private network.</p>
<p>The full guide is in <a href="{GH}/blob/main/docs/install.md" rel="noopener">docs/install.md</a>.</p>
""", ("/orasec/", "With OraSec"), ("/licence/", "Licence"))

LIC = doc("Licence", f"""
<p>OraHub is free and open source under the <a href="https://www.gnu.org/licenses/agpl-3.0.html" rel="noopener">GNU AGPL-3.0</a>.</p>
<div class="note">OraHub is built on <a href="https://github.com/zammad/zammad" rel="noopener">Zammad</a>, an open-source help desk by the Zammad Foundation and contributors (AGPL-3.0). OraHub runs Zammad unchanged and adds its own parts around it. OraHub is not made, endorsed or supported by the Zammad Foundation or Zammad GmbH. Zammad is a trademark of the Zammad Foundation.</div>
<h2>You may</h2>
<ul><li>Use OraHub for free, for any purpose, also in a business.</li>
<li>Change it, rebrand it and run it for your own customers.</li>
<li>Offer services around it, such as set-up and hosting.</li></ul>
<h2>You must</h2>
<ul><li>Keep the licence and the copyright notices.</li>
<li>Offer the source code of what you run to everyone who uses it over the network, including your changes. OraHub's sign-in page has a "Licences and source code" link for this.</li>
<li>Publish your changes under the same licence.</li></ul>
<h2>You may not</h2>
<ul><li>Use the name or logo "Zammad" in your product, company or domain name, or in ads.</li>
<li>Say or suggest that Zammad made or approved your product.</li>
<li>Remove the licence, copyright or warranty notices, or add extra limits for the people you give it to.</li></ul>
<p>More detail, in plain words: <a href="{GH}/blob/main/docs/licensing.md" rel="noopener">docs/licensing.md</a>.</p>
""", ("/install/", "Install"), None)

SECURITY = doc("Security", f"""
<p>Please do not open a public issue for a security problem. Use GitHub's private vulnerability reporting on the
<a href="{GH}/security" rel="noopener">OraHub repository</a>. We aim to answer within 5 working days.</p>
<p>Problems in Zammad itself go to the <a href="https://github.com/zammad/zammad/security" rel="noopener">Zammad project</a>.</p>
""")

NOT_FOUND = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Not found · OraHub</title><link rel="stylesheet" href="/site.css"></head>
<body class="doc"><main><article class="prose"><h1>Page not found</h1><p><a href="/">Back to OraHub</a></p></article></main></body></html>
"""

page("/", "OraHub: one open-source support desk for your products and AI agents",
     "OraHub is a free, open-source support desk. Customers ask for help inside your products; people and AI agents answer from one queue.", HOME, home=True)
page("/how-it-works/", "How OraHub works", "How a support case travels from a product to OraHub and back, and the parts that make it work.", HOW)
page("/orabots/", "OraHub with OraBots", "AI teammates from OraBots answer OraHub support cases over MCP, with people in charge.", BOTS)
page("/orasec/", "OraHub with OraSec", "OraSec sends security alerts to OraHub as private incidents that a bot and your team investigate and close.", SEC)
page("/install/", "Install OraHub", "Install OraHub on your own server with Docker next to the Zammad help desk.", INSTALL)
page("/licence/", "OraHub licence", "OraHub is free and open source under the AGPL-3.0, built on the open-source Zammad help desk.", LIC)
page("/security/", "Security", "How to report a security problem in OraHub.", SECURITY)
(OUT / "404.html").write_text(NOT_FOUND)
(OUT / "robots.txt").write_text(f"User-agent: *\nAllow: /\nSitemap: {SITE}/sitemap.xml\n")
urls = ["/", "/how-it-works/", "/orabots/", "/orasec/", "/install/", "/licence/", "/security/"]
(OUT / "sitemap.xml").write_text('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
                                 + "".join(f"<url><loc>{SITE}{u}</loc></url>" for u in urls) + "</urlset>\n")
print("built", len(urls), "pages")
