# Admin console guide

Sign in at `/admin`. Sections: Dashboard, Projects (with senders, API keys, event types per project), Email activity, Delivery queue, Templates, Analytics, Usage & quotas, Providers, Suppressions, System alerts, System health, Administrators, Audit logs, Settings & security, API documentation. Menu items depend on your role.
Roles: SUPER_ADMIN everything; EMAIL_ADMIN operations; PROJECT_ADMIN only assigned projects; SUPPORT_OPERATOR read + limited retry; AUDITOR read-only incl. audit.
Rules: API keys are shown once; revoke immediately if leaked. Every change is audited. Pause a project to stop its sending without deleting anything.
