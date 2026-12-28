# Free-Tier Production Hosting & Migration Guide (`rdp.iniakpothompson.com`)

This guide applies the **Kiriva \$0/mo free-tier architecture** (**Vercel Hobby + Google Cloud Run + Neon Serverless PostgreSQL 16 + GCS free-tier upload mount**) to **`ungozu-rdp`** at **`https://rdp.iniakpothompson.com`**.

---

## 1. Architecture Overview

```text
User Browser (https://rdp.iniakpothompson.com)
        │
        ▼
┌──────────────────────────────────────────────────────────┐
│  Vercel Edge CDN (Hobby Plan — Free)                     │
│  • Runs Next.js 16 App Router from frontend/             │
│  • Next.js API routes (/api/auth/*, /api/rdp-admin/*,    │
│    /api/rdp-portal/*, /api/rdp/public/*,                 │
│    /api/rdp-learning-resources/*) proxy to BACKEND_URL   │
│  • next.config.ts rewrites /api/v1/* & /health →         │
│    Cloud Run (same-origin, zero CORS)                    │
│  • Auto-deploys on push to main + free HTTPS/SSL         │
└──────────────────────────────────────────────────────────┘
        │
        ▼
┌──────────────────────────────────────────────────────────┐
│  Google Cloud Run (us-central1 — Free Tier)              │
│  • FastAPI backend built from backend/Dockerfile         │
│  • 512Mi RAM · 1 vCPU · min-instances=0 · max=2          │
│  • Mounts private GCS bucket at /app/protected_resources │
│    for DOCX learning resources                           │
└──────────────────────────────────────────────────────────┘
        │  (Pooled SSL PostgreSQL connection via psycopg3)
        ▼
┌──────────────────────────────────────────────────────────┐
│  Neon Serverless PostgreSQL 16 (Free Tier)               │
│  • Independent database (ungozu_rdp) on Neon             │
│  • Pooled connection string (-pooler + sslmode=require)  │
│  • Fee-quote immutability & expiry triggers ported to    │
│    PostgreSQL PL/pgSQL in rdp0010 & rdp0011              │
└──────────────────────────────────────────────────────────┘
```

---

## 2. Step-by-Step Deployment

### Step 1 — Provision Neon Database (`ungozu_rdp`)
1. In your Neon project (you can create a separate `ungozu_rdp` database inside your existing free Neon project, or a separate free Neon project in `us-east-2` / `us-central1`).
2. Copy the **Pooled** connection string (`-pooler` + `sslmode=require`):
   ```text
   postgresql://neondb_owner:PASSWORD@ep-xxxx-pooler.us-east-2.aws.neon.tech/ungozu_rdp?sslmode=require
   ```
3. Run Alembic migrations against Neon (from `backend/`):
   ```bash
   DATABASE_URL="postgresql://..." alembic upgrade head
   ```
   *(All 19 migrations — including PostgreSQL PL/pgSQL fee-quote immutability & expiry triggers in `rdp0010` and `rdp0011` — run cleanly on PostgreSQL 16.)*
4. Create the initial admin account:
   ```bash
   DATABASE_URL="postgresql://..." python scripts/create_admin.py
   ```

---

### Step 2 — Create Free-Tier GCS Bucket for Protected Learning Resources
In **Google Cloud Shell** (`us-central1` Standard class = 5 GB Always Free):
```bash
gcloud config set project <YOUR_GCP_PROJECT_ID>

gcloud storage buckets create gs://ungozu-rdp-protected-resources \
  --location=us-central1 \
  --default-storage-class=STANDARD \
  --uniform-bucket-level-access
```
Ensure the Cloud Run service account has `roles/storage.objectUser` on `gs://ungozu-rdp-protected-resources`.

---

### Step 3 — Deploy Backend to Google Cloud Run
Generate strong `SECRET_KEY` and `CREDENTIAL_ENCRYPTION_KEY`:
```bash
python3 -c "import secrets; print(secrets.token_urlsafe(64))"
python3 -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
```

Deploy from the `ungozu-rdp` repo root in **Google Cloud Shell**:
```bash
gcloud run deploy ungozu-rdp-api \
  --source ./backend \
  --region us-central1 \
  --allow-unauthenticated \
  --memory 512Mi \
  --cpu 1 \
  --min-instances 0 \
  --max-instances 2 \
  --add-volume name=protected-resources,type=cloud-storage,bucket=ungozu-rdp-protected-resources \
  --add-volume-mount volume=protected-resources,mount-path=/app/protected_resources \
  --set-env-vars "DATABASE_URL=<NEON_POOLED_DATABASE_URL>,SECRET_KEY=<STRONG_SECRET_KEY>,CREDENTIAL_ENCRYPTION_KEY=<FERNET_KEY>,DEBUG=false,FRONTEND_URL=https://rdp.iniakpothompson.com,BACKEND_PUBLIC_URL=https://rdp.iniakpothompson.com,MAIN_SITE_URL=https://iniakpothompson.com,CORS_ORIGINS=[\"https://rdp.iniakpothompson.com\"],RDP_PROTECTED_RESOURCE_DIR=/app/protected_resources,RDP_PROTECTED_RESOURCE_ALLOW_MOUNT_PERMS=true,SMTP_HOST=smtp-relay.brevo.com,SMTP_PORT=587,SMTP_USE_TLS=true,SMTP_USER=<BREVO_USER>,SMTP_PASS=<BREVO_SMTP_KEY>,SMTP_FROM=<FROM_EMAIL>"
```

Verify health:
```bash
curl -i https://<YOUR_RDP_CLOUD_RUN_URL>/health
# Expected: HTTP/2 200  {"status":"ok","version":"1.0.0","service":"ungozu-rdp-api"}
```

---

### Step 4 — Deploy Frontend to Vercel
1. Go to **https://vercel.com/new** and import `iniakponode/ungozu-rdp`.
2. **Important (Monorepo tip from Kiriva)**: Do **not** use Services mode — set **Root Directory** to `frontend` and import as a **single Next.js project**.
3. Add **Environment Variables** in Vercel:
   | Variable | Value |
   |---|---|
   | `BACKEND_URL` | `https://<YOUR_RDP_CLOUD_RUN_URL>` (no trailing slash) |
   | `NEXT_PUBLIC_SITE_URL` | `https://rdp.iniakpothompson.com` |
4. Deploy and test `https://<project>.vercel.app` and `https://<project>.vercel.app/health` before changing DNS.

---

### Step 5 — Connect Subdomain `rdp.iniakpothompson.com` on Vercel
1. In the Vercel project → **Settings → Domains**, add **`rdp.iniakpothompson.com`**.
2. In your DNS registrar for `iniakpothompson.com`, add or update **one CNAME record**:
   | Type | Host / Name | Value / Target |
   |---|---|---|
   | **CNAME** | `rdp` | `cname.vercel-dns.com` |
3. Remove any old `A`/`AAAA` record for `rdp` pointing to the old VPS.
4. Wait 5–30 minutes for Vercel to issue the automatic Let's Encrypt HTTPS certificate and verify `https://rdp.iniakpothompson.com` and `https://rdp.iniakpothompson.com/health`.
