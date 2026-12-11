# FAB Piece-Level Production Planning Export

Schema version: `fab_piece_export_v1.0`

This export writes one row per fabrication piece. It does not change the existing 40-column tank-level Production Planning CSV.

## Columns

1. Tank Number
2. Customer
3. Model
4. Piece Number
5. Piece Count
6. Piece Label
7. Tank Production Status
8. FAB Piece Status
9. FAB Workflow Type
10. Piece Started At
11. Piece Finished At
12. Piece Production Hours
13. Piece Labor Hours
14. Piece QA/QC Downtime Hours
15. Current Pause Reason
16. QA/QC Notes
17. Data Review Required
18. Data Review Flags
19. Last Updated At

## Zero hours and unknown hours

`0.00` means the records confirm a zero duration or zero labor.

A confirmed `NOT_STARTED` piece reports `0.00` production hours and `0.00` labor hours.

Missing or unreliable history is left blank and flagged. This includes missing piece association, missing piece records with no recoverable sessions, missing employee membership, missing session start times, and missing QA/QC pause duration.

When employee membership records exist and show no overlapping labor, labor hours may be `0.00`.

Partially recoverable totals are left blank rather than presented as complete totals.

Single-piece sessions without a stored piece number belong to piece 1. Multi-piece sessions without a piece association are not assigned to a piece.

## Labor distinction

Piece Labor Hours are labor attributed to that individual piece.

The same employee minute is counted once within a piece. Labor on overlapping pieces is attributed to each piece, so the sum of piece labor hours may exceed the unique labor hours of the tank.

Summed piece labor is not unique tank labor and is not employee payroll hours. Use the tank-level report for unique labor totals.

This export does not calculate labor cost.

## Future automation names

Automatic export remains disabled. These names are reserved for a later approved delivery phase:

- Folder: Daily Production Scans
- Latest: `production-planning-pieces-latest.csv`
- Historical: `production-planning-pieces-YYYY-MM-DD.csv`
