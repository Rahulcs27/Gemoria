/**
 * Gemoria Wholesale Catalogue — Cloudflare Worker
 * Handles protected R2 image uploads, deletions, HMAC URL signing, and image streaming.
 * Secrets required (set via `wrangler secret put`):
 *   SUPABASE_URL, SUPABASE_ANON_KEY, IMAGE_SIGNING_SECRET
 */

const MAX_FULL_BYTES = 1.5 * 1024 * 1024; // 1.5 MB
const MAX_THUMB_BYTES = 200 * 1024;       // 200 KB
const MAX_REQUEST_BYTES = 2 * 1024 * 1024;
const ALLOWED_MIMES = new Set(["image/webp", "image/jpeg", "image/png"]);
const KEY_RE = /^(items|thumbs)\/[a-zA-Z0-9._-]+$/;

function getAllowedOrigins(env) {
  const list = (env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (env.DEV_ORIGIN) list.push(env.DEV_ORIGIN.trim());
  return list;
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin");
  const allowed = getAllowedOrigins(env);
  const headers = {
    Vary: "Origin",
    "X-Content-Type-Options": "nosniff",
  };
  if (origin && allowed.includes(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Access-Control-Allow-Methods"] = "GET, POST, DELETE, OPTIONS";
    headers["Access-Control-Allow-Headers"] = "Authorization, Content-Type";
    headers["Access-Control-Max-Age"] = "86400";
  }
  return headers;
}

function json(data, status, request, env) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders(request, env),
    },
  });
}

function sniffImageMime(bytes) {
  if (bytes.length < 12) return null;
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) return "image/png";
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) return "image/webp";
  return null;
}

function extFromMime(mime) {
  if (mime === "image/webp") return "webp";
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/png") return "png";
  return "bin";
}

async function authenticate(request, env) {
  const auth = request.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return null;
  const token = auth.slice(7).trim();
  if (!token) return null;

  const userRes = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
    headers: {
      Authorization: `Bearer ${token}`,
      apikey: env.SUPABASE_ANON_KEY,
    },
  });
  if (!userRes.ok) return null;
  const user = await userRes.json();
  if (!user?.id) return null;

  const profRes = await fetch(
    `${env.SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}&select=id,role,status`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        apikey: env.SUPABASE_ANON_KEY,
        Accept: "application/json",
      },
    }
  );
  if (!profRes.ok) return null;
  const rows = await profRes.json();
  const profile = Array.isArray(rows) ? rows[0] : null;
  if (!profile) return null;
  return { user, profile };
}

async function hmacHex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function handleUpload(request, env) {
  const cl = Number(request.headers.get("Content-Length") || 0);
  if (cl > MAX_REQUEST_BYTES) return json({ error: "Payload too large" }, 413, request, env);

  const auth = await authenticate(request, env);
  if (!auth || auth.profile.role !== "admin" || auth.profile.status !== "approved") {
    return json({ error: "Forbidden" }, 403, request, env);
  }

  let form;
  try {
    form = await request.formData();
  } catch {
    return json({ error: "Invalid form data" }, 400, request, env);
  }

  const fullFile = form.get("full");
  const thumbFile = form.get("thumb");
  if (!(fullFile instanceof File) || !(thumbFile instanceof File)) {
    return json({ error: "Missing image files" }, 400, request, env);
  }
  if (fullFile.size === 0 || fullFile.size > MAX_FULL_BYTES) {
    return json({ error: "Full image exceeds 1.5 MB limit" }, 400, request, env);
  }
  if (thumbFile.size === 0 || thumbFile.size > MAX_THUMB_BYTES) {
    return json({ error: "Thumbnail exceeds 200 KB limit" }, 400, request, env);
  }

  const fullBytes = new Uint8Array(await fullFile.arrayBuffer());
  const thumbBytes = new Uint8Array(await thumbFile.arrayBuffer());
  const fullMime = sniffImageMime(fullBytes);
  const thumbMime = sniffImageMime(thumbBytes);

  if (!fullMime || !ALLOWED_MIMES.has(fullMime) || fullMime !== fullFile.type) {
    return json({ error: "Invalid full image format" }, 400, request, env);
  }
  if (!thumbMime || !ALLOWED_MIMES.has(thumbMime) || thumbMime !== thumbFile.type) {
    return json({ error: "Invalid thumbnail format" }, 400, request, env);
  }

  const id = crypto.randomUUID();
  const imageKey = `items/${id}.${extFromMime(fullMime)}`;
  const thumbKey = `thumbs/${id}.${extFromMime(thumbMime)}`;

  await Promise.all([
    env.CATALOG.put(imageKey, fullBytes, { httpMetadata: { contentType: fullMime } }),
    env.CATALOG.put(thumbKey, thumbBytes, { httpMetadata: { contentType: thumbMime } }),
  ]);

  return json({ image_key: imageKey, thumb_key: thumbKey }, 200, request, env);
}

async function handleDeleteImage(request, env) {
  const auth = await authenticate(request, env);
  if (!auth || auth.profile.role !== "admin" || auth.profile.status !== "approved") {
    return json({ error: "Forbidden" }, 403, request, env);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400, request, env);
  }

  const keys = Array.isArray(body?.keys) ? body.keys.filter((k) => typeof k === "string" && KEY_RE.test(k)) : [];
  if (!keys.length || keys.length > 20) {
    return json({ error: "Invalid keys" }, 400, request, env);
  }

  await env.CATALOG.delete(keys);
  return json({ deleted: keys.length }, 200, request, env);
}

async function handleSign(request, env) {
  const auth = await authenticate(request, env);
  const isApproved = auth && (auth.profile.status === "approved" || auth.profile.role === "admin");
  if (!isApproved) {
    return json({ error: "Forbidden" }, 403, request, env);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400, request, env);
  }

  const keys = Array.isArray(body?.keys) ? body.keys.filter((k) => typeof k === "string" && KEY_RE.test(k)) : [];
  if (!keys.length || keys.length > 100) {
    return json({ error: "Provide 1 to 100 valid keys" }, 400, request, env);
  }

  // Round expiry up to the next hour boundary (+ extra hour if < 10 min left) for cache stability
  const nowSec = Math.floor(Date.now() / 1000);
  const nextHour = Math.ceil((nowSec + 600) / 3600) * 3600;
  const reqOrigin = new URL(request.url).origin;
  const baseOrigin = env.PUBLIC_API_ORIGIN && !reqOrigin.includes("localhost") && !reqOrigin.includes("127.0.0.1")
    ? env.PUBLIC_API_ORIGIN
    : reqOrigin;

  const urls = {};
  for (const key of keys) {
    const sig = await hmacHex(env.IMAGE_SIGNING_SECRET, `${key}:${nextHour}`);
    urls[key] = `${baseOrigin}/img/${key}?e=${nextHour}&s=${sig}`;
  }

  return json({ urls, expires_at: nextHour }, 200, request, env);
}

async function handleGetImage(request, env, key) {
  if (!KEY_RE.test(key)) {
    return new Response("Forbidden", { status: 403, headers: { "X-Content-Type-Options": "nosniff" } });
  }

  const url = new URL(request.url);
  const exp = Number(url.searchParams.get("e") || 0);
  const sig = (url.searchParams.get("s") || "").toLowerCase();
  const nowSec = Math.floor(Date.now() / 1000);

  if (!exp || exp < nowSec || !/^[0-9a-f]{64}$/.test(sig)) {
    return new Response("Forbidden", { status: 403, headers: { "X-Content-Type-Options": "nosniff" } });
  }

  const expected = await hmacHex(env.IMAGE_SIGNING_SECRET, `${key}:${exp}`);
  if (!timingSafeEqual(sig, expected)) {
    return new Response("Forbidden", { status: 403, headers: { "X-Content-Type-Options": "nosniff" } });
  }

  const obj = await env.CATALOG.get(key);
  if (!obj) {
    return new Response("Not found", { status: 404, headers: { "X-Content-Type-Options": "nosniff" } });
  }

  const headers = new Headers();
  headers.set("Content-Type", obj.httpMetadata?.contentType || "image/webp");
  headers.set("Cache-Control", "private, max-age=3600");
  headers.set("X-Content-Type-Options", "nosniff");
  if (obj.httpEtag) headers.set("ETag", obj.httpEtag);

  return new Response(obj.body, { status: 200, headers });
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (request.method === "POST" && path === "/upload") return await handleUpload(request, env);
      if (request.method === "DELETE" && path === "/image") return await handleDeleteImage(request, env);
      if (request.method === "POST" && path === "/sign") return await handleSign(request, env);
      if (request.method === "GET" && path.startsWith("/img/")) {
        return await handleGetImage(request, env, path.slice(5));
      }
      return json({ error: "Not found" }, 404, request, env);
    } catch {
      return json({ error: "Request failed" }, 500, request, env);
    }
  },
};
