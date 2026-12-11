# Stock Switch · SupplyGuard AI — Deployment & Persistent Database Guide

## 1. Why Data Persists Across Restarts & Redeploys
- **Local / Docker:** The SQLite database is stored in `persistent_data/supplyguard.db` (mounted as a named Docker volume `supplyguard_db:/app/persistent_data` in `docker-compose.yml`).
- **Cloud Platforms (Render, Railway, Fly.io):**
  - **Option A (Recommended — PostgreSQL):** Attach a managed PostgreSQL database and set `DATABASE_URL` in environment variables. `backend/config.py` automatically normalizes `postgres://` to `postgresql://`.
  - **Option B (Persistent Disk):** Mount a persistent disk at `/app/persistent_data` and set `DB_DIR=/app/persistent_data`.
- **Safe Startup Seeding:** `init_and_seed_db()` only seeds initial baseline records when the `organizations` table does not yet contain them, so existing suppliers, orders, products, and approvals are never overwritten on restart.

## 2. Run Locally
```powershell
cd "C:\Users\LENOVO\OneDrive\Desktop\Stock Switch\Stock Switch"
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

## 3. Run with Docker Compose
```sh
docker compose up -d --build
```
Health check: `GET /api/health`
