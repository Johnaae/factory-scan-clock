# Detailed Pause Reasons Export

Schema version: `production_pause_export_v1.0`

This export writes one row per identifiable pause or downtime event. It does not change the 40-column tank CSV or the 19-column piece CSV.

Pause duration is not employee labor time. Incomplete historical durations are left blank.

## Event inclusion

Tank selection matches the Production Planning Export.

For `date_range`, events overlapping the selected America/Chicago range are included. Confirmed open pauses on included tanks are included even when they began before the range. Reported duration is the full event duration as of the export snapshot.

For `active_snapshot`, `recently_completed`, and `hybrid_snapshot`, pause history is included for the tanks selected by that scope.

## Sources

- `machine_session_pauses` is the authoritative FAB pause record.
- A downtime interval is merged into a downtime pause only when session, tank, machine, and piece identity agree.
- An exact start-time match is used when exactly one identity-compatible interval shares that start.
- Otherwise a single identity-compatible interval within 5 seconds may be merged.
- If more than one interval could match, the records stay separate and are flagged `UNCERTAIN_EVENT_RELATIONSHIP`.
- `machine_sessions.stop_reason` is used only when the session has no pause rows.
- QA/QC alerts supplement notes on a matching session pause. Alert lifetime is not used as pause duration.
- Assembly lunch, end shift, and removal events come from stopped or finished `stage_labor_sessions` notes.
- Employee leave and transfer records are not treated as pauses.

## Flags

- `MISSING_PAUSE_START`
- `MISSING_PAUSE_END`
- `UNKNOWN_PAUSE_REASON`
- `MISSING_PIECE_ASSOCIATION`
- `INCONSISTENT_TIMESTAMPS`
- `INCOMPLETE_HISTORICAL_DATA`
- `UNCERTAIN_EVENT_RELATIONSHIP`
- `STALE_OPEN_PAUSE`
- `LONG_PAUSE_DURATION`

A confirmed open pause is not incomplete merely because it has no end timestamp. A valid department-level pause is not incomplete merely because it has no piece association.

## Review thresholds

These thresholds flag records for review. They do not close pauses, cap durations, or change labor accounting.

- Lunch: 2 hours
- Break: 1 hour
- Unplanned downtime: 48 hours
- QA/QC: 48 hours
- Maintenance: 48 hours

`LONG_PAUSE_DURATION` is set when a known duration exceeds the threshold for that category.
`STALE_OPEN_PAUSE` is set when an open pause exceeds that threshold.
Data Review Required is TRUE when either flag is present.
The exported duration remains the recorded or elapsed duration.

## End Shift

End Shift is a scheduled end of work and stays categorized as `SCHEDULED`.

- A closed End Shift with a recorded start and end keeps that recorded interval.
- An End Shift that only terminates the session, with no recorded end, keeps the event and start timestamp. Duration stays blank. Elapsed time until the export timestamp is not calculated.
- Overnight, weekend, and holiday time between End Shift and the next session is not invented as downtime.

## Limitations

Employee reassignment is recorded through membership changes, not as a pause reason. A piece may continue with remaining employees.

Rework is correction activity, not automatically a pause reason.

Testing does not record pause intervals in the same way as FAB. Closed testing labor is not exported as a pause.

Resumed Assembly lunch history may no longer retain the original lunch note, so closed Assembly lunch duration is not reconstructed after resume.

Remove from Assembly is a recorded interruption. Its duration is not stored, so Pause Status is UNKNOWN, Pause Duration Hours stays blank, and the row is flagged for review.

Overnight time between End Shift and the next session is not treated as downtime.

## Future automation names

Automatic export remains disabled. Reserved names:

- Folder: Daily Production Scans
- Latest: `production-planning-pauses-latest.csv`
- Historical: `history/production-planning-pauses-YYYY-MM-DD.csv`
