const L = require("./_lib");
const M = require("./_mega");
exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return L.J(405, { ok: false });
  try {
    const me = await L.verifyUser(event);
    if (!me) return L.J(401, { ok: false, code: "auth" });
    let b = {};
    try { b = JSON.parse(event.body || "{}"); } catch (e) { /* فارغ */ }
    const f = [["st", L.PENDING]];
    if (!(me.admin && b.all)) f.push(["uid", me.uid]);
    const docs = (await L.queryDocs("orders", f)).filter((d) => d.data.mega && M.ACTIVE.includes(d.data.mega.st));
    const res = docs.length ? await M.syncDocs(docs) : { done: 0, rejected: 0, processing: 0, resent: 0, failed: 0, errors: [] };
    return L.J(200, { ok: true, n: docs.length, ...res });
  } catch (e) {
    return L.J(500, { ok: false, code: "server", msg: String(e.message).slice(0, 160) });
  }
};
