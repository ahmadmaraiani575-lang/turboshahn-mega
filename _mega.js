/* منطق الإرسال والمزامنة مع MEGA */
const L = require("./_lib");
const { PENDING } = L;

const ACTIVE = ["sending", "processing", "retry"];
const isPre = (e) => e && (e.status === 409 || e.status === 412 || /precondition|ABORTED|already exists/i.test(String(e.code) + " " + e.message));

function pickNo(j) {
  const d = j && j.data;
  if (!d) return "";
  return String(d.order_number || (d.order && d.order.order_number) || (d.orders && d.orders[0] && d.orders[0].order_number) || d.id || "") || "";
}

/* إرسال الطلب إلى MEGA بنفس الـ uuid (آمن للتكرار) */
async function doSend(path, m, field, pidVal) {
  const params = `qty=${encodeURIComponent(m.qty)}&${encodeURIComponent(field)}=${encodeURIComponent(pidVal)}&uuid=${encodeURIComponent(m.uuid)}`;
  let next;
  try {
    const r = await L.mega(`/requestorder/${encodeURIComponent(m.pid)}/params`, params);
    if (r.status === 200 && r.json && !L.isErrBody(r.json)) next = { ...m, st: "processing", no: pickNo(r.json) || m.no || "", t: Date.now() };
    else if (r.status === 429) next = { ...m, st: "retry", t: Date.now() };
    else if (r.status >= 500 || r.status === 409 || (r.status === 200 && !r.json)) next = { ...m, st: "sending", t: Date.now() };
    else next = { ...m, st: "failed", err: String((r.json && r.json.message) || r.text || r.status).slice(0, 200), t: Date.now() };
  } catch (e) {
    next = { ...m, st: "sending", t: Date.now() }; // انقطاع: لا نعرف هل نُفّذ، سنتحقق بالـ uuid
  }
  await L.commit([L.wUpdate(path, { mega: next })]);
  return next;
}

function fieldFor(prod) {
  const f = (prod.daynamicFields || []).filter((x) => x && x.required !== false);
  return f.length === 1 ? f[0].name : null;
}

async function sendOrder(orderId, actor, opts) {
  opts = opts || {};
  const order = await L.getDoc("orders/" + orderId);
  if (!order) return { ok: false, code: "notfound" };
  const o = order.data;
  if (!(actor.admin || actor.uid === o.uid)) return { ok: false, code: "forbidden" };
  if (o.st !== PENDING) return { ok: false, code: "closed" };
  if (o.mega && !(opts.retry && actor.admin && o.mega.st === "failed")) return { ok: true, already: true, mega: o.mega };
  if ((o.omode || "id") !== "id" || !o.pid || o.pid === "-") return { ok: false, code: "mode" };
  const app = await L.getDoc("apps/" + o.appId);
  if (!app || app.data.megaOn !== true || app.data.name !== o.app) return { ok: false, code: "off" };
  const pk = Array.isArray(app.data.pk) ? app.data.pk[Number(o.idx)] : null;
  const mid = pk && Number(pk.mid), qty = pk && (Number(pk.mq) || 1);
  if (!(mid > 0) || !Number.isInteger(mid) || !(qty >= 1) || !Number.isInteger(qty)) return { ok: false, code: "nomap" };
  const fail = async (msg) => { await L.commit([L.wUpdate(order.path, { mega: { uuid: L.uuid(), st: "failed", err: msg, pid: mid, qty, t: Date.now(), n: 0 } })]); return { ok: false, code: "manual", msg }; };
  let prod;
  try { prod = (await L.megaProducts()).find((p) => Number(p.id) === mid); } catch (e) { return { ok: false, code: "megadown", msg: e.message }; }
  if (!prod) return fail("المنتج غير موجود عند MEGA");
  if (Number(prod.isActive) !== 1) return fail("المنتج متوقف عند MEGA");
  if (qty < (Number(prod.minCount) || 1) || qty > (Number(prod.maxCount) || 1e9)) return fail("الكمية خارج حدود MEGA");
  const field = fieldFor(prod);
  if (!field) return fail("المنتج يحتاج حقولاً غير الـ ID (تنفيذ يدوي)");
  const m0 = { uuid: L.uuid(), st: "sending", n: 1, pid: mid, qty, f: field, t: Date.now() };
  try { await L.commit([L.wUpdate(order.path, { mega: m0 }, { updateTime: order.updateTime })]); }
  catch (e) { if (isPre(e)) return { ok: false, code: "busy" }; throw e; }
  const m = await doSend(order.path, m0, field, o.pid);
  return { ok: m.st !== "failed", mega: m };
}

/* ---------- نتائج الاستعلام ---------- */
function listOf(j) { return (j && j.data && (j.data.orders || j.data.order && [j.data.order])) || []; }
const stOf = (r) => String(r && r.status || "").toLowerCase();

async function finalizeComplete(order, r) {
  const o = order.data, amt = Number(o.amt) || 0;
  const u = await L.getDoc("users/" + o.uid);
  const sett = await L.getDoc("settings/main");
  const pct = Number(sett && sett.data.agentPct) || 0;
  const codes = Array.isArray(r.codes) ? r.codes.filter(Boolean).map(String) : [];
  const m = { ...o.mega, st: "completed", no: r.order_number || (o.mega && o.mega.no) || "", t: Date.now() };
  const upd = { st: "مكتمل", doneBy: "mega", doneName: "MEGA (تلقائي)", mega: m };
  if (codes.length) upd.dCode = codes.join("\n").slice(0, 600);
  const writes = [];
  let ag = null;
  if (u && u.data.referredBy && u.data.referredBy !== o.uid && pct > 0) {
    const a = await L.getDoc("agents/" + u.data.referredBy), s = await L.getDoc("agentStats/" + u.data.referredBy);
    if (a && a.data.st === "نشط" && s) { const com = L.round3(amt * pct / 100); if (com > 0) ag = { id: u.data.referredBy, com }; }
  }
  if (ag) { upd.agent = ag.id; upd.com = ag.com; }
  writes.push(L.wUpdate(order.path, upd, { updateTime: order.updateTime }));
  if (u) writes.push(L.wIncr("users/" + o.uid, { totalSpent: amt, points: L.round3(amt * 0.01) }));
  if (ag) writes.push(L.wIncr("agentStats/" + ag.id, { sales: amt, commission: ag.com, earned: ag.com }));
  writes.push(L.wSet("ticker/" + order.id, { app: String(o.app || "").slice(0, 40), pk: L.tkPk(o.pk), nm: L.maskNm(u && u.data, o.email), t: Date.now() }));
  await L.commit(writes);
}
async function finalizeReject(order, r) {
  const o = order.data, amt = Number(o.amt) || 0;
  const why = String((r.notes && r.notes[0]) || r.noteplus || "ألغى المزوّد الطلب").slice(0, 200);
  const m = { ...o.mega, st: "cancelled", no: r.order_number || (o.mega && o.mega.no) || "", t: Date.now() };
  const writes = [L.wUpdate(order.path, { st: "مرفوض", doneBy: "mega", doneName: "MEGA (تلقائي)", reason: why, mega: m }, { updateTime: order.updateTime })];
  if (amt > 0) writes.push(L.wIncr("users/" + o.uid, { balance: amt }));
  await L.commit(writes);
}

/* مزامنة مجموعة طلبات نشطة */
async function syncDocs(docs) {
  const out = { done: 0, rejected: 0, processing: 0, resent: 0, failed: 0, rate: false, errors: [] };
  docs = docs.filter((d) => d.data.st === PENDING && d.data.mega && ACTIVE.includes(d.data.mega.st));
  for (let i = 0; i < docs.length && !out.rate; i += 50) {
    const chunk = docs.slice(i, i + 50);
    let found = new Map();
    const byUuid = async (arr) => {
      const r = await L.mega("/checkordersbyuuid", "uuids=" + encodeURIComponent(arr.map((d) => d.data.mega.uuid).join(",")));
      if (r.status === 429) { out.rate = true; return false; }
      if (r.status !== 200 || !r.json) return r.status === 404 ? true : false;
      const list = listOf(r.json);
      for (const d of arr) {
        const m = d.data.mega;
        let x = list.find((y) => y && (y.uuid === m.uuid || y.order_uuid === m.uuid)) || (m.no && list.find((y) => y && y.order_number === m.no));
        if (!x && arr.length === 1 && list.length === 1) x = list[0];
        if (x) found.set(d.id, x);
      }
      return true;
    };
    try {
      const okb = await byUuid(chunk);
      if (okb && chunk.length > 1 && !chunk.every((d) => found.has(d.id)) && !out.rate) {
        // قد لا يُرجع MEGA الـ uuid داخل النتيجة: نسأل عن كل طلب منفرداً
        for (const d of chunk) { if (found.has(d.id)) continue; if (out.rate) break; await byUuid([d]); }
      }
    } catch (e) { out.errors.push("check: " + e.message); continue; }
    for (const d of chunk) {
      const m = d.data.mega, x = found.get(d.id);
      try {
        if (x) {
          const s = stOf(x);
          if (s === "completed" || s === "complete" || s === "success") { await finalizeComplete(d, x); out.done++; }
          else if (["cancelled", "canceled", "rejected", "failed", "refunded"].includes(s)) { await finalizeReject(d, x); out.rejected++; }
          else {
            const nm = { ...m, st: "processing", no: x.order_number || m.no || "", ms: s.slice(0, 30), t: m.st === "processing" ? m.t : Date.now() };
            if (nm.st !== m.st || nm.no !== m.no || nm.ms !== m.ms) await L.commit([L.wUpdate(d.path, { mega: nm })]);
            out.processing++;
          }
        } else if (!out.rate && (m.st === "sending" || m.st === "retry")) {
          const age = Date.now() - (m.t || 0);
          if (age < (m.st === "retry" ? 65000 : 90000)) continue;
          if ((m.n || 1) >= 4) { await L.commit([L.wUpdate(d.path, { mega: { ...m, st: "failed", err: "تعذّر التأكد من تنفيذ الطلب عند MEGA", t: Date.now() } })]); out.failed++; continue; }
          const m2 = { ...m, n: (m.n || 1) + 1 };
          const r = await doSend(d.path, m2, m.f || "Player_ID", d.data.pid);
          out.resent++;
          if (r.st === "failed") out.failed++;
        }
      } catch (e) {
        out.errors.push(d.id + ": " + (isPre(e) ? "تغيّر الطلب أثناء المعالجة" : e.message));
      }
    }
  }
  return out;
}

module.exports = { sendOrder, syncDocs, ACTIVE, doSend };
