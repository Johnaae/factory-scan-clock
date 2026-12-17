# Combined Production Planning CSV (Phase 4.3.1)

One customer-facing CSV with **exactly one row per eligible tank**, combining tank production status, FAB piece columns, pause summaries, QA/QC, and worker rework labor.

The existing **five detailed CSV files** remain available for event-level analysis and backward compatibility. Combined CSV is convenient for tank-level planning; detailed CSVs remain better when Jeff needs one row per piece, pause, or rework event.

**CSV only — no XLSX.** Automatic export and live SharePoint stay disabled until separately approved.

## Schema overview

| Area | Columns | Notes |
|------|---------|--------|
| Tank foundation | 40 | Identical names, order, and values to the standalone tank report |
| FAB pieces 1–8 | 40 | Status, Started At, Finished At, Production Hours, Labor Hours × 8 |
| Piece summaries | 8 | Totals / status buckets + extra-piece detail |
| Pause tank-level | 12 | Counts, recorded duration sum, latest pause, JSON details |
| Rework tank-level | 12 | Counts, attributed sum, unique hours, JSON details |
| Combined review | 3 | Merged flags + sources |
| **Total** | **115** | `production_planning_combined_export_v1.0` |

Max supported pieces in the fixed columns: **8** (application maximum). Piece numbers outside 1–8 are preserved in `FAB Extra Pieces Detail` (JSON) and flagged for review — never silently discarded.

## Original 40-column compatibility

The first 40 columns are a byte-for-byte semantic copy of the standalone Production Planning tank CSV:

- Same column names and order
- Same status / timestamp / blank-versus-zero semantics
- Same QA/QC fields and data review flags

The standalone `GET /api/manager/production-planning-export.csv` (40 columns) is unchanged.

## Blank versus zero

| Situation | Cell |
|-----------|------|
| Confirmed zero hours | `0.00` |
| Unknown / incomplete hours | blank |
| Nonexistent piece slot | blank |
| No pause/rework events | counts `0`, unique rework `0.00`, JSON `[]` |

## Pause information

- `Recorded Pause Duration Hours` is the **sum of known event durations**, not unique tank downtime. Simultaneous piece/department pauses can overlap.
- Incomplete durations are never treated as zero; `Pause Duration Complete` = `FALSE`.
- End Shift is preserved as a recorded event; it does **not** invent overnight/weekend downtime.
- Pause duration is **not** labor hours.
- Full events live in `Pause Details JSON`.

## Worker rework information

- Only recorded worker correction labor is included.
- Rework labor is already inside manufacturing / Total Labor Hours — **do not add it again**.
- `Unique Worker Rework Labor Hours` comes only from the authoritative **TANK-grain** unique rework summary (never PIECE or ALL_TANKS copied onto every tank).
- Attributed event hours may overlap; unique hours may be lower than the attributed sum.
- Full events live in `Worker Rework Details JSON`.

## Data review

Original tank-level flags are preserved. Combined columns merge flags from tank, piece, pause, rework, and unique summary (deduplicated), with `Combined Data Review Sources` listing contributing areas. Historical warnings are not suppressed.

## Manual export (Manager Dashboard)

1. Open **Production Planning Export**.
2. Choose Start / End (or This Week / Month / Last Month).
3. Click **Export Combined CSV** (primary).
4. Expand **Individual Detailed Reports** for the five original CSVs.

Filename: `production-planning-combined-YYYY-MM-DD.csv`
Endpoint: `GET /api/manager/production-planning-export/combined.csv` (manager session + report permissions).

## Automatic export format settings

| Value | UI label | Customer files |
|-------|----------|----------------|
| `combined_csv` | Combined CSV — 1 file | `production-planning-combined.csv` |
| `detailed_csv_package` | Detailed CSV Package — 5 files | Existing five filenames |

- New / empty settings recommend **Combined CSV**.
- Settings blobs saved before `export_format` existed keep **detailed_csv_package** so prior integrations are not silently switched.
- Requested vs effective settings and live safety gates are unchanged (automation remains blocked).

### SharePoint / local filenames (combined)

| Role | Filename |
|------|----------|
| Latest | `production-planning-combined-latest.csv` |
| Historical | `History/YYYY/MM/YYYY-MM-DD/{daily\|weekly}/combined/production-planning-combined.csv` |

Distinct from the 40-column `production-planning-latest.csv` contract. Switching formats does **not** delete the other format’s files; retire old files only after owner + customer approval.

## CSV / Excel / Power Query notes

- UTF-8, CRLF, RFC-style quoting; leading `=` `+` `-` `@` in text cells are prefixed with `'` for formula-injection protection (standalone five CSVs unchanged).
- Tank identifiers are quoted text (preserve leading zeros).
- Excel may still auto-convert long numbers or truncate very long cells; prefer Power Query / CSV import with columns typed as text.
- JSON detail cells are valid JSON inside escaped CSV fields — parse after CSV parse.
- Do not silently truncate event details.

## Publication integrity (Phase 4.3.2)

- `SUCCESS` requires all required customer-facing writes (history and/or latest) to complete.
- Mid-package interrupts report `PARTIAL` — never `SUCCESS`.
- For combined CSV, `failAfterFile: 0` is the early historical interrupt (index `1` is a no-op on a one-file package).
- Format switching does not delete the other format’s latest files; combined history uses a `/combined` path segment.

## Customer approval

Live SharePoint upload, scheduler activation, and production migrations require explicit owner approval. Phase 4.3.1–4.3.2 do not enable them.

## Related files

- Builder: `scripts/production-planning-combined-export.js`
- Package engine: `scripts/production-planning-export-package.js`
- Tests: `scripts/test-production-planning-combined-export.js`
- Proposed migration (not applied): `scripts/migrations/proposed-production-planning-export-format-phase431.sql`
