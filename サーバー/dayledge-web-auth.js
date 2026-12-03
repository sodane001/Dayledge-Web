// ---- Dayledge Web: Google login kept in this browser (Web版 1.1.0) ----
// The page never sees the Google refresh token. It is kept AES-GCM encrypted in an HttpOnly cookie, and
// the page asks /api/dayledge-web/token for a one-hour access token whenever it needs one.
// Worker settings: vars DAYLEDGE_WEB_CLIENT_ID; secrets DAYLEDGE_WEB_CLIENT_SECRET, DAYLEDGE_WEB_COOKIE_KEY (32 bytes, base64).
const dayledgeWebPrefix = "/api/dayledge-web/";
const dayledgeWebPage = "/dayledge-web/";
const dayledgeWebScope = "https://www.googleapis.com/auth/drive.appdata";
const dayledgeWebLogin = "__Host-dayledge-web";
const dayledgeWebFlow = "__Host-dayledge-web-flow";
const dayledgeWebKeepFor = 180 * 24 * 60 * 60; // seconds; renewed on every use

function dayledgeWebBase64(bytes) {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function dayledgeWebBytes(text) {
  const plain = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(plain, character => character.charCodeAt(0));
}

function dayledgeWebRandom(length = 32) {
  return dayledgeWebBase64(crypto.getRandomValues(new Uint8Array(length)));
}

async function dayledgeWebKey(env) {
  const raw = Uint8Array.from(atob(env.DAYLEDGE_WEB_COOKIE_KEY || ""), character => character.charCodeAt(0));
  if (raw.length !== 32) throw new Error("DAYLEDGE_WEB_COOKIE_KEY must be 32 bytes");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function dayledgeWebSeal(env, name, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(name) },
    await dayledgeWebKey(env), new TextEncoder().encode(JSON.stringify(value))));
  const joined = new Uint8Array(iv.length + sealed.length);
  joined.set(iv);
  joined.set(sealed, iv.length);
  return dayledgeWebBase64(joined);
}

async function dayledgeWebOpen(env, name, request) {
  const cookie = request.headers.get("Cookie") || "";
  const part = cookie.split(/;\s*/).find(item => item.startsWith(name + "="));
  if (!part) return null;
  try {
    const joined = dayledgeWebBytes(part.slice(name.length + 1));
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: joined.slice(0, 12), additionalData: new TextEncoder().encode(name) },
      await dayledgeWebKey(env), joined.slice(12));
    return JSON.parse(new TextDecoder().decode(plain));
  } catch {
    return null; // tampered, or sealed with another key
  }
}

function dayledgeWebCookie(name, value, maxAge) {
  return name + "=" + value + "; Path=/; Max-Age=" + maxAge + "; HttpOnly; Secure; SameSite=Lax";
}

function dayledgeWebJson(body, status, cookies = []) {
  const headers = new Headers({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(JSON.stringify(body), { status, headers });
}

function dayledgeWebBack(origin, result, cookies = []) {
  const headers = new Headers({ Location: origin + dayledgeWebPage + (result ? "?login=" + result : ""), "Cache-Control": "no-store" });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(null, { status: 302, headers });
}

async function dayledgeWebGoogle(env, form) {
  form.set("client_id", env.DAYLEDGE_WEB_CLIENT_ID);
  form.set("client_secret", env.DAYLEDGE_WEB_CLIENT_SECRET);
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", body: form, signal: AbortSignal.timeout(10000)
  });
  return { ok: response.ok, reply: await response.json().catch(() => ({})) };
}

async function dayledgeWebAuth(request, env) {
  const url = new URL(request.url);
  const action = url.pathname.slice(dayledgeWebPrefix.length);
  const origin = url.origin;
  if (!env.DAYLEDGE_WEB_CLIENT_ID || !env.DAYLEDGE_WEB_CLIENT_SECRET || !env.DAYLEDGE_WEB_COOKIE_KEY)
    return dayledgeWebJson({ error: "not_configured" }, 503);
  const callback = origin + dayledgeWebPrefix + "callback";

  if (action === "login" && request.method === "GET") {
    const state = dayledgeWebRandom();
    const verifier = dayledgeWebRandom();
    const challenge = dayledgeWebBase64(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
    const google = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    google.search = new URLSearchParams({
      client_id: env.DAYLEDGE_WEB_CLIENT_ID, redirect_uri: callback, response_type: "code", scope: dayledgeWebScope,
      state, code_challenge: challenge, code_challenge_method: "S256", access_type: "offline", prompt: "select_account consent"
    }).toString();
    const hint = url.searchParams.get("hint");
    if (hint && hint.length < 320) google.searchParams.set("login_hint", hint);
    const flow = await dayledgeWebSeal(env, dayledgeWebFlow, { state, verifier, until: Date.now() + 600000 });
    return new Response(null, { status: 302, headers: {
      Location: google.href, "Cache-Control": "no-store", "Set-Cookie": dayledgeWebCookie(dayledgeWebFlow, flow, 600)
    } });
  }

  if (action === "callback" && request.method === "GET") {
    const flow = await dayledgeWebOpen(env, dayledgeWebFlow, request);
    const clearFlow = dayledgeWebCookie(dayledgeWebFlow, "", 0);
    if (!flow || flow.until < Date.now() || url.searchParams.get("state") !== flow.state)
      return dayledgeWebBack(origin, "expired", [clearFlow]);
    const code = url.searchParams.get("code");
    if (!code) return dayledgeWebBack(origin, "cancelled", [clearFlow]);
    const { ok, reply } = await dayledgeWebGoogle(env, new URLSearchParams({
      code, code_verifier: flow.verifier, grant_type: "authorization_code", redirect_uri: callback
    }));
    if (!ok || !reply.access_token) return dayledgeWebBack(origin, "error", [clearFlow]);
    if (!String(reply.scope || "").split(" ").includes(dayledgeWebScope)) return dayledgeWebBack(origin, "denied", [clearFlow]);
    if (!reply.refresh_token) return dayledgeWebBack(origin, "error", [clearFlow]);
    const login = await dayledgeWebSeal(env, dayledgeWebLogin, { refresh: reply.refresh_token });
    return dayledgeWebBack(origin, "", [clearFlow, dayledgeWebCookie(dayledgeWebLogin, login, dayledgeWebKeepFor)]);
  }

  // The page calls these with fetch; a request from another site is refused.
  const from = request.headers.get("Origin");
  if (request.method !== "POST" || (from && from !== origin) || request.headers.get("X-Dayledge-Web") !== "1")
    return dayledgeWebJson({ error: "not_found" }, 404);

  if (action === "token") {
    const login = await dayledgeWebOpen(env, dayledgeWebLogin, request);
    if (!login || !login.refresh) return dayledgeWebJson({ error: "login" }, 401, [dayledgeWebCookie(dayledgeWebLogin, "", 0)]);
    let result;
    try {
      result = await dayledgeWebGoogle(env, new URLSearchParams({ refresh_token: login.refresh, grant_type: "refresh_token" }));
    } catch {
      return dayledgeWebJson({ error: "network" }, 502);
    }
    if (!result.ok || !result.reply.access_token) {
      if (result.reply.error === "invalid_grant") // revoked, or unused for six months
        return dayledgeWebJson({ error: "login" }, 401, [dayledgeWebCookie(dayledgeWebLogin, "", 0)]);
      return dayledgeWebJson({ error: "google" }, 502);
    }
    const renewed = await dayledgeWebSeal(env, dayledgeWebLogin, login);
    return dayledgeWebJson({ access_token: result.reply.access_token, expires_in: result.reply.expires_in || 3600 }, 200,
      [dayledgeWebCookie(dayledgeWebLogin, renewed, dayledgeWebKeepFor)]);
  }

  if (action === "logout") {
    // Only this browser forgets the login. Revoking at Google would sign out every other browser too.
    return dayledgeWebJson({ ok: true }, 200, [dayledgeWebCookie(dayledgeWebLogin, "", 0)]);
  }

  return dayledgeWebJson({ error: "not_found" }, 404);
}
// ---- end of Dayledge Web ----
