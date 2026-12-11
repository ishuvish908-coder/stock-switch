from datetime import datetime
from typing import Dict, List, Optional
from backend.config import WEATHER_API_KEY


def build_external_disruption_feed(
    org_disruptions: List[Dict],
    suppliers: List[Dict],
    routes: List[Dict],
) -> Dict:
    """
    Combines recorded/simulated disruptions with external API configuration status.
    Never fabricates live external events: manual and simulated events are explicitly labeled.
    """
    feed = []
    for d in org_disruptions:
        feed.append({
            "id": d["id"],
            "source": "Manual Operator Entry" if d["source_type"] == "manual" else "Simulated Scenario Event",
            "source_type": d["source_type"],
            "verification_status": d["verification_status"],
            "event_time": d["start_date"],
            "location": d["location_name"],
            "category": d["category"],
            "severity": d["severity"],
            "relevance": "Direct Supply Chain Impact" if d["is_active"] else "Inactive / Monitoring",
            "title": d["title"],
            "is_active": d["is_active"],
            "affected_entities": d.get("affected_entities", {}),
        })

    return {
        "live_monitoring_active": bool(WEATHER_API_KEY),
        "provider_status": (
            "External Weather/Logistics API Configured"
            if WEATHER_API_KEY
            else "Offline / Manual & Simulated Mode (No External API Key Configured)"
        ),
        "alerts": feed,
    }
