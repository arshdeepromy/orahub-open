# Install OraHub

You need: a Linux server with Docker (Compose v2), 6 GB of memory or more, a domain name, and an OpenID Connect
sign-in provider (for example Authentik or Keycloak) for staff.

## 1. Install Zammad with Docker

```sh
sudo git clone https://github.com/zammad/zammad-docker-compose.git /opt/zammad
cd /opt/zammad
sudo cp .env.dist .env    # set VERSION to the Zammad version you want and keep it pinned
```

## 2. Add OraHub

```sh
sudo git clone https://github.com/arshdeepromy/orahub-open.git /opt/zammad/local/orahub
cd /opt/zammad/local/orahub
npm ci && npm run build   # builds connect/dist/main.js (Node.js 26 or later)
```

In `/opt/zammad/.env`, load the OraHub compose files after Zammad's own:

```
COMPOSE_FILE=docker-compose.yml:local/orahub/deploy/orahub-brand.yml:local/orahub/deploy/orahub-connect.yml:local/orahub/deploy/ora-assistant.yml:local/orahub/deploy/mcp-gateway.yml
```

Leave out the parts you do not want (only the brand proxy is needed).

## 3. Settings and secrets (outside the repository)

| Part | File on the server | Shape |
|---|---|---|
| Connect | `/etc/orahub-connect/connect.json` + `connect.key` | made by `orahub-connect init`, see below |
| Ora Assistant | `/etc/orahub/ora-assistant/config.json` | `deploy/examples/ora-assistant.config.json` |
| MCP gateway | `/etc/orahub/mcp-gateway/config.json` | `deploy/examples/mcp-gateway.config.json` |

Make each file owned by user id 1000 with mode `0400` or `0600`. Never commit them.

Connect commands (run in a throwaway container):

```sh
docker run --rm -u 1000:1000 -v /opt/zammad/local/orahub/connect/dist/main.js:/app/main.js:ro \
  -v /etc/orahub-connect:/etc/orahub-connect --network zammad_default node:26-alpine \
  node /app/main.js init --helpdesk-url=http://zammad-nginx:8080 \
  --master-key-file=/etc/orahub-connect/connect.key --config=/etc/orahub-connect/connect.json
# then: helpdesk --user-id=<integration user id> < token,  product add --code=ABC --name=... --group=...
```

`product add` prints the product's key once. Give it to the product; it is not shown again.

## 4. Start and set up the help desk

```sh
cd /opt/zammad && sudo docker compose up -d
sudo docker compose exec -T -e ADMIN_EMAIL=... -e BREAKGLASS_PASSWORD=... -e SSO_ISSUER=... -e SSO_CLIENT_ID=... \
  zammad-railsserver bundle exec rails r - < local/orahub/helpdesk/first-setup.rb
sudo docker compose exec -T zammad-railsserver bundle exec rails r - < local/orahub/helpdesk/orahub-queues.rb
```

Optional: `incidents-setup.rb` and `incident-workflow.rb` for security incidents, `orabots-wake.rb` to wake an
OraBots bot when a customer writes. Each script says at the top what it needs.

## 5. Put it online

Point your tunnel or load balancer at `127.0.0.1:8480` (the brand proxy). Only `/connect/v1/*`, `/mcp` and the
web app are reachable from outside; `/connect/helpdesk/*` answers 404 there.

## 6. Your own name and source link

- Change the name, tagline and logo in `brand/www/orahub-brand/` if you are not OraHub.
- Point `brand/www/orahub-brand/licences.html` at your own copy of this repository and the Zammad version you
  run. The AGPL asks you to offer your users the source of what you run.
