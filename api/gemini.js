const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 30;
const rateBuckets = new Map();

function checkRateLimit(ip) {
  const now = Date.now();
  const entry = rateBuckets.get(ip) || { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
  if (now > entry.resetAt) {
    entry.count = 0;
    entry.resetAt = now + RATE_LIMIT_WINDOW_MS;
  }
  entry.count += 1;
  rateBuckets.set(ip, entry);
  return entry.count <= RATE_LIMIT_MAX;
}

async function callGeminiWithRetry(apiKey, prompt, model = "gemini-3.5-flash-lite") {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const upstream = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.25, maxOutputTokens: 600 },
      }),
    });
    if (upstream.ok) {
      const data = await upstream.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const text = parts.map((p) => (typeof p?.text === "string" ? p.text : "")).join("").trim();
      if (text) return { ok: true, model, text };
    }
    if (upstream.status !== 429 && upstream.status < 500) {
      return { ok: false, status: upstream.status };
    }
    await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
  }
  return { ok: false, status: 503 };
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }
  const ip = String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "unknown").split(",")[0].trim();
  if (!checkRateLimit(ip)) {
    return res.status(429).json({ error: "Rate limit exceeded. Please try again shortly." });
  }

  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    return res.status(200).json({ live_gemini: false, provider: "Deterministic ML Engine", text: "" });
  }

  const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
  if (!prompt || prompt.length > 4000) {
    return res.status(400).json({ error: "Invalid prompt" });
  }

  try {
    let result = await callGeminiWithRetry(apiKey, prompt, "gemini-3.5-flash-lite");
    if (!result.ok && result.status === 404) {
      result = await callGeminiWithRetry(apiKey, prompt, "gemini-2.5-flash");
    }
    if (!result.ok) {
      return res.status(200).json({
        live_gemini: false,
        provider: "Deterministic ML Engine (AI Unavailable)",
        text: "",
      });
    }
    return res.status(200).json({
      live_gemini: true,
      provider: `Google Gemini AI (${result.model})`,
      text: result.text,
    });
  } catch {
    return res.status(200).json({
      live_gemini: false,
      provider: "Deterministic ML Engine (Timeout Fallback)",
      text: "",
    });
  }
}
