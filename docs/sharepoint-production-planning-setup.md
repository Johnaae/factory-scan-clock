# SharePoint Production Planning Export Setup

Phase 4.2 prepares a Microsoft Graph SharePoint destination for the five-file Production Planning export package. Live connection remains disabled until separately approved.

## Integration overview

Factory Scan Clock can deliver a validated package of five CSV files:

1. `production-planning-latest.csv` (40 columns)
2. `production-planning-pieces-latest.csv` (19 columns)
3. `production-planning-pauses-latest.csv` (21 columns)
4. `production-planning-rework-latest.csv` (23 columns)
5. `production-planning-rework-summary-latest.csv` (7 columns)

Historical packages are stored under:

`Daily Production Scans/History/YYYY/MM/YYYY-MM-DD/daily|weekly/`

Authentication is **application-only** (unattended). No interactive Microsoft login and no personal passwords are used.

## Recommended authentication

Prefer **certificate-based** Microsoft Entra client credentials.

Optional alternative: client secret (supported, not preferred).

### Required information from customer IT

| Item | Required | Notes |
|---|---|---|
| Tenant ID | Yes | Microsoft Entra directory ID |
| Application (client) ID | Yes | App registration ID |
| Certificate public key / CER | Yes (cert auth) | Uploaded to the app registration |
| Certificate private key (secure transfer) | Yes (cert auth) | Delivered out-of-band; never email in plain text |
| Certificate thumbprint | Yes (cert auth) | Hex thumbprint configured in the app |
| Client secret | Only if secret auth | Prefer certificate instead |
| SharePoint site ID | Yes | Stable site identifier |
| Document library drive ID | Yes | Drive for the document library |
| Destination folder item ID | Yes | Folder that receives exports |
| Destination folder path | Yes | Expected: `Daily Production Scans` |
| SharePoint hostname | Optional | For discovery only; not hardcoded in app |
| Site path | Optional | For discovery only |

Do **not** provide personal Microsoft usernames or passwords.

## Entra app registration steps

1. Create an App registration (single tenant unless IT requires otherwise).
2. Prefer **Certificates** under Client credentials.
3. Upload the public certificate; record the thumbprint.
4. Securely transfer the private key to the runtime secret store used by Factory Scan Clock.
5. Do not commit certificates, private keys, or secrets to source control.

## Permissions (least privilege)

Recommended:

- Microsoft Graph **Application** permission: `Sites.Selected`
- Tenant admin consent for the permission
- Explicit grant of write access to **only** the selected SharePoint site via Sites.Selected tooling / Graph site permission APIs

Important distinctions:

- `Sites.Selected` limits the app to sites that were explicitly granted.
- It does **not** by itself restrict access to a single folder.
- Factory Scan Clock additionally enforces the configured folder ID/path in application configuration and rejects mismatched destinations.

Do not require tenant-wide `Sites.ReadWrite.All` or `Files.ReadWrite.All` by default.

Permission grants and revocation are performed by the customer IT administrator. This application does not auto-grant admin permissions.

## Discovering site, drive, and folder IDs

IT can resolve IDs with Microsoft Graph Explorer or Graph PowerShell after the app/site grant exists. Prefer storing stable IDs for scheduled operation:

- Site ID
- Drive ID
- Folder item ID for `Daily Production Scans`

Validate that the folder ID belongs to the configured site/drive and matches the expected folder path.

## Environment variables

```text
PLANNING_EXPORT_DESTINATION=sharepoint
PLANNING_EXPORT_AUTO_ENABLED=false

SHAREPOINT_LIVE_ENABLED=false
SHAREPOINT_AUTH_LIVE_ENABLED=false
SHAREPOINT_VALIDATE_LIVE_ENABLED=false
SHAREPOINT_UPLOAD_LIVE_ENABLED=false

SHAREPOINT_TENANT_ID=
SHAREPOINT_CLIENT_ID=
SHAREPOINT_AUTH_METHOD=certificate
SHAREPOINT_CERTIFICATE_PATH=
SHAREPOINT_PRIVATE_KEY_PATH=
SHAREPOINT_CERTIFICATE_THUMBPRINT=
SHAREPOINT_CLIENT_SECRET=          # only for authMethod=client_secret

SHAREPOINT_SITE_ID=
SHAREPOINT_DRIVE_ID=
SHAREPOINT_FOLDER_ID=
SHAREPOINT_FOLDER_PATH=Daily Production Scans
SHAREPOINT_HOSTNAME=               # optional discovery
SHAREPOINT_SITE_PATH=              # optional discovery
```

Live gates are independent:

1. `SHAREPOINT_LIVE_ENABLED` — master switch
2. `SHAREPOINT_AUTH_LIVE_ENABLED` — allow real token acquisition
3. `SHAREPOINT_VALIDATE_LIVE_ENABLED` — allow read-only destination validation
4. `SHAREPOINT_UPLOAD_LIVE_ENABLED` — allow uploads

A manual/force scheduled flag cannot enable these gates.

## Certificate rotation

1. Issue a new certificate before the old one expires.
2. Upload the new public certificate to Entra.
3. Deploy the new private key to the secret store.
4. Update `SHAREPOINT_CERTIFICATE_THUMBPRINT` and key paths.
5. Validate with read-only connection validation before enabling upload.
6. Remove the retired certificate after overlap.

## First approved upload test (future)

After IT grant and owner approval:

1. Keep automatic export disabled.
2. Enable live auth + validate only; run read-only connection validation.
3. Enable upload for a single manual package run to a non-production folder if available.
4. Confirm five files, readiness marker, sizes, and download SHA-256 verification.
5. Only then consider scheduled automation in a later phase.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| 401 | App credentials/certificate thumbprint mismatch |
| 403 | Missing admin consent or Sites.Selected site grant |
| 404 | Wrong site/drive/folder ID |
| Destination mismatch | Folder ID does not match configured path/drive |
| Throttling 429 | Temporary Graph limit; adapter retries with Retry-After |

## Revoking access

1. Remove the Sites.Selected grant for the site.
2. Disable or delete the Entra app credentials/certificate.
3. Set all `SHAREPOINT_*_LIVE_ENABLED` flags to false.
4. Set `PLANNING_EXPORT_DESTINATION=local` if needed.

## Publication tradeoff (for Jeff’s importer)

SharePoint cannot replace five files in one atomic transaction.

- **A. Five fixed latest filenames** — simple for importers; risk of a brief partial package if read mid-update.
- **B. Versioned package folder + readiness marker** — safer if the importer waits for `.package-complete.json` / `production-planning-package-latest.marker.json`.

Factory Scan Clock writes a readiness marker. If Jeff’s importer reads fixed latest filenames without checking a marker, document that partial-read risk explicitly with the customer.
