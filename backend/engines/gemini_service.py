import os
from typing import Optional
import httpx

import backend.config as cfg

_RUNTIME_GEMINI_KEY: str = ""


def set_runtime_gemini_key(api_key: str) -> None:
    global _RUNTIME_GEMINI_KEY
    _RUNTIME_GEMINI_KEY = (api_key or "").strip()


def get_active_gemini_key() -> str:
    return _RUNTIME_GEMINI_KEY or os.getenv("GEMINI_API_KEY", "") or cfg.GEMINI_API_KEY


def generate_gemini_insight(prompt: str, fallback_text: str) -> dict:
    """
    Call Google Gemini API (gemini-2.5-flash) using the active API key if configured.
    Falls back cleanly to deterministic grounded text when offline or unconfigured.
    """
    api_key = get_active_gemini_key()
    if not api_key:
        return {
            "provider": "Deterministic Fallback (Add Gemini API Key in Settings for Live LLM)",
            "live_gemini": False,
            "text": fallback_text,
        }

    url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key={api_key}"
    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "temperature": 0.25,
            "maxOutputTokens": 600,
            "thinkingConfig": {"thinkingBudget": 0},
        },
    }
    try:
        with httpx.Client(timeout=12.0) as client:
            resp = client.post(url, json=payload)
            if resp.status_code == 200:
                data = resp.json()
                candidates = data.get("candidates") or []
                if candidates:
                    parts = candidates[0].get("content", {}).get("parts", [])
                    text = "".join(p.get("text", "") for p in parts).strip()
                    if text:
                        return {
                            "provider": "Google Gemini API (gemini-2.5-flash)",
                            "live_gemini": True,
                            "text": text,
                        }
            return {
                "provider": f"Deterministic Fallback (Gemini HTTP {resp.status_code})",
                "live_gemini": False,
                "text": fallback_text,
            }
    except Exception as exc:
        return {
            "provider": f"Deterministic Fallback ({type(exc).__name__})",
            "live_gemini": False,
            "text": fallback_text,
        }
