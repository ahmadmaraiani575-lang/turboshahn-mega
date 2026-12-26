const L = require("./_lib");
exports.handler = async (event) => {
  try {
    const me = await L.verifyUser(event);
    if (!me || !me.admin) return L.J(403, { ok: false, code: "auth" });
    const what = (event.queryStringParameters && event.queryStringParameters.what) || "balance";
    if (what === "products") {
      const list = await L.megaProducts(true);
      return L.J(200, { ok: true, products: list.map((p) => ({ id: p.id, name: p.name, price: p.price, active: p.isActive, min: p.minCount, max: p.maxCount, game: p.gameName, fields: (p.daynamicFields || []).map((f) => f.name) })) });
    }
    const r = await L.mega("/balance");
    if (r.status !== 200 || !r.json || L.isErrBody(r.json)) return L.J(200, { ok: false, code: "mega", msg: String((r.json && r.json.message) || r.status) });
    return L.J(200, { ok: true, name: r.json.data && r.json.data.name, balance: r.json.data && r.json.data.balance });
  } catch (e) {
    return L.J(500, { ok: false, code: "server", msg: String(e.message).slice(0, 160) });
  }
};
