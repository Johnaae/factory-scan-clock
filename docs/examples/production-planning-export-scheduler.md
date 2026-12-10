# Production Planning Export — Scheduler Design (inactive)

This document describes the intended GitHub Actions scheduling design.
No workflow under `.github/workflows/` is created or activated in Phase 3.1.

## Precision

GitHub Actions scheduled workflows are **not** minute-accurate. Expect delays.
The runner therefore uses timezone-aware occurrence keys and missed-schedule
recovery instead of requiring an exact local `HH:MM` match.

Recommended cron: every 15 minutes UTC. The job reads persisted settings and
runs only when:

1. `automatic_export_enabled` is true (default false)
2. Local time in the configured timezone is at or after `local_time`
3. Weekly jobs also match `weekly_day`
4. No successful job exists for the occurrence key

## Timezone / DST

America/Chicago observes CST (UTC-6) and CDT (UTC-5). Occurrence keys are
calendar-based (`daily:America/Chicago:YYYY-MM-DD`), so the repeated fall
hour cannot create two successful daily exports.

## Production path

Local CLI continues to refuse non-local databases.
A future production runner must use machine-to-machine authentication and an
explicit production authorization flag. That path is not enabled now.
