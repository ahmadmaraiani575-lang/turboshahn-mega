/* مجدولة: تتابع الطلبات المعلّقة تلقائياً (انظر netlify.toml) */
const L = require("./_lib");
const M = require("./_mega");
exports.handler = async () => {
  try {
    const docs = (await L.queryDocs("orders", [["st", L.PENDING]])).filter((d) => d.data.mega && M.ACTIVE.includes(d.data.mega.st));
    const res = docs.length ? await M.syncDocs(docs) : { n: 0 };
    return L.J(200, { ok: true, n: docs.length, ...res });
  } catch (e) {
    return L.J(500, { ok: false, msg: String(e.message).slice(0, 160) });
  }
};
