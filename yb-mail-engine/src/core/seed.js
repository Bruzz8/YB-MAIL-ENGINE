// Seeds the extensible event-type catalogue and the two initial projects with starter templates.
// Safe to run repeatedly (idempotent). Nothing here sends email.
import { buildEmail } from './layout.js';
import { createProject, createSender, getProject } from './projects.js';
import { createTemplate } from './templateService.js';

// [code, category, optional?, description]
export const EVENT_TYPES = [
  ['welcome', 'registration', 0], ['registration_ack', 'registration', 0], ['email_verification_code', 'registration', 0], ['email_verification_link', 'registration', 0],
  ['verification_reminder', 'registration', 0], ['verification_expired', 'registration', 0], ['verification_success', 'registration', 0],
  ['email_change_request', 'registration', 0], ['email_change_verification', 'registration', 0], ['email_change_success', 'registration', 0],
  ['account_activated', 'registration', 0], ['account_deactivated', 'registration', 0], ['account_suspended', 'registration', 0], ['account_reactivated', 'registration', 0],
  ['password_reset_request', 'security', 0], ['password_reset_code', 'security', 0], ['password_reset_success', 'security', 0], ['new_login', 'security', 0],
  ['suspicious_login', 'security', 0], ['new_device', 'security', 0], ['security_alert', 'security', 0], ['security_setting_changed', 'security', 0], ['account_deletion_confirmation', 'security', 0],
  ['purchase_confirmation', 'customer_purchase', 0], ['payment_success', 'customer_purchase', 0], ['payment_pending', 'customer_purchase', 0], ['payment_failed', 'customer_purchase', 0],
  ['order_reference', 'customer_purchase', 0], ['product_access', 'customer_purchase', 0], ['purchase_recovery_code', 'customer_purchase', 0], ['purchase_recovery_confirmation', 'customer_purchase', 0],
  ['product_update_announcement', 'customer_marketing', 1], ['support_ticket_ack', 'support', 0], ['support_response', 'support', 0], ['product_request_ack', 'support', 0], ['platform_announcement', 'announcement', 1],
  ['creator_application_received', 'creator', 0], ['creator_verification_required', 'creator', 0], ['creator_approved', 'creator', 0], ['creator_rejected', 'creator', 0],
  ['creator_suspended', 'creator', 0], ['creator_reactivated', 'creator', 0], ['product_published', 'creator', 0], ['product_removed', 'creator', 0], ['product_moderation_notice', 'creator', 0],
  ['new_sale', 'creator', 0], ['earnings_notification', 'creator', 0], ['balance_notification', 'creator', 0], ['payout_initiated', 'creator', 0], ['payout_success', 'creator', 0], ['payout_failed', 'creator', 0],
  ['creator_support_response', 'support', 0], ['creator_announcement', 'announcement', 1],
  ['service_request_received', 'service', 0], ['service_request_ack', 'service', 0], ['technician_response', 'service', 0], ['quotation_received', 'service', 0], ['quotation_accepted', 'service', 0],
  ['quotation_rejected', 'service', 0], ['appointment_confirmation', 'service', 0], ['appointment_reminder', 'service', 0], ['service_status_change', 'service', 0], ['service_completed', 'service', 0],
  ['technician_registered', 'technician', 0], ['technician_approved', 'technician', 0], ['technician_rejected', 'technician', 0], ['technician_suspended', 'technician', 0],
  ['technician_reactivated', 'technician', 0], ['eligible_service_request', 'technician', 0], ['quotation_request', 'technician', 0], ['customer_response', 'technician', 0],
  ['service_assignment', 'technician', 0], ['appointment_notification', 'technician', 0],
  ['infrastructure_outage', 'company', 0], ['provider_outage', 'company', 0], ['security_incident', 'company', 0], ['delivery_failure_alert', 'company', 0], ['quota_warning', 'company', 0],
  ['maintenance_announcement', 'company', 0], ['product_launch_announcement', 'company', 1], ['policy_update', 'company', 0], ['terms_privacy_update', 'company', 0],
  ['internal_operational_notification', 'company', 0],
];

export async function seedEventTypes(db) {
  for (const [code, category, optional] of EVENT_TYPES) {
    await db.query(
      `INSERT INTO mail_event_types (code, category, optional) VALUES ($1,$2,$3) ON CONFLICT (code) DO NOTHING`, [code, category, Boolean(optional)]);
  }
}

const V = (name, required = true) => ({ name, required });
const STARTERS = [
  { slug: 'purchase-recovery', category: 'customer_purchase', name: 'Purchase recovery code', subject: 'Your {{project_name}} purchase recovery code',
    vars: [V('customer_name', false), V('verification_code'), V('verification_expiry')],
    layout: { heading: 'Recover your purchase', paragraphs: ['Hello {{customer_name}},', 'Use the code below to recover access to your purchase. It expires in {{verification_expiry}} and can only be used once.'], code: 'verification_code', codeLabel: 'Your verification code',
      footnote: 'Never share this code. {{project_name}} staff will never ask for it. If you did not request this, you can safely ignore this email.' } },
  { slug: 'purchase-confirmation', category: 'customer_purchase', name: 'Purchase confirmation', subject: 'Your {{project_name}} order {{order_reference}}',
    vars: [V('customer_name', false), V('order_reference'), V('product_name'), V('purchase_amount'), V('currency'), V('purchase_date', false)],
    layout: { heading: 'Thank you for your purchase', paragraphs: ['Hello {{customer_name}},', 'Your payment was received. Keep your order reference: you will need it, with this email address, to access your purchase later.'],
      details: [['Product', 'product_name'], ['Order reference', 'order_reference'], ['Amount', 'purchase_amount'], ['Currency', 'currency'], ['Date', 'purchase_date']],
      footnote: 'You have lifetime access to the version you purchased.' } },
  { slug: 'email-verification', category: 'registration', name: 'Email verification code', subject: 'Verify your email for {{project_name}}',
    vars: [V('customer_name', false), V('verification_code'), V('verification_expiry')],
    layout: { heading: 'Verify your email address', paragraphs: ['Hello {{customer_name}},', 'Enter this code to verify your email. It expires in {{verification_expiry}}.'], code: 'verification_code', codeLabel: 'Verification code',
      footnote: 'If you did not create an account, you can ignore this email.' } },
  { slug: 'password-reset', category: 'security', name: 'Password reset code', subject: 'Reset your {{project_name}} password',
    vars: [V('customer_name', false), V('verification_code'), V('verification_expiry')],
    layout: { heading: 'Reset your password', paragraphs: ['Hello {{customer_name}},', 'Use this code to reset your password. It expires in {{verification_expiry}}.'], code: 'verification_code', codeLabel: 'Reset code',
      footnote: 'If you did not request a password reset, ignore this email: your password has not changed.' } },
  { slug: 'welcome', category: 'registration', name: 'Welcome', subject: 'Welcome to {{project_name}}',
    vars: [V('customer_name', false)],
    layout: { heading: 'Welcome to {{project_name}}', paragraphs: ['Hello {{customer_name}},', 'Your account is ready. We are glad to have you with us.'] } },
  { slug: 'creator-approved', category: 'creator', name: 'Creator approved', subject: 'Your creator application was approved',
    vars: [V('customer_name', false)],
    layout: { heading: 'You are approved', paragraphs: ['Hello {{customer_name}},', 'Your creator application for {{project_name}} has been approved. You can now open your workspace and publish products.'] } },
  { slug: 'creator-rejected', category: 'creator', name: 'Creator rejected', subject: 'Update on your creator application',
    vars: [V('customer_name', false), V('reason', false)],
    layout: { heading: 'Your application', paragraphs: ['Hello {{customer_name}},', 'We reviewed your creator application for {{project_name}} and are unable to approve it at this time.', '{{reason}}'] } },
  { slug: 'new-sale', category: 'creator', name: 'New sale (creator)', subject: 'You made a sale on {{project_name}}',
    vars: [V('customer_name', false), V('product_name'), V('order_reference'), V('purchase_amount'), V('currency')],
    layout: { heading: 'You made a sale', paragraphs: ['Hello {{customer_name}},', 'A customer purchased one of your products.'],
      details: [['Product', 'product_name'], ['Order reference', 'order_reference'], ['Sale amount', 'purchase_amount'], ['Currency', 'currency']] } },
  { slug: 'support-response', category: 'support', name: 'Support response', subject: 'Reply from {{project_name}} support',
    vars: [V('customer_name', false), V('message')],
    layout: { heading: 'We replied to your request', paragraphs: ['Hello {{customer_name}},', '{{message}}'] } },
  { slug: 'quotation-received', category: 'service', name: 'Quotation received', subject: 'New quotation for {{service_request_reference}}',
    vars: [V('customer_name', false), V('service_request_reference'), V('quotation_reference'), V('action_url', false)],
    layout: { heading: 'You received a quotation', paragraphs: ['Hello {{customer_name}},', 'A technician sent a quotation for your service request.'],
      details: [['Service request', 'service_request_reference'], ['Quotation', 'quotation_reference']], button: { label: 'View quotation', url: 'action_url' } } },
  { slug: 'appointment-confirmation', category: 'service', name: 'Appointment confirmation', subject: 'Appointment confirmed for {{appointment_date}}',
    vars: [V('customer_name', false), V('service_request_reference'), V('appointment_date'), V('appointment_time')],
    layout: { heading: 'Your appointment is confirmed', paragraphs: ['Hello {{customer_name}},'], details: [['Service request', 'service_request_reference'], ['Date', 'appointment_date'], ['Time', 'appointment_time']] } },
  { slug: 'platform-announcement', category: 'announcement', name: 'Platform announcement (optional)', subject: 'News from {{project_name}}',
    vars: [V('customer_name', false), V('message')],
    layout: { heading: 'News from {{project_name}}', paragraphs: ['Hello {{customer_name}},', '{{message}}'] } },
];


// Swahili versions of the most important templates (locale "sw"). Customers whose locale is "sw" or "sw-KE" get these;
// every other locale falls back to English. Review the wording with a native speaker before launch.
const SW_SENT = 'Barua pepe hii ilitumwa kwa {{email_address}} na {{project_name}}.';
const SW = [
  { slug: 'purchase-recovery', category: 'customer_purchase', name: 'Msimbo wa kurejesha ununuzi', subject: 'Msimbo wako wa kurejesha ununuzi wa {{project_name}}',
    vars: [V('customer_name', false), V('verification_code'), V('verification_expiry')],
    layout: { lang: 'sw', sentTo: SW_SENT, heading: 'Rejesha ununuzi wako', paragraphs: ['Habari {{customer_name}},', 'Tumia msimbo huu kurejesha ufikiaji wa ununuzi wako. Unaisha muda baada ya {{verification_expiry}} na unatumika mara moja tu.'], code: 'verification_code', codeLabel: 'Msimbo wako wa uthibitisho',
      footnote: 'Usishiriki msimbo huu na mtu yeyote. Wafanyakazi wa {{project_name}} hawataomba msimbo huu. Kama hukuomba, puuza barua pepe hii.' } },
  { slug: 'purchase-confirmation', category: 'customer_purchase', name: 'Uthibitisho wa ununuzi', subject: 'Oda yako ya {{project_name}} {{order_reference}}',
    vars: [V('customer_name', false), V('order_reference'), V('product_name'), V('purchase_amount'), V('currency'), V('purchase_date', false)],
    layout: { lang: 'sw', sentTo: SW_SENT, heading: 'Asante kwa ununuzi wako', paragraphs: ['Habari {{customer_name}},', 'Malipo yako yamepokelewa. Hifadhi namba ya oda yako: utaihitaji pamoja na barua pepe hii ili kufikia ununuzi wako baadaye.'],
      details: [['Bidhaa', 'product_name'], ['Namba ya oda', 'order_reference'], ['Kiasi', 'purchase_amount'], ['Sarafu', 'currency'], ['Tarehe', 'purchase_date']],
      footnote: 'Una ufikiaji wa maisha yote wa toleo ulilonunua.' } },
  { slug: 'email-verification', category: 'registration', name: 'Msimbo wa kuthibitisha barua pepe', subject: 'Thibitisha barua pepe yako ya {{project_name}}',
    vars: [V('customer_name', false), V('verification_code'), V('verification_expiry')],
    layout: { lang: 'sw', sentTo: SW_SENT, heading: 'Thibitisha barua pepe yako', paragraphs: ['Habari {{customer_name}},', 'Weka msimbo huu kuthibitisha barua pepe yako. Unaisha muda baada ya {{verification_expiry}}.'], code: 'verification_code', codeLabel: 'Msimbo wa uthibitisho',
      footnote: 'Kama hukufungua akaunti, puuza barua pepe hii.' } },
  { slug: 'password-reset', category: 'security', name: 'Msimbo wa kubadilisha nenosiri', subject: 'Badilisha nenosiri lako la {{project_name}}',
    vars: [V('customer_name', false), V('verification_code'), V('verification_expiry')],
    layout: { lang: 'sw', sentTo: SW_SENT, heading: 'Badilisha nenosiri lako', paragraphs: ['Habari {{customer_name}},', 'Tumia msimbo huu kubadilisha nenosiri lako. Unaisha muda baada ya {{verification_expiry}}.'], code: 'verification_code', codeLabel: 'Msimbo wa kubadilisha',
      footnote: 'Kama hukuomba kubadilisha nenosiri, puuza barua pepe hii: nenosiri lako halijabadilika.' } },
  { slug: 'welcome', category: 'registration', name: 'Karibu', subject: 'Karibu {{project_name}}',
    vars: [V('customer_name', false)],
    layout: { lang: 'sw', sentTo: SW_SENT, heading: 'Karibu {{project_name}}', paragraphs: ['Habari {{customer_name}},', 'Akaunti yako iko tayari. Tunafurahi kuwa nawe.'] } },
];

const PROJECTS = [
  { slug: 'how-to', name: 'HOW TO?', description: 'Digital knowledge marketplace', branding: { website_url: 'https://ybhowto.bbroot.com', primary_color: '#1A73E8' },
    templates: ['purchase-recovery', 'purchase-confirmation', 'email-verification', 'password-reset', 'welcome', 'creator-approved', 'creator-rejected', 'new-sale', 'support-response', 'platform-announcement'] },
  { slug: 'yb-techkonnect', name: 'YB-TECHKONNECT', description: 'Local digital problem exchange', branding: { primary_color: '#0B7A5E' },
    templates: ['email-verification', 'password-reset', 'welcome', 'quotation-received', 'appointment-confirmation', 'support-response'] },
];

export async function seedProject(db, def, actor = { actorType: 'system' }) {
  const exists = (await db.query('SELECT id FROM mail_projects WHERE slug = $1', [def.slug])).rows[0];
  const project = exists ? await getProject(db, exists.id) : await createProject(db, { ...def, templates: undefined }, actor);
  for (const slug of def.templates) {
    const s = STARTERS.find((x) => x.slug === slug);
    const have = (await db.query('SELECT 1 FROM mail_templates WHERE project_id=$1 AND slug=$2 AND locale=$3', [project.id, slug, 'en'])).rowCount;
    if (have) continue;
    const { html, text } = buildEmail(s.layout);
    await createTemplate(db, project, { slug, locale: 'en', category: s.category, name: s.name, subject: s.subject, html_body: html, text_body: text, variables: s.vars, activate: true, note: 'Starter template' }, actor);
  }
  for (const s of SW) {
    if (!def.templates.includes(s.slug)) continue;
    const have = (await db.query('SELECT 1 FROM mail_templates WHERE project_id=$1 AND slug=$2 AND locale=$3', [project.id, s.slug, 'sw'])).rowCount;
    if (have) continue;
    const { html, text } = buildEmail(s.layout);
    await createTemplate(db, project, { slug: s.slug, locale: 'sw', category: s.category, name: s.name, subject: s.subject, html_body: html, text_body: text, variables: s.vars, activate: true, note: 'Swahili starter template' }, actor);
  }
  return project;
}

export async function seedAll(db, actor) {
  await seedEventTypes(db);
  const out = [];
  for (const def of PROJECTS) out.push(await seedProject(db, def, actor));
  return out;
}

export { STARTERS, createSender };
