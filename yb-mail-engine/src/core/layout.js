// Builds table-based, email-client-safe HTML (works in Gmail, Outlook, Apple Mail, Android and iOS)
// plus a matching plain-text body. Branding is never hardcoded: it comes from placeholders that the
// engine fills from each project's branding settings.

export function buildEmail({ heading, paragraphs = [], code, codeLabel, button, details = [], footnote, lang = 'en', dir = 'ltr', sentTo = 'This email was sent to {{email_address}} by {{project_name}}.' }) {
  const p = (t) => `<p style="margin:0 0 16px 0;font-size:16px;line-height:24px;color:#202124;">${t}</p>`;
  const rows = details.map(([label, ph]) => `<tr><td style="padding:8px 0;font-size:14px;color:#5f6368;width:42%;vertical-align:top;">${label}</td><td style="padding:8px 0;font-size:14px;color:#202124;font-weight:600;vertical-align:top;">{{${ph}}}</td></tr>`).join('');
  const html = `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{project_name}}</title>
<style>
  @media only screen and (max-width:620px){ .container{width:100%!important} .px{padding-left:20px!important;padding-right:20px!important} .code{font-size:28px!important;letter-spacing:6px!important} }
</style>
</head>
<body style="margin:0;padding:0;background:#f1f3f4;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f1f3f4;">
  <tr><td align="center" style="padding:24px 12px;">
    <table role="presentation" class="container" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:600px;background:#ffffff;border-radius:8px;overflow:hidden;font-family:Arial,Helvetica,sans-serif;">
      <tr><td class="px" bgcolor="{{brand_primary_color}}" style="background:{{brand_primary_color}};padding:20px 32px;">{{logo_block_html}}</td></tr>
      <tr><td class="px" style="padding:32px 32px 8px 32px;">
        <h1 style="margin:0 0 16px 0;font-size:22px;line-height:30px;color:#202124;">${heading}</h1>
        ${paragraphs.map(p).join('\n        ')}
        ${code ? `<div style="margin:8px 0 20px 0;text-align:center;">${codeLabel ? `<div style="font-size:13px;color:#5f6368;margin-bottom:8px;">${codeLabel}</div>` : ''}<div class="code" style="display:inline-block;padding:14px 24px;background:#f1f3f4;border-radius:8px;font-family:'Courier New',Courier,monospace;font-size:32px;letter-spacing:8px;font-weight:700;color:#202124;">{{${code}}}</div></div>` : ''}
        ${details.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px 0;border-top:1px solid #e8eaed;border-bottom:1px solid #e8eaed;">${rows}</table>` : ''}
        ${button ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px 0;"><tr><td bgcolor="{{brand_primary_color}}" style="background:{{brand_primary_color}};border-radius:6px;"><a href="{{${button.url}}}" style="display:inline-block;padding:12px 24px;font-size:16px;font-weight:700;color:#ffffff;text-decoration:none;">${button.label}</a></td></tr></table>` : ''}
        ${footnote ? p(`<span style="font-size:14px;color:#5f6368;">${footnote}</span>`) : ''}
      </td></tr>
      <tr><td class="px" style="padding:16px 32px 28px 32px;border-top:1px solid #e8eaed;">
        {{support_block_html}}
        <p style="margin:0;font-size:12px;line-height:18px;color:#80868b;">&copy; {{current_year}} {{company_name}}. ${sentTo}</p>
        {{unsubscribe_block_html}}
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;

  const strip = (t) => t.replace(/<[^>]+>/g, '').replace(/&copy;/g, '(c)').replace(/&amp;/g, '&');
  const lines = [strip(heading), ''];
  for (const para of paragraphs) lines.push(strip(para), '');
  if (code) lines.push(`${codeLabel ? strip(codeLabel) + ': ' : ''}{{${code}}}`, '');
  for (const [label, ph] of details) lines.push(`${strip(label)}: {{${ph}}}`);
  if (details.length) lines.push('');
  if (button) lines.push(`${strip(button.label)}: {{${button.url}}}`, '');
  if (footnote) lines.push(strip(footnote), '');
  lines.push('{{support_block_text}}', `(c) {{current_year}} {{company_name}} - ${sentTo}`, '{{unsubscribe_block_text}}');
  const text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { html, text };
}
