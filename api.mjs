const TOKEN_KEY = "supplyguard_v3_token";
const USER_KEY = "supplyguard_v3_user";

export function getStoredToken() {
  return localStorage.getItem(TOKEN_KEY) || "";
}

export function getStoredUser() {
  try {
    return JSON.parse(localStorage.getItem(USER_KEY) || "null");
  } catch {
    return null;
  }
}

export function setAuthSession(token, user) {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function clearAuthSession() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

export async function apiFetch(path, options = {}) {
  const token = getStoredToken();
  const headers = {
    "Content-Type": "application/json",
    ...(options.headers || {}),
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(path, { ...options, headers });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const err = await res.json();
      detail = err.detail || detail;
    } catch {
      // ignore
    }
    throw new Error(detail);
  }
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("text/csv")) return res.text();
  return res.json();
}

export async function ensureBackendAuth(email = "admin@indore-retail.in", password = "SupplyGuard@2027") {
  try {
    const health = await fetch("/api/health");
    if (!health.ok) return { online: false, user: null };
  } catch {
    return { online: false, user: null };
  }

  let token = getStoredToken();
  let user = getStoredUser();
  if (token && user) {
    try {
      const me = await apiFetch("/api/auth/me");
      return { online: true, user: me };
    } catch {
      clearAuthSession();
    }
  }

  const loginRes = await apiFetch("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  setAuthSession(loginRes.access_token, loginRes.user);
  return { online: true, user: loginRes.user };
}

export async function switchDemoAccount(email, password = "SupplyGuard@2027", businessId = null) {
  const payload = { email, password };
  if (businessId) payload.business_id = businessId;
  const loginRes = await apiFetch("/api/auth/login", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  setAuthSession(loginRes.access_token, loginRes.user);
  return loginRes.user;
}

const GEMINI_KEY_STORAGE = "supplyguard_v3_gemini_key";

export function getStoredGeminiKey() {
  const key = (localStorage.getItem(GEMINI_KEY_STORAGE) || "").trim();
  if (key.startsWith("kf_live_")) {
    localStorage.removeItem(GEMINI_KEY_STORAGE);
    return "";
  }
  return key;
}

export function setStoredGeminiKey(apiKey) {
  const clean = (apiKey || "").trim();
  if (clean) localStorage.setItem(GEMINI_KEY_STORAGE, clean);
  else localStorage.removeItem(GEMINI_KEY_STORAGE);
  return clean;
}

async function callServerGeminiProxy(prompt) {
  try {
    const srv = await fetch("/api/gemini", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt }),
    });
    if (srv.ok) {
      const srvJson = await srv.json();
      if (srvJson?.live_gemini && srvJson?.text) {
        return srvJson;
      }
    }
  } catch {
    // ignore if /api/gemini is not available (e.g. local static http.server)
  }
  return null;
}

export async function callGeminiDirect(prompt, fallbackText) {
  const apiKey = getStoredGeminiKey();
  if (!apiKey) {
    const proxied = await callServerGeminiProxy(prompt);
    if (proxied) return proxied;
    return {
      provider: "Deterministic Fallback (Add Gemini API Key above for Live LLM)",
      live_gemini: false,
      text: fallbackText,
    };
  }
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(apiKey)}`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.25,
          maxOutputTokens: 600,
        },
      }),
    });
    if (!res.ok) {
      const proxied = await callServerGeminiProxy(prompt);
      if (proxied) return proxied;
      let errMsg = `Gemini HTTP ${res.status}`;
      try {
        const errJson = await res.json();
        errMsg = errJson?.error?.message || errMsg;
      } catch {
        // ignore
      }
      return {
        provider: `Deterministic Fallback (${errMsg})`,
        live_gemini: false,
        text: fallbackText,
        error: errMsg,
      };
    }
    const data = await res.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const text = parts.map(p => p.text || "").join("").trim();
    if (text) {
      return {
        provider: "Google Gemini API (gemini-3.5-flash-lite · Direct)",
        live_gemini: true,
        text,
      };
    }
    return {
      provider: "Deterministic Fallback (Empty Gemini response)",
      live_gemini: false,
      text: fallbackText,
    };
  } catch (err) {
    return {
      provider: `Deterministic Fallback (${err.message || "Network error"})`,
      live_gemini: false,
      text: fallbackText,
    };
  }
}
