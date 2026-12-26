/* مكتبة مشتركة لدوال ربط MEGA — بدون أي حزم خارجية (Node 18+) */
const crypto = require("crypto");

const PROJECT = process.env.FB_PROJECT || "ahmad-shop-94584";
const DBID = process.env.FB_DB || "default";
const API_KEY = process.env.FB_API_KEY || "AIzaSyDj6N6XauetnaG5UcQZJiszvK_of2F4HAg";
const OWNER = (process.env.OWNER_EMAIL || "ahmadmaraiani575@gmail.com").toLowerCase();
const MEGA_BASE = (process.env.MEGA_BASE || "https://mega-game.net/api/fastapi").replace(/\/+$/, "");
const FS_ROOT = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/${DBID}/documents`;
const DOC_PREFIX = `projects/${PROJECT}/databases/${DBID}/documents`;
const PENDING = "قيد المراجعة";

/* ---------- ترميز قيم Firestore ---------- */
function toVal(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "string") return { stringValue: v };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toVal) } };
  if (typeof v === "object") return { mapValue: { fields: toFields(v) } };
  return { stringValue: String(v) };
}
function toFields(o) {
  const f = {};
  for (const k of Object.keys(o)) if (o[k] !== undefined) f[k] = toVal(o[k]);
  return f;
}
function fromVal(v) {
  if (!v) return null;
  if ("stringValue" in v) return v.stringValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("nullValue" in v) return null;
  if ("timestampValue" in v) return v.timestampValue;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(fromVal);
  if ("mapValue" in v) return fromFields(v.mapValue.fields || {});
  return null;
}
function fromFields(f) {
  const o = {};
  for (const k of Object.keys(f || {})) o[k] = fromVal(f[k]);
  return o;
}
function fromDoc(d) {
  if (!d || !d.name) return null;
  return { id: d.name.split("/").pop(), path: d.name.slice(DOC_PREFIX.length + 1), data: fromFields(d.fields || {}), updateTime: d.updateTime };
}

/* ---------- توكن حساب الخدمة (JWT) ---------- */
let svc = null, tokenCache = { t: "", exp: 0 };
function loadSvc() {
  if (svc) return svc;
  let raw = process.env.FIREBASE_SERVICE_ACCOUNT || "";
  if (!raw) throw new Error("FIREBASE_SERVICE_ACCOUNT غير مضبوط");
  raw = raw.trim();
  if (raw[0] !== "{") raw = Buffer.from(raw, "base64").toString("utf8");
  svc = JSON.parse(raw);
  svc.private_key = String(svc.private_key || "").replace(/\\n/g, "\n");
  return svc;
}
const b64u = (b) => Buffer.from(b).toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
async function accessToken() {
  const now = Math.floor(Date.now() / 1000);
  if (tokenCache.t && tokenCache.exp - 60 > now) return tokenCache.t;
  const s = loadSvc();
  const head = b64u(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64u(JSON.stringify({ iss: s.client_email, scope: "https://www.googleapis.com/auth/datastore", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3300 }));
  const sig = crypto.createSign("RSA-SHA256").update(head + "." + claim).sign(s.private_key);
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=" + encodeURIComponent("urn:ietf:params:oauth:grant-type:jwt-bearer") + "&assertion=" + head + "." + claim + "." + b64u(sig),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error("تعذّر الحصول على توكن Google: " + (j.error_description || j.error || r.status));
  tokenCache = { t: j.access_token, exp: now + (j.expires_in || 3300) };
  return tokenCache.t;
}

/* ---------- Firestore REST ---------- */
async function fsReq(method, url, body) {
  const r = await fetch(url, { method, headers: { Authorization: "Bearer " + (await accessToken()), "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const txt = await r.text();
  let j = {};
  try { j = txt ? JSON.parse(txt) : {}; } catch (e) { j = { raw: txt }; }
  if (!r.ok) {
    const err = new Error((j.error && j.error.message) || "Firestore " + r.status);
    err.status = r.status; err.code = j.error && j.error.status;
    throw err;
  }
  return j;
}
async function getDoc(path) {
  try { return fromDoc(await fsReq("GET", `${FS_ROOT}/${path}`)); }
  catch (e) { if (e.status === 404) return null; throw e; }
}
async function queryDocs(collection, filters) {
  const where = filters.length === 1
    ? { fieldFilter: { field: { fieldPath: filters[0][0] }, op: "EQUAL", value: toVal(filters[0][1]) } }
    : { compositeFilter: { op: "AND", filters: filters.map(([f, v]) => ({ fieldFilter: { field: { fieldPath: f }, op: "EQUAL", value: toVal(v) } })) } };
  const j = await fsReq("POST", `${FS_ROOT}:runQuery`, { structuredQuery: { from: [{ collectionId: collection }], where, limit: 300 } });
  return (j || []).filter((x) => x.document).map((x) => fromDoc(x.document));
}
/* كتابات الدفعة */
const wUpdate = (path, obj, pre) => {
  const w = { update: { name: `${DOC_PREFIX}/${path}`, fields: toFields(obj) }, updateMask: { fieldPaths: Object.keys(obj).filter((k) => obj[k] !== undefined) } };
  if (pre) w.currentDocument = pre;
  return w;
};
const wSet = (path, obj) => ({ update: { name: `${DOC_PREFIX}/${path}`, fields: toFields(obj) } });
const wIncr = (path, inc) => ({
  update: { name: `${DOC_PREFIX}/${path}`, fields: {} },
  updateTransforms: Object.keys(inc).map((k) => ({ fieldPath: k, increment: { doubleValue: inc[k] } })),
  currentDocument: { exists: true },
});
async function commit(writes) {
  return fsReq("POST", `${FS_ROOT}:commit`, { writes });
}

/* ---------- التحقق من المستخدم ---------- */
async function verifyUser(event) {
  const h = (event.headers && (event.headers.authorization || event.headers.Authorization)) || "";
  const m = /^Bearer\s+(.+)$/i.exec(h);
  if (!m) return null;
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${API_KEY}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idToken: m[1] }),
  });
  const j = await r.json();
  const u = j && j.users && j.users[0];
  if (!u) return null;
  const email = String(u.email || "").toLowerCase();
  let admin = false;
  if (u.emailVerified && email) {
    if (email === OWNER) admin = true;
    else admin = !!(await getDoc("admins/" + encodeURIComponent(email)));
  }
  return { uid: u.localId, email, verified: !!u.emailVerified, admin };
}

/* ---------- عميل MEGA ---------- */
async function mega(path, params) {
  const token = process.env.MEGA_TOKEN;
  if (!token) throw new Error("MEGA_TOKEN غير مضبوط");
  let url = MEGA_BASE + path;
  if (params) url += "?" + params;
  const ctl = new AbortController();
  const tm = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(url, { headers: { apiToken: token, Accept: "application/json" }, signal: ctl.signal });
    const txt = await r.text();
    let j = null;
    try { j = JSON.parse(txt); } catch (e) { /* ليس JSON */ }
    return { status: r.status, json: j, text: txt.slice(0, 300) };
  } finally { clearTimeout(tm); }
}
const isErrBody = (j) => !j || j.error === true || j.status === false;

let prodCache = { t: 0, list: null };
async function megaProducts(force) {
  if (!force && prodCache.list && Date.now() - prodCache.t < 5 * 60000) return prodCache.list;
  const r = await mega("/products");
  const list = r.status === 200 && r.json && r.json.data && r.json.data.products;
  if (!Array.isArray(list)) throw new Error("تعذّر جلب منتجات MEGA (" + r.status + ")");
  prodCache = { t: Date.now(), list };
  return list;
}

const round2 = (n) => Math.round(n * 100) / 100;
const round3 = (n) => Math.round(n * 1000) / 1000;
const tkPk = (pk) => String(pk || "").replace(/\s*—.*$/, "").replace(/\s*\(-.*$/, "").trim().slice(0, 40);
function maskNm(u, email) {
  const n = String((u && u.name) || String(email || "").split("@")[0] || "").trim().split(/\s+/)[0] || "User";
  return n.slice(0, Math.min(5, n.length)) + "***";
}
const uuid = () => crypto.randomUUID();
const J = (code, obj) => ({ statusCode: code, headers: { "Content-Type": "application/json" }, body: JSON.stringify(obj) });

module.exports = {
  PENDING, OWNER, toVal, fromVal, fromFields, getDoc, queryDocs, commit, wUpdate, wSet, wIncr,
  verifyUser, mega, isErrBody, megaProducts, round2, round3, tkPk, maskNm, uuid, J,
};
