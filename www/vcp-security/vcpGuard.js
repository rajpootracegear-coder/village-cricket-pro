import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL = "https://folwgyfzkvyovzitdkzs.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_E8uqBDJhWd7WxLJ14JVUUQ_kbWV3DnM";
const STORAGE_BUCKET = "cricket-media";
const SESSION_KEY = "vcp_promo_session_v1";

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);

function getCapacitorPlugins() {
  const cap = window.Capacitor;
  const plugins = cap?.Plugins || {};
  return {
    isNative: Boolean(cap?.isNativePlatform?.()),
    Device: plugins.Device || null,
    Filesystem: plugins.Filesystem || null,
    Directory: plugins.Filesystem?.Directory || { Data: "DATA" },
  };
}

export async function getDeviceHash() {
  const { Device } = getCapacitorPlugins();
  const idInfo = Device?.getId ? await Device.getId().catch(() => ({ identifier: null })) : null;
  let raw = idInfo?.identifier || localStorage.getItem("vcp_install_id");
  if (!raw) {
    raw = crypto.randomUUID();
    localStorage.setItem("vcp_install_id", raw);
  }
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function activatePromoGate(promoCode) {
  const cleanCode = (promoCode || "").trim().toUpperCase();
  if (!cleanCode) return { ok: false, reason: "empty_code" };

  const deviceHash = await getDeviceHash();
  const { data, error } = await supabase.rpc("activate_promo_code", {
    p_code: cleanCode,
    p_device_hash: deviceHash,
  });

  if (error) return { ok: false, reason: "network_or_rpc_error", details: error.message };
  if (!data?.ok) return data;

  const session = {
    code: cleanCode,
    deviceHash,
    status: data.status,
    verifiedAt: Date.now(),
  };
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  return { ok: true, session };
}

export function getSavedPromoSession() {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY) || "null");
  } catch {
    return null;
  }
}

export async function compressImageFile(file, maxSize = 720, quality = 0.78) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSize / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(bitmap, 0, 0, width, height);

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
  const base64 = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
  return { blob, base64, mimeType: "image/jpeg" };
}

export async function savePlayerOrTeamMedia(file, folder = "players") {
  const { blob, base64 } = await compressImageFile(file);
  const fileName = `${folder}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;

  let localPath = null;
  const { isNative, Filesystem, Directory } = getCapacitorPlugins();
  if (isNative && Filesystem?.writeFile) {
    const saved = await Filesystem.writeFile({
      path: fileName,
      data: base64,
      directory: Directory.Data,
      recursive: true,
    });
    localPath = saved.uri;
  }

  let publicUrl = null;
  const { error: uploadError } = await supabase.storage
    .from(STORAGE_BUCKET)
    .upload(fileName, blob, { contentType: "image/jpeg", upsert: false });

  if (!uploadError) {
    publicUrl = supabase.storage.from(STORAGE_BUCKET).getPublicUrl(fileName).data.publicUrl;
  }

  return { localPath, relativePath: fileName, publicUrl };
}

export function purgeLegacyLocalStorageImages() {
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const key = localStorage.key(i);
    if (!key) continue;
    const val = localStorage.getItem(key) || "";
    if (val.startsWith("data:image/") || val.length > 200000) {
      localStorage.removeItem(key);
    }
  }
}

export function mountPromoGateOverlay() {
  if (getSavedPromoSession()?.code || document.getElementById("vcp-promo-gate")) return;

  const overlay = document.createElement("div");
  overlay.id = "vcp-promo-gate";
  overlay.style.cssText =
    "position:fixed;inset:0;z-index:999999;background:#0b1220;color:#fff;display:flex;align-items:center;justify-content:center;padding:20px;font-family:system-ui,sans-serif;";
  overlay.innerHTML = `
    <div style="width:100%;max-width:360px;background:#131d33;border:1px solid #2b3c5e;border-radius:14px;padding:22px;">
      <h2 style="margin:0 0 8px;font-size:20px;">Village Cricket Pro</h2>
      <p style="margin:0 0 14px;font-size:13px;color:#b7c6e3;">Is device par app chalane ke liye apna promo code enter karein.</p>
      <input id="vcp-promo-input" type="text" placeholder="e.g. VCP-2026-001" style="width:100%;box-sizing:border-box;padding:11px 12px;border-radius:8px;border:1px solid #39507a;background:#0b1220;color:#fff;font-size:15px;margin-bottom:10px;" />
      <button id="vcp-promo-btn" type="button" style="width:100%;padding:11px;border:0;border-radius:8px;background:#16a34a;color:#fff;font-weight:600;font-size:15px;cursor:pointer;">Activate Device</button>
      <div id="vcp-promo-msg" style="margin-top:10px;font-size:13px;color:#fca5a5;min-height:18px;"></div>
    </div>
  `;
  document.body.appendChild(overlay);

  const btn = overlay.querySelector("#vcp-promo-btn");
  const input = overlay.querySelector("#vcp-promo-input");
  const msg = overlay.querySelector("#vcp-promo-msg");

  btn.addEventListener("click", async () => {
    btn.disabled = true;
    msg.style.color = "#cbd5e1";
    msg.textContent = "Verifying device lock...";
    const res = await activatePromoGate(input.value);
    if (res.ok) {
      overlay.remove();
    } else {
      msg.style.color = "#fca5a5";
      msg.textContent = `Access denied: ${res.reason || "invalid"}`;
      btn.disabled = false;
    }
  });
}

const VCP_DB_NAME = "VillageCricketProDB";
const VCP_DB_STORE = "app_state";

function openVcpDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(VCP_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(VCP_DB_STORE)) {
        db.createObjectStore(VCP_DB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveAppDataDB(key, value) {
  const db = await openVcpDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(VCP_DB_STORE, "readwrite");
    tx.objectStore(VCP_DB_STORE).put(value, key);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadAppDataDB(key, fallback = null) {
  const db = await openVcpDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(VCP_DB_STORE, "readonly");
    const req = tx.objectStore(VCP_DB_STORE).get(key);
    req.onsuccess = () => resolve(req.result ?? fallback);
    req.onerror = () => reject(req.error);
  });
}

export async function clearAppDataDB(key) {
  const db = await openVcpDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(VCP_DB_STORE, "readwrite");
    tx.objectStore(VCP_DB_STORE).delete(key);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveStateSafe(key, value) {
  try {
    await saveAppDataDB(key, value);
    return { ok: true, storage: "indexeddb" };
  } catch (err) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return { ok: true, storage: "localstorage_fallback" };
    } catch (e) {
      return { ok: false, error: e };
    }
  }
}

export async function loadTeamsSafe() {
  const teams = await loadAppDataDB("vcp_teams_v1", null);
  if (Array.isArray(teams)) return teams;
  try {
    const legacy = JSON.parse(localStorage.getItem("vcp_teams_v1") || "[]");
    return Array.isArray(legacy) ? legacy : [];
  } catch {
    return [];
  }
}

export async function saveTeamSafe(team) {
  const existing = await loadTeamsSafe();
  const id = team.id || `team_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const normalized = {
    id,
    name: (team.name || "").trim(),
    logo: team.logo || "",
    players: Array.isArray(team.players) ? team.players : [],
    updatedAt: Date.now(),
  };
  if (!normalized.name) return { ok: false, error: "Team name required" };

  const idx = existing.findIndex(
    (t) => t.id === id || t.name.toLowerCase() === normalized.name.toLowerCase()
  );
  const nextList = [...existing];
  if (idx >= 0) {
    nextList[idx] = { ...nextList[idx], ...normalized };
  } else {
    nextList.push(normalized);
  }

  const res = await saveStateSafe("vcp_teams_v1", nextList);
  return { ...res, teams: nextList };
}

window.VcpStorage = window.VcpStorage || {};

export async function syncTeamsSelect(selector = "select, [data-team-select], #playerTeamSelect, #teamSelect") {
  const teams = await loadTeamsSafe();
  window.VcpStorage.teams = teams;
  const selects = document.querySelectorAll(selector);
  selects.forEach((sel) => {
    if (!sel || sel.tagName !== "SELECT") return;
    const prev = sel.value;
    sel.innerHTML = "";
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = teams.length ? "Select Team" : "No teams saved yet";
    sel.appendChild(placeholder);

    teams.forEach((t) => {
      const opt = document.createElement("option");
      opt.value = t.id || t.name;
      opt.textContent = t.name;
      opt.dataset.teamName = t.name;
      sel.appendChild(opt);
    });

    if (prev && [...sel.options].some((o) => o.value === prev)) {
      sel.value = prev;
    }
  });
  document.dispatchEvent(new CustomEvent("vcp:teams-updated", { detail: teams }));
  return teams;
}

window.VcpStorage.loadTeamsSafe = loadTeamsSafe;
window.VcpStorage.saveTeamSafe = saveTeamSafe;
window.VcpStorage.syncTeamsSelect = syncTeamsSelect;
