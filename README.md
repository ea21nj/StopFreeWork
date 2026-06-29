# StopFreeWork

Field change order capture for specialty subcontractors.

Turn jobsite photos and voice notes into signed, branded change order PDFs your office can price, approve, and bill from.

## Pages

- `/` — Instant capture prototype
- `/landing` — Marketing landing page
- `/log` — Change order log

## Local development

```bash
node stopfreework-backend.js
```

Then open `http://localhost:4173/`

## Environment variables

- `PORT` — server port (default `4173`)
- `RESEND_API_KEY` — Resend API key for email sending
- `ADMIN_EMAIL` — default admin recipient for change order emails
- `RESEND_FROM` — sender address for emails

## Notes

This is a preview/prototype build. Change orders are stored locally in `data/change-orders.json` by default.
