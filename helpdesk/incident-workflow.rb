# OraHub incidents: the workflow staff use to work and close security incidents. Safe to run again.
# Run after incidents-setup.rb, in the scheduler container (new fields restart the web server for up to
# 5 minutes, and a script running inside the web server container is stopped with it):
#
#   cd /opt/zammad && docker compose exec -T -e INCIDENT_GROUP=Security \
#     zammad-scheduler sh -c "cat > /tmp/wf.rb && bundle exec rails r /tmp/wf.rb" < incident-workflow.rb
#
# What it adds (incident group only)
#   1. Fields: Stage (Triage, Investigating, Contained, Closed), Outcome (Real incident, False positive,
#      Expected activity, Duplicate) and "Root cause and fix".
#   2. One-click macros: start investigating, contained, escalate, and four ways to close
#      (each close sets the Outcome, Stage = Closed, state closed and adds an internal note).
#   3. A rule that an incident can only be closed with an Outcome.
# OraHub Connect reads the Outcome: an alert closed as False positive or Expected activity never opens a
# new ticket again; it only counts on the closed one.
group = Group.find_by!(name: ENV.fetch("INCIDENT_GROUP", "Security"))
agent_only = {
  "create_middle" => {},
  "edit" => { "ticket.agent" => { "shown" => true, "required" => false } },
}
select = lambda do |options|
  { "options" => options, "default" => "", "null" => true, "nulloption" => true, "translate" => false,
    "maxlength" => 255 }
end
fields = [
  ["incident_stage", "Stage", "select",
   select.({ "triage" => "Triage", "investigating" => "Investigating", "contained" => "Contained",
             "closed" => "Closed" })],
  ["incident_outcome", "Outcome", "select",
   select.({ "true_positive" => "Real incident (handled)", "false_positive" => "False positive",
             "expected" => "Expected activity (not a threat)", "duplicate" => "Duplicate" })],
  ["incident_resolution", "Root cause and fix", "textarea",
   { "type" => "textarea", "maxlength" => 5000, "rows" => 4, "null" => true, "default" => "" }],
]
fields.each_with_index do |(name, display, type, option), i|
  ObjectManager::Attribute.add(
    object: "Ticket", name: name, display: display, data_type: type, data_option: option,
    active: true, editable: true, screens: agent_only, position: 1590 + i,
    created_by_id: 1, updated_by_id: 1,
  )
end
ObjectManager::Attribute.migration_execute

open_id = Ticket::State.find_by!(name: "open").id.to_s
closed_id = Ticket::State.find_by!(name: "closed").id.to_s
high_id = Ticket::Priority.find_by!(name: "3 high").id.to_s
note = ->(text) { { "article.note" => { "subject" => "Incident", "body" => text, "internal" => "true" } } }
macros = {
  "Incident: start investigating" => {
    "ticket.state_id" => { "value" => open_id },
    "ticket.owner_id" => { "pre_condition" => "current_user.id", "value" => "", "value_completion" => "" },
    "ticket.incident_stage" => { "value" => "investigating" },
  },
  "Incident: contained" => {
    "ticket.state_id" => { "value" => open_id },
    "ticket.incident_stage" => { "value" => "contained" },
  }.merge(note.("Contained: the threat is stopped. Next: find the root cause and fix it.")),
  "Incident: escalate" => {
    "ticket.state_id" => { "value" => open_id },
    "ticket.priority_id" => { "value" => high_id },
    "ticket.incident_stage" => { "value" => "investigating" },
  }.merge(note.("Escalated: needs a senior person now.")),
  "Incident: close as false positive" => ["false_positive", "Closed as FALSE POSITIVE. The same alert will only be counted on this ticket from now on."],
  "Incident: close as expected activity" => ["expected", "Closed as EXPECTED ACTIVITY (not a threat). The same alert will only be counted on this ticket from now on."],
  "Incident: close as real incident (handled)" => ["true_positive", "Closed as REAL INCIDENT, handled. Write the root cause and fix in the field."],
  "Incident: close as duplicate" => ["duplicate", "Closed as DUPLICATE of another incident."],
}
made = macros.map do |name, perform|
  if perform.is_a?(Array)
    outcome, text = perform
    perform = {
      "ticket.state_id" => { "value" => closed_id },
      "ticket.incident_outcome" => { "value" => outcome },
      "ticket.incident_stage" => { "value" => "closed" },
    }.merge(note.(text))
  end
  m = Macro.find_or_initialize_by(name: name)
  m.assign_attributes(perform: perform, ux_flow_next_up: "none", active: true,
    note: "Security incidents workflow (OraHub).", created_by_id: 1, updated_by_id: 1)
  m.group_ids = [group.id]
  m.save!
  m.id
end

wf = CoreWorkflow.find_or_initialize_by(name: "Incidents: outcome needed to close")
wf.assign_attributes(
  object: "Ticket", preferences: { "screen" => %w[edit] },
  condition_selected: {
    "ticket.group_id" => { "operator" => "is", "value" => [group.id.to_s] },
    "ticket.type" => { "operator" => "is", "value" => ["Incident"] },
    "ticket.state_id" => { "operator" => "is", "value" => [closed_id] },
  },
  perform: { "ticket.incident_outcome" => { "operator" => "set_mandatory", "set_mandatory" => true } },
  active: true, stop_after_match: false, priority: 500, created_by_id: 1, updated_by_id: 1,
)
wf.save!

puts({ fields: fields.map(&:first), macros: made, core_workflow: wf.id }.to_json)
