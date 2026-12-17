# Phase 4.5 — Export History, Error Monitoring & Safe Recovery

Phase 4.5 extends the existing job store and Manager Automatic Export section.
**Production automation, live SharePoint, and external notifications remain disabled.**

## Implemented

1. Richer persisted job metadata (format, schedule identity, snapshot, hashes, error class).
2. History list/filter/pagination + execution detail APIs.
3. Health summary (`HEALTHY` / `WARNING` / `ERROR` / `DISABLED` / `NOT_CONFIGURED` / `UNKNOWN`).
4. Authorized retry / partial recover with locks and `recovered_from_job_id`.
5. Historical download by validated job id + filename (no path traversal).
6. Error classification: retryable / non-retryable / admin attention (sanitized).
7. Manager monitoring panel + Export History table (`manager.js?v=50`).

## Status model

Stored: `PENDING`, `RUNNING`, `RETRY_PENDING`, `SUCCESS`, `FAILED`, `PARTIAL`, `SKIPPED`.
UI alias: `RETRY_PENDING` → **RETRYING**.

`SUCCESS` requires completed publication verification (`publication_verified=true`, delivery `COMPLETE`).
`PARTIAL` is never shown as success.

## Retention

- Metadata, local export files, and SharePoint retention are separate.
- No automatic deletion is enabled.
- FTS controls SharePoint retention policies.

## IT (Phase 4.8)

Certificate-based Graph app auth, restricted Daily Production Scans access, and verification that Sites.Selected is not mistaken for library isolation remain future work.
