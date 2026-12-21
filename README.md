\
# Ungozu R & D Researcher Development Programme

Standalone application for `rdp.iniakpothompson.com`.

## Stack

- Frontend: Next.js 16 / React 19
- API: FastAPI / SQLAlchemy / Alembic
- Database: MariaDB/MySQL, independent from the main website database
- Payments: Paystack + Stripe with encrypted CMS-managed credentials
- Local email testing: Mailpit
- Deployment: GitHub -> Plesk Git pull/manual deploy -> SSH build/migration -> systemd services -> Plesk nginx

## Documentation

- `docs/DEPLOYMENT_GUIDE.md` - complete local/GitHub/Plesk/VPS workflow with expected outcomes
- `docs/ARCHITECTURE.md` - standalone topology and integration boundary
- `docs/MAIN_SITE_INTEGRATION.md` - how the main website links to this app
- `docs/MIGRATION_FROM_INTEGRATED_PHASE5.md` - migration decision if an older integrated RDP was already deployed
- `docs/PRODUCTION_ACCEPTANCE_CHECKLIST.md` - go-live checklist

A formatted Word version of the deployment guide is also included in the complete release package.

## Quick local start

```powershell
docker compose -f docker-compose.local.yml up -d db mailpit
Set-ExecutionPolicy -Scope Process Bypass
.\scripts\local_setup.ps1
.\scripts\local_validate.ps1
```

Then create an admin with `backend/scripts/create_admin.py` and run the backend/frontend using the supplied PowerShell scripts.

## Milestone 4 browser acceptance

Start the dedicated `ungozu-rdp-migration-test` Docker container with MariaDB bound to `127.0.0.1:3308`. The runner requires that container, a built frontend, and Chrome. It creates a fresh test schema, applies the M3 and M4 migrations, runs Playwright with synthetic accounts, and removes the test schema when finished. Reports are saved under `.runtime/m4-acceptance/`.

From a Windows PowerShell session in the repository root:

```powershell
.\.runtime\venv\Scripts\python.exe .\backend\scripts\m4_browser_runner.py
```

Add `--include-programme-import` to the command to apply the import migration and run the import wizard browser test in the same isolated schema.

## Programme Builder import

In **Admin → Programme Builder → Import programme**, download the template ZIP. Keep the ten CSV files at its root and leave headers in any unused dataset. Enter exactly one programme and one version. Use UTF-8, `YYYY-MM-DD` dates, and integer currency minor units. Reference the parent codes within the bundle and use a unique fee plan code for each instalment schedule.

Preview the ZIP, review any row errors and confirm the import. A successful import saves a draft programme, version and cohorts in one transaction. Uploading the same ZIP again returns the original receipt. The upload limit is 1 MiB compressed, 2 MiB expanded and 2,000 data rows.

## Production ports

- FastAPI: `127.0.0.1:8010`
- Next.js: `127.0.0.1:3010`
- Public: `https://rdp.iniakpothompson.com`

Do not commit `.env` files or production secrets.
