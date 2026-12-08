# Database-only coordination, no Redis

In multi-pod deployments, ensuring only a single pod executes a bulk conversion job is handled by a heartbeat lock row in the plugin's own database table, and job/item progress is persisted in the database (resumable and idempotent). Redis offers negligible performance benefit here and would impose an extra infrastructure requirement on a general-purpose npm package. Per-upload choices need no shared store at all (see ADR 0004).
