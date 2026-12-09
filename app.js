// OwlMapper web viewer: static GitHub Pages version. Plain JS + Leaflet.
"use strict";

// Shown next to the logo; bump on every change so a refresh shows whether the new version loaded.
const VERSION = "v69 · 09/12 11:30";

const state = { doubles: false, view: "todo", q: "",
                items: [], selected: null, checked: new Set(), units: [], editing: null, seen: new Set(), hideDone: false };
try { state.hideDone = localStorage.getItem("owl.hidedone") === "1"; } catch {}
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function band(km) {
  if (km === null || km === undefined) return ["b0", "position"];
  const t = km.toFixed(1) + " km";
  if (km <= 2) return ["b1", t];
  if (km <= 5) return ["b2", t];
  if (km <= 10) return ["b3", t];
  return ["b4", t];
}
const flagHtml = (g) => { const [c, t] = band(g.km); return `<span class="flag"><span class="s ${g.side}">${g.side}</span><span class="k ${c}">${t}</span></span>`; };

// ---- data -------------------------------------------------------------------------------
// Static version for GitHub Pages: reads data/geos.json (made by export_json.py). Edits, units and "copied" marks are kept in this browser only (localStorage).
// Nothing is sent anywhere: "copy" puts tab-separated rows on the clipboard to paste into a sheet.
const DATA = window.OWL_DATA || "data/";
// Live files from the ProDesk (status.json, geos.json) are force-pushed to the repo's "data" branch
// (one commit, so no history and no Pages rebuild each time) and read from raw.githubusercontent.com
// (cached up to ~5 min). Until they exist, or when testing locally, the copy in data/ here is used.
const LIVE_DATA = location.hostname.endsWith(".github.io")
  ? `https://raw.githubusercontent.com/${location.hostname.split(".")[0]}/${location.pathname.split("/")[1]}/data/` : null;
async function fetchFirst(urls) {
  for (const u of urls) {
    // raw.githubusercontent.com keeps files 5 min in its cache: a unique ?t= gets the fresh copy right after a push
    const url = u.startsWith("https://raw.githubusercontent.com/") ? u + "?t=" + Date.now() : u;
    try { const r = await fetch(url, { cache: "no-cache" }); if (r.ok) return await r.json(); } catch {}
  }
  throw new Error("not found");
}
// ---- shared storage (GitHub) ---------------------------------------------------------------
// Without a key: read-only. The shared decisions are read from the public repo (raw files, no API limits)
// so everyone sees the same; own clicks are kept in this browser on top of them (localStorage).
// With a key (fine-grained token, owlweb only, Contents read/write, pasted via the Sync button):
// decisions live on the branch "work" of the repo, one file per week of the post
// (decisions/2026-W49.json) plus decisions/meta.json (the "done up to here" line). Only the weeks
// covered by the current export are loaded; a click saves only the week file(s) it touched.
// Each save is a commit. If someone else saved that file in between, GitHub refuses (sha changed):
// the page reloads that file, re-applies only its own changed entries, and saves again.
const GH_REPO = "slowt-osint/owlweb", GH_BRANCH = "work", GH_DIR = "decisions", OLD_FILE = "decisions.json", META_FILE = "decisions/meta.json";
const WEEKLY = ["edits", "units", "sent", "dismissed", "merged", "sources"];
const SHARED = [...WEEKLY, "meta", "manual"];   // meta.done = "done up to here" line; manual = rows added by hand
const sync = { token: null, readonly: false, user: null, data: null, base: null, files: {}, where: {}, state: "local", error: null, timer: null, saving: false };
try { sync.token = localStorage.getItem("owl.ghtoken") || null; } catch {}
const clone = (o) => JSON.parse(JSON.stringify(o));
const emptyShared = () => Object.fromEntries(SHARED.map((k) => [k, {}]));
const localGet = (k) => { try { return JSON.parse(localStorage.getItem("owl." + k)) || {}; } catch { return {}; } };
const localSet = (k, v) => { try { localStorage.setItem("owl." + k, JSON.stringify(v)); } catch {} };
const store = {
  get(k) {
    if (!sync.data || !SHARED.includes(k)) return localGet(k);
    if (sync.readonly) return { ...(sync.data[k] || {}), ...localGet(k) };   // shared + this browser's own clicks
    return sync.data[k] || (sync.data[k] = {});
  },
  set(k, v) {
    if (!sync.data || !SHARED.includes(k)) return localSet(k, v);
    if (sync.readonly) {   // keep only what differs from the shared decisions (shared ones can't be undone here)
      const sh = sync.data[k] || {}, own = {};
      for (const [id, val] of Object.entries(v)) if (JSON.stringify(val) !== JSON.stringify(sh[id])) own[id] = val;
      return localSet(k, own);
    }
    sync.data[k] = v; scheduleSave();
  },
};
function whoAmI() { return (typeof sheet !== "undefined" && sheet.cfg && sheet.cfg.name) || sync.user || ""; }   // the name from Sheet settings (column J), else the GitHub login
async function gh(path, opt = {}) {
  const r = await fetch(path.startsWith("http") ? path : `https://api.github.com/${path}`, {
    method: opt.method || "GET", cache: "no-store",
    headers: { Authorization: `Bearer ${sync.token}`, Accept: opt.accept || "application/vnd.github+json",
               "X-GitHub-Api-Version": "2022-11-28", ...(opt.body ? { "Content-Type": "application/json" } : {}), ...(opt.headers || {}) },
    body: opt.body ? JSON.stringify(opt.body) : undefined,
  });
  if (r.status === 304) return { notModified: true };
  const text = await r.text();
  let d = null; try { d = text ? JSON.parse(text) : null; } catch { d = text; }
  if (!r.ok) { const e = new Error((d && d.message) || `${r.status} ${r.statusText}`); e.status = r.status; throw e; }
  return { data: d, etag: r.headers.get("ETag") };
}
const b64enc = (str) => { const b = new TextEncoder().encode(str); let s = ""; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
const b64dec = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, "")), (c) => c.charCodeAt(0)));
async function ensureBranch() {
  try { await gh(`repos/${GH_REPO}/branches/${GH_BRANCH}`); return; } catch (e) { if (e.status !== 404) throw e; }
  const main = await gh(`repos/${GH_REPO}/git/ref/heads/main`);
  await gh(`repos/${GH_REPO}/git/refs`, { method: "POST", body: { ref: `refs/heads/${GH_BRANCH}`, sha: main.data.object.sha } });
}
// ISO week of a date "YYYY-MM-DD" -> "2026-W49"
function isoWeek(ymd) {
  const d = new Date(ymd.slice(0, 10) + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 3);           // the Thursday of that week
  const y = d.getUTCFullYear();
  return `${y}-W${String(1 + Math.floor((d - Date.UTC(y, 0, 1)) / (7 * 864e5))).padStart(2, "0")}`;
}
const weekFile = (ymd) => `${GH_DIR}/${isoWeek(ymd)}.json`;
function fileFor(k, id) {
  if (k === "meta") return META_FILE;
  if (k === "manual") return `${GH_DIR}/manual.json`;
  const known = sync.where[k + "|" + id]; if (known) return known;
  const g = base && base.byId.get(+id);
  return g ? weekFile(g.iso) : `${GH_DIR}/other.json`;
}
function neededFiles() {
  // the weeks covered by the export (oldest row .. today) + meta
  const out = new Set([META_FILE, `${GH_DIR}/manual.json`]);
  const days = base && base.items.length ? base.items.map((g) => g.iso.slice(0, 10)).sort() : [];
  const today = new Date().toISOString().slice(0, 10);
  for (let t = Date.parse((days[0] || today) + "T00:00:00Z"); t <= Date.parse(today + "T00:00:00Z") + 864e5; t += 864e5) out.add(weekFile(new Date(t).toISOString()));
  return [...out];
}
const textTag = (t) => { let h = 0; for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0; return "raw:" + t.length + ":" + h; };
async function fetchFile(path, useEtag) {
  const f = sync.files[path];
  if (!sync.token) {   // read-only: the public raw file; ?t= skips GitHub's 5-minute cache
    const res = await fetch(`https://raw.githubusercontent.com/${GH_REPO}/${GH_BRANCH}/${path}?t=${Date.now()}`, { cache: "no-cache" });
    if (res.status === 404) return { data: {}, sha: null, etag: null };
    if (!res.ok) throw Object.assign(new Error("GitHub answered " + res.status), { status: res.status });
    const text = await res.text(), tag = textTag(text);
    if (useEtag && f && f.etag === tag) return null;
    return { data: JSON.parse(text || "{}"), sha: null, etag: tag };
  }
  let r;
  try {
    r = await gh(`repos/${GH_REPO}/contents/${path}?ref=${GH_BRANCH}`, useEtag && f && f.etag ? { headers: { "If-None-Match": f.etag } } : {});
  } catch (e) { if (e.status === 404) return { data: {}, sha: null, etag: null }; throw e; }
  if (r.notModified) return null;
  let text = r.data.content && r.data.encoding === "base64" ? b64dec(r.data.content) : "";
  if (!text && r.data.size > 0) text = (await gh(`repos/${GH_REPO}/contents/${path}?ref=${GH_BRANCH}`, { accept: "application/vnd.github.raw+json" })).data;
  return { data: typeof text === "string" ? JSON.parse(text || "{}") : text, sha: r.data.sha, etag: r.etag };
}
function rebuild() {
  // merged view of all loaded files (what the page reads), and which file each entry lives in
  sync.data = emptyShared(); sync.where = {};
  for (const [path, f] of Object.entries(sync.files)) {
    for (const k of SHARED) for (const [id, v] of Object.entries((f.data && f.data[k]) || {})) { sync.data[k][id] = v; sync.where[k + "|" + id] = path; }
  }
  sync.base = clone(sync.data);
}
function changesBetween(now, before) {
  const out = [];
  for (const k of SHARED) {
    const a = now[k] || {}, b = before[k] || {};
    for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (JSON.stringify(a[id]) !== JSON.stringify(b[id])) out.push({ k, id, val: a[id] === undefined ? undefined : clone(a[id]) });
    }
  }
  return out;
}
function applyChanges(target, changes) {
  for (const { k, id, val } of changes) {
    target[k] = target[k] || {};
    if (val === undefined) delete target[k][id]; else target[k][id] = val;
    if (!Object.keys(target[k]).length) delete target[k];
  }
  return target;
}
function commitMessage(changes, path) {
  const names = { edits: "edit", units: "unit", sent: "copied", dismissed: "dismiss", merged: "merge", sources: "source", meta: "set", manual: "add" };
  const parts = [...new Set(changes.map((c) => `${names[c.k]} ${c.id}`))];
  return `owlweb: ${parts.slice(0, 6).join(", ")}${parts.length > 6 ? ` +${parts.length - 6} more` : ""} [${path.split("/").pop().replace(".json", "")}]${whoAmI() ? ` (${whoAmI()})` : ""}`;
}
function setSync(st, err) { sync.state = st; sync.error = err || null; syncBtn(); }
function scheduleSave() { setSync("unsaved"); clearTimeout(sync.timer); sync.timer = setTimeout(saveNow, 800); }
async function saveFile(path, list) {
  for (let attempt = 0; ; attempt++) {
    const f = sync.files[path] || (sync.files[path] = { data: {}, sha: null, etag: null });
    const next = applyChanges(clone(f.data || {}), list);
    try {
      const r = await gh(`repos/${GH_REPO}/contents/${path}`, { method: "PUT", body: {
        message: commitMessage(list, path), branch: GH_BRANCH, content: b64enc(JSON.stringify(next)), ...(f.sha ? { sha: f.sha } : {}) } });
      f.data = next; f.sha = r.data.content.sha; f.etag = null;
      applyChanges(sync.base, list);
      for (const c of list) sync.where[c.k + "|" + c.id] = path;
      return;
    } catch (e) {
      if ((e.status !== 409 && e.status !== 422) || attempt >= 3) throw e;
      // someone else saved this file first: take theirs (also into the page), put our changes on top, retry
      const remote = await fetchFile(path, false);
      const mine = new Set(list.map((c) => c.k + "|" + c.id));
      for (const k of SHARED) for (const [id, v] of Object.entries((remote.data && remote.data[k]) || {})) {
        sync.base[k][id] = v; sync.where[k + "|" + id] = path;
        if (!mine.has(k + "|" + id)) sync.data[k][id] = v;
      }
      sync.files[path] = remote;
    }
  }
}
async function saveNow() {
  if (!sync.data || sync.saving) return;
  const changes = changesBetween(sync.data, sync.base);
  if (!changes.length) return setSync("ok");
  sync.saving = true; setSync("saving");
  try {
    const byFile = {};
    for (const c of changes) (byFile[fileFor(c.k, c.id)] ||= []).push(c);
    for (const [path, list] of Object.entries(byFile)) await saveFile(path, list);
    syncCache.write();
    sync.saving = false;
    if (changesBetween(sync.data, sync.base).length) return saveNow();   // more clicks while saving
    setSync("ok");
  } catch (e) { sync.saving = false; setSync("error", e.message); toast("Not saved to GitHub: " + e.message, true); }
}
async function migrateOld() {
  // one time: the single decisions.json from before is split over the week files
  if (sync.data.meta && sync.data.meta.migrated) return;
  let old;
  try { old = await fetchFile(OLD_FILE, false); } catch { return; }
  if (!old || !old.sha) return;
  let n = 0;
  for (const k of SHARED) for (const [id, v] of Object.entries((old.data && old.data[k]) || {})) {
    if (sync.data[k][id] === undefined) { sync.data[k][id] = v; n++; }
  }
  sync.data.meta.migrated = { from: OLD_FILE, at: new Date().toISOString(), entries: n };
  scheduleSave();
}
// dismisses/copies saved under the GitHub login get the name from Sheet settings (once it's set), shared
function renameMine() {
  const name = sheet.cfg && sheet.cfg.name;
  if (!sync.data || sync.readonly || !sync.user || !name || name === sync.user) return;
  for (const k of ["dismissed", "sent"]) {
    const d = store.get(k); let n = 0;
    for (const v of Object.values(d)) if (v && v.by === sync.user) { v.by = name; n++; }
    if (n) store.set(k, d);
  }
}
async function connectSync() {
  sync.readonly = !sync.token;
  const okState = () => (sync.readonly ? "readonly" : "ok");
  // start from the last known decisions (instant), then check GitHub in the background
  const cached = syncCache.read();
  if (cached && !sync.data) { sync.files = cached.files || {}; sync.user = sync.readonly ? null : cached.user; rebuild(); }
  setSync(sync.data ? okState() : "connecting");
  try {
    await loadBase().catch(() => {});
    const paths = neededFiles();
    if (!sync.readonly) {
      const [u] = await Promise.all([gh("user").catch(() => null), ensureBranch()]);
      if (u) sync.user = u.data.login;
    }
    const results = await Promise.all(paths.map((p) => fetchFile(p, true)));
    let changed = !sync.data;
    results.forEach((r, i) => { if (r) { sync.files[paths[i]] = r; changed = true; } });
    if (changed) rebuild();
    if (!sync.readonly) { await migrateOld(); renameMine(); }
    syncCache.write();
    if (changed && booted && base) { matchSheet(); if (!state.editing) load(); }   // newer than the copy we started from
    if (sync.state !== "unsaved" && sync.state !== "saving") setSync(okState());
  } catch (e) {
    if (sync.readonly) { if (!sync.data) setSync("local", "could not read the shared decisions: " + e.message); return; }
    sync.data = null; setSync("error", e.status === 401 ? "the key is not valid (expired or revoked?)" : e.status === 403 || e.status === 404 ? "the key has no access to " + GH_REPO + " (Contents: read and write?)" : e.message);
  }
}
// last known decisions in this browser, so the page can filter immediately on the next visit
const syncCache = {
  read() { try { const c = JSON.parse(localStorage.getItem("owl.synccache")); return c && c.repo === GH_REPO && c.files ? c : null; } catch { return null; } },
  write() { try { localStorage.setItem("owl.synccache", JSON.stringify({ repo: GH_REPO, files: sync.files, user: sync.user })); } catch {} },
  clear() { try { localStorage.removeItem("owl.synccache"); } catch {} },
};
async function pollSync() {
  if (!sync.data || sync.saving || sync.state === "unsaved") return;
  try {
    const paths = neededFiles();
    const results = await Promise.all(paths.map((p) => fetchFile(p, true)));
    let changed = false;
    results.forEach((r, i) => { if (r) { sync.files[paths[i]] = r; changed = true; } });
    if (!changed || sync.state === "unsaved" || sync.saving) return;
    rebuild(); syncCache.write();
    if (base) { matchSheet(); if (!state.editing) load(); }
    setSync(sync.readonly ? "readonly" : "ok");
  } catch (e) { if (!sync.readonly) setSync("error", e.message); }
}
function syncBtn() {
  const b = document.getElementById("syncbtn"); if (!b) return;
  const cls = { local: "", readonly: "ok", connecting: "busy", ok: "ok", unsaved: "busy", saving: "busy", error: "bad" }[sync.state];
  b.className = "statusbtn " + cls;
  b.title = { local: "Decisions are saved in this browser only" + (sync.error ? " (" + sync.error + ")" : "") + ". Click to connect GitHub storage.",
              readonly: "Read-only: you see the shared decisions. Your own clicks stay in this browser. Click to add a key and share them.",
              connecting: "Connecting to GitHub…", ok: `Shared via GitHub${sync.user ? " as " + sync.user : ""}: saved`,
              unsaved: "Unsaved changes…", saving: "Saving to GitHub…", error: "GitHub storage: " + sync.error }[sync.state];
  b.querySelector(".lbl").textContent = sync.state === "local" ? "Local" : sync.state === "readonly" || (sync.readonly && sync.state === "connecting") ? "Read-only" : "Sync";
}
window.addEventListener("beforeunload", (e) => { if (sync.state === "unsaved" || sync.state === "saving") { e.preventDefault(); e.returnValue = ""; } });
let base = null, baseP = null;
function loadBase() {
  if (!baseP) baseP = fetchBase().catch((e) => { baseP = null; throw e; });
  return baseP;
}
async function fetchBase() {
  {
    base = await fetchFirst([LIVE_DATA && LIVE_DATA + "geos.json", DATA + "geos.json"].filter(Boolean))
      .catch(() => { throw new Error("geos.json not found"); });
    base.byId = new Map(base.items.map((g) => [g.id, g]));
    const t = new Date(base.generated_at);
    const age = Math.round((Date.now() - t) / 60000);
    const stamp = $("#stamp");
    stamp.textContent = (base.fake ? "TEST · fake data · " : "") + "data " +
      t.toLocaleString("en-GB", { timeZone: "Europe/Amsterdam", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    stamp.title = `Exported ${age} min ago · last ${base.days} days`;
    stamp.classList.toggle("old", age > 60);
  }
  return base;
}
// "Source: https://…", "src: https://…", "(src: …)", "Sources …": the link(s) go to the row's sources
// (column G) and come out of the text (column F). A "Source" without a link stays as it is.
const SRC_RE = /\(?\s*\b(?:sources?|src)\b\s*[:：\-–]?\s*((?:https?:\/\/[^\s)]+[\s,;]*)+)\)?/gi;
// map links (how a geolocation was found: Google Maps, Google Earth, Yandex Maps) are proof, not sources:
// out of the text (with a "Reference(s):" in front), kept as "map ref" labels, not copied to the sheet
const MAP_RE = /(?:\b(?:references?|refs?)\b\s*[:：]?\s*)?(https?:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps|(?:www\.)?google\.[a-z.]{2,6}\/maps|maps\.google\.[a-z.]{2,6}|earth\.google\.com|(?:www\.)?yandex\.[a-z]{2,4}\/maps)[^\s)]*)/gi;
const srcCache = new Map();
function splitSources(text) {
  if (srcCache.has(text)) return srcCache.get(text);
  const urls = [], maps = [];
  let t = String(text || "").replace(MAP_RE, (m, u) => { maps.push(u.replace(/[.,;:!?)\]]+$/, "")); return " "; });
  t = t.replace(SRC_RE, (m, links) => {
    for (const u of links.match(/https?:\/\/[^\s)]+/g) || []) urls.push(u.replace(/[.,;:!?)\]]+$/, ""));
    return " ";
  });
  t = t.replace(/\(\s*\)/g, "").replace(/\s+([,.;:!?])/g, "$1").replace(/\s{2,}/g, " ").replace(/[\s:;,\-–|]+$/, "").trim();
  const r = { text: urls.length || maps.length ? t : String(text || ""), urls, maps };
  srcCache.set(text, r);
  return r;
}
// links still in the (current) text without a "Source:" in front: offered with a "move to sources" button
const bareLinks = (text) => (String(text || "").match(/https?:\/\/[^\s)]+/g) || []).map((u) => u.replace(/[.,;:!?)\]]+$/, ""));
function withoutLinks(text, urls) {
  let t = String(text || "");
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const u of urls) t = t.replace(new RegExp(`(?:\\b(?:link|url)\\s*[:：]?\\s*)?${esc(u)}`, "gi"), " ");   // also a "Link:" in front
  return t.replace(/\(\s*\)/g, "").replace(/\s+([,.;:!?])/g, "$1").replace(/\s{2,}/g, " ").replace(/[\s:;,\-–|]+$/, "").trim();
}
// "clean text": dates and coordinates (with "~", "(approximately)", a "Coordinates:/Geo:" label, a following
// "On the map") come out of the text. Timestamps like (00:13) stay: they point to the moment in the video.
// On request (button), so it can be undone.
const COORD_RE = /(?:\b(?:coordinates?|coords|geo(?:location)?|location)\s*[:：]\s*)?~?\s*-?\d{1,2}\.\d{3,}\s*[,;]\s*-?\d{1,3}\.\d{3,}(?:\s*\((?:approximately|approx\.?)\))?(?:\s+on the map\b)?/gi;
const DATE_RE = /\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}[./]\d{1,2}[./](?:\d{4}|\d{2}))\b/g;
// Posts with several geolocations often pair each coordinate with its own video timestamps, either
// right after it ("49.73, 37.59 (0:07/0:23)") or right before it ("0:28 48.56,37.66"). Every row is one
// coordinate, so for a row we keep the timestamps of *its* coordinate and drop the other coordinates
// together with their timestamps. No consistent pattern: only the coordinates go, timestamps stay.
const STAMPS = String.raw`\d{1,2}:\d{2}(?:\s*[-–/,]\s*\d{1,2}:\d{2})*`;
const STAMP_AFTER = new RegExp(String.raw`^\s*(\(\s*${STAMPS}\s*\)|${STAMPS})`);
const STAMP_BEFORE = new RegExp(String.raw`(\(\s*${STAMPS}\s*\)|${STAMPS})\s*$`);
function cleanText(text, g) {
  let t = String(text || "");
  const coords = [];
  for (const m of t.matchAll(COORD_RE)) {
    const n = /(-?\d{1,2}\.\d{3,})\s*[,;]\s*(-?\d{1,3}\.\d{3,})/.exec(m[0]);
    const start = m.index + (m[0].length - m[0].trimStart().length), end = m.index + m[0].length;
    const after = STAMP_AFTER.exec(t.slice(end)), before = STAMP_BEFORE.exec(t.slice(0, start));
    coords.push({ start, end, lat: n ? +n[1] : null, lon: n ? +n[2] : null,
                  after: after ? [end, end + after[0].length] : null,
                  before: before ? [start - before[0].length, start] : null });
  }
  const cut = coords.map((c) => [c.start, c.end]);
  if (g && coords.length > 1) {
    const mode = coords.every((c) => c.after) ? "after" : coords.every((c) => c.before) ? "before" : null;
    let own = -1, best = 0.002;   // the coordinate in the text closest to this row's geolocation
    coords.forEach((c, i) => { const d = Math.hypot(c.lat - g.lat, c.lon - g.lon); if (c.lat != null && d < best) { best = d; own = i; } });
    if (mode && own >= 0) coords.forEach((c, i) => { if (i !== own) cut.push(c[mode]); });
  }
  cut.sort((x, y) => y[0] - x[0]);
  for (const [a, b] of cut) t = t.slice(0, a) + " " + t.slice(b);
  return t.replace(DATE_RE, " ")
    .replace(/\(\s*\)/g, "").replace(/\s+([,.;:!?])/g, "$1").replace(/([,.;:])(?:\s*[,.;:])+/g, "$1")
    .replace(/\s{2,}/g, " ").replace(/^[\s,.;:\-–|]+|[\s,;:\-–|]+$/g, "").trim();
}
function withLocal(g) {
  const ed = store.get("edits")[g.id] || {};
  const auto = splitSources(g.text_orig);
  const o = { ...g, text_orig: auto.text, auto_src: auto.urls, map_refs: auto.maps, town: ed.town ?? g.town_orig, text: ed.text ?? auto.text,
              unit: store.get("units")[g.id] || "", sent: !!store.get("sent")[g.id] };
  // Front: "RU"/"UA" set by hand overrides the computed flag and becomes "Ru Position"/"Ua Position"
  o.flag_orig = g.flag_text;
  o.flag_edited = ed.flag === "RU" || ed.flag === "UA";
  if (o.flag_edited) { o.side = ed.flag; o.km = null; o.flag_text = ed.flag === "RU" ? "Ru Position" : "Ua Position"; }
  // Merging, dismissing, extra sources (all per browser). merged: {childId: parentId}
  const merged = store.get("merged");
  o.merged_into = merged[g.id] ? +merged[g.id] : null;
  o.dismissed = !!store.get("dismissed")[g.id];
  // who did it (stored with each dismiss/copy); rows hidden by the page itself (sheet match, done line) are "auto"
  o.dismissed_by = (store.get("dismissed")[g.id] || {}).by || "";
  o.sent_by = (store.get("sent")[g.id] || {}).by || "";
  o.children = Object.keys(merged).filter((k) => +merged[k] === g.id).map(Number);
  o.extra = store.get("sources")[g.id] || [];
  o.url = canonUrl(g.url);
  if (o.url !== g.url) { const [p, sh] = shortOf(o.url); o.platform = p; o.short = sh; }
  const extraAll = store.get("sources");
  const childLinks = o.children.flatMap((c) => { const k = base.byId.get(c); return k ? [k.url, ...(extraAll[c] || []), ...splitSources(k.text_orig).urls] : []; });
  o.links = [...new Set([g.url, ...o.extra, ...auto.urls, ...childLinks].map(canonUrl))];
  o.in_sheet = sheet.match.get(g.id) || null;
  // "done up to here" line (set by hand, shared): posted AND fetched up to it -> handled
  o.posted = g.iso.slice(0, 16).replace("T", " ");
  const done = doneLine();
  o.before_line = !!done && o.posted <= done.key && (!g.fetched || g.fetched <= done.key);
  // processed one way or another: "sheet" (in the sheet or copied) or "gone" (dismissed, merged, done line)
  // done when the same post is in the sheet, or the same spot (≤ 5 m, a repost); a spot further away (≤ 50 m)
  // only gets the "spot in sheet" label and stays open, it can be a new geolocation nearby
  o.status = (o.in_sheet && (o.in_sheet.kind === "post" || o.in_sheet.m <= 5)) || o.sent ? "sheet" : o.dismissed || o.merged_into || o.before_line ? "gone" : "";
  // "Nearby 0–5 m" is the same spot written with other rounding: show it as a duplicate (red)
  if (g.double === "near" && g.double_with && g.double_with.meters != null && g.double_with.meters <= 5) o.double = "same";
  o.town_edited = o.town !== o.town_orig;
  o.text_edited = o.text !== o.text_orig;
  return o;
}
// copying for the sheet always goes oldest on top, whatever order the list or the ticks are in
const oldestFirst = (a, b) => (new Date(a.iso) - new Date(b.iso)) || a.id - b.id;
// links in search: same form on both sides, so a pasted link (twitter.com/x.com/mobile., tx.me/t.me, bsky,
// with or without https:// or ?tracking) or just the post number finds the row
const linkSearch = (u) => String(u || "").toLowerCase().replace(/^https?:\/\//, "").replace(/^(www|mobile|m)\./, "")
  .replace(/^(twitter|fxtwitter|vxtwitter|fixupx)\.com\//, "x.com/").replace(/^tx\.me\//, "t.me/").replace(/^t\.me\/s\//, "t.me/")
  .replace(/[?#].*$/, "").replace(/\/+$/, "");
const searchKey = (q) => { const t = String(q || "").trim().toLowerCase(); return /^(https?:\/\/|www\.)|^[a-z0-9.-]+\.(com|me|app)\//.test(t) ? linkSearch(t) : t; };
function doneLine() { const d = store.get("meta").done; return d && d.key ? d : null; }
const keyLabel = (k) => `${k.slice(8, 10)}/${k.slice(5, 7)} ${k.slice(11)}`;
function listGeos(q) {
  let items = base.items.map(withLocal);
  if (q.doubles === "1") items = items.filter((g) => g.double);
  if (q.hide_sent === "1") {
    // To do = everything not processed yet, plus the past 24 h tinted (green: in sheet/copied, grey: dismissed/
    // merged/done line), plus rows already on screen, so nothing jumps away while you work
    const since = Date.now() - 24 * 3600e3;
    base.hidden = { sheet: items.filter((g) => g.in_sheet).length, line: items.filter((g) => !g.in_sheet && g.before_line).length };
    items = items.filter((g) => !g.status || new Date(g.iso) >= since || state.seen.has(g.id));
    base.todo = items.filter((g) => !g.status).length;
    items.sort((a, b) => (a.posted > b.posted ? -1 : a.posted < b.posted ? 1 : b.id - a.id));   // newest on top
  }
  if (q.hide_done === "1") items = items.filter((g) => !g.status);   // "Hide done": in sheet, copied, dismissed, merged, done line
  const n = searchKey(q.q);
  if (n) items = items.filter((g) => [g.text, g.original, g.town, g.short, g.units_ai.join(" "), g.unit, g.geo,
    `/p/${g.id}`, ...g.links.map(linkSearch)].join(" ").toLowerCase().includes(n));
  return { items, total: items.length, todo: base.todo };   // the list pages itself ("Show more")
}
// one cell of a pasted row: no tabs/line breaks; text with a quote mark goes in quotes (quotes doubled),
// otherwise Sheets reads a leading " as the start of a quoted cell and mangles it
const tsvCell = (v) => { const t = String(v ?? "").replace(/[\t\r\n]+/g, " "); return t.includes('"') ? '"' + t.replace(/"/g, '""') + '"' : t; };
// several links go into one cell, one per line (a quoted cell keeps its line breaks when pasted)
const tsvLinks = (l) => l.length > 1 ? '"' + l.join("\n").replace(/"/g, '""') + '"' : tsvCell(l[0]);
// OwlMapper reads Telegram through the proxy tx.me; for display, previews, the sheet and matching use t.me
const canonUrl = (u) => String(u || "").replace(/^(https?:\/\/)(?:www\.)?tx\.me\//i, "$1t.me/");
function shortOf(url) {
  try {
    const u = new URL(url), p = u.pathname.split("/").filter(Boolean);
    if (/(^|\.)tx?\.me$/.test(u.hostname)) return ["tg", p.slice(-2).join("/")];
    if (/(^|\.)(x|twitter)\.com$/.test(u.hostname)) return ["x", "@" + (p[0] || "")];
    return [u.hostname.replace(/^www\./, ""), p.length > 1 ? p[0] + "/" + p[p.length - 1] : p[0] || ""];   // e.g. channel/13625
  } catch { return ["?", url]; }
}
async function api(path, body) {
  await loadBase();
  applyManual();
  const u = new URL(path, "http://x");
  const q = Object.fromEntries(u.searchParams);
  let m;
  if (u.pathname === "/api/geos") return listGeos(q);
  if ((m = u.pathname.match(/^\/api\/geo\/(\d+)$/))) {
    const g = base.byId.get(+m[1]);
    if (!g) throw new Error("not in the exported data (older than " + base.days + " days?)");
    return withLocal(g);
  }
  if (u.pathname === "/api/units") return { units: base.units || [] };
  if (u.pathname === "/api/frontline") return { line: base.frontline || [] };
  if (u.pathname === "/api/edit") {
    const g = base.byId.get(+body.id), e = store.get("edits"), val = String(body.value ?? "").trim();
    const cur = e[body.id] || {};
    // flag: an explicit RU/UA is always kept (also when it equals the computed one: it counts as checked)
    const orig = g && (body.field === "text" ? splitSources(g.text_orig).text : g[body.field + "_orig"]);
    const same = body.field === "flag" ? !val : (g && val === orig);
    if (same) delete cur[body.field]; else cur[body.field] = val;
    if (Object.keys(cur).length) e[body.id] = cur; else delete e[body.id];
    store.set("edits", e);
    return { ok: true };
  }
  if (u.pathname === "/api/unit") {
    const s = store.get("units");
    if (body.unit) s[body.id] = body.unit; else delete s[body.id];
    store.set("units", s);
    return { ok: true };
  }
  if (u.pathname === "/api/merge") {
    // the oldest post becomes the row that stays; the others (and anything merged into them) go into it
    const m = store.get("merged");
    const ids = [...new Set(body.ids.map((id) => +(m[id] || id)))].filter((id) => base.byId.has(id));
    if (ids.length < 2) throw new Error("pick at least two different rows");
    ids.sort((a, b) => Date.parse(base.byId.get(a).iso) - Date.parse(base.byId.get(b).iso));
    const keep = ids[0];
    for (const id of ids.slice(1)) {
      m[id] = keep;
      for (const k of Object.keys(m)) if (+m[k] === id) m[k] = keep;
    }
    delete m[keep];
    store.set("merged", m);
    return { ok: true, keep, merged: ids.length - 1 };
  }
  if (u.pathname === "/api/unmergeall") {
    // split all rows merged into this one; a text chosen during the merge goes back to the row's own text
    const m = store.get("merged");
    for (const k of Object.keys(m)) if (+m[k] === +body.id) delete m[k];
    store.set("merged", m);
    const e = store.get("edits"), cur = e[body.id];
    if (cur && cur.merge_text) {
      if (cur.merge_prev != null) cur.text = cur.merge_prev; else delete cur.text;   // the text from before the merge
      delete cur.merge_text; delete cur.merge_prev;
      if (!Object.keys(cur).length) delete e[body.id]; store.set("edits", e);
    }
    return { ok: true };
  }
  if (u.pathname === "/api/mergetext") {
    // the text chosen in the merge window becomes the kept row's text (marked, so undo can put it back)
    const e = store.get("edits"), cur = e[body.id] || {};
    if (body.text == null) { if (cur.merge_text) { delete cur.text; delete cur.merge_text; } }
    else { if (!cur.merge_text && cur.text != null) cur.merge_prev = cur.text; cur.text = body.text; cur.merge_text = true; }
    if (Object.keys(cur).length) e[body.id] = cur; else delete e[body.id];
    store.set("edits", e);
    return { ok: true };
  }
  if (u.pathname === "/api/unmerge") {
    const m = store.get("merged"); delete m[body.id]; store.set("merged", m);
    return { ok: true };
  }
  if (u.pathname === "/api/dismiss") {
    const d = store.get("dismissed"), at = new Date().toISOString();
    body.ids.forEach((id) => (body.undo ? delete d[id] : (d[id] = { at, by: whoAmI() })));
    store.set("dismissed", d);
    return { ok: true, n: body.ids.length };
  }
  if (u.pathname === "/api/source") {
    const src = store.get("sources"), list = src[body.id] || [];
    if (body.remove) src[body.id] = list.filter((x) => x !== body.remove);
    else {
      const url = String(body.url || "").trim();
      if (!/^https?:\/\/\S+\.\S+/.test(url)) throw new Error("not a link (must start with http:// or https://)");
      if (!list.includes(url)) src[body.id] = [...list, url];
    }
    if (!(src[body.id] || []).length) delete src[body.id];
    store.set("sources", src);
    return { ok: true };
  }
  if (u.pathname === "/api/send") {
    const geos = body.ids.map((id) => base.byId.get(+id)).filter(Boolean).map(withLocal).sort(oldestFirst);   // sheet order: oldest on top
    // production sheet columns A–L: date, time, location, geo, flag, text, link(s), H empty, I layer "C",
    // J who checked it, K comment (empty), L unit
    const who = (sheet.cfg && sheet.cfg.name) || "";
    const tsv = geos.map((g) => [...[g.date, g.time, g.town, g.geo, g.flag_text, g.text].map(tsvCell), tsvLinks(g.links),
      "", "C", tsvCell(who), "", tsvCell(g.unit)].join("\t")).join("\n");
    await navigator.clipboard.writeText(tsv);
    const s = store.get("sent"), at = new Date().toISOString();
    geos.forEach((g) => (s[g.id] = { at, by: whoAmI() }));
    store.set("sent", s);
    return { ok: true, sent: geos.length };
  }
  throw new Error("unknown " + u.pathname);
}
function toast(msg, err) {
  const t = $("#toast"); t.textContent = msg; t.className = "toast" + (err ? " err" : ""); t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 3500);
}

// ---- map --------------------------------------------------------------------------------
const map = L.map("map", { zoomControl: true }).setView([48.6, 36.5], 6);
// Basemaps that work without an API key (CARTO now asks for one outside localhost).
const ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services/";
const bases = {
  "Dark": L.layerGroup([
    L.tileLayer(ESRI + "Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}", { maxZoom: 16, attribution: "Tiles &copy; Esri" }),
    L.tileLayer(ESRI + "Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}", { maxZoom: 16 }),
  ]),
  "Satellite": L.layerGroup([
    L.tileLayer(ESRI + "World_Imagery/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, attribution: "Imagery &copy; Esri, Maxar, Earthstar Geographics" }),
    L.tileLayer(ESRI + "Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19 }),
  ]),
  "Streets": L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }),
};
let baseName = "Dark";
try { if (bases[localStorage.getItem("owl.base")]) baseName = localStorage.getItem("owl.base"); } catch {}
bases[baseName].addTo(map);
L.control.layers(bases, null, { position: "topright" }).addTo(map);
map.on("baselayerchange", (e) => { try { localStorage.setItem("owl.base", e.name); } catch {} });
const pins = L.layerGroup().addTo(map);
api("/api/frontline").then((d) => d.line.length && L.polyline(d.line, { color: "#e8743b", weight: 2, dashArray: "6 5" }).addTo(map)).catch(() => {});

const dotRenderer = L.canvas({ padding: 0.5 });
const pinById = new Map();
const dotStyle = (g, sel) => ({ radius: sel ? 8 : 4, weight: sel ? 3 : 1, color: sel ? "#fff" : "#0b0e12",
  fillColor: g.side === "RU" ? "#e8743b" : g.side === "UA" ? "#4a90e2" : "#9aa4b2", fillOpacity: 0.9 });
const pinIcon = (g, i, sel) => L.divIcon({ className: "", iconSize: sel ? [34, 34] : [26, 26],
  html: `<div class="pin${g.status ? " st-" + g.status : g.double === "same" ? " same" : ""}${sel ? " sel" : ""}">${i + 1}</div>` });
function drawPins() {
  pins.clearLayers(); pinById.clear();
  if (state.view === "sheet") {   // up to ~2,000 sheet rows: light dots on a canvas instead of numbered pins
    state.items.forEach((g) => {
      const m = L.circleMarker([g.lat, g.lon], { renderer: dotRenderer, ...dotStyle(g, g.id === state.selected) })
        .bindTooltip(`${g.date} ${g.time} · ${g.town}`).on("click", () => select(g.id, true)).addTo(pins);
      pinById.set(g.id, { m, g });
    });
    return;
  }
  shownItems().forEach((g, i) => {
    const sel = g.id === state.selected;
    const m = L.marker([g.lat, g.lon], { icon: pinIcon(g, i, sel), zIndexOffset: sel ? 1000 : 0, title: `${i + 1}: ${g.town}` })
      .on("click", () => select(g.id, true)).addTo(pins);
    pinById.set(g.id, { m, g, i });
  });
}
function updatePin(id) {
  const p = pinById.get(id); if (!p) return;
  const sel = id === state.selected;
  if (p.m.setStyle) p.m.setStyle(dotStyle(p.g, sel));
  else { p.m.setIcon(pinIcon(p.g, p.i, sel)); p.m.setZIndexOffset(sel ? 1000 : 0); }
}

// ---- friend's UA Control Map viewer, embedded ---------------------------------------------
// The viewer reads its #d=<day>&map=<zoom>/<lat>/<lon> only when it loads, so moving it to another
// spot means reloading the frame (the ?v= counter forces that). The red ring marks the centre = the spot.
const VIEWER = "https://foosint.github.io/uacontrolmap-viewer/";
const VIEWER_ZOOM = 8;  // zoom level when an item is clicked
let mapMode = "pins", owlAt = null, owlN = 0;   // Pins by default; the last choice is remembered
try { if (localStorage.getItem("owl.mapmode") === "owl") mapMode = "owl"; } catch {}
// The ring is an overlay at the frame's centre, not part of the viewer. While a spot is shown, a
// see-through shield lies over the viewer: scrolling and clicking the ring zoom by reloading the viewer
// centred on the spot, so the ring stays right. "Explore map" lifts the shield (the ring hides, because
// dragging moves the map under it); "Back to spot" puts it back.
let owlZoom = VIEWER_ZOOM;
const findGeo = (id) => state.items.find((x) => x.id === id) || (base && base.byId.get(id));
// A new iframe element per move: the old map is thrown away completely (navigating the same frame kept
// old copies in the browser's history). In Pins mode the frame is emptied, so the viewer uses no memory.
function setFrame(url) {
  const old = $("#owlframe"), f = document.createElement("iframe");
  f.id = "owlframe"; f.title = "UA Control Map viewer"; f.allow = "fullscreen";
  if (url) f.src = url;
  old.replaceWith(f);
}
function owlGo(g, force) {
  if (!g || (owlAt === g.id && !force)) return;
  if (owlAt !== g.id) owlZoom = VIEWER_ZOOM;
  owlAt = g.id;
  const day = new URLSearchParams(g.viewer_url.split("#")[1]).get("d");
  setFrame(`${VIEWER}?v=${++owlN}#d=${day}&map=${owlZoom}/${g.lat.toFixed(4)}/${g.lon.toFixed(4)}`);
  $(".mapwrap").classList.add("has-sel");
  $(".mapwrap").classList.remove("moved");
  $("#owlzoom").textContent = "z" + owlZoom;
}
function owlZoomBy(n) {
  const z = Math.max(3, Math.min(17, owlZoom + n));
  if (z === owlZoom) return;
  owlZoom = z;
  owlGo(findGeo(owlAt), true);
}
let wheelAcc = 0, wheelT;
$("#owlshield").addEventListener("wheel", (e) => {
  e.preventDefault();
  wheelAcc += e.deltaY < 0 ? 1 : -1;
  $("#owlzoom").textContent = "z" + Math.max(3, Math.min(17, owlZoom + wheelAcc));
  clearTimeout(wheelT);
  wheelT = setTimeout(() => { const n = wheelAcc; wheelAcc = 0; owlZoomBy(n); }, 350);
}, { passive: false });
$("#owlshield").addEventListener("dblclick", () => owlZoomBy(2));
$("#owlring").addEventListener("click", () => owlZoomBy(2));
$("#owlin").addEventListener("click", () => owlZoomBy(1));
$("#owlout").addEventListener("click", () => owlZoomBy(-1));
$("#owlexplore").addEventListener("click", () => $(".mapwrap").classList.add("moved"));
$("#owlback").addEventListener("click", () => owlGo(findGeo(owlAt), true));
function setMapMode(m) {
  mapMode = m;
  try { localStorage.setItem("owl.mapmode", m); } catch {}
  $(".mapwrap").classList.toggle("mode-owl", m === "owl");
  document.querySelectorAll("#mapmode button").forEach((b) => b.classList.toggle("on", b.dataset.v === m));
  if (m === "pins") { setFrame(null); owlAt = null; $(".mapwrap").classList.remove("has-sel"); drawPins(); setTimeout(() => map.invalidateSize(), 0); }
  else { const g = state.items.find((x) => x.id === state.selected); if (g) owlGo(g); else if (!$("#owlframe").src) setFrame(VIEWER); }
}
$("#mapmode").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) setMapMode(b.dataset.v); });

// ---- list -------------------------------------------------------------------------------
function srcExtra(g) {
  const link = (url, rm) => { const [p, sh] = shortOf(url); return `<span class="xsrc"><a href="${esc(url)}" target="_blank" rel="noopener"><span class="plat">${esc(p)}</span>${esc(sh)}</a>${rm}</span>`; };
  const extraAll = store.get("sources");
  const kids = g.children.map((c) => { const k = base.byId.get(c); if (!k) return "";
    const more = [...(extraAll[c] || []), ...splitSources(k.text_orig).urls].map(canonUrl).filter((u) => u !== canonUrl(k.url));
    return link(canonUrl(k.url), `<button type="button" class="x" data-unmerge="${c}" title="Unmerge /p/${c}">×</button>`)
      + more.map((u) => link(u, `<span class="muted small" title="Source of merged row /p/${c}">/p/${c}</span>`)).join(""); }).join("");
  const extra = g.extra.map((u) => link(u, `<button type="button" class="x" data-rmsrc="${esc(u)}" title="Remove this source">×</button>`)).join("");
  const fromText = (g.auto_src || []).filter((u) => canonUrl(u) !== g.url).map((u) => link(canonUrl(u), `<span class="muted small" title="Taken from the text">text</span>`)).join("");
  const ed = state.editing;
  const add = ed && ed.id === g.id && ed.field === "src"
    ? `<label><span class="sr">Add source link</span><input class="edit-in src-in" data-edit="src" placeholder="https://…"></label>`
    : `<button type="button" class="chipbtn" data-addsrc title="Add another source link">+ source</button>`;
  return kids + extra + fromText + add;
}
function rowHtml(g) {
  const cls = ["grid", "row", g.status ? "st-" + g.status : "", g.in_sheet && g.in_sheet.kind === "post" ? "insheet" : "", g.status ? "" : g.double, g.id === state.selected ? "sel" : ""].join(" ");
  const ed = state.editing;
  const town = ed && ed.id === g.id && ed.field === "town"
    ? `<label><span class="sr">Edit town</span><input class="edit-in" data-edit="town" value="${esc(g.town)}"></label>`
    : `<span class="townrow"><span class="town" data-dbl="town" title="${esc(g.town)} · double-click to edit">${esc(g.town) || '<span class="muted">—</span>'}</span>${g.town_edited ? '<span class="chip edited">edited</span>' : ""}</span>`;
  const text = ed && ed.id === g.id && ed.field === "text"
    ? `<label><span class="sr">Edit text</span><textarea class="edit-in" rows="3" data-edit="text">${esc(g.text)}</textarea></label><span class="hint">Enter saves · Shift+Enter new line · Esc cancels</span>`
    : `<span class="txt" data-dbl="text" title="Double-click to edit">${esc(g.text)}</span>`;
  const dbl = g.double === "same" ? `<span class="chip same">Duplicate with ${rowRef(g.double_with)}</span>`
    : g.double === "near" ? `<span class="chip near">Nearby ${g.double_with.meters} m · ${rowRef(g.double_with)}</span>` : "";
  const tools = g.status !== "sheet";   // in the sheet or copied: nothing left to do, so no buttons
  const mergeBtn = tools && g.double_with && !g.merged_into ? ` <button type="button" class="chipbtn" data-mergewith="${g.double_with.id}" title="Merge these two rows into one">merge</button>` : "";
  const dbl2 = dbl ? dbl.replace(/<\/span>$/, mergeBtn + "</span>") : "";
  const inSheet = g.in_sheet ? `<span class="chip ${g.in_sheet.kind === "post" ? "insheet" : "spotsheet"}" data-sheetrow="${g.in_sheet.row}" role="button" tabindex="0" title="${esc(g.in_sheet.how)} · ${g.in_sheet.srow ? "sheet row " + g.in_sheet.srow + ": " : ""}${esc(g.in_sheet.date)} ${esc(g.in_sheet.time)}${g.in_sheet.town ? " · " + esc(g.in_sheet.town) : ""} · click to show it">${g.sent || g.status !== "sheet" ? "" : '<span class="auto" title="Found automatically: nobody marked this row">auto</span> '}${g.in_sheet.kind === "post" ? "sheet" : "spot in sheet"}${g.in_sheet.emergency ? " (emergency read)" : ""}${g.in_sheet.srow ? " row " + g.in_sheet.srow : " · " + esc(g.in_sheet.date) + " " + esc(g.in_sheet.time)}</span>` : "";
  const line = !g.in_sheet && g.before_line && !g.sent && !g.dismissed && !g.merged_into
    ? `<span class="chip sent" title="Posted and fetched up to the 'done up to here' line${doneLine() && doneLine().by ? ", set by " + esc(doneLine().by) : ""}"><span class="auto">auto</span> done line</span>` : "";
  const manualChip = g.manual ? `<span class="chip lang" title="Added by hand${g.by ? " by " + esc(g.by) : ""}">added by hand · <button type="button" class="chipbtn" data-rmmanual title="Remove this row">remove</button></span>` : "";
  const mergedChip = g.children.length && !g.merged_into
    ? `<span class="chip sent">merged ${g.children.length + 1} · <button type="button" class="chipbtn" data-unmergeall title="Split the merged rows again">undo</button></span>` : "";
  const status = g.merged_into ? `<span class="chip sent">merged into ${numOf(g.merged_into) ? rowRef({ id: g.merged_into }) : `<a href="#/p/${g.merged_into}" data-open="${g.merged_into}">/p/${g.merged_into}</a>`} · <button type="button" class="chipbtn" data-unmerge="${g.id}">undo</button></span>`
    : g.dismissed ? `<span class="chip sent">dismissed${g.dismissed_by ? " by " + esc(g.dismissed_by) : ""} · <button type="button" class="chipbtn" data-restore="${g.id}">restore</button></span>` : "";
  const units = g.units_ai.map((u) => `<span class="chip unit">${esc(u)}</span>`).join("");
  const opts = ['<option value="">—</option>'].concat(state.units.map((u) => `<option${u === g.unit ? " selected" : ""}>${esc(u)}</option>`)).join("");
  return `<div class="${cls}" data-id="${g.id}">
    <div class="when"><span class="tickrow"><label><span class="sr">Select</span><input type="checkbox" data-check ${state.checked.has(g.id) ? "checked" : g.status ? `class="locked" title="${g.status === "sheet" ? "Already in the sheet or copied" : "Dismissed, merged or done"} · double-click to tick it anyway"` : ""}></label>${numOf(g.id) ? `<span class="num${g.status ? " st-" + g.status : g.double === "same" ? " same" : ""}" title="Number on the map">${numOf(g.id)}</span>` : ""}</span><span class="td"><span>${g.time}</span><span class="d">${g.date}</span></span></div>
    <div class="where">${town}<button type="button" class="geocopy" data-copy="${esc(g.geo)}" title="Copy ${esc(g.geo)}"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg>copy geo</button></div>
    <div class="frontcell${g.flag_edited ? " set" : ""}">${flagHtml(g)}${g.id !== state.selected || !tools ? "" : `<span class="setpos" role="group" aria-label="Set position">${["RU", "UA"].map((p) =>
      `<button type="button" data-pos="${p}" class="${p}${g.flag_edited && g.side === p ? " on" : ""}" title="${g.flag_edited && g.side === p ? "Undo: back to " + esc(g.flag_orig) : "Set to " + (p === "RU" ? "Ru" : "Ua") + " Position"}">${p}</button>`).join("")}</span>`}</div>
    <div class="textcell">${text}<div class="chips">${manualChip}${inSheet}${line}${mergedChip}${status}${dbl2}${units}<span class="chip lang">${esc(g.lang || "?")}${g.lang && g.lang !== "en" ? " → en" : ""}</span>${(g.map_refs || []).map((u) => `<a class="chip lang mapref" href="${esc(u)}" target="_blank" rel="noopener" title="How the spot was found (not copied to the sheet): ${esc(u)}">map ref ↗</a>`).join("")}${tools && cleanText(g.text, g) !== g.text ? `<button type="button" class="chipbtn dismiss" data-cleantext title="Take dates and coordinates out of the text">clean text</button>` : ""}${tools && g.text_edited ? `<button type="button" class="chipbtn dismiss" data-resettext title="Back to the original text">reset text</button>` : ""}${tools && bareLinks(g.text).length ? `<button type="button" class="chipbtn dismiss" data-movelinks title="Move ${esc(bareLinks(g.text).join(" "))} from the text to the sources">link → source</button>` : ""}${g.auto_src && g.auto_src.length ? `<span class="chip lang" title="Moved from the text to the sources automatically: ${esc(g.auto_src.join(" "))}">link moved</span>` : ""}${g.text_edited ? '<span class="chip edited">edited</span>' : ""}${g.sent ? `<span class="chip sent">copied${g.sent_by ? " by " + esc(g.sent_by) : ""}</span>` : ""}${tools ? `<button type="button" class="pencil" data-pencil aria-label="Edit text" title="Edit text"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4z"/></svg></button>` : ""}${state.view === "todo" && g.id === state.selected ? `<button type="button" class="chipbtn dismiss" data-doneline="${g.id}" title="Everything up to and including this row counts as done">done up to here</button>` : ""}${!tools || g.dismissed || g.merged_into ? "" : `<button type="button" class="chipbtn dismiss" data-dismiss="${g.id}" title="Dismiss: leave this row out">dismiss</button>`}</div></div>
    <label><span class="sr">Unit</span><select class="unitsel${g.unit ? " set" : ""}" data-unit>${opts}</select></label>
    <div class="src"><a class="post" href="${esc(g.url)}" target="_blank" rel="noopener" title="Click: show here · Cmd+click: new tab"><span class="plat">${esc(g.platform)}</span><span class="short">${esc(g.short)}</span></a><a class="plink" href="#/p/${g.id}" data-open="${g.id}">/p/${g.id}</a>${srcExtra(g)}</div>
  </div>`;
}

const PAGE = 150;
state.limit = PAGE;
const shownItems = () => state.view === "sheet" ? state.items : state.items.slice(0, state.limit);
// the number a row has on the map (#1 = first row of the list); cached until the list changes
let numCache = { items: null, limit: 0, map: new Map() };
function numOf(id) {
  if (state.view === "sheet") return 0;
  if (numCache.items !== state.items || numCache.limit !== state.limit)
    numCache = { items: state.items, limit: state.limit, map: new Map(shownItems().map((g, i) => [g.id, i + 1])) };
  return numCache.map.get(id) || 0;
}
// "#17" link to another row; when it isn't in the list: its time, channel and where it went
// (in the sheet, copied, dismissed, merged, done line, or further down past "Show more")
function rowWhere(id) {
  const b = base && base.byId && base.byId.get(id); if (!b) return "";
  const o = withLocal(b);
  if (o.merged_into) return numOf(o.merged_into) ? "merged into #" + numOf(o.merged_into) : "merged";
  if (o.in_sheet) return { text: (o.in_sheet.kind === "post" ? "sheet" : "spot in sheet") + (o.in_sheet.srow ? " row " + o.in_sheet.srow : ""), row: o.in_sheet.row };
  if (o.sent) return "copied" + (o.sent_by ? " by " + o.sent_by : "");
  if (o.dismissed) return "dismissed" + (o.dismissed_by ? " by " + o.dismissed_by : "");
  if (o.before_line) return "auto done line";
  return state.view === "todo" ? "further down" : "";
}
function rowRef(w) {
  const n = numOf(w.id);
  if (n) return `<a href="#/p/${w.id}" data-open="${w.id}" title="${esc(w.time)} · ${esc(w.short || "")} · click to open">#${n}</a>`;
  const where = rowWhere(w.id);
  return `<a href="#/p/${w.id}" data-open="${w.id}" title="Click to open /p/${w.id}">${esc(w.date ? w.date + " " : "")}${esc(w.time || "/p/" + w.id)}${w.short ? " · " + esc(w.short) : ""}</a>${!where ? "" : where.row ? ` <b class="where-to" data-sheetrow="${where.row}" role="button" tabindex="0" title="Show this sheet row">${esc(where.text)}</b>` : ` <b class="where-to">${esc(where)}</b>`}`;
}
function rowFor(g) { return g.sheet ? sheetRowHtml(g) : rowHtml(g); }
function rerenderRow(id) {
  const el = document.querySelector(`.row[data-id="${id}"]`), g = state.items.find((x) => x.id === id);
  if (el && g) el.outerHTML = rowFor(g);
}
function render() {
  const empty = state.view === "sheet"
    ? (sheet.error ? "Could not read the sheet: " + esc(sheet.error) : state.q ? "No sheet rows match." : sheet.loading ? "Reading the sheet…" : "No copy of the sheet yet: Sheet button (top right) → Refresh from Google.")
    : state.hideDone && !state.q ? "Nothing open. Everything here is done; switch off \u201cHide done\u201d to see it." : state.view === "archive" || state.doubles || state.q ? "No geolocations for these filters." : "Nothing left to process. Archive shows everything, also what's already in the sheet.";
  const shown = state.view === "sheet" ? state.items.slice(0, state.limit) : shownItems();
  const more = state.items.length - shown.length;
  $("#rows").innerHTML = state.items.length ? shown.map(rowFor).join("") +
      (more > 0 ? `<button type="button" class="btn more" id="morebtn">Show ${Math.min(PAGE, more)} more (${more} left)</button>` : "")
    : `<p class="muted" style="padding:24px 20px">${empty}</p>`;
  const n = state.checked.size;
  $("#selcount").textContent = n ? `${n} row${n === 1 ? "" : "s"} selected` : "No rows selected";
  $("#sendbtn").disabled = !n;
  const open = openIds();
  $("#sendallbtn").disabled = !open.length;
  $("#sendallbtn").textContent = open.length ? `Copy all (${open.length})` : "Copy all";
  $("#mergebtn").disabled = n < 2;
  $("#dismissbtn").disabled = !n;
  drawPins();
  const el = state.editing && document.querySelector(`.row[data-id="${state.editing.id}"] [data-edit]`);
  if (el) { el.focus(); if (el.setSelectionRange) el.setSelectionRange(el.value.length, el.value.length); }
}

function doneChip() {
  const el = $("#donechip"), d = doneLine();
  el.hidden = true;   // replaced by the "Hide done" filter; the line itself still counts (shown as "auto done line")
  const st = $("#startbtn");
  st.hidden = true;
  if (!st.hidden) { st.textContent = `Start from newest sheet row (${keyLabel(sheet.lastKey)})`; st.title = "Set the 'done up to here' line to the newest row in the sheet: older rows count as handled (skipped or in the sheet); posts fetched after it still show."; }
  if (d) { el.querySelector(".t").textContent = `Done up to ${keyLabel(d.key)}`; el.title = `Set${d.by ? " by " + d.by : ""}${d.at ? " on " + new Date(d.at).toLocaleString("en-GB", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : ""}. Rows posted (and fetched) up to then are out of To do.`; }
}
$("#startbtn").addEventListener("click", () => {
  if (!sheet.lastKey) return;
  const meta = store.get("meta"); meta.done = { key: sheet.lastKey, by: whoAmI(), at: new Date().toISOString(), from: "newest sheet row" }; store.set("meta", meta);
  toast(`Done up to ${keyLabel(sheet.lastKey)} (newest sheet row)`); load();
});
$("#donechip").addEventListener("click", (e) => {
  if (!e.target.closest(".x")) return;
  const meta = store.get("meta"); delete meta.done; store.set("meta", meta);
  toast("Done line removed"); load();
});
let booted = false;   // the list is drawn only once sheet + shared decisions are in (no unfiltered flash)
async function load() {
  if (!booted) return;
  // To do: rows still to process (not copied yet). Archive: everything in the export.
  // Sheet: the production sheet's current-layer rows (column I = C), read-only.
  if (state.view === "sheet") {
    const n = searchKey(state.q);
    const all = sheet.rows.map(sheetItem).filter(Boolean).reverse();   // newest first
    state.items = n ? all.filter((g) => g.search.includes(n)) : all;
    $("#count").textContent = `${state.items.length} in sheet (C)`;
    return render();
  }
  const p = new URLSearchParams({ doubles: state.doubles ? 1 : 0, hide_sent: state.view === "todo" ? 1 : 0, hide_done: state.hideDone ? 1 : 0, q: state.q });
  try {
    const d = await api("/api/geos?" + p);
    state.items = d.items;
    if (state.view === "todo") d.items.forEach((g) => state.seen.add(g.id));
    $("#count").textContent = state.view === "archive" ? `${d.total} geolocations` : `${d.todo} to process`;
    const h = base.hidden || {};
    $("#count").title = state.view === "todo"
      ? `Newest on top (copying puts the oldest on top). Rows done more than 24 h ago are left out (${h.sheet || 0} in the sheet, ${h.line || 0} up to the "done" line in total); green = in sheet/copied, grey = dismissed/merged/done. Archive shows them all.` : "";
    doneChip();
    render();
  } catch (e) { toast("Could not load: " + e.message, true); }
}

let detailOpen = null;   // {id, showPost} while the right-hand panel is open
function select(id, scroll) {
  // panel open on another row: the panel follows the selection (same kind: post preview or details)
  if (detailOpen && detailOpen.id !== id && state.items.some((x) => x.id === id && !x.sheet)) {
    openDetail(id, true, detailOpen.showPost);
    if (scroll) document.querySelector(`.row[data-id="${id}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    return;
  }
  const prev = state.selected;
  state.selected = id;
  if (state.editing) render();
  else { rerenderRow(prev); rerenderRow(id); updatePin(prev); updatePin(id); }
  const g = state.items.find((x) => x.id === id);
  if (g) map.flyTo([g.lat, g.lon], Math.max(map.getZoom(), 10), { duration: 0.6 });
  if (g && mapMode === "owl") owlGo(g);
  if (scroll) document.querySelector(`.row[data-id="${id}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

async function saveEdit(id, field, value) {
  state.editing = null;
  if (field === "src" && !value.trim()) return render();
  try { await api(field === "src" ? "/api/source" : "/api/edit", field === "src" ? { id, url: value } : { id, field, value }); } catch (e) { toast("Not saved: " + e.message, true); }
  await load();
}

// list events (delegated)
const rows = $("#rows");
rows.addEventListener("click", (e) => {
  const row = e.target.closest(".row"); if (!row) return;
  const id = +row.dataset.id;
  const open = e.target.closest("[data-open]");
  if (open) { e.preventDefault(); return openDetail(+open.dataset.open, true); }
  const post = e.target.closest("a.post");
  if (post && !(e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1)) { e.preventDefault(); return openDetail(id, true, true); }
  // merged / extra source links: X and Telegram posts show in the panel too (Cmd+click = new tab)
  const xs = e.target.closest(".xsrc a");
  if (xs && postRef({ url: xs.href }) && !(e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1)) { e.preventDefault(); return openDetail(id, true, true, xs.href); }
  if (e.target.closest("[data-cleantext]")) {
    const g = state.items.find((x) => x.id === id);
    return api("/api/edit", { id, field: "text", value: cleanText(g.text, g) }).then(load).catch((err) => toast(err.message, true));
  }
  if (e.target.closest("[data-resettext]")) {
    const g = state.items.find((x) => x.id === id);
    return api("/api/edit", { id, field: "text", value: g.text_orig }).then(load).catch((err) => toast(err.message, true));
  }
  if (e.target.closest("[data-movelinks]")) {
    const g = state.items.find((x) => x.id === id), urls = bareLinks(g.text);
    return (async () => {
      for (const u of urls) await api("/api/source", { id, url: u });
      await api("/api/edit", { id, field: "text", value: withoutLinks(g.text, urls) });
      toast(`${urls.length} link${urls.length === 1 ? "" : "s"} moved to the sources`);
      load();
    })().catch((err) => toast(err.message, true));
  }
  const dl = e.target.closest("[data-doneline]");
  if (dl) {
    const g = state.items.find((x) => x.id === id);
    const n = state.items.filter((x) => x.posted <= g.posted).length;
    const meta = store.get("meta"); meta.done = { key: g.posted, by: whoAmI(), at: new Date().toISOString() }; store.set("meta", meta);
    toast(`Done up to ${keyLabel(g.posted)}: ${n} row${n === 1 ? "" : "s"} out of To do`);
    state.selected = null; return load();
  }
  const sr = e.target.closest("[data-sheetrow]");
  if (sr) return showSheetRow(+sr.dataset.sheetrow);
  const cp = e.target.closest("[data-copy]");
  if (cp) { navigator.clipboard.writeText(cp.dataset.copy).then(() => toast("Copied " + cp.dataset.copy), () => toast("Copy failed", true)); return; }
  const act = (path, body, msg) => api(path, body).then((r) => { if (msg) toast(msg(r)); return load(); }).catch((err) => toast(err.message, true));
  let t;
  if ((t = e.target.closest("[data-mergewith]"))) return openMerge([id, +t.dataset.mergewith]);
  if (e.target.closest("[data-rmmanual]")) { const man = store.get("manual"); delete man[id]; store.set("manual", man); applyManual(); toast("Row removed"); return load(); }
  if (e.target.closest("[data-unmergeall]")) return act("/api/unmergeall", { id }, () => "Merge undone");
  if ((t = e.target.closest("[data-unmerge]"))) return act("/api/unmerge", { id: +t.dataset.unmerge }, () => "Unmerged");
  if ((t = e.target.closest("[data-dismiss]"))) return act("/api/dismiss", { ids: [id] }, () => "Dismissed (Archive shows it)");
  if ((t = e.target.closest("[data-restore]"))) return act("/api/dismiss", { ids: [id], undo: true }, () => "Restored");
  if ((t = e.target.closest("[data-rmsrc]"))) return act("/api/source", { id, remove: t.dataset.rmsrc });
  if (e.target.closest("[data-addsrc]")) { state.editing = { id, field: "src" }; return render(); }
  const pos = e.target.closest("[data-pos]");
  if (pos) {
    const g = state.items.find((x) => x.id === id);
    const val = g && g.flag_edited && g.side === pos.dataset.pos ? "" : pos.dataset.pos;
    return api("/api/edit", { id, field: "flag", value: val }).then(load).catch((err) => toast("Not saved: " + err.message, true));
  }
  if (e.target.closest("[data-pencil]")) { state.editing = { id, field: "text" }; return render(); }
  if (e.target.closest("a, input, select, textarea, label")) return;
  if (state.selected !== id) select(id, false);
});
// rows already copied/in the sheet or dismissed: the tick box is greyed out; a double-click ticks it anyway
rows.addEventListener("click", (e) => { if (e.target.matches("[data-check].locked")) e.preventDefault(); }, true);
rows.addEventListener("dblclick", (e) => {
  if (e.target.matches("[data-check].locked")) { state.checked.add(+e.target.closest(".row").dataset.id); return render(); }
  const t = e.target.closest("[data-dbl]"); if (!t) return;
  state.editing = { id: +t.closest(".row").dataset.id, field: t.dataset.dbl };
  render();
});
rows.addEventListener("change", async (e) => {
  const row = e.target.closest(".row"); if (!row) return;
  const id = +row.dataset.id;
  if (e.target.matches("[data-check]")) {
    e.target.checked ? state.checked.add(id) : state.checked.delete(id);
    return render();
  }
  if (e.target.matches("[data-unit]")) {
    try { await api("/api/unit", { id, unit: e.target.value }); } catch (err) { toast("Not saved: " + err.message, true); }
    const g = state.items.find((x) => x.id === id); if (g) g.unit = e.target.value;
    e.target.classList.toggle("set", !!e.target.value);
  }
});
rows.addEventListener("keydown", (e) => {
  const el = e.target.closest("[data-edit]"); if (!el) return;
  if (e.key === "Escape") { state.editing = null; render(); }
  else if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); el.blur(); }
});
rows.addEventListener("focusout", (e) => {
  const el = e.target.closest("[data-edit]"); if (!el || !state.editing) return;
  saveEdit(+el.closest(".row").dataset.id, el.dataset.edit, el.value);
});

// filters
$("#rows").addEventListener("click", (e) => { if (e.target.closest("#morebtn")) { state.limit += PAGE; render(); } });
$("#hidedone").setAttribute("aria-pressed", state.hideDone);
$("#hidedone").addEventListener("click", () => {
  state.limit = PAGE; state.hideDone = !state.hideDone; $("#hidedone").setAttribute("aria-pressed", state.hideDone);
  try { localStorage.setItem("owl.hidedone", state.hideDone ? "1" : "0"); } catch {}
  load();
});
$("#doubles").addEventListener("click", () => { state.limit = PAGE; state.doubles = !state.doubles; $("#doubles").setAttribute("aria-pressed", state.doubles); load(); });
$("#view").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  $("#view").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
  state.view = b.dataset.v; state.checked.clear(); state.selected = null; state.limit = PAGE;
  $("#doubles").disabled = state.view === "sheet";
  $("#hidedone").disabled = state.view === "sheet";
  load();
});
let qt; $("#q").addEventListener("input", (e) => { clearTimeout(qt); qt = setTimeout(() => { state.q = e.target.value; state.limit = PAGE; load(); }, 250); });

// ---- detail (short link /p/<id>) -----------------------------------------------------------
// ---- post previews ------------------------------------------------------------------------
// Same approach as the UA Control Map viewer: Telegram's official widget; for X the official
// widget first (often blocked by ad/tracking blockers), else a card built from the FxTwitter API.
// Post text is only ever inserted with textContent.
const TG_RE = /^https?:\/\/(?:www\.)?tx?\.me\/(?:s\/)?([A-Za-z0-9_]{4,64})\/(\d{1,12})(?:[/?#]|$)/i;
const X_RE = /^https?:\/\/(?:www\.|mobile\.)?(?:x\.com|twitter\.com)\/(?:i\/web|[A-Za-z0-9_]{1,15})\/status\/(\d{1,25})(?:[/?#]|$)/i;
function postRef(g) {
  let m = TG_RE.exec(g.url || "");
  if (m) return { kind: "tg", post: `${m[1]}/${m[2]}` };
  m = X_RE.exec(g.url || "");
  return m ? { kind: "x", id: m[1] } : null;
}
const scripts = new Map();
function loadScript(src) {
  if (!scripts.has(src)) {
    scripts.set(src, new Promise((ok, bad) => {
      const s = document.createElement("script"); s.async = true; s.src = src;
      s.onload = ok; s.onerror = () => { scripts.delete(src); bad(new Error("script blocked")); };
      document.head.appendChild(s);
    }));
  }
  return scripts.get(src);
}
const within = (p, ms) => Promise.race([p.catch(() => false), new Promise((r) => setTimeout(() => r(false), ms))]);
const node = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
function waitIframe(el, ms) {
  return new Promise((ok) => {
    const t0 = Date.now();
    const t = setInterval(() => {
      if (el.querySelector("iframe")) { clearInterval(t); ok(true); }
      else if (!el.isConnected || Date.now() - t0 > ms) { clearInterval(t); ok(false); }
    }, 200);
  });
}
function loadTg(ref, el) {
  const s = document.createElement("script");
  s.async = true; s.src = "https://telegram.org/js/telegram-widget.js?22";
  s.setAttribute("data-telegram-post", ref.post);
  s.setAttribute("data-width", "100%");
  s.setAttribute("data-dark", "1");
  el.appendChild(s);
  return waitIframe(el, 8000);
}
async function loadXOfficial(ref, el) {
  await loadScript("https://platform.twitter.com/widgets.js");
  const w = window.twttr && window.twttr.widgets;
  if (!w) return false;
  return !!(await w.createTweet(ref.id, el, { theme: "dark", dnt: true, conversation: "none" }));
}
// media of a post from FxTwitter: photos (click = full size) and playable videos; only twimg.com addresses
function xMedia(t) {
  const photos = ((t.media && t.media.photos) || []).map((p) => p.url).filter((u) => /^https:\/\/pbs\.twimg\.com\//.test(u || ""));
  const videos = ((t.media && t.media.videos) || []).filter((v) => /^https:\/\/video\.twimg\.com\//.test(v.url || ""));
  if (!photos.length && !videos.length) return null;
  const box = node("div", "xc-media" + (photos.length + videos.length === 1 ? " one" : ""));
  for (const v of videos.slice(0, 4)) {
    const vid = node("video"); vid.controls = true; vid.preload = "metadata"; vid.playsInline = true;
    vid.setAttribute("referrerpolicy", "no-referrer"); vid.src = v.url;
    if (/^https:\/\/pbs\.twimg\.com\//.test(v.thumbnail_url || "")) vid.poster = v.thumbnail_url;
    box.append(vid);
  }
  for (const u of photos.slice(0, 4)) {
    const a = node("a"); a.href = u.replace(/(\?.*)?$/, "?name=orig"); a.target = "_blank"; a.rel = "noopener noreferrer"; a.title = "Open the full-size image";
    const im = node("img"); im.src = u; im.alt = ""; im.loading = "lazy"; im.referrerPolicy = "no-referrer";
    im.onerror = () => a.remove();
    a.append(im); box.append(a);
  }
  return box;
}
async function loadXCard(ref, el, url) {
  const r = await fetch(`https://api.fxtwitter.com/status/${ref.id}`, { referrerPolicy: "no-referrer" });
  if (!r.ok) return false;
  const t = (await r.json()).tweet;
  if (!t || typeof t.text !== "string") return false;
  const card = node("div", "xcard");
  const head = node("div", "xc-head");
  head.append(node("b", null, (t.author && t.author.name) || ""), node("span", "muted", t.author && t.author.screen_name ? " @" + t.author.screen_name : ""));
  if (t.created_timestamp) head.append(node("span", "muted mono xc-date", new Date(t.created_timestamp * 1000).toLocaleString("en-GB", { timeZone: "Europe/Amsterdam", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })));
  card.append(head, node("div", "xc-text", t.text));
  const m = xMedia(t); if (m) card.append(m);
  if (t.quote && typeof t.quote.text === "string") {      // quoted post, with its media
    const q = node("div", "xc-quote");
    q.append(node("div", "xc-head", ""));
    q.firstChild.append(node("b", null, (t.quote.author && t.quote.author.name) || ""), node("span", "muted", t.quote.author && t.quote.author.screen_name ? " @" + t.quote.author.screen_name : ""));
    q.append(node("div", "xc-text", t.quote.text));
    const qm = xMedia(t.quote); if (qm) q.append(qm);
    card.append(q);
  }
  card.append(node("div", "hint", "via FxTwitter (X's own preview was blocked by the browser)"));
  el.replaceChildren(card);
  return true;
}
async function loadPreview(g, el) {
  const ref = postRef(g);
  el.replaceChildren(node("div", "hint", "Loading preview…"));
  const holder = node("div");
  let ok = false;
  try {
    if (ref && ref.kind === "tg") { el.append(holder); ok = await loadTg(ref, holder); }
    else if (ref && ref.kind === "x") {
      let blocked = false;
      try { blocked = sessionStorage.getItem("owl.xBlocked") === "1"; } catch {}
      if (!blocked) {
        el.append(holder);
        ok = (await within(loadXOfficial(ref, holder), 3500)) && !!holder.querySelector("iframe");
        if (!ok && !(window.twttr && window.twttr.widgets)) { try { sessionStorage.setItem("owl.xBlocked", "1"); } catch {} }
      }
      if (!ok) { holder.replaceChildren(); el.append(holder); ok = await loadXCard(ref, holder, g.url).catch(() => false); }
    }
  } catch { ok = false; }
  el.firstChild && el.firstChild.classList && el.firstChild.classList.contains("hint") && el.firstChild.remove();
  if (!ok) {
    const f = node("div", "hint", "Preview unavailable (deleted, private or blocked). ");
    const a = node("a", null, "Open the post ↗"); a.href = g.url; a.target = "_blank"; a.rel = "noopener noreferrer";
    f.append(a); el.replaceChildren(f);
  }
}

async function openDetail(id, push, showPost, previewUrl) {
  let g;
  try { g = await api("/api/geo/" + id); } catch (e) { return toast("Not found: /p/" + id, true); }
  if (push) history.pushState({ id }, "", "#/p/" + id);
  const prev = state.selected; state.selected = id;
  if (state.editing) render(); else { rerenderRow(prev); rerenderRow(id); updatePin(prev); updatePin(id); }
  detailOpen = { id, showPost: !!showPost };
  map.flyTo([g.lat, g.lon], 14, { duration: 0.8 });
  if (mapMode === "owl") owlGo(g);
  const link = `${location.origin}${location.pathname}#/p/${g.id}`;
  const dbl = g.double === "same" ? `Duplicate with ${numOf(g.double_with.id) ? "#" + numOf(g.double_with.id) + ": " : ""}<a href="#/p/${g.double_with.id}" data-open="${g.double_with.id}">${esc(g.double_with.time)} · ${esc(g.double_with.short)}</a> (same spot within 72 h).`
    : g.double === "near" ? `${g.double_with.meters} m from ${numOf(g.double_with.id) ? "#" + numOf(g.double_with.id) + ": " : ""}<a href="#/p/${g.double_with.id}" data-open="${g.double_with.id}">${esc(g.double_with.time)} · ${esc(g.double_with.short)}</a> (within 24 h).`
    : "No same spot in 72 h, nothing within 200 m in 24 h.";
  const shownUrl = previewUrl ? canonUrl(previewUrl) : g.url;
  const emb = postRef({ url: shownUrl });
  const postBox = showPost && emb ? `
    <div style="display:flex;flex-direction:column;gap:8px">
      <div style="display:flex;align-items:center;gap:8px"><span class="label">Post${shownUrl !== g.url ? " · " + esc(shortOf(shownUrl)[1]) : ""}</span><span class="spacer"></span><a href="${esc(shownUrl)}" target="_blank" rel="noopener">Open on ${emb.kind === "tg" ? "Telegram" : "X"} ↗</a></div>
      <div class="preview" id="preview-box"></div>
    </div>` : "";
  const d = $("#detail");
  d.innerHTML = `
    <button type="button" class="btn close" data-close>Close</button>
    <div style="display:flex;flex-direction:column;gap:8px">
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">${flagHtml(g)}<span class="muted">${esc(g.flag_text)}</span>${g.flag_edited ? `<span class="chip edited">set by hand · was ${esc(g.flag_orig)}</span>` : ""}</div>
      <h2>${esc(g.town) || "—"}</h2>
      <span class="mono muted">${g.date} · ${g.time} (Amsterdam)</span>
    </div>${postBox}
    <div class="box"><span class="label">Geolocation</span><span class="mono" style="font-size:16px">${g.geo}</span>
      <div class="btnrow"><a class="btn blue" href="${esc(g.viewer_url)}" target="_blank" rel="noopener">UA Control Map ↗</a>
      <a class="btn" href="${esc(g.maps_url)}" target="_blank" rel="noopener">My Maps ↗</a>
      <button type="button" class="btn" data-copy="${esc(g.geo)}">Copy coordinates</button></div></div>
    <div style="display:flex;flex-direction:column;gap:8px"><span class="label">Text <span class="chip lang">${esc(g.lang)}${g.lang && g.lang !== "en" ? " → en · " + esc(g.translated_by) : ""}</span></span>
      <p style="margin:0;font-size:15px;line-height:1.5">${esc(g.text)}</p>
      ${g.original !== g.text ? `<p style="margin:0;line-height:1.5" class="muted">${esc(g.original)}</p>` : ""}</div>
    ${g.units_ai.length || g.unit ? `<div style="display:flex;flex-direction:column;gap:8px"><span class="label">Units</span><div class="chips">${g.units_ai.map((u) => `<span class="chip unit">${esc(u)}</span>`).join("")}${g.unit ? `<span class="chip edited">chosen: ${esc(g.unit)}</span>` : ""}</div></div>` : ""}
    <div style="display:flex;flex-direction:column;gap:8px"><span class="label">Doubles</span><span>${dbl}</span></div>
    <div style="display:flex;flex-direction:column;gap:8px"><span class="label">Source${g.links.length > 1 ? "s · " + g.links.length : ""}</span><div class="btnrow"><a href="${esc(g.url)}" target="_blank" rel="noopener"><span class="plat">${esc(g.platform)}</span> ${esc(g.short)} ↗</a>${(!showPost || shownUrl !== g.url) && postRef(g) ? `<button type="button" class="btn" data-showpost="${g.id}">Show post here</button>` : ""}</div>${g.links.length > 1 ? `<div style="display:flex;flex-direction:column;gap:4px">${g.links.slice(1).map((l) => `<span class="btnrow"><a href="${esc(l)}" target="_blank" rel="noopener"><span class="plat">${esc(shortOf(l)[0])}</span> ${esc(shortOf(l)[1])} ↗</a>${postRef({ url: l }) && l !== shownUrl ? `<button type="button" class="btn" data-previewurl="${esc(l)}" data-gid="${g.id}">Show here</button>` : ""}</span>`).join("")}</div>` : ""}</div>
    <div><button type="button" class="geocopy" data-copy="${esc(link)}" title="Copy a link that opens this row on the site: ${esc(link)}"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg>copy link</button></div>`;
  d.hidden = false;
  $(".mapwrap").classList.add("detail-open");
  const pb = document.getElementById("preview-box");
  if (pb) loadPreview({ ...g, url: shownUrl }, pb);
}
function closeDetail(push) {
  detailOpen = null;
  $("#detail").hidden = true;
  $("#detail").replaceChildren();
  $(".mapwrap").classList.remove("detail-open");
  if (push && location.hash) history.pushState({}, "", location.pathname + location.search);
}
$("#detail").addEventListener("click", async (e) => {
  if (e.target.closest("[data-close]")) return closeDetail(true);
  const o = e.target.closest("[data-open]"); if (o) { e.preventDefault(); return openDetail(+o.dataset.open, true); }
  const c = e.target.closest("[data-copy]");
  if (c) { try { await navigator.clipboard.writeText(c.dataset.copy); toast("Copied"); } catch { toast("Copy failed", true); } return; }
  const sp = e.target.closest("[data-showpost]"); if (sp) return openDetail(+sp.dataset.showpost, false, true);
  const pu = e.target.closest("[data-previewurl]"); if (pu) return openDetail(+pu.dataset.gid, false, true, pu.dataset.previewurl);
  const s = e.target.closest("[data-sendone]"); if (s) openSend([+s.dataset.sendone]);
});
window.addEventListener("popstate", () => {
  const m = location.hash.match(/^#\/p\/(\d+)$/);
  m ? openDetail(+m[1], false) : closeDetail(false);
});

// ---- send to production -------------------------------------------------------------------
let sendIds = [];
async function openSend(ids) {
  sendIds = ids;
  const geos = (await Promise.all(ids.map((id) => api("/api/geo/" + id)))).sort(oldestFirst);
  $("#modal-title").textContent = `Copy ${geos.length} row${geos.length === 1 ? "" : "s"} for the production sheet`;
  $("#preview").innerHTML = `<div class="prev head"><span>A date</span><span>B time</span><span>C location</span><span>D geolocation</span><span>E flag</span><span>F text</span><span>G link</span><span>I · J · L</span></div>` +
    geos.map((g) => `<div class="prev ${g.double}"><span class="mono">${g.date}</span><span class="mono">${g.time}</span><span>${esc(g.town)}</span><span class="mono">${g.geo}</span><span>${esc(g.flag_text)}</span><span>${esc(g.text)}</span><span class="links">${g.links.map((l) => `<a href="${esc(l)}" target="_blank" rel="noopener">${esc(shortOf(l)[1])}</a>`).join("")}</span><span class="mono small">C · ${esc((sheet.cfg && sheet.cfg.name) || "—")} · ${esc(g.unit) || "—"}</span></div>`).join("");
  $("#confirm").textContent = `Copy ${geos.length}`;
  $("#modal").hidden = false;
  $("#confirm").focus();
}
$("#sendbtn").addEventListener("click", () => openSend([...state.checked]));
// every row in this list not copied, in the sheet, dismissed, merged or done yet (also past "Show more")
const openIds = () => state.view === "sheet" ? [] : state.items.filter((g) => !g.status).map((g) => g.id);
$("#sendallbtn").addEventListener("click", () => openSend(openIds()));
$("#mergebtn").addEventListener("click", () => openMerge([...state.checked]));
// merge window: the oldest row stays (time, place, geolocation); you pick which text it keeps
let mergeIds = [];
async function openMerge(ids) {
  await loadBase();
  const m = store.get("merged");
  const rows = [...new Set(ids.map((id) => +(m[id] || id)))].map((id) => base.byId.get(id)).filter(Boolean).map(withLocal)
    .sort((a, b) => (a.posted < b.posted ? -1 : 1));
  if (rows.length < 2) return toast("Pick at least two different rows", true);
  mergeIds = rows.map((g) => g.id);
  $("#merge-title").textContent = `Merge ${rows.length} rows`;
  $("#merge-list").innerHTML = rows.map((g, i) => `<label class="mergeopt">
      <input type="radio" name="mergetext" value="${g.id}" ${i === 0 ? "checked" : ""}>
      <span class="mo-head mono small">${esc(g.date)} ${esc(g.time)} · ${esc(g.town) || "—"} · ${esc(g.platform)} ${esc(g.short)}${i === 0 ? ' · <b>stays</b>' : ""}</span>
      <span class="mo-text">${esc(g.text)}</span></label>`).join("");
  $("#mergemodal").hidden = false;
  $("#merge-confirm").focus();
}
$("#merge-cancel").addEventListener("click", () => ($("#mergemodal").hidden = true));
$("#mergemodal").addEventListener("keydown", (e) => { if (e.key === "Escape") $("#mergemodal").hidden = true; });
$("#merge-confirm").addEventListener("click", async () => {
  try {
    const pick = +($("#merge-list input:checked") || {}).value;
    const r = await api("/api/merge", { ids: mergeIds });
    const chosen = withLocal(base.byId.get(pick));
    const keeper = withLocal(base.byId.get(r.keep));
    await api("/api/mergetext", { id: r.keep, text: pick && pick !== r.keep && chosen.text !== keeper.text ? chosen.text : null });
    $("#mergemodal").hidden = true;
    mergeIds.forEach((id) => state.checked.delete(id));
    toast(`${r.merged + 1} rows merged into /p/${r.keep}`);
    load();
  } catch (e) { toast("Merge failed: " + e.message, true); }
});
$("#dismissbtn").addEventListener("click", () => api("/api/dismiss", { ids: [...state.checked] })
  .then((r) => { state.checked.clear(); toast(`${r.n} dismissed (Archive shows them)`); load(); }).catch((e) => toast(e.message, true)));
$("#cancel").addEventListener("click", () => ($("#modal").hidden = true));
$("#modal").addEventListener("keydown", (e) => { if (e.key === "Escape") $("#modal").hidden = true; });
$("#confirm").addEventListener("click", async () => {
  try {
    const r = await api("/api/send", { ids: sendIds });
    $("#modal").hidden = true;
    sendIds.forEach((id) => state.checked.delete(id));
    toast(`${r.sent} row${r.sent === 1 ? "" : "s"} copied: paste into the sheet`);
    load();
  } catch (e) { toast("Copy failed: " + e.message, true); }
});

// ---- production sheet check -------------------------------------------------------------
// Reads the production sheet read-only through Google's public "gviz" endpoint (works only when the
// sheet is shared as "anyone with the link can view"). The link is stored in this browser, not in the
// public code. "in sheet" = the sheet has the same post link; "spot in sheet" = another post, but a
// geolocation within SHEET_METERS on the same or next/previous day (probably the same event).
const SHEET_METERS = 50;
// The sheet has ~66,000 rows; only the current map layer (column I = "C", under My Maps' 2,000 limit) is read.
const sheet = { cfg: null, rows: [], match: new Map(), at: null, error: null };
try { sheet.cfg = JSON.parse(localStorage.getItem("owl.sheet")) || null; } catch {}
const sheetId = (link) => (/\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/.exec(link || "") || [])[1] || null;
function linkKey(url) {
  const m = /(?:x|twitter|vxtwitter|fxtwitter|fixupx)\.com\/[^/]+\/status\/(\d+)/i.exec(url) || /\/status\/(\d{10,})/.exec(url);
  if (m) return "x:" + m[1];
  const t = /\btx?\.me\/(?:s\/)?([A-Za-z0-9_]+)\/(\d+)/i.exec(url);
  if (t) return "tg:" + t[1].toLowerCase() + "/" + t[2];
  return url.trim().toLowerCase().replace(/^https?:\/\/(www\.)?/, "").replace(/[?#].*$/, "").replace(/\/$/, "");
}
function gviz(id, tab, query) {
  return new Promise((ok, bad) => {
    const cb = "__owlSheet" + Date.now();
    const s = document.createElement("script");
    const done = (fn, v) => { clearTimeout(t); delete window[cb]; s.remove(); fn(v); };
    const t = setTimeout(() => done(bad, new Error("no answer from Google (is the sheet shared as 'anyone with the link'?)")), 20000);
    window[cb] = (r) => r && r.status === "ok" ? done(ok, r.table) : done(bad, new Error((r && r.errors && r.errors[0] && (r.errors[0].detailed_message || r.errors[0].message)) || "sheet error"));
    s.onerror = () => done(bad, new Error("could not load the sheet"));
    s.src = `https://docs.google.com/spreadsheets/d/${id}/gviz/tq?tqx=responseHandler:${cb}&headers=1&sheet=${encodeURIComponent(tab)}&tq=${encodeURIComponent(query)}`;
    document.head.appendChild(s);
  });
}
const cellText = (c) => (c == null ? "" : String(c.f ?? c.v ?? ""));
function dayNum(ddmm, refYear) {
  const m = /^(\d{1,2})\/(\d{1,2})/.exec(ddmm || ""); if (!m) return null;
  return Date.UTC(refYear, +m[2] - 1, +m[1]) / 864e5;
}
function matchSheet() {
  sheet.match = new Map();
  if (!base || !sheet.rows.length) return;
  const byLink = new Map();
  for (const r of sheet.rows) for (const k of r.keys) if (!byLink.has(k)) byLink.set(k, r);
  const merged = store.get("merged"), extra = store.get("sources");
  for (const g of base.items) {
    const kidsOf = Object.keys(merged).filter((k) => +merged[k] === g.id);
    const own = [g.url, ...(extra[g.id] || []), ...splitSources(g.text_orig).urls,
      ...kidsOf.flatMap((c) => { const k = base.byId.get(+c); return k ? [k.url, ...(extra[c] || []), ...splitSources(k.text_orig).urls] : []; })].filter(Boolean);
    let hit = null;
    for (const u of own) { const r = byLink.get(linkKey(u)); if (r) { hit = { ...r, kind: "post", how: "same post link" }; break; } }
    if (!hit) {
      const year = new Date(g.iso).getFullYear(), d0 = dayNum(g.date, year);
      let best = null;
      for (const r of sheet.rows) {
        if (r.lat == null || Math.abs(r.lat - g.lat) > 0.001 || Math.abs(r.lon - g.lon) > 0.0015) continue;
        const d = dayNum(r.date, year);
        if (d0 == null || d == null || Math.abs(d - d0) > 1) continue;
        const m = Math.round(Math.hypot((r.lon - g.lon) * 111320 * Math.cos(g.lat * Math.PI / 180), (r.lat - g.lat) * 110570));
        if (m <= SHEET_METERS && (!best || m < best.m)) best = { ...r, m };
      }
      if (best) hit = { ...best, kind: "spot", how: (best.m < 2 ? "same geolocation" : `geolocation ${best.m} m away`) + ", other source" };
    }
    if (hit) sheet.match.set(g.id, { date: hit.date, time: hit.time, town: hit.town, how: hit.how, row: hit.row, srow: hit.srow, kind: hit.kind, m: hit.m, emergency: !!hit.emergency });
  }
}
function sheetYear(ddmm) {
  // the sheet has DD/MM only: this year, unless that date is still ahead (then last year)
  const m = /^(\d{1,2})\/(\d{1,2})/.exec(ddmm || ""), now = new Date();
  if (!m) return now.getFullYear();
  return new Date(now.getFullYear(), +m[2] - 1, +m[1]) > new Date(now.getTime() + 864e5) ? now.getFullYear() - 1 : now.getFullYear();
}
function sheetItem(r) {
  if (r.lat == null) return null;
  const m = /^(\d{1,2})\/(\d{1,2})/.exec(r.date || "");
  const day = m ? `${sheetYear(r.date)}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : "";
  const side = /^ru/i.test(r.flag) ? "RU" : /^ua/i.test(r.flag) ? "UA" : "";
  return { sheet: true, id: -r.row, srow: r.srow, lat: r.lat, lon: r.lon, date: r.date, time: r.time, town: r.town, geo: r.geo,
           side, km: null, flag_text: r.flag, text: r.text, links: r.links, who: r.who, comment: r.comment, unit: r.unit, double: "",
           viewer_url: `${VIEWER}#d=${day}&map=14/${r.lat.toFixed(4)}/${r.lon.toFixed(4)}`,
           search: [r.date, r.town, r.geo, r.flag, r.text, r.who, r.comment, r.unit, ...r.links.map(linkSearch)].join(" ").toLowerCase() };
}
function sheetRowHtml(g) {
  const links = g.links.map((u) => { const [p, sh] = shortOf(u); return `<span class="xsrc"><a href="${esc(u)}" target="_blank" rel="noopener"><span class="plat">${esc(p)}</span>${esc(sh)}</a></span>`; }).join("");
  return `<div class="grid row sheetrow${g.id === state.selected ? " sel" : ""}" data-id="${g.id}">
    <div class="when">${g.srow ? `<span class="num st-sheet" title="Row in the Google sheet">${g.srow}</span>` : ""}<span class="td"><span>${esc(g.time)}</span><span class="d">${esc(g.date)}</span></span></div>
    <div class="where"><span class="townrow"><span class="town" title="${esc(g.town)}">${esc(g.town) || "—"}</span></span><button type="button" class="geocopy" data-copy="${esc(g.geo)}" title="Copy ${esc(g.geo)}">copy geo</button></div>
    <div class="frontcell">${g.side ? `<span class="flag"><span class="s ${g.side}">${g.side}</span><span class="k b0">position</span></span>` : `<span class="muted small">${esc(g.flag_text) || "—"}</span>`}</div>
    <div class="textcell"><span class="txt">${esc(g.text)}</span><div class="chips">${g.who ? `<span class="chip lang">by ${esc(g.who)}</span>` : ""}${g.comment ? `<span class="chip edited">${esc(g.comment)}</span>` : ""}</div></div>
    <div>${g.unit ? `<span class="chip unit">${esc(g.unit)}</span>` : '<span class="muted">—</span>'}</div>
    <div class="src">${links || '<span class="muted">—</span>'}</div>
  </div>`;
}
async function showSheetRow(row) {
  $("#view").querySelectorAll("button").forEach((x) => x.classList.toggle("on", x.dataset.v === "sheet"));
  state.view = "sheet"; state.checked.clear(); state.q = ""; $("#q").value = ""; $("#doubles").disabled = true;
  await load();
  select(-row, true);
}
function sheetBtn() {
  const b = $("#sheetbtn");
  const age = sheet.at ? Math.round((Date.now() - sheet.at.getTime()) / 60000) : null;
  const ageTxt = age == null ? "" : age < 60 ? `${age} min` : age < 48 * 60 ? `${Math.round(age / 60)} h` : `${Math.round(age / 1440)} d`;
  const stale = sheetAge() != null && sheetAge() > SHEET_STALE;
  b.className = "statusbtn" + (sheet.loading ? " busy" : sheet.error ? " bad" : stale ? " warn" : sheet.rows.length ? " ok" : "");
  b.querySelector(".lbl").textContent = sheet.loading ? "Sheet…" : ageTxt ? `Sheet · ${ageTxt}` : "Sheet";
  b.title = sheet.loading ? "Reading the sheet…" : sheet.error ? "Sheet: " + sheet.error
    : stale ? `The ProDesk copy of the sheet is ${ageTxt} old (ProDesk down?). Click: Reload copy, or Read from Google (emergency).`
    : !sheet.rows.length ? "No copy of the sheet yet: open and click Refresh"
    : `${sheet.source === "prodesk" ? "ProDesk copy" : "Copy"} of the sheet from ${sheet.at ? sheet.at.toLocaleString("en-GB", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "?"}: ${sheet.rows.length} rows · ${[...sheet.match.values()].filter((m) => m.kind === "post").length} same post, ${[...sheet.match.values()].filter((m) => m.kind === "spot").length} same spot. Click to refresh.`;
}
// The sheet is read from Google only on request (Refresh in the Sheet settings). The result is kept
// in this browser and, when GitHub storage is connected, saved as sheet.json on the "work" branch,
// so every device (and visitors without a key) start from the same copy without asking Google.
const SHEET_FILE = "sheet.json";
function snapshot() { return { at: sheet.at && sheet.at.toISOString(), lastKey: sheet.lastKey, source: sheet.source, first_row: sheet.first_row, last_row: sheet.last_row, rows: sheet.rows.map(({ keys, ...r }) => r) }; }
// ProDesk copy in two parts: "recent" (data branch, every 15 min) and "archive" (90 days, archive branch,
// weekly). Archive rows before the recent part's first row + the recent rows = the copy the site uses.
const ARCHIVE_URL = LIVE_DATA ? LIVE_DATA.replace(/\/data\/$/, "/archive/") + "sheet-archive.json" : "data/sheet-archive.json";
function combineSheet() {
  const rec = sheet.recent;
  if (!rec) return;
  const old = sheet.archive && sheet.archive.rows ? sheet.archive.rows.filter((r) => r.srow < rec.first_row) : [];
  let all = [...old, ...rec.rows];
  if (sheet.emergency && sheet.emergency.at > Date.parse(rec.at || 0)) {
    const have = new Set(all.map((r) => r.geo + "|" + r.date + "|" + r.time));
    all = all.concat(sheet.emergency.rows.filter((r) => !have.has(r.geo + "|" + r.date + "|" + r.time)));
  } else sheet.emergency = null;   // a ProDesk copy newer than the emergency read takes over again
  sheet.rows = all.map((r, i) => ({ ...r, row: i + 1, keys: (r.links || []).map(linkKey) }));
  sheet.first_row = old.length ? old[0].srow : rec.first_row; sheet.last_row = rec.last_row;
  sheet.archived = old.length; sheet.total = sheet.rows.length;
}
// minutes since the ProDesk made the copy (null without a ProDesk copy)
const sheetAge = () => (sheet.source === "prodesk" && sheet.at ? (Date.now() - sheet.at.getTime()) / 60000 : null);
const SHEET_STALE = 60;
// Emergency: the ProDesk copy is old or missing (ProDesk down). Read Google directly. That read only sees rows
// visible under the sheet's filter and has no real row numbers, so it only ADDS rows (matches) on top of the
// ProDesk copy, stays in this browser and isn't shared; the next fresh ProDesk copy replaces it.
async function emergencySheet() {
  const id = sheet.cfg && sheetId(sheet.cfg.link);
  if (!id) return toast("Set the production sheet link in Sheet settings first", true);
  if (!sheet.recent) { toast("No ProDesk copy: reading the sheet from Google…"); return loadSheet(); }
  sheet.loading = true; sheetBtn();
  try {
    const t = await gviz(id, sheet.cfg.tab || "Logs 2023-2026", "select A, B, C, D, E, F, G, J, K, L where D is not null and I = 'C'");
    const rows = t.rows.map((r) => {
      const [a, b, c, d, e, f, g, j, k, l] = r.c.map(cellText);
      const m = /(-?\d{1,2}\.\d+)\s*[,; ]\s*(-?\d{1,3}\.\d+)/.exec(d);
      return { date: a, time: b, town: c, geo: d, flag: e, text: f, who: j, comment: k, unit: l, links: g.match(/https?:\/\/\S+/g) || [],
               lat: m ? +m[1] : null, lon: m ? +m[2] : null, emergency: true };
    });
    const before = sheet.rows.length;
    sheet.emergency = { at: Date.now(), rows };
    combineSheet(); matchSheet(); if (!state.editing) load();
    toast(`Emergency read: ${rows.length} rows from Google, ${sheet.rows.length - before} not in the ProDesk copy (only rows visible under the sheet's filter; this browser only)`);
  } catch (e) { toast("Emergency read failed: " + e.message, true); }
  sheet.loading = false; sheetBtn();
}
async function loadSheetArchive() {
  if (!sheet.archive) { try { sheet.archive = JSON.parse(localStorage.getItem("owl.sheetarchive")); } catch {} }
  try {   // normal browser caching: the file changes once a week
    const r = await fetch(ARCHIVE_URL);
    if (!r.ok) return;
    const c = await r.json();
    if (!c || !Array.isArray(c.rows) || (sheet.archive && sheet.archive.at === c.at)) return;
    sheet.archive = c;
    try { localStorage.setItem("owl.sheetarchive", JSON.stringify(c)); } catch { try { localStorage.removeItem("owl.sheetarchive"); } catch {} }
    if (sheet.recent) { combineSheet(); if (booted && base) { matchSheet(); sheetBtn(); if (!state.editing) load(); } }
  } catch {}
}
function applySnapshot(c) {
  if (!c || !Array.isArray(c.rows)) return false;
  sheet.source = c.source || "google"; sheet.first_row = c.first_row || null; sheet.last_row = c.last_row || null;
  sheet.recent = c.source === "prodesk" ? c : null; sheet.archived = 0;
  if (sheet.recent) { combineSheet(); sheet.lastKey = c.lastKey || null; sheet.at = c.at ? new Date(c.at) : null; sheet.error = null; return true; }
  sheet.rows = c.rows.map((r) => ({ ...r, keys: (r.links || []).map(linkKey) }));
  sheet.lastKey = c.lastKey || null; sheet.at = c.at ? new Date(c.at) : null; sheet.total = sheet.rows.length; sheet.error = null;
  return true;
}
function sheetFromCache() {
  try { sheet.archive = JSON.parse(localStorage.getItem("owl.sheetarchive")); } catch {}
  try { return applySnapshot(JSON.parse(localStorage.getItem("owl.sheetcache"))); } catch { return false; }
}
function saveSheetCache() { try { localStorage.setItem("owl.sheetcache", JSON.stringify(sheet.recent || snapshot())); } catch {} }
// The ProDesk copy (data branch, every 15 min): the CSV export of the sheet, past 30 days, all rows at their
// real row numbers and not affected by the sheet's filter. When it's there it's used, and Google isn't asked.
async function loadProdeskSheet(force) {
  const c = await fetchFirst([LIVE_DATA && LIVE_DATA + "sheet.json", "data/sheet.json"].filter(Boolean)).catch(() => null);
  if (!c || c.source !== "prodesk" || !Array.isArray(c.rows)) return false;
  if (force || sheet.source !== "prodesk" || !sheet.at || Date.parse(c.at) > sheet.at.getTime()) {
    applySnapshot(c); saveSheetCache();
    if (booted && base) { matchSheet(); sheetBtn(); if (!state.editing) load(); }
  }
  return true;
}
async function loadSharedSheet() {
  if (await loadProdeskSheet()) return sheetBtn();
  // no ProDesk copy (yet): the copy someone read from Google, via the API with a key, else the public raw file
  try {
    let c = null;
    if (sync.token) {
      const r = await gh(`repos/${GH_REPO}/contents/${SHEET_FILE}?ref=${GH_BRANCH}`, { accept: "application/vnd.github.raw+json" });
      c = typeof r.data === "string" ? JSON.parse(r.data) : r.data;
    } else {
      const r = await fetch(`https://raw.githubusercontent.com/${GH_REPO}/${GH_BRANCH}/${SHEET_FILE}?t=${Date.now()}`, { cache: "no-cache" });
      if (r.ok) c = await r.json();
    }
    if (c && c.at && (!sheet.at || Date.parse(c.at) > sheet.at.getTime())) {
      applySnapshot(c); saveSheetCache();
      if (booted && base) { matchSheet(); sheetBtn(); if (!state.editing) load(); }
    }
  } catch {}
  sheetBtn();
}
async function shareSheet() {
  if (!sync.data || sync.readonly || sheet.source === "prodesk") return;
  const body = { message: `owlweb: sheet copy, ${sheet.rows.length} rows${whoAmI() ? ` (${whoAmI()})` : ""}`, branch: GH_BRANCH,
                 content: b64enc(JSON.stringify(snapshot())) };
  for (let i = 0; i < 2; i++) {
    let sha;
    try { sha = (await gh(`repos/${GH_REPO}/contents/${SHEET_FILE}?ref=${GH_BRANCH}`)).data.sha; } catch (e) { if (e.status !== 404) throw e; }
    try { await gh(`repos/${GH_REPO}/contents/${SHEET_FILE}`, { method: "PUT", body: { ...body, ...(sha ? { sha } : {}) } }); return; }
    catch (e) { if ((e.status !== 409 && e.status !== 422) || i) throw e; }
  }
}
async function loadSheet() {
  sheet.error = null;
  const id = sheet.cfg && sheetId(sheet.cfg.link);
  if (!id) { sheetBtn(); return; }
  sheet.loading = true; sheetBtn();
  try {
    const tab = sheet.cfg.tab || "Logs 2023-2026";
    const t = await gviz(id, tab, "select A, B, C, D, E, F, G, J, K, L where I = 'C' and D is not null");
    sheet.total = t.rows.length;
    sheet.rows = t.rows.map((r, i) => {
      const [a, b, c, d, e, f, g, j, k, l] = r.c.map(cellText);
      const m = /(-?\d{1,2}\.\d+)\s*[,; ]\s*(-?\d{1,3}\.\d+)/.exec(d);
      const links = g.match(/https?:\/\/\S+/g) || [];
      return { row: i + 1, date: a, time: b, town: c, geo: d, flag: e, text: f, who: j, comment: k, unit: l, links,
               lat: m ? +m[1] : null, lon: m ? +m[2] : null, keys: links.map(linkKey) };
    });
    // the real row numbers in Google Sheets: read columns I and D of every row (light) and walk both lists,
    // pairing each current-layer row with the next row that has I = C and the same geolocation
    try {
      const all = await gviz(id, tab, "select I, D");
      const nums = [];
      all.rows.forEach((r, i) => {
        if (nums.length >= sheet.rows.length) return;
        const [iv, dv] = (r.c || []).map(cellText);
        if (iv === "C" && dv && dv === sheet.rows[nums.length].geo) nums.push(i + 2);   // + header row, 1-based
      });
      if (nums.length === sheet.rows.length) sheet.rows.forEach((r, k) => (r.srow = nums[k]));
      else toast(`Sheet row numbers unknown (matched ${nums.length} of ${sheet.rows.length})`, true);
    } catch (e) { toast("Sheet read, but not its row numbers: " + e.message, true); }
    sheet.at = new Date();
    // newest row in the sheet (Amsterdam wall-clock "YYYY-MM-DD HH:MM"); ignore typos more than a day ahead
    const ahead = new Date(Date.now() + 864e5).toISOString().slice(0, 16).replace("T", " ");
    sheet.lastKey = sheet.rows.map((r) => {
      const m = /^(\d{1,2})\/(\d{1,2})/.exec(r.date || ""), t = /^(\d{1,2}):(\d{2})/.exec(r.time || "");
      return m && t ? `${sheetYear(r.date)}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")} ${t[1].padStart(2, "0")}:${t[2]}` : null;
    }).filter((k) => k && k <= ahead).sort().pop() || null;
    saveSheetCache();
    shareSheet().then(() => sync.data && !sync.readonly && toast(`Sheet copy shared: ${sheet.rows.length} rows`)).catch((e) => toast("Sheet read, but not shared to GitHub: " + e.message, true));
  } catch (e) { sheet.error = e.message; }
  sheet.loading = false;
  await loadBase().catch(() => {});
  matchSheet(); sheetBtn();
  load();
}
function openSheetSettings() {
  $("#sheet-link").value = (sheet.cfg && sheet.cfg.link) || "";
  $("#sheet-tab").value = (sheet.cfg && sheet.cfg.tab) || "Logs 2023-2026";
  $("#sheet-name").value = (sheet.cfg && sheet.cfg.name) || "";
  $("#sheet-info").textContent = sheet.error ? "Last refresh failed: " + sheet.error
    : sheet.rows.length && sheet.source === "prodesk" ? `Copy from the ProDesk: ${sheet.rows.length} rows, sheet rows ${sheet.first_row}–${sheet.last_row}${sheet.archived ? ` (${sheet.archived} from the 90-day archive of ${sheet.archive && sheet.archive.at ? new Date(sheet.archive.at).toLocaleString("en-GB", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "?"}, the rest updated every 15 min)` : " (updated every 15 min)"}, from ${sheet.at ? sheet.at.toLocaleString("en-GB", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "?"}; ${sheet.match.size} matches with the exported rows. The link and tab here are only used without a ProDesk copy.`
    : sheet.rows.length ? `Current copy: ${sheet.rows.length} current-layer (C) rows from ${sheet.at ? sheet.at.toLocaleString("en-GB", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "?"}; ${sheet.match.size} matches with the exported rows.` : "No copy yet.";
  const old = sheet.source !== "prodesk" || sheetAge() > SHEET_STALE;
  $("#sheet-emergency").hidden = !old;
  if (old && sheet.source === "prodesk") $("#sheet-info").textContent += ` ⚠ The ProDesk copy is ${Math.round(sheetAge() / 60 * 10) / 10} h old: the ProDesk may be down. "Read from Google (emergency)" adds the rows Google shows (only those visible under the sheet's filter, no real row numbers) on top, in this browser only.`;
  if (sheet.emergency) $("#sheet-info").textContent += ` Emergency read active: ${sheet.emergency.rows.length} rows from Google (${new Date(sheet.emergency.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}).`;
  $("#sheetmodal").hidden = false; $("#sheet-link").focus();
}
$("#sheetbtn").addEventListener("click", openSheetSettings);
$("#sheet-cancel").addEventListener("click", () => ($("#sheetmodal").hidden = true));
$("#sheetmodal").addEventListener("keydown", (e) => { if (e.key === "Escape") $("#sheetmodal").hidden = true; });
$("#sheet-emergency").addEventListener("click", () => { $("#sheetmodal").hidden = true; emergencySheet(); });
$("#sheet-refresh").addEventListener("click", () => { $("#sheet-save").dataset.refresh = "1"; $("#sheet-save").click(); $("#sheet-save").dataset.refresh = ""; });
$("#sheet-save").addEventListener("click", () => {
  const link = $("#sheet-link").value.trim(), tab = $("#sheet-tab").value.trim() || "Logs 2023-2026", name = $("#sheet-name").value.trim();
  if (link && !sheetId(link)) return toast("That is not a Google Sheets link", true);
  sheet.cfg = link || name ? { link, tab, name } : null;
  try { sheet.cfg ? localStorage.setItem("owl.sheet", JSON.stringify(sheet.cfg)) : localStorage.removeItem("owl.sheet"); } catch {}
  renameMine(); if (base) load();
  $("#sheetmodal").hidden = true;
  if ($("#sheet-save").dataset.refresh === "1") {
    sheet.loading = true; sheetBtn();
    Promise.all([loadProdeskSheet(true), loadSheetArchive()]).then(([ok]) => {
      sheet.loading = false; sheetBtn();
      if (ok) return toast(`Sheet copy from the ProDesk: ${sheet.rows.length} rows (sheet rows ${sheet.first_row}–${sheet.last_row}${sheet.archived ? `, ${sheet.archived} from the 90-day archive` : ""})`);
      if (link) { toast("No ProDesk copy: reading the sheet from Google…"); loadSheet(); }
    });
  }
  else toast("Saved");
});
// start: this browser's copy at once; the shared copy (if newer) in the background or, without a local copy, awaited
const sheetCached = sheetFromCache();
let sheetFirst = null;   // started in the start-up block, after the GitHub key is known

// ---- status button: green = all good, red = a problem or no update for 40+ min ------------
async function loadStatus() {
  const b = $("#statusbtn");
  try {
    const s = await fetchFirst([LIVE_DATA && LIVE_DATA + "status.json", DATA + "status.json"].filter(Boolean));
    const mins = Math.round((Date.now() / 1000 - s.generated) / 60);
    const good = s.state === "ok" && (mins <= 40 || s.sample);  // sample file never goes stale
    b.className = "statusbtn " + (good ? "ok" : "bad");
    const bad = (s.alerts || []).filter((a) => a.state !== "ok" && a.state !== "info").map((a) => `${a.title}: ${a.value}`);
    b.title = (good ? "All good" : mins > 40 ? `No status update for ${mins} min` : bad.join(" · ") || "Needs a look") + ` (updated ${mins} min ago)`;
  } catch { b.className = "statusbtn"; b.title = "No status yet"; }
}
loadStatus(); setInterval(loadStatus, 120000);

// ---- add a post by hand ---------------------------------------------------------------------
// For geolocations the scraper missed (e.g. inside threads). X posts: text (+ English translation),
// author and time from FxTwitter; coordinates from the text. Town ("NW of Town") from OpenStreetMap
// Nominatim (same rule as OwlMapper's geocode.py); Ua/Ru side + km from the Owl frontline in the export
// (same rule as frontline.py). One row per coordinate, saved in decisions/manual.json (shared).
const FRONT_CLOSE = [[31.5, 44.0], [41.0, 44.0], [41.0, 52.5], [36.374217, 52.5]];   // (lon, lat), as in frontline.py
const INCURSION_CLOSE = [[34.78, 53.0], [37.0, 53.0], [37.0, 50.66]];
function frontClassify(lat, lon, cc) {
  const lines = (base && base.frontline) || [];
  const front = (lines[0] || []).map(([la, lo]) => [lo, la]), inc = (lines[1] || []).map(([la, lo]) => [lo, la]);
  if (!front.length) return "";
  const xy = (x, y) => [x * 111.32 * Math.cos(lat * Math.PI / 180), y * 110.57];
  const dist = (line) => {
    const [px, py] = xy(lon, lat); let best = Infinity; const pts = line.map(([x, y]) => xy(x, y));
    for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[i + 1], dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
      const t = L ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L)) : 0;
      best = Math.min(best, Math.hypot(px - (ax + t * dx), py - (ay + t * dy)));
    }
    return best;
  };
  const inside = (poly) => { let r = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [x1, y1] = poly[j], [x2, y2] = poly[i];
    if ((y1 > lat) !== (y2 > lat) && lon < x1 + (lat - y1) * (x2 - x1) / (y2 - y1)) r = !r; } return r; };
  cc = (cc || "").toLowerCase();
  const side = cc === "ru" ? "Ru" : cc === "ua" ? (inside([...front, ...FRONT_CLOSE]) || (inc.length && inside([...inc, ...INCURSION_CLOSE])) ? "Ru" : "Ua") : "";
  const d = Math.min(dist(front), inc.length ? dist(inc) : Infinity);
  if (d <= 20) return side ? `${d.toFixed(1)} km ${side} side` : `${d.toFixed(1)} km`;
  return side ? `${side} Position` : "";
}
let lastNominatim = 0;
async function nearestPlace(lat, lon) {
  const wait = 1100 - (Date.now() - lastNominatim); if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastNominatim = Date.now();
  const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&zoom=10&addressdetails=1&accept-language=en&lat=${lat}&lon=${lon}`);
  if (!r.ok) throw new Error("town lookup failed (" + r.status + ")");
  const d = await r.json(), a = d.address || {};
  let name = ["city", "town", "village", "suburb", "municipality", "county", "district", "state", "country"].map((k) => (a[k] || "").trim()).find(Boolean) || "Unknown";
  const km = 6371 * 2 * Math.asin(Math.sqrt(Math.sin((lat - d.lat) * Math.PI / 360) ** 2 + Math.cos(lat * Math.PI / 180) * Math.cos(d.lat * Math.PI / 180) * Math.sin((lon - d.lon) * Math.PI / 360) ** 2));
  if (km > 2) { const ang = Math.atan2(lon - d.lon, lat - d.lat) * 180 / Math.PI; name = `${["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(((ang + 360) % 360) / 45) % 8]} of ${name}`; }
  return { town: name, cc: (a.country_code || "").toLowerCase() };
}
function amsParts(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "shortOffset" }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const off = /GMT([+-]\d+)(?::(\d+))?/.exec(p.timeZoneName || "GMT+1") || [0, "+1"];
  const sign = off[1][0] === "-" ? "-" : "+", hh = String(Math.abs(+off[1])).padStart(2, "0"), mm = off[2] || "00";
  return { ymd: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}`, iso: `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00${sign}${hh}:${mm}` };
}
// "YYYY-MM-DDTHH:MM" typed as Amsterdam time -> epoch ms
function amsToMs(local) {
  const guess = Date.parse(local + ":00Z");
  const p = amsParts(guess), shown = Date.parse(p.ymd + "T" + p.hm + ":00Z");
  return guess - (shown - guess);
}
const six = (x) => { const [w, f = ""] = Number(x).toFixed(12).split("."); return `${w}.${f.slice(0, 6)}`; };
// coordinates in a post need 3+ decimals (to skip other numbers); in the form 1+ is fine (typed by you)
const coordsIn = (text, minDec = 3) => [...String(text || "").matchAll(new RegExp(String.raw`(-?\d{1,2}\.\d{${minDec},})\s*[,;]\s*(-?\d{1,3}\.\d{${minDec},})`, "g"))]
  .map((m) => ({ lat: +m[1], lon: +m[2], txt: `${m[1]}, ${m[2]}` }))
  .filter((c, i, all) => Math.abs(c.lat) <= 90 && Math.abs(c.lon) <= 180 && all.findIndex((d) => d.lat === c.lat && d.lon === c.lon) === i);
// manual rows (shared) are mixed into the exported rows; dropped again once the export has the same post + spot
let manualSig = null;
function applyManual() {
  if (!base) return;
  const man = store.get("manual"), sig = JSON.stringify(man);
  if (sig === manualSig && base.byId) return;
  manualSig = sig; base.orig = base.orig || base.items;
  const known = (g) => base.orig.some((o) => canonUrl(o.url) === canonUrl(g.url) && Math.abs(o.lat - g.lat) < 0.0005 && Math.abs(o.lon - g.lon) < 0.0005);
  base.items = [...Object.values(man).filter((g) => g && g.id && !known(g)), ...base.orig];
  base.byId = new Map(base.items.map((g) => [g.id, g]));
}
let addDraft = null;
function openAdd() {
  addDraft = null;
  for (const k of ["add-url", "add-text", "add-geos"]) $("#" + k).value = "";
  $("#add-when").value = amsParts(Date.now()).ymd + "T" + amsParts(Date.now()).hm;
  $("#add-info").textContent = "Paste a link and click Fetch (X posts fill in by themselves), or fill in the fields.";
  $("#addmodal").hidden = false; $("#add-url").focus();
}
const cleanPostUrl = (u) => { const x = canonUrl(String(u || "").trim()); return /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\//i.test(x) ? x.replace(/[?#].*$/, "") : x; };
async function fetchAdd() {
  const url = cleanPostUrl($("#add-url").value); $("#add-url").value = url; const ref = postRef({ url });
  addDraft = { url };
  if (!ref || ref.kind !== "x") { $("#add-info").textContent = ref ? "Telegram: fill in the text, time and coordinates yourself." : "Not an X or Telegram post link: fill in the fields yourself."; return; }
  $("#add-info").textContent = "Fetching from FxTwitter…";
  try {
    const r = await fetch(`https://api.fxtwitter.com/status/${ref.id}/en`, { referrerPolicy: "no-referrer" });
    if (!r.ok) throw new Error("post not found (" + r.status + ")");
    const t = (await r.json()).tweet;
    const tr = t.translation && t.translation.text && (t.translation.source_lang || "") !== "en" ? t.translation : null;
    addDraft = { url: `https://x.com/${t.author.screen_name}/status/${t.id}`, author: t.author.name, screen: t.author.screen_name,
                 original: t.text, lang: tr ? tr.source_lang : (t.lang || "en"), translated: !!tr };
    $("#add-text").value = tr ? tr.text : t.text;
    if (t.created_timestamp) { const p = amsParts(t.created_timestamp * 1000); $("#add-when").value = p.ymd + "T" + p.hm; }
    const cs = coordsIn(t.text + " " + (t.quote ? t.quote.text : ""));
    $("#add-geos").value = cs.map((c) => c.txt).join("\n");
    $("#add-info").textContent = `@${t.author.screen_name}${tr ? " · translated from " + tr.source_lang : ""} · ${cs.length} coordinate${cs.length === 1 ? "" : "s"} found${cs.length ? "" : ": add them yourself (one per line)"}.`;
  } catch (e) { $("#add-info").textContent = "Could not fetch the post: " + e.message + ". Fill in the fields yourself."; }
}
async function saveAdd() {
  const url = cleanPostUrl($("#add-url").value);
  if (!/^https?:\/\/\S+\.\S+/.test(url)) return toast("Paste the link of the post first", true);
  const geos = coordsIn($("#add-geos").value, 1);
  if (!geos.length) return toast("Add at least one coordinate (lat, lon)", true);
  const ms = amsToMs($("#add-when").value); if (isNaN(ms)) return toast("Check the date and time", true);
  const sameAs = (a, b) => { const ra = postRef({ url: a }), rb = postRef({ url: b }); return ra && rb ? (ra.id || ra.post) === (rb.id || rb.post) : a === b; };
  const d = addDraft && addDraft.url && sameAs(addDraft.url, url) ? addDraft : { url };
  const p = amsParts(ms), now = amsParts(Date.now()), [plat, short] = shortOf(url);
  $("#add-info").textContent = `Looking up ${geos.length} location${geos.length === 1 ? "" : "s"}…`; $("#add-save").disabled = true;
  try {
    const man = store.get("manual");
    for (const { lat, lon } of geos) {
      let town = "", cc = "";
      try { ({ town, cc } = await nearestPlace(lat, lon)); } catch (e) { toast(e.message + ": town left empty", true); }
      const flag = frontClassify(lat, lon, cc), m = /^([\d.]+) km(?: (\w+) side)?$/.exec(flag), pos = /^(\w+) Position$/.exec(flag);
      const id = 900000000 + Math.floor(Math.random() * 99999999);
      man[id] = { id, manual: true, by: whoAmI(), added: now.iso, iso: p.iso, date: `${p.ymd.slice(8, 10)}/${p.ymd.slice(5, 7)}`, time: p.hm,
        fetched: `${now.ymd} ${now.hm}`, lat, lon, geo: `${six(lat)}, ${six(lon)}`, town_orig: town, cc,
        text_orig: $("#add-text").value.trim(), original: d.original || $("#add-text").value.trim(), lang: d.lang || "", translated_by: d.translated ? "fxtwitter" : "",
        side: m ? (m[2] || "").toUpperCase() : pos ? pos[1].toUpperCase() : "", km: m ? +m[1] : null, flag_text: flag,
        url: d.url || url, platform: plat, short: d.screen ? "@" + d.screen : short, units_ai: [], double: "", double_with: null,
        viewer_url: `${VIEWER}#d=${p.ymd}&map=14/${lat.toFixed(4)}/${lon.toFixed(4)}`,
        maps_url: `https://www.google.com/maps/d/u/0/viewer?mid=1xPxgT8LtUjuspSOGHJc2VzA5O5jWMTE&ll=${lat}%2C${lon}&z=14` };
    }
    store.set("manual", man);
    $("#addmodal").hidden = true;
    toast(`${geos.length} row${geos.length === 1 ? "" : "s"} added`);
    if (base) { applyManual(); matchSheet(); } load();
  } finally { $("#add-save").disabled = false; }
}
$("#addbtn").addEventListener("click", openAdd);
$("#add-fetch").addEventListener("click", fetchAdd);
$("#add-url").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); fetchAdd(); } });
$("#add-save").addEventListener("click", saveAdd);
$("#add-cancel").addEventListener("click", () => ($("#addmodal").hidden = true));
$("#addmodal").addEventListener("keydown", (e) => { if (e.key === "Escape") $("#addmodal").hidden = true; });

// ---- Sync button / modal ---------------------------------------------------------------
function openSyncSettings() {
  $("#sync-token").value = "";
  $("#sync-info").textContent = sync.token ? (sync.state === "error" ? "Problem: " + sync.error : `Connected${sync.user ? " as " + sync.user : ""}. Decisions are shared through ${GH_REPO} (branch ${GH_BRANCH}).`) : "Read-only: you see the shared decisions, your own clicks stay in this browser. Add a key to share them.";
  $("#sync-disconnect").hidden = !sync.token;
  $("#syncmodal").hidden = false; $("#sync-token").focus();
}
$("#syncbtn").addEventListener("click", openSyncSettings);
$("#sync-cancel").addEventListener("click", () => ($("#syncmodal").hidden = true));
$("#syncmodal").addEventListener("keydown", (e) => { if (e.key === "Escape") $("#syncmodal").hidden = true; });
$("#sync-save").addEventListener("click", async () => {
  const t = $("#sync-token").value.trim();
  if (!t) { $("#syncmodal").hidden = true; return; }
  if (!/^(github_pat_|ghp_)[A-Za-z0-9_]{20,}$/.test(t)) return toast("That doesn't look like a GitHub key (github_pat_…)", true);
  sync.token = t;
  await connectSync();
  if (sync.state !== "ok") { $("#sync-info").textContent = "Problem: " + sync.error; return; }
  try { localStorage.setItem("owl.ghtoken", t); } catch {}
  $("#syncmodal").hidden = true;
  toast(`Connected${sync.user ? " as " + sync.user : ""}: decisions are now shared`);
  if (base) { matchSheet(); load(); }
});
$("#sync-disconnect").addEventListener("click", () => {
  try { localStorage.removeItem("owl.ghtoken"); } catch {}
  sync.token = null; sync.user = null; sync.data = null; syncCache.clear();
  $("#syncmodal").hidden = true; toast("Disconnected: read-only now");
  connectSync().then(() => { if (base) { matchSheet(); load(); } });
});
setInterval(pollSync, 60000);

// ---- start -------------------------------------------------------------------------------
(async () => {
  $("#version").textContent = VERSION;
  setMapMode(mapMode);
  syncBtn();
  $("#count").textContent = "loading…";
  $("#rows").innerHTML = '<p class="muted" style="padding:24px 20px">Loading…</p>';
  const timeout = (ms) => new Promise((ok) => setTimeout(() => ok("timeout"), ms));
  const data = api("/api/units").then((d) => (state.units = d.units));
  // everything in parallel; the sheet only needs waiting for when there is no recent copy in this browser
  // with a copy of the decisions in this browser, connectSync applies it at once and checks GitHub in the background
  const syncWait = syncCache.read() ? (connectSync(), null) : connectSync();
  sheetFirst = loadSharedSheet();
  loadSheetArchive();
  setInterval(() => { if (!document.hidden) loadProdeskSheet(); }, 5 * 60e3);
  setInterval(sheetBtn, 60e3);
  const ready = await Promise.race([Promise.all([data, syncWait, sheetCached ? null : sheetFirst]), timeout(10000)]).catch((e) => e);
  if (ready instanceof Error) { state.units = []; $("#count").textContent = "no data"; return toast("Could not load data: " + ready.message, true); }
  if (ready === "timeout") toast("Still waiting for the sheet or GitHub: showing what's there; it will update", true);
  booted = true;
  matchSheet(); sheetBtn();
  await load();
  const m = location.hash.match(/^#\/p\/(\d+)$/);
  if (m) openDetail(+m[1], false);
})();
