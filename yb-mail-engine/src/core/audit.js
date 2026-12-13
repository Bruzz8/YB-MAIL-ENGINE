// Append-only audit trail (a database trigger blocks UPDATE/DELETE). Never put secrets,
// verification codes or message bodies in `details`.
import { redact } from './logger.js';

export async function audit(db, { actorType, actorId = null, action, projectId = null, target = null, details = {}, ip = null }) {
  await db.query(
    `INSERT INTO mail_audit_logs (actor_type, actor_id, action, project_id, target, details, ip)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)`,
    [actorType, actorId, action, projectId, target, JSON.stringify(redact(details)), ip],
  );
}
