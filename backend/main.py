from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from backend.config import BASE_DIR
from backend.routers import auth_org, intelligence, operations
from backend.seed import init_and_seed_db


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_and_seed_db()
    yield


app = FastAPI(
    title="SupplyGuard AI V3 — Save the Orders",
    description="AI-Powered Supply Chain Intelligence, Predictive Analytics & Autonomous Recovery Platform",
    version="3.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://127.0.0.1:8000", "http://localhost:8000"],
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "DELETE"],
    allow_headers=["Authorization", "Content-Type"],
)


@app.middleware("http")
async def security_headers_middleware(request: Request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "geolocation=(), microphone=()"
    return response

app.include_router(auth_org.router)
app.include_router(operations.router)
app.include_router(intelligence.router)

# Serve the preserved & upgraded frontend at "/"
app.mount("/", StaticFiles(directory=str(BASE_DIR), html=True), name="frontend")
