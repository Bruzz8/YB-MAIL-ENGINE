# HOW TO? integration (not applied)

The `how-to-marketplace` repository was **never inspected** (GitHub was not linked), so no file there was changed and nothing below assumes its internals.

Plan for replacing Resend in the purchase-recovery flow:
1. Register project `how-to` (seeded by `npm run seed-projects`), create a key, set `YB_MAIL_URL` and `YB_MAIL_API_KEY` in the HOW TO? backend secrets.
2. Replace only the "send email" call with `sendRecoveryCode` from `examples/howto-client.js`. Keep HOW TO?'s own code generation, hashing, expiry, attempt limits and rate limits unchanged.
3. Use `idempotency_key = recovery-<request id>`. Do not log the code.
4. If the engine is unreachable, keep HOW TO?'s existing safe failure behaviour; do not weaken verification to compensate.
5. Keep Resend configured until the engine has delivered real test emails; then switch, then retire it.
Events: `purchase_recovery_code`, `purchase_confirmation`, `email_verification_code`, `password_reset_code`, `creator_approved`, `creator_rejected`, `new_sale` etc.
Status: **[INCOMPLETE] — owner/integration step.**
