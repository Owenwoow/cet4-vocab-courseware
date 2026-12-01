/* 我的笔记（记法笔记）单元测试：node --test tests/ */
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Memo = require("../site/memo.js");

function mockSync(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get: (k, fb) => (map.has(k) ? map.get(k) : fb),
    set: (k, v) => map.set(k, v),
    entries: p => [...map].filter(([k]) => k.startsWith(p)).map(([k, v]) => [k.slice(p.length), v]),
    raw: map,
  };
}

test("normLinks：去重、转小写、去掉自己、最多 5 个，支持数组与逗号分隔", () => {
  assert.deepEqual(
    Memo.normLinks(["Dentist", "dental", "dentist", "  DENT  ", "a", "b", "c", "d", "e"], "Dental"),
    ["dentist", "dent", "a", "b", "c"]
  );
  assert.deepEqual(
    Memo.normLinks("dentist， Dental、gum; tooth\nroot, extra", "dental"),
    ["dentist", "gum", "tooth", "root", "extra"]
  );
  assert.deepEqual(Memo.normLinks("", "dental"), []);
});

test("match：词、相关词、笔记内容、释义任意命中，不分大小写", () => {
  const m = {w: "dental", t: "dent=牙；-al 形容词…的", ln: ["dentist"]};
  const meanOf = w => ({dental: "adj. 牙齿的，牙科的", dentist: "n. 牙医"}[w] || "");
  assert.equal(Memo.match(m, "", meanOf), true);
  assert.equal(Memo.match(m, "DENT", meanOf), true);
  assert.equal(Memo.match(m, "dentist", meanOf), true);
  assert.equal(Memo.match(m, "形容词", meanOf), true);
  assert.equal(Memo.match(m, "牙科", meanOf), true);
  assert.equal(Memo.match(m, "医学", meanOf), false);
});

test("group：互相引用或单向引用都归入同一组，独立笔记单独成组", () => {
  const dental = {w: "dental", t: "牙科的", ln: ["dentist"], u: 300};
  const specific = {w: "specific", t: "自创记法", ln: [], u: 250};
  const dentist = {w: "dentist", t: "牙医", ln: [], u: 200}; // 只有 dental 写了 ln
  const adapt = {w: "adapt", t: "适应", ln: ["adopt"], u: 150};
  const adopt = {w: "adopt", t: "收养", ln: ["adapt"], u: 100}; // 互相引用

  const groups = Memo.group([dental, specific, dentist, adapt, adopt]);
  assert.deepEqual(groups.map(g => g.map(x => x.w)), [
    ["dental", "dentist"],
    ["specific"],
    ["adapt", "adopt"],
  ]);
});

test("存取：首次写入补齐元数据，编辑保留首次元数据，清空变墓碑 0", () => {
  const db = mockSync();
  const created = Memo.save("Dental", {t: "dent=牙", ln: ["Dentist"]}, {k: "u08-l01", src: "confuse", at: "2026-12-01", now: 1000}, db);
  assert.deepEqual(created, {
    w: "dental", t: "dent=牙", ln: ["dentist"], k: "u08-l01", src: "confuse", at: "2026-12-01", u: 1000,
  });
  assert.deepEqual(Memo.get("dental", db), created);

  const edited = Memo.save("dental", {t: "dent=牙；-al 形容词", ln: ["dentist"]}, {k: "u09-l01", src: "back", at: "2026-12-02", now: 2000}, db);
  assert.equal(edited.k, "u08-l01");
  assert.equal(edited.src, "confuse");
  assert.equal(edited.at, "2026-12-01");
  assert.equal(edited.u, 2000);
  assert.equal(edited.t, "dent=牙；-al 形容词");

  const deleted = Memo.save("dental", {t: "   ", ln: []}, {now: 3000}, db);
  assert.equal(deleted, null);
  assert.equal(db.raw.get("memo:dental"), 0);
  assert.equal(Memo.get("dental", db), null);
  assert.deepEqual(Memo.all(db), []);
});
