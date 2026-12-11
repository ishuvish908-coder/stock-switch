import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
PERSISTENT_DIR = Path(os.getenv("DB_DIR", str(BASE_DIR / "persistent_data")))
PERSISTENT_DIR.mkdir(parents=True, exist_ok=True)

_raw_db_url = os.getenv("DATABASE_URL", f"sqlite:///{(PERSISTENT_DIR / 'supplyguard.db').as_posix()}")
if _raw_db_url.startswith("postgres://"):
    _raw_db_url = _raw_db_url.replace("postgres://", "postgresql://", 1)
DATABASE_URL = _raw_db_url
SECRET_KEY = os.getenv("SECRET_KEY", "supplyguard-dev-secret-change-in-production-2027")
TOKEN_EXPIRE_HOURS = int(os.getenv("TOKEN_EXPIRE_HOURS", "24"))
APP_ENV = os.getenv("APP_ENV", "development")

# Optional external API keys (graceful deterministic fallback when absent)
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "")
OPENAI_API_KEY = os.getenv("OPENAI_API_KEY", "")
WEATHER_API_KEY = os.getenv("WEATHER_API_KEY", "")
