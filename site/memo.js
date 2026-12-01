/* 我的笔记（记法笔记）：数据读写与纯函数（浏览器里是全局 Memo，Node 里 require 进来跑单元测试）
   同步键：memo:<原形> = {w 原形, t 记法正文(<=300字), ln 相关词(最多5个), k 首次记录所在课id, src 来源(confuse/back/list), at 首次学习日, u 修改时间戳}
   删除记 0（墓碑），不删键。 */
"use strict";
const Memo = (() => {
  const MAX_LEN = 300, MAX_LINKS = 5;
  const normWord = w => String(w ?? "").trim().toLowerCase();

  /* 相关词规范化：去重、转小写、去掉自己、最多 5 个（支持数组或逗号分隔字符串） */
  function normLinks(ln, self) {
    const me = normWord(self);
    const raw = Array.isArray(ln) ? ln : typeof ln === "string" ? ln.split(/[,，、;\n]+/) : [];
    const seen = new Set(), out = [];
    for (const item of raw) {
      const w = normWord(item);
      if (!w || w === me || seen.has(w)) continue;
      seen.add(w);
      out.push(w);
      if (out.length >= MAX_LINKS) break;
    }
    return out;
  }

  /* 搜索匹配：词、相关词、笔记内容、释义里任意一处包含关键词就算匹配，不分大小写 */
  function match(memo, q, meanOf) {
    const needle = String(q ?? "").trim().toLowerCase();
    if (!needle) return true;
    if (!memo) return false;
    if (normWord(memo.w).includes(needle)) return true;
    if ((memo.ln || []).some(w => normWord(w).includes(needle))) return true;
    if (String(memo.t || "").toLowerCase().includes(needle)) return true;
    if (typeof meanOf === "function" && String(meanOf(memo.w) || "").toLowerCase().includes(needle)) return true;
    return false;
  }

  /* 按相关词连通分量分组：dental ↔ dentist 无论双向或单向引用都归入同一组，保持各组按最新修改顺序排 */
  function group(memos) {
    const list = (memos || []).filter(Boolean);
    if (!list.length) return [];
    const parent = new Map();
    const find = x => {
      if (!parent.has(x)) parent.set(x, x);
      let r = x;
      while (parent.get(r) !== r) r = parent.get(r);
      let c = x;
      while (parent.get(c) !== r) { const n = parent.get(c); parent.set(c, r); c = n; }
      return r;
    };
    const unite = (a, b) => {
      const ra = find(a), rb = find(b);
      if (ra !== rb) parent.set(rb, ra);
    };
    for (const m of list) {
      const w = normWord(m.w);
      find(w);
      for (const link of m.ln || []) {
        const lw = normWord(link);
        if (lw && lw !== w) unite(w, lw);
      }
    }
    const buckets = new Map();
    for (const m of list) {
      const root = find(normWord(m.w));
      if (!buckets.has(root)) buckets.set(root, []);
      buckets.get(root).push(m);
    }
    return [...buckets.values()];
  }

  const pure = {normWord, normLinks, match, group};
  const store = s => s || (typeof Sync !== "undefined" ? Sync : null);

  function get(w, s) {
    const word = normWord(w), db = store(s);
    if (!word || !db) return null;
    const v = db.get("memo:" + word, 0);
    return v && typeof v === "object" ? v : null;
  }

  function remove(w, s) {
    const word = normWord(w), db = store(s);
    if (!word || !db) return;
    db.set("memo:" + word, 0);
  }

  function save(w, data = {}, ctx = {}, s) {
    const word = normWord(w), db = store(s);
    if (!word || !db) return null;
    const text = String(data.t ?? "").replace(/\r\n?/g, "\n").trim().slice(0, MAX_LEN);
    const links = normLinks(data.ln, word);
    if (!text && !links.length) { remove(word, db); return null; }
    const prev = get(word, db);
    const rec = {
      w: word,
      t: text,
      ln: links,
      k: prev?.k || ctx.k || "",
      src: prev?.src || ctx.src || "back",
      at: prev?.at || ctx.at || "",
      u: ctx.now || Date.now(),
    };
    db.set("memo:" + word, rec);
    return rec;
  }

  function all(s) {
    const db = store(s);
    if (!db) return [];
    return db.entries("memo:")
      .map(([, v]) => v)
      .filter(v => v && typeof v === "object")
      .sort((a, b) => (b.u || 0) - (a.u || 0));
  }

  return {pure, normWord, normLinks, match, group, get, save, remove, all, MAX_LEN, MAX_LINKS};
})();
if (typeof module === "object" && module.exports) module.exports = Memo;
