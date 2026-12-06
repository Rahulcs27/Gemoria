import { CONFIG } from "./config.js";
import { supabase } from "./supabase.js";

const signedCache = new Map();

async function getToken() {
  if (!supabase) throw new Error("Supabase not configured");
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) throw new Error("Not authenticated");
  return session.access_token;
}

export async function signImageKeys(keys) {
  const unique = [...new Set(keys.filter(Boolean))];
  const result = {};
  const missing = [];
  const nowSec = Math.floor(Date.now() / 1000);

  for (const k of unique) {
    const cached = signedCache.get(k);
    if (cached && cached.exp - 120 > nowSec) result[k] = cached.url;
    else missing.push(k);
  }
  if (!missing.length) return result;

  const token = await getToken();
  for (let i = 0; i < missing.length; i += 100) {
    const chunk = missing.slice(i, i + 100);
    const res = await fetch(`${CONFIG.API_BASE}/sign`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ keys: chunk }),
    });
    if (!res.ok) throw new Error("Could not sign image URLs");
    const data = await res.json();
    for (const [k, url] of Object.entries(data.urls || {})) {
      signedCache.set(k, { url, exp: data.expires_at });
      result[k] = url;
    }
  }
  return result;
}

export async function uploadItemImages(fullBlob, thumbBlob, onProgress) {
  const token = await getToken();
  const form = new FormData();
  form.append("full", fullBlob, "full.webp");
  form.append("thumb", thumbBlob, "thumb.webp");

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${CONFIG.API_BASE}/upload`);
    xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && onProgress) {
        onProgress(Math.round((ev.loaded / ev.total) * 100));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText));
        } catch {
          reject(new Error("Invalid upload response"));
        }
      } else {
        reject(new Error(`Upload failed (${xhr.status})`));
      }
    };
    xhr.onerror = () => reject(new Error("Network error during upload"));
    xhr.send(form);
  });
}

export async function deleteItemImages(keys) {
  const clean = keys.filter(Boolean);
  if (!clean.length) return;
  const token = await getToken();
  const res = await fetch(`${CONFIG.API_BASE}/image`, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ keys: clean }),
  });
  if (!res.ok) throw new Error("Failed to delete images from R2");
}
