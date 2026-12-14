# OraHub first setup (run once). Every value comes from the environment, never from this file.
#
#   cd /opt/zammad && docker compose exec -T \
#     -e ADMIN_EMAIL=you@example.com -e ADMIN_FIRSTNAME=Alex -e ADMIN_LASTNAME=Admin \
#     -e BREAKGLASS_PASSWORD="$(openssl rand -base64 24)" \
#     -e SSO_ISSUER=https://sso.example.com/application/o/orahub/ -e SSO_CLIENT_ID=orahub \
#     -e ORG_NAME="Example Ltd" \
#     zammad-railsserver bundle exec rails r - < first-setup.rb
#
# Keep the break-glass password somewhere safe (a password manager), not in shell history.
admin_email = ENV.fetch('ADMIN_EMAIL').strip.downcase
UserInfo.current_user_id = 1

Setting.set('product_name', 'OraHub')
Setting.set('organization', ENV.fetch('ORG_NAME', 'OraHub'))
Setting.set('user_create_account', false)          # no self sign-up
Setting.set('auth_openid_connect', true)
Setting.set('auth_openid_connect_credentials', {
  'display_name' => ENV.fetch('SSO_BUTTON', 'Sign in with SSO'),
  'identifier'   => ENV.fetch('SSO_CLIENT_ID'),
  'issuer'       => ENV.fetch('SSO_ISSUER'),
  'uid_field'    => 'sub',
  'scope'        => 'openid email profile',
  'pkce'         => true,
})
Setting.set('auth_third_party_auto_link_at_inital_login', true)
# Keep false until outgoing email works: the link notice is sent by email.
Setting.set('auth_third_party_linking_notification', false)
Setting.set('auth_third_party_no_create_user', true)  # only people you add can sign in
Setting.set('two_factor_authentication_method_authenticator_app', true)
Setting.set('two_factor_authentication_method_security_keys', true)
admin_role = Role.find_by(name: 'Admin'); agent_role = Role.find_by(name: 'Agent')
Setting.set('two_factor_authentication_enforce_role_ids', [admin_role.id, agent_role.id])

# Demo data that ships with the help desk
Ticket.where(title: 'Welcome to Zammad!').destroy_all
User.where(login: 'nicole.braun@zammad.org').destroy_all

User.create!(login: admin_email, email: admin_email, firstname: ENV.fetch('ADMIN_FIRSTNAME', 'Admin'),
  lastname: ENV.fetch('ADMIN_LASTNAME', ''), active: true, roles: [admin_role, agent_role]) unless User.exists?(login: admin_email)
User.create!(login: 'breakglass@orahub.invalid', email: 'breakglass@orahub.invalid', firstname: 'Break-glass', lastname: 'Admin',
  active: true, roles: [admin_role], password: ENV.fetch('BREAKGLASS_PASSWORD')) unless User.exists?(login: 'breakglass@orahub.invalid')

Setting.set('system_init_done', true)
puts "users=#{User.where.not(id: 1).pluck(:login).size} init=#{Setting.get('system_init_done')}"
