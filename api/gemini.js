export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    return res.status(200).json({ live_gemini: false, text: "" });
  }
  const prompt = String(req.body?.prompt || "").trim();
  if (!prompt) {
    return res.status(400).json({ error: "Missing prompt" });
  }
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(apiKey)}`;
  try {
    const upstream = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.25, maxOutputTokens: 600 },
      }),
    });
    if (!upstream.ok) {
      return res.status(200).json({
        live_gemini: false,
        provider: `Deterministic Fallback (Gemini HTTP ${upstream.status})`,
        text: "",
      });
    }
    const data = await upstream.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const text = parts.map((p) => p.text || "").join("").trim();
    if (!text) {
      return res.status(200).json({ live_gemini: false, text: "" });
    }
    return res.status(200).json({
      live_gemini: true,
      provider: "Google Gemini API (gemini-3.5-flash-lite)",
      text,
    });
  } catch (err) {
    return res.status(200).json({
      live_gemini: false,
      provider: `Deterministic Fallback (${err?.message || "Network error"})`,
      text: "",
    });
  }
}
