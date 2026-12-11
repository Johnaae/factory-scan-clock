# Worker Rework Labor Hours Export

Schema version: `worker_rework_export_v1.0`

This export reports actual recorded worker correction labor. It does not change the 40-column tank CSV, the 19-column piece CSV, or the 21-column pause CSV.

Rework labor is a subset of existing manufacturing labor. FAB Labor Hours, Assembly Labor Hours, and Total Labor Hours stay unchanged. Do not add rework hours to those totals again, and do not subtract rework hours from them.

## Included correction activity

- Phase-based FAB `machine_sessions` with `activity_code = CORRECTIONS`.
- Simplified FAB `CORRECTIONS` sessions created by the existing Correction control. Those sessions have a start, a finish or current state, and card-scoped `fab_tank_workers` participation.
- Assembly `stage_labor_sessions` with `stage = CORRECTION` and participant join/leave records.

## Excluded time

Normal FAB production, including Simplified `FAB_PRODUCTION`, is not classified as rework. Correction performed during normal production without a `CORRECTIONS` session is not separately recorded, so those hours are not estimated and are not reported as zero rework hours.

Also excluded:

- FAB QA/QC waiting time
- Final QA/QC inspection time
- Cody inspection time and untracked repair time
- Testing failure waiting time
- Time before correction starts and after it finishes
- Paused correction intervals, including lunch, break, end shift, and downtime excluded by existing accounting
- Independent Dome Shop manufacturing labor
- Correction notes, QA/QC alerts, testing failures, piece restoration, and Send Back to FAB Rework when no correction labor session exists

A completed correction session does not mean Final QA/QC passed.

## Duration and labor

Rework Duration Hours is elapsed active correction time after existing pause and downtime accounting.

Rework Attributed Labor Hours is employee correction labor attributed to that event. Three workers correcting for two active hours produce duration 2.00 and attributed labor 6.00.

QA/QC alert lifetime and correction note timestamps are not used as correction start or finish.

`0.00` means a confirmed zero. A blank hour means the value is unavailable or unreliable.

## Event rows and unique labor

Event rows report correction-event attributed labor. Those hours may overlap when the same employee is correcting more than one piece or tank at the same time, or when correction sessions overlap.

Unique rework labor is reported only in the summary CSV:

| Column | Meaning |
| --- | --- |
| Aggregation Grain | `PIECE`, `TANK`, or `ALL_TANKS` |
| Tank Number | Tank for `PIECE` and `TANK`. Blank for `ALL_TANKS`. |
| Piece Number | Piece for `PIECE`. Blank for tank-level events and for `TANK` / `ALL_TANKS`. |
| Unique Rework Labor Hours | Employee intervals merged within the grain. One worker performing two simultaneous corrections for one hour contributes one unique hour. |
| Correction Event Count | Number of correction events in the grain. |
| Data Review Required | `TRUE` when the unique total is incomplete. |
| Data Review Flags | Review flags for the summary row. |

Do not sum event-attributed labor and treat the result as unique employee labor. Tank-level unique totals are not repeated on event rows.

If any event in a grain has blank labor, the unique total for that grain stays blank and is flagged `INCOMPLETE_HISTORICAL_DATA`.

Employee names, employee IDs, hourly rates, and labor cost are not exported.

## Status

- `STARTED`: confirmed active correction session
- `PAUSED`: confirmed correction session that is currently paused
- `FINISHED`: correction session with a completion or termination record
- `UNKNOWN`: historical records cannot establish the correction state

## Piece association

FAB corrections keep piece fields when the session records a piece. A single-piece tank is associated with piece 1.

A multi-piece FAB correction with no reliable piece leaves piece fields blank and is flagged `MISSING_PIECE_ASSOCIATION`. Labor stays at tank level.

Assembly correction is tank-level. Piece fields stay blank, and that blank is not treated as missing piece attribution.

## Labor hour corrections

A manual correction is applied when it is associated with the correction activity:

- `fab_session_employee` with `source_id` equal to the FAB correction session and the employee
- `assembly_participant` with `source_id` equal to the Assembly correction participant

The latest correction replaces that source duration using the existing effective-duration rule. The adjustment is applied once.

A tank-level labor adjustment that belongs to normal production, or that cannot be tied to the correction activity, is not distributed into rework hours. Affected correction rows are flagged `UNATTRIBUTED_LABOR_CORRECTION`.

## QA/QC references

Related QA/QC Reference is filled only when `alert_events.session_id` equals the correction session. Nearby timestamps are not used to invent a relationship.

Correction notes come from the session or stage notes and from `production_notes` linked by `session_id`.

## Filtering

Tank selection matches the Production Planning Export. Deleted and trashed tanks are excluded.

For `date_range`, correction events that overlap the selected America/Chicago range are included. Confirmed open correction events on included tanks are included even when they began before the range.

Reported duration is the full event duration as of the export snapshot, not the portion inside the selected date range. This matches the Pause Details Export.

`active_snapshot`, `recently_completed`, and `hybrid_snapshot` include correction history for the tanks selected by that scope.

## Flags

- `MISSING_EMPLOYEE_MEMBERSHIP`: correction duration may be known, but employee participation cannot be established. Labor hours stay blank.
- `MISSING_PIECE_ASSOCIATION`: a multi-piece FAB correction has no reliable piece.
- `MISSING_COMPLETION_TIMESTAMP`: a finished correction has no completion timestamp.
- `INCONSISTENT_TIMESTAMPS`: recorded times cannot form a valid interval.
- `INCOMPLETE_HISTORICAL_DATA`: required history is missing or only partly recoverable.
- `STALE_OPEN_SESSION`: an open correction has lasted more than 48 hours.
- `LONG_RUNNING_SESSION`: known correction duration exceeds 48 hours. Duration is not capped.
- `UNCERTAIN_EVENT_RELATIONSHIP`: reserved for a relationship that records cannot establish. Nearby timestamps are not linked.
- `UNATTRIBUTED_LABOR_CORRECTION`: a labor-hour adjustment on the tank cannot be attributed to rework and was not distributed.

Flags do not close sessions or change production history.

## Simplified FAB limitation

Simplified FAB records correction labor only when the existing Correction control creates a `CORRECTIONS` session. That path has start and finish records and employee participation.

Correction work performed while the card remains in `FAB_PRODUCTION` is not separately identifiable. The export does not classify that normal FAB labor as rework, and it does not invent hours for untracked correction work.

Reliable reporting of correction performed inside normal Simplified FAB production would require a recorded correction start, correction finish, and employee participation distinct from normal production. That would be a new operational tracking change and needs owner approval before implementation.

## Future automation names

Automatic delivery stays disabled.

- Folder: Daily Production Scans
- Latest: `production-planning-rework-latest.csv`
- History: `history/production-planning-rework-YYYY-MM-DD.csv`
