import os
import time
import httpx

import backend.config as cfg


def get_active_gemini_key() -> str:
    """Read Gemini API key strictly from server environment variables."""
    return (os.getenv("GEMINI_API_KEY", "") or cfg.GEMINI_API_KEY or "").strip()


def generate_gemini_insight(prompt: str, fallback_text: str) -> dict:
    """
    Call Google Gemini API (gemini-3.5-flash-lite with retry & fallback to gemini-2.5-flash)
    using only server-side environment credentials.
    Falls back cleanly to deterministic grounded text when offline or unconfigured.
    """
    api_key = get_active_gemini_key()
    if not api_key:
        return {
            "provider": "Deterministic ML Engine (Offline Fallback)",
            "live_gemini": False,
            "text": fallback_text,
        }

    models_to_try = ["gemini-3.5-flash-lite", "gemini-2.5-flash"]
    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "temperature": 0.25,
            "maxOutputTokens": 600,
        },
    }

    for model in models_to_try:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"
        for attempt in range(2):
            try:
                with httpx.Client(timeout=12.0) as client:
                    resp = client.post(url, json=payload)
                if resp.status_code == 200:
                    data = resp.json()
                    candidates = data.get("candidates") or []
                    if candidates:
                        parts = candidates[0].get("content", {}).get("parts", [])
                        text = "".join(p.get("text", "") for p in parts if isinstance(p, dict)).strip()
                        if text:
                            return {
                                "provider": f"Google Gemini AI ({model})",
                                "live_gemini": True,
                                "text": text,
                            }
                    break
                if resp.status_code == 404:
                    break
                if resp.status_code in (429, 502, 503, 504) and attempt == 0:
                    time.sleep(0.4)
                    continue
                break
            except httpx.TimeoutException:
                if attempt == 0:
                    time.sleep(0.4)
                    continue
                break
            except Exception:
                break

    return {
        "provider": "Deterministic ML Engine (AI Unavailable)",
        "live_gemini": False,
        "text": fallback_text,
    }
