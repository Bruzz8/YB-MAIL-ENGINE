# YB-TECHKONNECT integration (contract only)

The repository was not inspected. The seeded project `yb-techkonnect` has event types for service requests, quotations, appointments and technician lifecycle (`service_request_received`, `quotation_received`, `appointment_confirmation`, `technician_approved`, …). Integration is identical to `INTEGRATION_GUIDE.md`: create a key, call the send endpoint from the backend with an idempotency key derived from your record id. Add templates for events that have no starter. Status: **[INCOMPLETE]**.
