# OraHub: one queue (Zammad overview) per product. Safe to run again (idempotent).
# Run on the OraHub server:
#   cd /opt/zammad && C=$(sudo docker compose ps -q zammad-railsserver)
#   sudo docker cp orahub-queues.rb $C:/tmp/ && sudo docker compose exec -T zammad-railsserver bundle exec rails r /tmp/orahub-queues.rb
# It first saves a JSON copy of overviews, groups, AI agents and triggers to /tmp in the container
# (copy it out to /root/orahub-backups/). Undo: delete the overviews whose link starts with "queue_".
require 'json'
ts = Time.now.utc.strftime('%Y%m%dT%H%M%SZ')
File.write("/tmp/orahub-config-#{ts}.json", JSON.pretty_generate({
  overviews: Overview.all.map(&:attributes), groups: Group.all.map(&:attributes),
  ai_agents: AI::Agent.all.map(&:attributes), triggers: Trigger.all.map(&:attributes)}))
puts "backup /tmp/orahub-config-#{ts}.json"
agent_role = Role.find_by(name: 'Agent')
open_states = Ticket::State.where(name: ['new','open','pending reminder','pending close']).pluck(:id)
names = %w[General OraBots OraFlows OraSign OraSec OraAuth OraMail Security]
prio = 900
names.each do |n|
  g = Group.find_by(name: n) or next
  title = n == 'General' ? 'Queue: General (to sort)' : "Queue: #{n}"
  link = 'queue_' + n.downcase
  o = Overview.find_by(link: link) || Overview.new(link: link)
  o.assign_attributes(name: title, prio: prio, active: true,
    condition: { 'ticket.state_id' => { operator: 'is', value: open_states.map(&:to_s) },
                 'ticket.group_id' => { operator: 'is', value: [g.id.to_s] } },
    order: { by: 'created_at', direction: 'ASC' },
    view: { d: %w[title customer state owner created_at], s: %w[title customer state owner created_at],
            m: %w[number title customer state owner created_at], view_mode_default: 's' },
    group_by: 'state', organization_shared: false, out_of_office: false,
    updated_by_id: 1, created_by_id: 1)
  o.role_ids = [agent_role.id]
  o.save!
  prio += 10
  puts "#{o.id} #{o.name}"
end
# The Security queue is shown only to agents who can read the Security group.
sec = Group.find_by(name: 'Security')
o = Overview.find_by(link: 'queue_security')
if sec && o
  ids = User.with_permissions('ticket.agent').select { |u| u.active && u.group_access?(sec.id, 'read') }.map(&:id)
  o.user_ids = ids
  o.save!
  puts "Security queue only for users #{ids.inspect}"
end
