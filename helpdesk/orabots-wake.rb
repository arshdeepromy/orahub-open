# OraHub -> OraBots alert: webhook + trigger (idempotent). ENV: OB_ENDPOINT, OB_ACTIVE (true/false), OB_BOT_USER_LOGIN
endpoint = ENV.fetch("OB_ENDPOINT")
active = ENV.fetch("OB_ACTIVE", "false") == "true"
bot_user = User.find_by!(login: ENV.fetch("OB_BOT_USER_LOGIN", "orabots@orahub.invalid"))
customer_sender = Ticket::Article::Sender.find_by!(name: "Customer")
payload = <<~JSON
  {
    "event": "orahub.customer_message",
    "ticket_id": "\#{ticket.id}",
    "ticket_number": "\#{ticket.number}",
    "title": "\#{ticket.title}",
    "group": "\#{ticket.group.name}",
    "state": "\#{ticket.state.name}",
    "priority": "\#{ticket.priority.name}",
    "customer": "\#{ticket.customer.fullname}",
    "messages_on_case": "\#{ticket.article_count}",
    "article_id": "\#{article.id}",
    "link": "\#{config.http_type}://\#{config.fqdn}/#ticket/zoom/\#{ticket.id}"
  }
JSON
wh = Webhook.find_or_initialize_by(name: "OraBots: wake Support Lead")
wh.assign_attributes(endpoint: endpoint, http_method: "post", ssl_verify: true,
  customized_payload: true, custom_payload: payload, active: active,
  note: "Wakes the OraBots Support Lead when a customer writes. Bearer token = the bot's webhook secret from OraBots (routine with Webhook trigger).",
  created_by_id: 1, updated_by_id: 1)
wh.bearer_token = ENV["OB_TOKEN"] if ENV["OB_TOKEN"].present?
wh.save!
tr = Trigger.find_or_initialize_by(name: "OraBots: wake Support Lead on customer message")
tr.assign_attributes(
  condition: {
    "article.action" => { "operator" => "is", "value" => "create" },
    "article.sender_id" => { "operator" => "is", "value" => [customer_sender.id.to_s] },
    "article.internal" => { "operator" => "is", "value" => ["false"] },
    "article.created_by_id" => { "operator" => "is not", "pre_condition" => "specific", "value" => [bot_user.id.to_s] },
  },
  perform: { "notification.webhook" => { "webhook_id" => wh.id.to_s } },
  activator: "action", execution_condition_mode: "selective", active: active,
  note: "Customer messages only (new case or reply). Bot and staff replies never wake the bot, so no loops.",
  created_by_id: 1, updated_by_id: 1)
tr.save!
puts({ webhook: wh.id, trigger: tr.id, active: active, bot_user: bot_user.id, customer_sender: customer_sender.id }.to_json)
