const L = require("./_lib");
const M = require("./_mega");
exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return L.J(405, { ok: false, code: "method" });
  try {
    const me = await L.verifyUser(event);
    if (!me) return L.J(401, { ok: false, code: "auth" });
    let b = {};
    try { b = JSON.parse(event.body || "{}"); } catch (e) { /* فارغ */ }
    const id = String(b.orderId || "");
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(id)) return L.J(400, { ok: false, code: "bad" });
    return L.J(200, await M.sendOrder(id, me, { retry: !!b.retry }));
  } catch (e) {
    return L.J(500, { ok: false, code: "server", msg: String(e.message).slice(0, 160) });
  }
};
