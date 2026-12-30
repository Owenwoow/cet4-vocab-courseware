"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "../site/app.js"), "utf8");
const settings = source.slice(source.indexOf("const VOICE_NAMES ="), source.indexOf("function setS("));
const renderCode = source.slice(source.indexOf("const seg ="), source.indexOf("/* ---------- 设置页：导出"));

test("新用户默认学习量与已保存设置兼容", () => {
  const load = entries => vm.runInNewContext(settings + "\nloadSettings(); ({S, MINUTE_OPTIONS})", {Sync: {entries: () => entries}});
  const {S: fresh, MINUTE_OPTIONS} = load([]);
  assert.deepEqual([fresh.dailyMinutes, fresh.minNew, fresh.roundSize, fresh.learnStages, fresh.autoNext], [20, 5, 10, 1, true]);
  assert.deepEqual([fresh.examDate, fresh.targetDate], ["", ""]);
  assert.equal(fresh.contextChunks, false);
  assert.equal(fresh.newStudy, "book");
  assert.deepEqual(Array.from(MINUTE_OPTIONS, ([n]) => n), [15, 20, 30, 45, 60]);
  const {S: saved} = load([["dailyMinutes", 90], ["minNew", 0], ["roundSize", 25], ["learnStages", 2], ["autoNext", false], ["examDate", "2027-06-12"], ["targetDate", "2027-05-15"], ["dailyCap", 120], ["learningMode", "quick"]]);
  assert.deepEqual([saved.dailyMinutes, saved.minNew, saved.roundSize, saved.learnStages, saved.autoNext], [90, 0, 25, 2, false]);
  assert.deepEqual([saved.examDate, saved.targetDate], ["2027-06-12", "2027-05-15"]);
  assert.equal(load([["contextChunks", true]]).S.contextChunks, true);
});

test("设置页保留原分块结构与顺序，1/2/3 关联动显隐子开关并展示明日实时预览", () => {
  function renderWith(override = {}, summary = {started: true, minutes: 20, words: 33, reviewWords: 28, newWords: 5, allAvailable: false, next: {minutes: 30, words: 45, reviewWords: 20, newWords: 25, allAvailable: false}}) {
    const view = {innerHTML: ""};
    const ctx = {
      Sync: {entries: () => [], connected: false},
      known: new Set(),
      L: null,
      AUD: {voices: []},
      prevHash: "#/",
      Study: {isStudy: () => true, timeSummary: () => summary},
      esc: s => String(s ?? ""),
      bkPreview: () => "",
      renderSyncPanel: () => {},
      $: sel => sel === "#settingsView" ? view : null,
      allEntries: () => [{word: "hello"}],
    };
    vm.runInNewContext(settings + "\nloadSettings(); Object.assign(S, " + JSON.stringify(override) + ");\n" + renderCode + "\nrenderSettings();", ctx);
    return view.innerHTML;
  }
  const h1 = renderWith({learnStages: 1});
  const order = ["<h2>发音</h2>", "<h2>今日学习</h2>", "<h2>新词学习</h2>", "<h2>课文阅读</h2>", "<h2>课件配套脚本</h2>", "<h2>自由抽查</h2>", "<h2>磨耳朵</h2>", "<h2>外观</h2>", "<h2>数据</h2>", 'id="syncPanel"'];
  assert.match(h1, /data-set="newStudy" data-val="book"/);
  assert.match(h1, /data-set="minNew" data-val="0" class="">先清复习<\/button><button data-set="minNew" data-val="5" class="on">保底 1 段<\/button>/);
  assert.doesNotMatch(h1, /保底 5 词|保底 10 词/);
  assert.match(renderWith({minNew: 10}), /data-set="minNew" data-val="5" class="on">保底 1 段<\/button>/);
  assert.match(renderWith({minNew: 0}), /data-set="minNew" data-val="0" class="on">先清复习<\/button>/);
  assert.doesNotMatch(h1, /每个新词过几关/);
  const idxs = order.map(tok => h1.indexOf(tok));
  assert.ok(idxs.every(i => i >= 0));
  assert.deepEqual(idxs, [...idxs].sort((a, b) => a - b));
  assert.match(h1, /按当前设置，明日预计约 45 词（30 分钟：复习 20 · 新词 25）/);
  assert.doesNotMatch(h1, /新词听音关卡|新词拼写关卡|自由学新词一次学多少|1\.25 倍|90 分钟|settings-more/);
  assert.match(h1, /句中语境理解（中文词块排序）/);
  assert.match(renderWith({contextChunks: true}), /data-set="contextChunks"[^>]*checked/);
  const h2 = renderWith({newStudy: "cards", learnStages: 2});
  assert.match(h2, /保底 5 词/);
  assert.match(h2, /保底 10 词/);
  assert.doesNotMatch(h2, /保底 1 段/);
  assert.match(h2, /新词听音关卡/);
  assert.doesNotMatch(h2, /新词拼写关卡/);
  const h3 = renderWith({newStudy: "cards", learnStages: 3});
  assert.match(h3, /新词听音关卡/);
  assert.match(h3, /新词拼写关卡/);
});
