import base64
import csv
import io
import json
import re
from typing import Dict, List, Optional

from backend.engines.gemini_service import generate_gemini_insight, get_active_gemini_key


def extract_file_details(filename: str, content_text: Optional[str] = None, content_b64: Optional[str] = None) -> Dict:
    """
    Extract structured details from ANY uploaded file: Excel (.xlsx), PDF (.pdf), CSV, JSON, or TXT/MD/LOG.
    """
    name_lower = (filename or "uploaded.txt").lower()
    raw_bytes = b""
    if content_b64:
        try:
            raw_bytes = base64.b64decode(content_b64)
        except Exception:
            raw_bytes = b""
    text = content_text or ""
    if not text and raw_bytes and not name_lower.endswith((".xlsx", ".xls", ".pdf")):
        text = raw_bytes.decode("utf-8", errors="replace")

    size_bytes = len(raw_bytes) if raw_bytes else len(text.encode("utf-8", errors="ignore"))
    size_kb = round(size_bytes / 1024.0, 1)
    summary_lines = [
        f"📄 File Report: {filename} ({size_kb} KB)",
        "────────────────────────────────────",
    ]
    extracted_meta = {"filename": filename, "size_bytes": size_bytes}

    if name_lower.endswith((".xlsx", ".xlsm")):
        try:
            import openpyxl
            wb = openpyxl.load_workbook(io.BytesIO(raw_bytes), data_only=True, read_only=True)
            summary_lines.append(f"• Type: Excel Workbook ({len(wb.sheetnames)} sheet(s): {', '.join(wb.sheetnames)})")
            for sname in wb.sheetnames[:3]:
                ws = wb[sname]
                rows = list(ws.iter_rows(values_only=True))
                non_empty = [r for r in rows if any(c is not None for c in r)]
                headers = [str(c).strip() for c in (non_empty[0] if non_empty else []) if c is not None]
                summary_lines.append(f"• Sheet [{sname}]: {max(0, len(non_empty) - 1)} data rows | Columns: {', '.join(headers[:10])}")
                if len(non_empty) > 1:
                    summary_lines.append("  Top Rows:")
                    for idx_r, sample in enumerate(non_empty[1:6], start=1):
                        row_pairs = [
                            f"{headers[i] if i < len(headers) else f'Col{i+1}'}: {sample[i]}"
                            for i in range(min(len(sample), 6)) if sample[i] is not None
                        ]
                        summary_lines.append(f"  {idx_r}. " + " | ".join(row_pairs))
            extracted_meta["sheets"] = wb.sheetnames
        except Exception as exc:
            summary_lines.append(f"• Excel Parse Error: {exc}")
    elif name_lower.endswith(".pdf"):
        try:
            from pypdf import PdfReader
            reader = PdfReader(io.BytesIO(raw_bytes))
            num_pages = len(reader.pages)
            extracted_text = "\n".join((page.extract_text() or "") for page in reader.pages[:10]).strip()
            clean_lines = [ln.strip() for ln in extracted_text.splitlines() if ln.strip()]
            codes = sorted(set(re.findall(r"\b(?:PU|PO|TX|SKU|MP|Q)-\w+\b", extracted_text)))
            emails = sorted(set(re.findall(r"[\w.+-]+@[\w-]+\.[\w.-]+", extracted_text)))
            amounts = re.findall(r"(?:₹|Rs\.?|INR|\$)\s?[\d,]+(?:\.\d+)?", extracted_text)
            summary_lines.append(f"• Type: PDF Document ({num_pages} page(s), {len(clean_lines)} text lines)")
            if codes:
                summary_lines.append(f"• Detected IDs / SKUs: {', '.join(codes[:15])}")
            if amounts:
                summary_lines.append(f"• Detected Amounts: {', '.join(amounts[:10])}")
            if emails:
                summary_lines.append(f"• Detected Contacts: {', '.join(emails[:8])}")
            if clean_lines:
                summary_lines.append("• Key Content Preview:\n  " + "\n  ".join(clean_lines[:8])[:700])
            else:
                summary_lines.append("• Note: No selectable text found (this PDF may be a scanned image).")
            extracted_meta["pages"] = num_pages
        except Exception as exc:
            summary_lines.append(f"• PDF Parse Error: {exc}")
    elif name_lower.endswith(".csv"):
        lines = text.splitlines()
        reader = list(csv.DictReader(io.StringIO(text)))
        cols = list(reader[0].keys()) if reader else []
        summary_lines.append(f"• Type: CSV Table ({len(reader)} rows × {len(cols)} columns)")
        if cols:
            summary_lines.append(f"• Columns: {', '.join(cols[:12])}")
        num_stats = []
        for col in cols[:10]:
            vals = []
            for r in reader:
                try:
                    vals.append(float(str(r.get(col, "")).replace(",", "").strip()))
                except ValueError:
                    pass
            if len(vals) >= max(1, len(reader) // 2):
                num_stats.append(f"  - {col}: Total={sum(vals):,.1f} | Avg={sum(vals)/len(vals):,.2f} | Min={min(vals):,.1f} | Max={max(vals):,.1f}")
        if num_stats:
            summary_lines.append("• Numeric Totals:\n" + "\n".join(num_stats[:5]))
        if reader:
            summary_lines.append("• Sample Rows:")
            for idx_r, r in enumerate(reader[:4], start=1):
                summary_lines.append(f"  {idx_r}. " + " | ".join(f"{k}: {v}" for k, v in list(r.items())[:6]))
        extracted_meta["rows"] = len(reader)
        extracted_meta["columns"] = cols
    elif name_lower.endswith(".json"):
        try:
            obj = json.loads(text)
            if isinstance(obj, dict):
                summary_lines.append(f"**Format:** JSON Object · **Keys:** {', '.join(list(obj.keys())[:12])}")
                for k, v in list(obj.items())[:8]:
                    summary_lines.append(f"- `{k}`: {len(v)} items" if isinstance(v, list) else f"- `{k}`: {v}")
            elif isinstance(obj, list):
                summary_lines.append(f"**Format:** JSON Array · **{len(obj)} records**")
                if obj and isinstance(obj[0], dict):
                    summary_lines.append(f"**Record Fields:** {', '.join(list(obj[0].keys())[:10])}")
        except Exception as exc:
            summary_lines.append(f"**JSON Parse Warning:** {exc}")
    else:
        lines = text.splitlines()
        words = len(re.findall(r"\S+", text))
        codes = sorted(set(re.findall(r"\b(?:PU|PO|TX|SKU|MP|Q)-\w+\b", text)))
        emails = sorted(set(re.findall(r"[\w.+-]+@[\w-]+\.[\w.-]+", text)))
        summary_lines.append(f"**Format:** Document ({filename.split('.')[-1] if '.' in filename else 'text'}) · **{len(lines)} lines**, **{words} words**")
        if codes:
            summary_lines.append(f"**Detected IDs/SKUs:** {', '.join(codes[:15])}")
        if emails:
            summary_lines.append(f"**Detected Emails:** {', '.join(emails[:8])}")
        snippet = "\n".join(lines[:6]).strip()
        if snippet:
            summary_lines.append(f"**Preview:**\n{snippet[:500]}")

    return {"report": "\n".join(summary_lines), "meta": extracted_meta}


def run_multi_agent_pipeline(
    org_name: str,
    currency_symbol: str,
    board: List[Dict],
    inventory_intel: Dict,
    supplier_risk: Dict,
    forecast_summary: Dict,
    optimization_result: Dict,
    routes: List[Dict],
) -> Dict:
    at_risk_orders = [o for o in board if o["at_risk"]]
    rec_code = optimization_result.get("recommended_code", "PLAN C")
    return {
        "pipeline_status": "Synchronized",
        "llm_provider": "Nexora AI Chatbot (Grounded in Live DB)",
        "agents": [
            {"agent_id": "NEXORA", "name": "Nexora AI Assistant", "status": "Ready",
             "summary": f"{len(at_risk_orders)} at-risk order(s), {len(supplier_risk.get('suppliers', []))} suppliers, recommended {rec_code}."}
        ],
    }


def answer_business_question(
    question: str,
    currency_symbol: str,
    board: List[Dict],
    inventory_intel: Dict,
    supplier_risk: Dict,
    optimization_result: Dict,
    dispatches: Optional[List[Dict]] = None,
    locations: Optional[List[Dict]] = None,
    routes: Optional[List[Dict]] = None,
    file_name: Optional[str] = None,
    file_text: Optional[str] = None,
    file_b64: Optional[str] = None,
) -> Dict:
    dispatches = dispatches or []
    locations = locations or []
    routes = routes or []
    q = (question or "").lower().strip()

    at_risk = [o for o in board if o["at_risk"]]
    plans = optimization_result.get("plans", [])
    rec = next((p for p in plans if p["code"] == optimization_result.get("recommended_code")), plans[0] if plans else None)
    sups = supplier_risk.get("suppliers", [])
    inv_items = inventory_intel.get("items", [])

    parts = []

    if file_name and (file_text is not None or file_b64 is not None):
        ext = extract_file_details(file_name, content_text=file_text, content_b64=file_b64)
        parts.append(ext["report"])

    if not q and file_name:
        return {
            "question": f"Analyze file: {file_name}",
            "answer": "\n\n".join(parts),
            "grounded_in": {"file_analyzed": file_name, "at_risk_orders": len(at_risk)},
        }

    if any(k in q for k in ("supplier", "vendor", "poorest", "worst", "unreliable", "central", "palasia")):
        lines = ["**Supplier Intelligence Summary:**"]
        for s in sups:
            lines.append(
                f"- **{s['name']}** (`{s['code']}`, {s['role_type']}): Status `{s['status']}` · "
                f"Risk **{s['risk_score']}/100 ({s['risk_category']})** · OTD {s['on_time_pct']}% · "
                f"Capacity {s['capacity_units']}u · Lead time {s['lead_time_days']}d"
            )
        worst = max(sups, key=lambda s: s["risk_score"], default=None)
        if worst:
            lines.append(f"\nHighest risk supplier: **{worst['name']}** ({worst['risk_score']}/100).")
        parts.append("\n".join(lines))
    elif any(k in q for k in ("dispatch", "route", "transfer", "transit", "delivery", "q-17", "q-22")):
        lines = ["**Dispatch & Route Status:**"]
        if dispatches:
            for d in dispatches:
                lines.append(
                    f"- `{d.get('tx_code', d.get('id'))}`: **{d['units']}u** from `{d['source']}` -> `{d['location_code']}` "
                    f"(Cost {currency_symbol}{d['cost']:.0f}, ETA {d['eta_at']}, Status `{d['status']}`)"
                )
        else:
            lines.append("- No dispatches recorded yet in the active session.")
        if routes:
            lines.append("\n**Available Recovery Routes:**")
            for r in routes:
                lines.append(f"- `{r['quote_code']}` ({r['kind']}): {r['source_name']} -> {r['destinations_csv']} · Cap {r['capacity_units']}u · {currency_symbol}{r['cost_per_unit']}/u · ETA {r['eta_at']}")
        parts.append("\n".join(lines))
    elif any(k in q for k in ("inventory", "stock", "warehouse", "shop", "sku", "product")):
        lines = [f"**Inventory Overview ({len(inv_items)} SKUs, Total Value {currency_symbol}{inventory_intel.get('summary', {}).get('total_inventory_value', 0)}):**"]
        for l in locations:
            lines.append(f"- **{l['name']}** (`{l['kind']}`): {l['stock']}u primary stock")
        risky_skus = [i for i in inv_items if i["is_stockout_risk"]]
        if risky_skus:
            lines.append("\n**SKUs Below Reorder Point:**")
            for i in risky_skus[:6]:
                lines.append(f"- `{i['sku']}` {i['name']}: {i['available_qty']}u left (ROP {i['reorder_point']}u, EOQ {i['eoq']}u)")
        parts.append("\n".join(lines))
    elif any(k in q for k in ("order", "pickup", "risk", "first", "shortage", "pu-")):
        if at_risk:
            lines = [f"**{len(at_risk)}/{len(board)} Pickup Orders At Risk (Total Shortage {sum(o['shortage'] for o in at_risk)}u):**"]
            for o in at_risk:
                lines.append(f"- **{o['order_code']}** at `{o['location_code']}`: Needs {o['units']}u, Available {o['available']}u, **Short {o['shortage']}u** (Due {o['due_at']})")
            parts.append("\n".join(lines))
        else:
            parts.append(f"All **{len(board)}/{len(board)}** customer pickup orders are currently covered with zero shortage.")
    elif any(k in q for k in ("plan", "strategy", "recommend", "budget", "cost", "save")):
        if rec and rec["feasible"]:
            parts.append(
                f"**Recommended Strategy: {rec['code']} ({rec['name']})**\n"
                f"- Saves **{rec['saved_count']}/{rec['at_risk_total']}** at-risk orders\n"
                f"- Total Cost: **{currency_symbol}{rec['total_cost']:.0f}** (Budget: {currency_symbol}{optimization_result.get('budget', 0):.0f})\n"
                f"- Sourcing: {rec['warehouse_units']}u warehouse + {rec['supplier_units']}u backup supplier"
            )
        else:
            parts.append("All orders are covered or no feasible recovery plan is currently needed.")
    elif not parts:
        rec_cost = rec["total_cost"] if rec else 0
        parts.append(
            f"**Live Business Snapshot:**\n"
            f"- **Orders:** {len(at_risk)}/{len(board)} at risk ({sum(o['shortage'] for o in at_risk)}u shortage)\n"
            f"- **Suppliers:** {len(sups)} tracked · Highest risk: {max(sups, key=lambda s: s['risk_score'])['name'] if sups else 'N/A'}\n"
            f"- **Dispatches:** {len(dispatches)} active · **Inventory:** {len(inv_items)} SKUs\n"
            f"- **Recommended Plan:** {rec['code'] if rec else 'N/A'} ({currency_symbol}{rec_cost:.0f})"
        )

    raw_answer = "\n\n".join(parts)
    if get_active_gemini_key() and q:
        prompt = (
            f"You are Nexora AI, an enterprise supply-chain assistant for Stock Switch. "
            f"Answer the user's question concisely using ONLY the grounded operational facts below.\n\n"
            f"Grounded Facts:\n{raw_answer}\n\nUser Question: {question}"
        )
        gem = generate_gemini_insight(prompt, raw_answer)
        final_answer = gem["text"]
    else:
        final_answer = raw_answer

    return {
        "question": question,
        "answer": final_answer,
        "grounded_in": {
            "at_risk_orders": len(at_risk),
            "recommended_plan": rec["code"] if rec else None,
            "suppliers_evaluated": len(sups),
            "dispatches_count": len(dispatches),
            "gemini_live": bool(get_active_gemini_key()),
        },
    }
