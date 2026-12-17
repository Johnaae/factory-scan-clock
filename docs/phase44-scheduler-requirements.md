# Phase 4.4 — Scheduler Requirements

Phase 4.4 implements the dual daily/weekly **scheduler tick** locally.
**Production automation remains disabled** until deployment gates are explicitly enabled after owner approval.

## Implemented

1. Independent daily + weekly occurrence evaluation (`evaluateDualSchedules`).
2. Scheduler tick entry: `createPlanningExportScheduler().runSchedulerTick({ now })`.
3. CLI: `node scripts/production-planning-export-cli.js --scheduler-tick`.
4. Occurrence identity: `daily:{tz}:{ymd}` / `weekly:{tz}:{isoWeek}:{weekday}` (format change mid-slot does not re-fire).
5. Bounded catch-up window (`catch_up_window_minutes`, default 720).
6. Snapshot `as_of` = actual execution time (never backdated to the due minute).
7. Inactive GitHub Actions example updated for tick polling.

## Required before production activation

1. Owner approval of Phase 4.1–4.4 code and proposed PostgreSQL migrations.
2. Apply additive migrations for jobs/locks/settings (not ephemeral Vercel FS).
3. Explicit deployment gates:
   - `PLANNING_EXPORT_SCHEDULER_ENABLED=true`
   - `PLANNING_EXPORT_AUTO_ENABLED` only when intentionally enabling
   - SharePoint live gates only after IT setup and mock→live validation
4. Copy inactive example into `.github/workflows/` only after approval; keep `if: false` until go-live.
5. Idempotent occurrence-base + SUCCESS uniqueness via job store.
6. Never allow dashboard settings alone to enable live upload or credential injection.
7. Verify Sites.Selected vs library-level isolation with FTS IT before claiming library isolation.

## Out of scope until approved

- Active GitHub Actions schedule in `.github/workflows`
- Live SharePoint uploads from production
- Full export history dashboard (Phase 4.5)
