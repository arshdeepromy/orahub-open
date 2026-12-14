# OraHub incidents: help desk set-up for POST /connect/v1/incidents. Safe to run again (idempotent).
#
#   cd /opt/zammad && docker compose exec -T -e INCIDENT_GROUP=Security -e WAKE_ACTIVE=false \
#     zammad-railsserver bundle exec rails r - < incidents-setup.rb
#
# ENV
#   INCIDENT_GROUP       group that holds incidents (default Security)
#   CONNECT_LOGIN        the OraHub Connect integration user (default orahub-connect)
#   BOT_LOGIN            the bot account that investigates incidents (default orabots@orahub.invalid); "" = none
#   WAKE_FROM_WEBHOOK    name of the existing bot wake-up webhook whose address and token are reused
#                        (default "OraBots: wake Support Lead"); "" = no wake-up
#   WAKE_ACTIVE          true/false: switch the incident wake-up on (default false)
#
# What it does
#   1. Ticket attributes incident_* (agents only; customers never see them) and the built-in Type field on.
#   2. Connect user and bot account get the incident group.
#   3. The AI "set category" trigger skips the incident group (no AI cost per alert).
#   4. Webhook + trigger that wake the bot once when a new incident opens. Repeats are internal notes and
#      never wake it again, and nothing the bot writes can wake it, so there are no loops.
group = Group.find_by!(name: ENV.fetch("INCIDENT_GROUP", "Security"))
agent_only = {
  "create_middle" => {},
  "edit" => { "ticket.agent" => { "shown" => true, "required" => false } },
}
text = ->(max) { { "type" => "text", "maxlength" => max, "null" => true, "default" => "" } }
area = ->(rows) { { "type" => "textarea", "maxlength" => 5000, "rows" => rows, "null" => true, "default" => "" } }
attributes = [
  ["incident_ref", "Incident reference", "input", text.(120)],
  ["incident_severity", "Severity", "select",
   { "options" => { "critical" => "Critical", "high" => "High", "medium" => "Medium", "low" => "Low" },
     "default" => "", "null" => true, "nulloption" => true, "translate" => false, "maxlength" => 255 }],
  ["incident_source", "Alert source", "input", text.(200)],
  ["incident_environment", "Environment", "select",
   { "options" => { "cloud" => "Cloud", "on_prem" => "On-premises", "hybrid" => "Hybrid", "unknown" => "Unknown" },
     "default" => "", "null" => true, "nulloption" => true, "translate" => false, "maxlength" => 255 }],
  ["incident_product", "Product", "input", text.(80)],
  ["incident_device", "Device", "textarea", area.(4)],
  ["incident_network", "Network", "textarea", area.(4)],
  ["incident_user", "User", "textarea", area.(3)],
  ["incident_actions", "Actions taken", "textarea", area.(4)],
  ["incident_detected_at", "Detected", "datetime", { "future" => true, "past" => true, "diff" => nil, "null" => true }],
  ["incident_last_seen", "Last seen", "datetime", { "future" => true, "past" => true, "diff" => nil, "null" => true }],
  ["incident_count", "Times seen", "integer", { "min" => 0, "max" => 999_999_999, "null" => true, "default" => nil }],
]
attributes.each_with_index do |(name, display, type, option), i|
  ObjectManager::Attribute.add(
    object: "Ticket", name: name, display: display, data_type: type, data_option: option,
    active: true, editable: true, screens: agent_only, position: 1600 + i,
    created_by_id: 1, updated_by_id: 1,
  )
end
ObjectManager::Attribute.migration_execute

type = ObjectManager::Attribute.get(object: "Ticket", name: "type")
unless type.active
  type.active = true
  type.screens = agent_only
  type.save!
end

grant = lambda do |login|
  user = User.find_by!(login: login)
  map = user.group_names_access_map
  next user if map[group.name]&.include?("full")
  user.group_names_access_map = map.merge(group.name => ["full"])
  user.save!
  user
end
grant.(ENV.fetch("CONNECT_LOGIN", "orahub-connect"))
bot_login = ENV.fetch("BOT_LOGIN", "orabots@orahub.invalid")
bot = bot_login.empty? ? nil : grant.(bot_login)

Trigger.where("name LIKE ?", "Ora Assistant: set category%").each do |tr|
  cond = tr.condition.dup
  next if cond["ticket.group_id"]
  cond["ticket.group_id"] = { "operator" => "is not", "value" => [group.id.to_s] }
  tr.update!(condition: cond, updated_by_id: 1)
end

wake = nil
from = ENV.fetch("WAKE_FROM_WEBHOOK", "OraBots: wake Support Lead")
if !from.empty? && (source = Webhook.find_by(name: from))
  active = ENV.fetch("WAKE_ACTIVE", "false") == "true"
  payload = <<~JSON
    {
      "event": "orahub.security_incident",
      "ticket_id": "\#{ticket.id}",
      "ticket_number": "\#{ticket.number}",
      "title": "\#{ticket.title}",
      "group": "\#{ticket.group.name}",
      "severity": "\#{ticket.incident_severity}",
      "source": "\#{ticket.incident_source}",
      "environment": "\#{ticket.incident_environment}",
      "product": "\#{ticket.incident_product}",
      "link": "\#{config.http_type}://\#{config.fqdn}/#ticket/zoom/\#{ticket.id}",
      "ask": "Investigate this security incident in OraHub. Read the ticket, check the device, network and user details, add your findings as an internal note, and say what should be done next. Do not close it."
    }
  JSON
  wake = Webhook.find_or_initialize_by(name: "OraBots: wake on security incident")
  wake.assign_attributes(endpoint: source.endpoint, http_method: "post", ssl_verify: source.ssl_verify,
    customized_payload: true, custom_payload: payload, active: active,
    note: "Wakes the bot once when a new security incident opens. Same address and token as \"#{from}\".",
    created_by_id: 1, updated_by_id: 1)
  wake.bearer_token = source.bearer_token if source.bearer_token.present?
  wake.save!
  tr = Trigger.find_or_initialize_by(name: "OraBots: wake on new security incident")
  condition = {
    "ticket.action" => { "operator" => "is", "value" => "create" },
    "ticket.group_id" => { "operator" => "is", "value" => [group.id.to_s] },
    "ticket.type" => { "operator" => "is", "value" => ["Incident"] },
  }
  condition["ticket.created_by_id"] = { "operator" => "is not", "pre_condition" => "specific", "value" => [bot.id.to_s] } if bot
  tr.assign_attributes(condition: condition, perform: { "notification.webhook" => { "webhook_id" => wake.id.to_s } },
    activator: "action", execution_condition_mode: "selective", active: active,
    note: "New incidents only. Repeats, notes and bot replies never fire it.", created_by_id: 1, updated_by_id: 1)
  tr.save!
end

puts({ group: group.id, attributes: attributes.map(&:first), type_active: type.reload.active,
       bot: bot&.id, wake_webhook: wake&.id, wake_active: wake&.active }.to_json)
