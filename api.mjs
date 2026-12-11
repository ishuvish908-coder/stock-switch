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

export async function callGeminiInsight(prompt, fallbackText) {
  try {
    const res = await fetch("/api/gemini", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data?.live_gemini && data?.text) {
        return data;
      }
    }
  } catch {
    // Graceful fallback when serverless/backend AI is unavailable
  }
  return {
    provider: "Deterministic ML Engine (Offline Fallback)",
    live_gemini: false,
    text: fallbackText,
  };
}
