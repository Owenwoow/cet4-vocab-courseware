"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const SRS = require("../site/srs.js"), Recall = require("../site/recall.js"), Video = require("../site/video.js"), Vocab = require("../site/vocab.js");
const ContextQuiz = require("../site/context.js");
const day = "2026-10-31", yesterday = SRS.add(day, -1);
const read = file => fs.readFileSync(path.join(__dirname, "../site", file), "utf8");
const json = file => JSON.parse(read(file));
const copy = value => JSON.parse(JSON.stringify(value));
const studySource = read("study.js");
const memoSource = read("memo.js");
// 加载真正的课文点击处理器，与学习页监听器一起测试同一次冒泡；不复制处理逻辑。
const app = read("app.js");
const courseClicks = app.slice(app.indexOf('document.addEventListener("click", e => {', app.indexOf("/* ---------- 其他点击")), app.indexOf("/* ---------- 设置页"));
const exampleHelpers = app.slice(app.indexOf("const ICON_PATHS ="), app.indexOf("function cardHTML")) + "\n"
  + app.slice(app.indexOf("function showExampleSource("), app.indexOf('$("#groups").addEventListener("change"'));

function harness(hash = "#/drill/due", saved = {}, {withoutContextFor} = {}) {
  const data = new Map(Object.entries(copy(saved))), plays = [], speech = [], readRates = [], copied = [], messages = [], listeners = new Map();
  const ids = new Map(), handlers = {}, windowEvents = new Map();
  const book = json("data/book.json");
  if (withoutContextFor) book.contextLessons = book.contextLessons.filter(id => id !== withoutContextFor);
  let generation = 0, studyDay = day;
  const view = {
    _html: "", get innerHTML() { return this._html; }, set innerHTML(html) { this._html = html; generation++; },
    querySelectorAll: () => [], querySelector: selector => /^\.chunk-answer$|^\.chunk-pool |^\[data-chunk-check\]$/.test(selector)
      ? {innerHTML: "", setAttribute() {}, removeAttribute() {}, toggleAttribute() {}, focus() {}}
      : null,
    addEventListener(type, fn) { handlers[type] = fn; },
  };
  ids.set("#studyView", view);
  const $ = selector => {
    if (!ids.has(selector)) ids.set(selector, {style: {}, textContent: "", focus() {}});
    return ids.get(selector);
  };
  const Sync = {
    get: (key, fallback) => data.has(key) ? data.get(key) : fallback,
    set: (key, value) => data.set(key, copy(value)),
    setMany: pairs => pairs.forEach(([key, value]) => data.set(key, copy(value))),
    entries: prefix => [...data].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => [key.slice(prefix.length), value]),
  };
  for (const [lid, word] of [["u07-l01", "specific"], ["u08-l01", "dose"]]) {
    const lesson = json(`data/lessons/${lid}.json`), group = lesson.groups.find(g => g.entries.some(e => e.word === word));
    const entry = group.entries.find(e => e.word === word);
    if (!data.has("srs:" + word)) data.set("srs:" + word, {...SRS.freshCard(yesterday, word),
      ...(hash === "#/drill/more" ? {a: SRS.add(day, -10), s: 2, n: 2, v: 2, t: yesterday, r: "g", h: "gg", d: day} : {}),
      k: lid, g: group.no, o: entry.no, f: entry.freq});
    if (!data.has(`learn:${lid}:g${group.no}`)) data.set(`learn:${lid}:g${group.no}`, yesterday);
  }
  const known = new Set(Sync.entries("known:").filter(([, v]) => v).map(([w]) => w));
  const context = vm.createContext({
    SRS: {...SRS, today: () => studyDay}, Recall, ContextQuiz, Video, Vocab, Sync, URLSearchParams, setTimeout, clearTimeout,
    navigator: {clipboard: {writeText: async text => { copied.push(text); }}},
    location: {hash, replace(hash) { this.hash = hash; }}, document: {title: "测试", addEventListener(type, fn, capture) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push({fn, capture: !!capture});
    }},
    addEventListener(type, fn) { windowEvents.set(type, fn); },
    $, $$: () => [], known, pop: {style: {}, contains: () => false},
    BOOK: book, store: {get: (key, fallback) => fallback},
    S: {examDate: "2026-12-12", targetDate: Sync.get("set:targetDate", ""), voice: "ava", rate: 1, roundSize: Sync.get("set:roundSize", 25), dailyMinutes: Sync.get("set:dailyMinutes", 20), minNew: Sync.get("set:minNew", 5), learnStages: Sync.get("set:learnStages", 1), quizListen: true, quizSpell: true, contextChunks: Sync.get("set:contextChunks", false), autoSay: false, autoEx: false},
    fetchJSON: async file => json(file),
    esc: text => String(text ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;"),
    plainMean: text => text.replace(/<[^>]*>/g, ""), meanHTML: text => text,
    sentenceHTML: en => `<div class="sent">${en}</div>`, noteOf: () => null, Sent: {anBlock: () => ""},
    videoHTML: (video, no) => Video.options(video, no).length ? '<a data-vi="0">视频</a>' : "",
    pickVoice: rec => rec && rec.ava, rate: () => +context.S.rate,
    playFile: key => plays.push(key), speakTTS: word => speech.push(word), speak: word => speech.push(word),
    readSent: (root, en, onEnd, r) => { speech.push(en); readRates.push(r); }, stopAll: () => {}, stopMarathon: () => {},
    peekOpen: () => false, closePeek: () => {}, scrollBack: () => {}, toast: message => messages.push(message),
    EXAMPLES: {}, NOTES: {sents: {}}, CSS: {escape: s => s},
  });
  context.S.newStudy = Sync.get("set:newStudy", "book");
  vm.runInContext(exampleHelpers, context);
  vm.runInContext(memoSource + "\nglobalThis.Memo = Memo;", context);
  vm.runInContext(studySource + "\nglobalThis.Study = Study;", context);
  vm.runInContext(courseClicks, context);
  const h = {
    data, plays, speech, readRates, copied, messages, context,
    setDay: d => studyDay = d,
    leave(hash) { context.location.hash = hash; windowEvents.get("hashchange")?.(); },
    async navigate(hash) { context.location.hash = hash; await context.Study.render(hash); await new Promise(setImmediate); return h; },
    get html() { return view.innerHTML; },
    word: () => view.innerHTML.match(/class="dword"[^>]*>([^<]+)</)?.[1],
    progress: () => data.get("drill:" + (hash.includes("practice=") ? `practice:${hash.split("practice=")[1]}:${hash.split("/")[2].split("?")[0]}` : hash.split("/")[2]))?.rc,
    async render() { await context.Study.render(hash); await new Promise(setImmediate); assert.doesNotMatch(view.innerHTML, /加载失败/); return h; },
    click(dataset = {}, video = false) {
      const born = generation;
      const target = {
        dataset, classList: {contains: () => false},
        closest(selector) {
          if (selector === "#studyView a[data-vi]") return video && born === generation ? target : null;
          for (const part of selector.split(",")) {
            if (part.startsWith("#") && dataset.id === part.slice(1)) return target;
            if (part === ".study" && born === generation) return view;
            if (part === ".lrow" && dataset.w && born === generation) return target;
            const attr = part.match(/^\[data-([\w-]+)\]$/)?.[1]?.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
            if (attr && attr in dataset) return target;
          }
          return null;
        },
      };
      const event = {target, composedPath: () => [target, view], preventDefault() {}};
      for (const listener of listeners.get("click") || []) if (listener.capture) listener.fn(event);
      handlers.click(event);
      for (const listener of listeners.get("click") || []) if (!listener.capture) listener.fn(event);
    },
    key(key, options = {}) { for (const {fn} of listeners.get("keydown") || []) fn({key, target: {closest: () => null}, preventDefault() {}, ...options}); },
  };
  return h;
}

function fullBookDone(extra = {}) {
  const book = json("data/book.json"), saved = {};
  for (const [word, ref] of Object.entries(book.search)) if (!ref[2] && word !== "specific" && word !== "dose" && !("srs:" + word in extra)) {
    saved["known:" + word] = 1;
  }
  return {...saved, ...extra};
}

test("历史快速模式和旧词迁移数据无缝进入唯一今日学习，旧卡与历史检查抵扣保留", async () => {
  const saved = fullBookDone({
    "set:learningMode": "quick",
    "set:dailyCap": 40,
    "quick:course": {v: 1, id: "course", started: yesterday, created: 1},
    [SRS.quickCheckKey(day, "specific")]: {d: day, word: "specific", result: "g", kind: "review", at: 1, seconds: 10},
    "migration:state": {v: 1, mode: "active", started: yesterday, cohort: [{word: "specific", life: "old-life"}]},
  });
  const h = await harness("#/", saved).render();
  assert.doesNotMatch(h.html, /旧词记忆校准|data-migration-exit|快速过书/);
  assert.match(h.html, /历史快速检查已抵扣 1 个任务/);
  // 旧路由 #/drill/quick 自动进入唯一今日学习
  await h.navigate("#/drill/quick");
  assert.match(h.html, /class="drill recall flipped"/);
  assert.equal(h.word(), "dose");
  // 未到期旧卡不会提前被拉进今日计划
  const futureOld = SRS.upgradeCard({...SRS.newCard("2026-10-01"), s: 3, n: 4, h: "gggg", d: SRS.add(day, 15)}, "srs:margin", 1);
  const h2 = await harness("#/", fullBookDone({"srs:margin": {...futureOld, k: "u07-l01", g: 1, o: 1, f: 3}})).render();
  assert.ok(!h2.data.get("plan:" + day).items.some(x => x.word === "margin"));
});

test("默认读书，今日学习和加学续同一段，熟词不考，错词轮末补一次，隔天正式复习", async () => {
  const lesson = json("data/lessons/u01-l01.json"), group = lesson.groups[0];
  const h = await harness("#/", {"srs:specific":0, "srs:dose":0}).render();
  const plan = h.data.get("plan:" + day);
  assert.equal(plan.bookMode, true);
  assert.equal(plan.newItems.length, 18);
  await h.navigate("#/drill/due");
  assert.equal(h.context.location.hash, "#/u01-l01/read1-1");
  const id = "u01-l01-g1-1", key = "book:" + id;
  const round = h.context.Study.openBook(id);
  assert.equal(round.rows.length, 9);
  const [skipped, point] = round.rows.map(x => x.word);
  h.context.Study.rememberBook(round, point, 48);
  assert.equal(h.data.get(key).point, point);
  assert.equal(h.data.has("srs:" + point), false);
  h.context.known.add(skipped); h.data.set("known:" + skipped, 1);
  await h.navigate("#/drill/learn");
  assert.equal(h.context.location.hash, "#/u01-l01/read1-1");
  h.context.Study.beginBookQuiz(round, group);
  const quiz = "#/drill/book/" + id;
  assert.equal(h.context.location.hash, quiz);
  await h.navigate(quiz);
  assert.doesNotMatch(h.html, /data-studied/);
  assert.equal(h.data.get(key).order.length, 8);
  const miss = h.word();
  h.click({opt: "-1"});
  assert.match(h.html, /回看词群导图/);
  assert.equal(h.data.has("srs:" + miss), false);
  h.click({next: "1"});
  const first = h.word();
  chooseCorrect(h, first);
  h.click({next: "1"});
  const state = Object.fromEntries(h.data);
  const restored = await harness(quiz, state).render();
  assert.equal(restored.word(), h.word());
  for (let i = 0; i < 6; i++) {
    assert.ok(![first, skipped, miss].includes(restored.word()));
    chooseCorrect(restored, restored.word());
    restored.click({next:"1"});
  }
  assert.equal(restored.word(), miss);
  restored.click({opt:"-1"}); restored.click({next:"1"});
  assert.match(restored.html,/仍需巩固/);
  assert.equal(restored.data.get("srs:" + miss).skills.recognition.f, 1);
  assert.equal(restored.data.get("srs:" + miss).recall.history.length, 0);
  assert.equal(restored.data.get("srs:" + miss).d, SRS.add(day,1));
  assert.equal(restored.data.has("srs:" + skipped), false);
  assert.equal(restored.data.get("log:" + day).newTime.n, 8);
  assert.equal(restored.data.has("learn:u01-l01:g1"), false);
  assert.equal(restored.context.Study.nextBook().href, "#/u01-l01/read1-2");
  await restored.navigate("#/drill/recap-night");
  assert.equal(restored.data.get("drill:recap-night").w.length, 8);
  restored.setDay(SRS.add(day,1)); await restored.navigate("#/");
  assert.equal(restored.data.get("plan:" + SRS.add(day,1)).items.length, 8);
});

test("跳学保留多个位置，整段全熟直接收尾，空闲翻书不移动计划，手记整群使旧断点失效", async () => {
  const h = await harness("#/", {"srs:specific":0, "srs:dose":0}).render();
  const lesson = json("data/lessons/u01-l04.json"), group = lesson.groups.find(g => g.no === 17);
  const a = h.context.Study.openBook("u01-l01-g1-1");
  h.context.Study.rememberBook(a, a.rows[3].word, 20);
  const b = h.context.Study.openBook("u01-l04-g17-1");
  assert.equal(h.context.Study.bookLink(lesson.id, group).includes("继续读"), true);
  for (const row of b.rows) h.context.known.add(row.word);
  h.context.Study.beginBookQuiz(b, group);
  await h.navigate(h.context.location.hash);
  assert.match(h.html,/无需抽查/);
  assert.equal(h.data.get("learn:u01-l04:g17"), day);
  assert.equal(h.context.Study.nextBook().word, a.rows[3].word);
  h.context.Study.markGroups(json("data/lessons/u01-l01.json"), [1], day);
  assert.equal(h.data.get("book:" + a.id), 0);
  // 日计划已由手记覆盖，加学从主动完成的第 17 群接着走。
  assert.equal(h.context.Study.nextBook().row.group, 18);
});

test("计划内跳过熟词后继续加学，首页和轮末显示实际新学数，不把加学重复算进计划", async () => {
  const h = await harness("#/", {"srs:specific":0, "srs:dose":0}).render();
  const plan = h.data.get("plan:" + day);
  for (const row of plan.newItems.slice(1)) h.context.known.add(row.word);
  const lesson = json("data/lessons/u01-l01.json");
  for (let i = 0; i < 2; i++) {
    const {row} = h.context.Study.nextBook();
    const round = h.context.Study.openBook(row.section);
    const group = lesson.groups.find(g => g.no === row.group);
    for (const x of round.rows.slice(1)) h.context.known.add(x.word);
    h.context.Study.beginBookQuiz(round, group);
    await h.navigate(h.context.location.hash);
    chooseCorrect(h, h.word());
    h.click({next:"1"});
    assert.match(h.html, i ? /今天新学 2 词，含加学 1 词/ : /今天新学 1 词/);
    assert.match(h.html, /继续学新词/);
  }
  await h.navigate("#/");
  assert.match(h.html, /今天新学 2 词，含加学 1 词/);
  assert.match(h.html, /新词 18\/18/);
});

test("两台设备分别完成部分词后补齐整群，晚间只收今天学的词", async () => {
  const group = json("data/lessons/u01-l04.json").groups.find(g => g.no === 17);
  const words = group.entries.map(e => e.word);
  const saved = {"srs:specific":0,"srs:dose":0,"book:u01-l04-g17-1":{v:1, quizAt:40, at:80, d:day, words}};
  words.forEach((w,i) => {
    const d = i ? day : yesterday;
    saved["srs:"+w] = {...SRS.freshCard(d, w), k:"u01-l04", g:17, p:d, o:i+55, f:2};
  });
  const h = harness("#/drill/recap-night", saved);
  h.context.Study.reconcileBook(["srs:idle"]);
  assert.equal(h.data.get("learn:u01-l04:g17"), day);
  await h.render();
  assert.deepEqual(h.data.get("drill:recap-night").w.sort(), words.slice(1).sort());
});

test("单卡模式先完成复习轮，再无缝进入今日新词，逐词建卡且跨刷新续做、跨日拦截", async () => {
  const h = await harness("#/", {"set:newStudy": "cards", "set:dailyMinutes": 10, "set:minNew": 2, "set:roundSize": 2, "set:learnStages": 1}).render();
  const plan = h.data.get("plan:" + day);
  assert.equal(plan.items.length, 2);
  assert.ok(plan.newItems.length >= 2);
  assert.match(h.html, /全书首轮进度/);
  // 先完成 2 个复习词
  await h.navigate("#/drill/due");
  for (let i = 0; i < 2; i++) { h.click({recallReveal: "1"}); h.click({recallRate: "independent"}); }
  assert.match(h.html, /学今日新词/);
  // 进入今日新词轮（每轮 2 词）
  h.click({id: "nextRound"}); await new Promise(setImmediate);
  assert.match(h.html, /今日新词/);
  const w1 = h.word();
  h.click({studied: "1"}); // 看完第 1 个新词卡
  const w2 = h.word();
  assert.notEqual(w2, w1);
  h.click({studied: "1"}); // 看完第 2 个新词卡
  // 此时回到 1 关看词选义；答对第 1 个词立刻建 srs 卡
  const qWord = h.word();
  const okIdx = h.context.Study && h.html.match(/data-opt="(\d)"/g) ? 0 : 0;
  // 用直接找到正确释义选项点击
  const lesson = json(`data/lessons/${plan.newItems.find(x => x.word === qWord).lid}.json`);
  const entry = lesson.groups.flatMap(g => g.entries).find(e => e.word === qWord);
  const sense0 = entry.prons[0].senses[0].mean;
  const optMatches = [...h.html.matchAll(/data-opt="(\d)"[^>]*><kbd>\d<\/kbd><span>([^<]+)<\/span>/g)];
  const ansOpt = optMatches.find(m => m[2].includes(sense0))[1];
  h.click({opt: ansOpt});
  const created = h.data.get("srs:" + qWord);
  assert.ok(created && created.p === day && created.d === SRS.add(day, 1));
  // 中途刷新只剩第 2 个未过关新词，不重复出已建卡的词
  const other = qWord === w1 ? w2 : w1;
  const restored = await harness("#/drill/due", Object.fromEntries(h.data)).render();
  assert.equal(restored.word(), other);
  // 跨日后旧新词轮禁止继续
  restored.setDay(SRS.add(day, 1));
  restored.click({opt: "0"});
  restored.click({studied: "1"});
  assert.match(restored.html, /已进入新的学习日/);
});

test("今日新词逐词过完词群最后一词自动勾词群，并让生词本同词毕业保留排期", async () => {
  const lesson = json("data/lessons/u09-l01.json"), g1 = lesson.groups[0];
  const saved = {};
  // 前 n-1 个词已学且暂未到期，只剩该群最后一词未学，且该词在生词本里已有 s=2
  const lastEntry = g1.entries.at(-1);
  for (const e of g1.entries.slice(0, -1)) {
    saved["srs:" + e.word] = {...SRS.freshCard(yesterday, "prev-" + e.word), d: SRS.add(day, 5), k: lesson.id, g: g1.no, o: e.no, f: e.freq, p: day, pAt: e.no};
  }
  const vocabCard = {...SRS.freshCard("2026-10-20", "vocab-keep"), s: 2, d: SRS.add(day, 4), w: lastEntry.word, x: lastEntry.word, m: "v. 测试", k: "u07-l01", e: "specific", bk: [lesson.id, lastEntry.no, false], at: "2026-10-20", o: 1};
  saved["vocab:" + lastEntry.word] = vocabCard;
  saved["srs:specific"] = {...SRS.freshCard(SRS.add(day, -5), "s1"), d: SRS.add(day, 5), k: "u07-l01", g: 2, o: 1, f: 3, p: SRS.add(day, -5)};
  saved["srs:dose"] = {...SRS.freshCard(SRS.add(day, -5), "d1"), d: SRS.add(day, 5), k: "u08-l01", g: 1, o: 1, f: 2, p: SRS.add(day, -5)};
  saved["learn:u07-l01:g2"] = yesterday;
  saved["learn:u08-l01:g1"] = yesterday;
  const h = await harness("#/drill/due", {...saved, "set:newStudy": "cards", "set:roundSize": 1, "set:learnStages": 1}).render();
  assert.equal(h.word(), lastEntry.word);
  h.click({studied: "1"});
  const sense0 = lastEntry.prons[0].senses[0].mean;
  const optMatches = [...h.html.matchAll(/data-opt="(\d)"[^>]*><kbd>\d<\/kbd><span>([^<]+)<\/span>/g)];
  const ansOpt = optMatches.find(m => m[2].includes(sense0))[1];
  h.click({opt: ansOpt});
  assert.equal(h.data.get("vocab:" + lastEntry.word), 0);
  assert.equal(h.data.get("srs:" + lastEntry.word).life, vocabCard.life);
  assert.equal(h.data.get("srs:" + lastEntry.word).s, 2);
  assert.equal(h.data.get(`learn:${lesson.id}:g${g1.no}`), day);
  // 逐词新学也计入今日新学范围与浏览列表
  await h.navigate("#/list/today");
  assert.match(h.html, new RegExp(lastEntry.word));
});

test("逐词新学未满整群且无复习时仍计连续天数，周总结不报「没记录」", async () => {
  const sGrp = json("data/lessons/u07-l01.json").groups.find(g => g.entries.some(e => e.word === "specific")).no;
  const dGrp = json("data/lessons/u08-l01.json").groups.find(g => g.entries.some(e => e.word === "dose")).no;
  const saved = {
    "srs:pack": {...SRS.freshCard(day, "p-pack"), k: "u09-l01", g: 1, o: 1, f: 2, p: day, pAt: 1},
    "srs:specific": 0,
    "srs:dose": 0,
    [`learn:u07-l01:g${sGrp}`]: 0,
    [`learn:u08-l01:g${dGrp}`]: 0,
  };
  const h = await harness("#/", saved).render();
  assert.match(h.html, /连续 1 天/);
  await h.navigate("#/week");
  assert.match(h.html, /<div class="drow now">[\s\S]*?每日新词[\s\S]*?1 词/);
  assert.doesNotMatch(h.html, /<div class="drow now">[\s\S]*?没记录/);
});

test("旧同日已锁定计划含 calibrate 类型时回忆卡顶栏不显示 undefined", async () => {
  const saved = fullBookDone({
    ["plan:" + day]: {
      v: 1, d: day, id: "legacy-locked", created: 1, startedAt: 2, roundSize: 25,
      budget: {minutes: 20, seconds: 20, newSeconds: 45, retryLimit: 2, limit: 25, minNew: 0},
      credited: 0, available: 1,
      items: [{word: "specific", life: "specific|0", kind: "calibrate"}],
      newItems: [],
    },
  });
  const h = await harness("#/drill/due", saved).render();
  assert.match(h.html, /旧词校准/);
  assert.doesNotMatch(h.html, /undefined/);
});

test("环形续推：U7–U10 都记为学过后，nextGroups 自动绕回 U1 而不是误判全部学完", () => {
  const book = json("data/book.json"), saved = {};
  for (const u of book.parts[0].units) if (u.no >= 7) {
    for (const l of u.lessons) for (const g of l.groups) saved[`learn:${l.id}:g${g.no}`] = `2026-10-${String(10 + u.no).padStart(2, "0")}`;
  }
  const h = harness("#/", saved);
  const next = h.context.Study.nextGroups(3);
  assert.equal(next.length, 3);
  assert.equal(next[0].key, "u01-l01:g1");
});

test("显式取消词群清除相应历史快速覆盖事件，用墓碑保留删除意图", () => {
  const lesson = json("data/lessons/u07-l01.json"), group = lesson.groups.find(g => g.entries.some(e => e.word === "specific"));
  const key = SRS.quickCheckKey(day, "specific"), h = harness("#/", {[key]: {word: "specific", d: day, result: "g"}});
  h.context.Study.unmarkGroups(lesson, [group.no]);
  assert.equal(h.data.get(key), 0);
  assert.equal(h.data.get("srs:specific"), 0);
});

test("回忆自动读词，手动读音不计提示；评分后直接进入下一词", async () => {
  const h = await harness().render(), word = h.word();
  const audio = json("data/audio/u07-l01.json");
  assert.deepEqual(h.plays, [audio.w[word].ava]);
  h.click({say: "1"});
  assert.deepEqual(h.plays, [audio.w[word].ava, audio.w[word].ava]);
  assert.deepEqual(h.speech, []);
  assert.deepEqual(h.progress().current.hints, []);
  assert.match(h.html, /data-sayx="specifically"[\s\S]*?class="dext-mean"/);
  h.click({sayx: "specifically"});
  assert.equal(h.plays.at(-1), audio.w.specifically.ava);
  h.click({recallReveal: "1"});
  h.click({sayx: "specifically"});
  assert.equal(h.plays.at(-1), audio.w.specifically.ava);
  h.click({recallRate: "independent"});
  assert.equal(h.progress().first[word].result, "independent");
  assert.notEqual(h.word(), word);
  assert.equal(h.plays.length, 5);
  assert.deepEqual(h.speech, []);
});

test("早间、晚间、自由回忆共用卡片；揭晓前隐藏视频，揭晓后显示视频和 3 个直观按钮", async () => {
  for (const hash of ["#/drill/due", "#/drill/more", "#/drill/today", "#/drill/all?practice=meaning"]) {
    const saved = hash.endsWith("/today") ? {"learn:u07-l01:g2": day} : hash.endsWith("/more")
      ? {["plan:" + day]: {...SRS.makeDailyPlan([], day), startedAt: 1}} : {};
    const h = await harness(hash, saved).render();
    assert.match(h.html, /class="drill recall flipped"/);
    assert.doesNotMatch(h.html, /data-vi="0"/);
    assert.match(h.html, /data-recall-reveal/);
    assert.match(h.html, /data-chop/);
    assert.doesNotMatch(h.html, /data-recall-(?:hint|aux|choice)|class="qopts"|先想主要意思/);
    h.click({recallReveal: "1"});
    assert.match(h.html, /data-vi="0"/);
    assert.doesNotMatch(h.html, /核对揭晓前|recall-rubric/);
    assert.equal((h.html.match(/data-recall-rate=/g) || []).length, 3);
    assert.match(h.html, /想起来了[\s\S]*想得费劲[\s\S]*没想起来/);
  }
});

test("点任意模糊区（含译文）整卡揭晓且始终出 3 按钮；独立四选一不出现主动回忆评分", async () => {
  let h = await harness().render();
  h.click({recallCover: "reveal"});
  assert.equal(h.progress().current.revealed, true);
  assert.deepEqual(h.progress().current.hints, []);
  assert.match(h.html, /data-recall-rate="independent"[^>]*>想起来了/);
  assert.match(h.html, /data-recall-rate="effort"[^>]*>想得费劲/);
  assert.match(h.html, /data-recall-rate="failed"[^>]*>没想起来/);
  h = await harness("#/drill/all?practice=recognition").render();
  assert.match(h.html, /class="qopts"/);
  assert.equal((h.html.match(/data-opt="[0-3]"/g) || []).length, 4);
  assert.doesNotMatch(h.html, /data-recall-/);
});

test("三档回忆评分只在揭晓后接受数字键，按键与按钮顺序一致", async () => {
  for (const [key, result] of [["1", "independent"], ["2", "effort"], ["3", "failed"]]) {
    const h = await harness().render(), word = h.word();
    h.key(key);
    assert.equal(h.progress().current.revealed, false);
    h.key(" ");
    assert.ok(h.html.includes(`data-recall-rate="${result}" aria-keyshortcuts="${key}"`));
    for (const options of [{ctrlKey:true}, {repeat:true}, {isComposing:true}, {target:{id:"memoText"}}]) h.key(key, options);
    assert.equal(h.progress().first[word], undefined);
    h.key(key);
    assert.equal(h.progress().first[word].result, result);
    assert.equal(Object.keys(h.progress().first).length, 1);
  }
});

test("旧四选一断点只保留提示/失败证据，不再恢复混合题或数字键选项", async () => {
  let h = await harness().render();
  const saved = h.data.get("drill:due");
  saved.rc.current.aux = {opts: ["甲", "乙", "丙", "丁"], ans: 0};
  saved.rc.current.hints = ["choice"];
  h = await harness("#/drill/due", Object.fromEntries(h.data)).render();
  assert.doesNotMatch(h.html, /data-recall-choice|class="qopts"/);
  h.key("1");
  assert.equal(h.progress().current.revealed, false);
  h.click({recallReveal: "1"});
  assert.match(h.html, /data-recall-rate="hinted"/);
  h.key("1");
  assert.match(h.html, /data-recall-rate="hinted"/);
});

test("新学和独立听音、拼写、看义选词不受回忆卡修复影响，点击与 R 都读当前词", async () => {
  for (const hash of ["#/drill/learn", "#/drill/all?practice=listen", "#/drill/all?practice=spell", "#/drill/all?practice=reverse"]) {
    const h = await harness(hash, {"set:newStudy": "cards"}).render();
    assert.doesNotMatch(h.html, /data-recall-/);
    const start = h.plays.length;
    h.click({say: "1"}); h.key("R");
    assert.equal(h.plays.length, start + 2);
    assert.equal(h.plays.at(-1), h.plays.at(-2));
    assert.notEqual(h.plays.at(-1), undefined);
    assert.deepEqual(h.speech, []);
    if (hash.endsWith("learn")) assert.match(h.html, /data-studied/);
    else if (hash.includes("spell")) assert.match(h.html, /id="spell"/);
    else assert.match(h.html, /class="qopts"/);
  }
});


test("全书学完且暂无到期词时首页不报假完成；未设考试日期不显示倒计时", async () => {
  const h = harness("#/", fullBookDone());
  for (const word of ["specific", "dose"]) h.data.get("srs:" + word).d = SRS.add(day, 7);
  h.context.S.examDate = "";
  await h.render();
  assert.match(h.html, /今天暂无到期词/);
  assert.doesNotMatch(h.html, /今日计划已完成|0 \/ 0|距四级/);
});

function answerRound(h, result = "independent") {
  h.click({recallReveal:"1"});
  h.click({recallRate:result});
}

function chooseCorrect(h, w = h.progress().current.w) {
  const ref = h.context.BOOK.search[w];
  const e = json(`data/lessons/${ref[0]}.json`).groups.flatMap(g => g.entries).find(e => e.word === w);
  const mean = e.prons.flatMap(p => p.senses).slice(0, 3).map(s => `${s.pos} ${h.context.plainMean(s.mean)}`.trim()).join("；");
  const correct = [...h.html.matchAll(/data-opt="([0-3])"[^>]*><kbd>\d<\/kbd><span>([^<]+)<\/span>/g)]
    .find(([, , text]) => text === h.context.esc(w) || text === h.context.esc(mean));
  assert.ok(correct, `找得到 ${w} 的正确选项`);
  h.key(String(+correct[1] + 1));
}

test("普通练习和快刷答对后保留释义、折叠补充，答错和遮义回忆保持完整", async () => {
  const {cards} = recapModeSeed();
  for (const [route, seed] of [["#/drill/all?practice=recognition", {}], ["#/drill/recap-quick", cards]]) {
    const h = await harness(route, seed).render();
    chooseCorrect(h, h.word());
    assert.match(h.html, /答对了.*class="dsense".*<details class="feedback-fold">\s*<summary>完整词卡/s);
    const missed = await harness(route, seed).render();
    missed.key("0");
    assert.match(missed.html, /class="dsense"/);
    assert.doesNotMatch(missed.html, /feedback-fold/);
  }
  const recall = await harness("#/drill/due").render();
  assert.match(recall.html, /class="dprogress".*已首答/s);
  assert.doesNotMatch(recall.html, /feedback-fold/);
  recall.click({recallReveal:"1"});
  assert.doesNotMatch(recall.html, /feedback-fold/);
});

test("看义选词答对、答错、不认识都只读一次正确单词，关闭自动读词后保持安静", async () => {
  const audio = json("data/audio/u07-l01.json").w.specific.ava;
  for (const pick of ["right", "wrong", "unknown", "silent"]) {
    const h = harness("#/drill/all?practice=reverse", {"srs:dose": 0});
    h.context.S.autoSay = pick !== "silent";
    await h.render();
    assert.deepEqual(h.plays, []);
    if (pick === "wrong") {
      const wrong = [...h.html.matchAll(/data-opt="([0-3])"[^>]*><kbd>\d<\/kbd><span>([^<]+)<\/span>/g)].find(m => m[2] !== "specific");
      h.click({opt: wrong[1]});
      assert.match(h.html, /quiz wrong/);
    } else if (pick === "unknown") h.key("0");
    else chooseCorrect(h, "specific");
    assert.deepEqual(h.plays, pick === "silent" ? [] : [audio]);
    assert.deepEqual(h.speech, []);
  }
});

test("快刷和回炉的看义选词在提交时读词，恢复反馈不重播", async () => {
  const audio = json("data/audio/u07-l01.json").w;
  const quick = "#/drill/recap-quick", h = harness(quick, recapModeSeed().cards);
  h.context.S.autoSay = true;
  h.context.S.quizListen = false;
  await h.render();
  h.key("0"); h.key(" ");
  assert.match(h.html, /看义选词/);
  const word = h.data.get("drill:recap-quick").current;
  h.plays.length = 0;
  h.key("0");
  assert.deepEqual(h.plays, [audio[word].ava]);
  const resumed = harness(quick, Object.fromEntries(h.data));
  resumed.context.S.autoSay = true;
  resumed.context.S.quizListen = false;
  await resumed.render();
  assert.match(resumed.html, /看一下释义/);
  assert.deepEqual(resumed.plays, []);

  const retry = harness("#/drill/all?practice=meaning", reviewSeed(1).cards);
  retry.context.S.autoSay = true;
  retry.context.S.quizListen = false;
  await retry.render();
  const target = retry.word();
  retry.key(" "); retry.key("3");
  retry.key("3", {repeat:true});
  assert.match(retry.html, /class="qopts"/);
  chooseCorrect(retry, target);
  retry.key(" ");
  assert.match(retry.html, /看义选词/);
  retry.plays.length = 0;
  chooseCorrect(retry, target);
  assert.deepEqual(retry.plays, [audio[target].ava]);
});

test("听音、看义选词和例句填空共用答题反馈，想得久或看过提示后选对仍折叠", async () => {
  for (const mode of ["listen", "reverse", "context"]) {
    const h = await harness("#/drill/all?practice=" + mode, {"srs:dose": 0}).render();
    if (mode === "listen") {
      assert.match(h.html, /class="ui-icon i-speaker"/);
      vm.runInContext("const later = Date.now() + 60000; Date.now = () => later", h.context);
    }
    if (mode === "context") h.click({contextStudy: "1"});
    chooseCorrect(h, "specific");
    if (mode === "listen") assert.match(h.html, /记为模糊/);
    if (mode === "context") assert.match(h.html, /使用完整例句帮助后完成/);
    assert.match(h.html, /class="drill quiz right".*class="dsense".*feedback-fold.*feedback-clip.*example-set.*class="dops"/s);
    assert.doesNotMatch(h.html, /class="qopts"/);
  }
});

test("拼写完全正确才折叠，差一个字母保留错误拼法和完整例句", async () => {
  for (const input of ["specific", "specifi"]) {
    const h = await harness("#/drill/all?practice=spell", {"srs:dose": 0}).render();
    h.context.$("#spell").value = input;
    h.click({spell: "1"});
    if (input === "specific") assert.match(h.html, /拼对了.*feedback-fold/s);
    else {
      assert.match(h.html, /class="drill quiz wrong".*<s>specifi<\/s>.*差一个字母.*example-set/s);
      assert.doesNotMatch(h.html, /feedback-fold/);
    }
  }
});

test("今日计划跨轮固定，回炉两步完成，刷新与自由练习不重复正式评分", async () => {
  let h = await harness("#/drill/due", fullBookDone()).render();
  const plan=h.data.get("plan:"+day), first=h.word();
  h.click({recallReveal:"1"}); h.click({recallRate:"failed"});
  assert.equal(h.data.get("log:"+day).f,1);
  const firstCard = copy(h.data.get("srs:" + first));
  const firstResult = copy(h.data.get(SRS.taskKey(day, firstCard.life)).first);
  h=await harness("#/drill/due",Object.fromEntries(h.data)).render();
  answerRound(h);
  const key = SRS.taskKey(day, h.data.get("srs:" + first).life);
  assert.match(h.html,/回炉 第 1\/2 步.*看词选义/s);
  chooseCorrect(h);
  assert.match(h.html, /<details class="feedback-fold">/);
  assert.equal(h.data.get(key).retryProgress.step, 1);
  assert.equal(h.data.get(key).retry, undefined);
  h = await harness("#/drill/due", Object.fromEntries(h.data)).render();
  assert.match(h.html, /回炉 第 2\/2 步.*看义选词/s);
  assert.doesNotMatch(h.html, /例句填空|中文词块排序/);
  assert.equal(h.progress().active[first].tries, 1);
  chooseCorrect(h);
  h.key(" ");
  assert.match(h.html,/今日计划已完成/);
  assert.equal(h.data.get(key).retryProgress, undefined);
  assert.deepEqual(h.data.get(key).first, firstResult);
  assert.deepEqual(h.data.get("srs:" + first), firstCard);
  assert.equal(h.data.get("log:"+day).f,1); assert.equal(h.data.get("log:"+day).g,1);
  const saved=h.data.get("srs:"+first); assert.equal(saved.recall.result,"failed"); assert.equal(saved.s,0);
  assert.equal(h.data.get(SRS.taskKey(day,saved.life)).retry.result,"independent");
  await h.navigate("#/"); assert.match(h.html,/今日计划已完成/); assert.doesNotMatch(h.html,/晚间巩固|早上复习|途中看/);
  assert.deepEqual(h.data.get("plan:"+day),plan);
  const log=copy(h.data.get("log:"+day));
  h=await harness("#/drill/all?practice=meaning",Object.fromEntries(h.data)).render();
  for(let i=0;i<2;i++){h.click({recallReveal:"1"});h.click({recallRate:"independent"});}
  assert.deepEqual(h.data.get("log:"+day),log);
  assert.equal(h.data.get("srs:"+first).recall.result,"failed");
});

function contextSeed(card = true) {
  const lesson = json("data/lessons/u07-l01.json");
  const group = lesson.groups.find(g => g.entries.some(e => e.word === "visa"));
  const entry = group.entries.find(e => e.word === "visa");
  return fullBookDone({"srs:specific": 0, "srs:dose": 0, "known:specific": 1, "known:dose": 1, "set:minNew": 0,
    "set:contextChunks": true, "srs:visa": card ? {...SRS.freshCard(yesterday, "visa"), k: "u07-l01", g: group.no, o: entry.no, f: entry.freq} : 0});
}

test("进阶回炉词块题静默，能撤回、恢复草稿、切换开关并按等义语序过关", async () => {
  const route = "#/drill/due";
  let h = await harness(route, contextSeed()).render();
  answerRound(h, "failed");
  const card = copy(h.data.get("srs:visa"));
  chooseCorrect(h);
  h.key(" ");
  assert.match(h.html, /第 2\/2 步.*<mark>visa<\/mark>/s);
  assert.doesNotMatch(h.html, /他上周拿到了签证|class="dback"|data-chunk-say/);
  const sound = [h.speech.length, h.plays.length];
  h.key("r");
  h.key("R");
  assert.deepEqual([h.speech.length, h.plays.length], sound);
  h.click({chunk: "1"});
  h.click({chunk: "3"});
  h.key("Backspace");
  const draft = copy(h.progress().current.chunkDraft);
  assert.deepEqual(draft.selected, [1]);
  const saved = Object.fromEntries(h.data);
  const light = await harness(route, {...saved, "set:contextChunks": false}).render();
  assert.match(light.html, /回炉 第 2\/2 步.*看义选词/s);
  assert.doesNotMatch(light.html, /例句填空|中文词块排序/);
  h = await harness(route, saved).render();
  assert.deepEqual(h.progress().current.chunkDraft, draft);
  for (const i of [0, 2, 3]) h.click({chunk: String(i)});
  h.key("Enter");
  assert.match(h.html, /✓ 本轮已记住/);
  assert.match(h.html, /他上周拿到了<mark>签证<\/mark>。/);
  const feedbackSound = [h.speech.length, h.plays.length];
  h.key("R");
  assert.deepEqual([h.speech.length, h.plays.length], feedbackSound);
  assert.match(h.html, /feedback-clip/);
  assert.deepEqual(h.data.get("srs:visa"), card);
  assert.equal(h.data.get("context:u07-l01:visa"), draft.en);
  h.key(" ");
  assert.match(h.html, /今日计划已完成/);
});

test("误选词块给出辨析，第三次自动改为四选一，未配置课同样降级", async () => {
  const route = "#/drill/due", h = await harness(route, contextSeed()).render();
  answerRound(h, "failed");
  chooseCorrect(h);
  h.key(" ");
  h.click({chunk: "4"});
  h.click({chunkCheck: "1"});
  assert.match(h.html, /答错了/);
  assert.match(h.html, /chunk-distractor/);
  assert.doesNotMatch(h.html, /feedback-fold/);
  assert.equal(h.progress().active.visa.contextUsed, true);
  h.key(" ");
  assert.match(h.html, /看义选词/);
  assert.doesNotMatch(h.html, /中文词块排序|例句填空/);
  const fallback = await harness(route, {"srs:specific": 0, "set:minNew": 0, "set:contextChunks": true},
    {withoutContextFor: "u08-l01"}).render();
  answerRound(fallback, "failed");
  chooseCorrect(fallback);
  fallback.key(" ");
  assert.match(fallback.html, /看义选词/);
  assert.doesNotMatch(fallback.html, /中文词块排序|例句填空/);
});

test("新学词卡完整展开，词块失败后换句，过关建卡与打卡只发生一次", async () => {
  const h = await harness("#/drill/learn", {...contextSeed(false), "set:newStudy": "cards"}).render();
  assert.match(h.html, /先看一遍/);
  assert.doesNotMatch(h.html, /feedback-fold/);
  h.click({studied: "1"});
  assert.doesNotMatch(h.html, /data-chunk-say/);
  const sound = [h.speech.length, h.plays.length];
  h.key("r");
  assert.deepEqual([h.speech.length, h.plays.length], sound);
  const first = h.data.get("drill:learn").st.visa.chunkDraft.en;
  h.key("0");
  assert.match(h.html, /✗ 不认识/);
  assert.equal(h.data.get("srs:visa"), 0);
  h.key(" ");
  const next = h.data.get("drill:learn").st.visa.chunkDraft.en;
  assert.notEqual(next, first);
  const expected = json("data/context/u07-l01.json").visa.find(row => row.en === next);
  expected.chunks.forEach((_, i) => h.click({chunk: String(i)}));
  h.click({chunkCheck: "1"});
  const card = h.data.get("srs:visa");
  assert.equal(card.d, SRS.add(day, 1));
  assert.equal(card.p, day);
  assert.equal(h.data.get(`learn:u07-l01:g${card.g}`), day);
  assert.equal(h.data.get("log:" + day).newTime.n, 1);
  h.click({chunkCheck: "1"});
  h.key(" ");
  assert.equal(h.data.get("log:" + day).newTime.n, 1);
});

function reviewSeed(count) {
  const lid = "u07-l01", lesson = json(`data/lessons/${lid}.json`);
  const rows = lesson.groups.flatMap(g => g.entries.map(e => ({g: g.no, e}))).slice(0, count);
  const cards = {"srs:specific": 0, "srs:dose": 0, "set:minNew": 0};
  for (const {g, e} of rows) cards["srs:" + e.word] = {...SRS.freshCard(yesterday, e.word), k: lid, g, o: e.no, f: e.freq};
  return {words: rows.map(({e}) => e.word), cards};
}

test("自由回忆回炉答后刷新，保留两步进度并跳过已通过或已转顽固的反馈卡", async () => {
  const hash = "#/drill/all?practice=meaning", {cards, words: [word]} = reviewSeed(1);
  for (const pass of [true, false]) {
    let h = await harness(hash, cards).render();
    answerRound(h, "failed");
    const cardKey = "srs:" + word, taskKey = SRS.taskKey(day, h.data.get(cardKey).life);
    const card = copy(h.data.get(cardKey)), log = copy(h.data.get("log:" + day));
    const respond = () => pass ? chooseCorrect(h) : h.key("0");
    respond();
    assert.match(h.html, /data-next=/);
    const progress = copy(h.data.get(taskKey).retryProgress);
    h = await harness(hash, Object.fromEntries(h.data)).render();
    assert.equal(h.progress().current.answered, undefined);
    assert.doesNotMatch(h.html, /data-next=|class="qopt ok"/);
    assert.equal(h.progress().active[word].step, progress.step);
    assert.equal(h.progress().active[word].tries, progress.tries);
    if (!pass) { respond(); h.key(" "); }
    respond();
    assert.equal(h.progress().active[word], undefined);
    assert.match(h.html, /data-next=/);
    const task = copy(h.data.get(taskKey));
    assert.equal(task.retry.passed, pass);
    assert.equal(task.retry.stubborn, !pass);
    h = await harness(hash, Object.fromEntries(h.data)).render();
    assert.match(h.html, /本轮练习完成/);
    assert.doesNotMatch(h.html, /data-next=|dcard locked|recall-cover/);
    assert.deepEqual(h.data.get(taskKey), task);
    assert.deepEqual(h.data.get(cardKey), card);
    assert.deepEqual(h.data.get("log:" + day), log);
  }
});

test("15 词首答全错时回炉小窗最多 5 词，连错 3 次释放名额并保留正式成绩", async () => {
  const {cards} = reviewSeed(15), h = await harness("#/drill/due", cards).render();
  const firstFive = [];
  for (let i = 0; i < 5; i++) {
    assert.equal(h.progress().current.retry, false);
    firstFive.push(h.word());
    answerRound(h, "failed");
  }
  assert.match(h.html, /已首答 5\/15 · 待消化 5/);
  assert.doesNotMatch(h.html, /补测\s*\d+\//);
  const pocket = copy(firstFive.map(w => h.data.get("srs:" + w)));
  for (let i = 0; i < 60 && h.progress(); i++) {
    const task = h.progress().current;
    if (task.retry) {
      const old = h.data.get(SRS.taskKey(day, h.progress().refs[task.w]));
      assert.equal(old.retry, undefined);
      assert.match(h.html, /回炉 第 1\/2 步/);
      h.key("0");
      assert.match(h.html, /class="dback"/);
      assert.equal(h.progress().current.w, task.w);
      h.key(" ");
    } else {
      if (Object.keys(h.progress().first).length === 5) {
        assert.ok(firstFive.some(w => h.progress().retry[w]?.stubborn));
      }
      answerRound(h, "failed");
    }
  }
  assert.match(h.html, /今日顽固词 15 个/);
  assert.match(h.html, /回顾今日单词/);
  for (const [i, w] of firstFive.entries()) {
    const card = h.data.get("srs:" + w), task = h.data.get(SRS.taskKey(day, card.life));
    assert.deepEqual(card, pocket[i]);
    assert.equal(task.first.result, "failed");
    assert.equal(task.retry.tries, 3);
    assert.equal(task.retry.stubborn, true);
    assert.equal(task.retryProgress, undefined);
  }
  assert.equal(h.data.get("log:" + day).f, 15);
});

test("回炉词组沿用看词选义，无释义回到遮词；静音无例句使用看义选词", async () => {
  const cards = {"srs:specific": 0, "srs:dose": 0, "set:minNew": 0};
  const words = [["a phrase", "n. 演示词组"], ["no-meaning", ""], ["glossed", "n. 演示释义"]];
  for (const [word, m] of words) {
    cards["vocab:" + word] = {...SRS.freshCard(yesterday, word), w: word, m, at: yesterday, k: "u07-l01"};
  }
  const h = await harness("#/drill/due", cards).render();
  for (let i = 0; i < words.length; i++) answerRound(h, "failed");
  const kinds = new Map();
  for (let i = 0; i < 9 && h.progress(); i++) {
    const w = h.progress().current.w, wordKinds = kinds.get(w) || [];
    const kind = h.html.match(/class="qk">([^<]+)<\/b>/)?.[1] || "遮词";
    wordKinds.push(kind); kinds.set(w, wordKinds);
    if (kind === "遮词") answerRound(h);
    else {
      const meaning = words.find(([word]) => word === w)[1];
      const correct = [...h.html.matchAll(/data-opt="([0-3])"[^>]*><kbd>\d<\/kbd><span>([^<]+)<\/span>/g)]
        .find(([, , text]) => text === w || text === meaning);
      assert.ok(correct);
      h.click({opt: correct[1]});
    }
    h.key(" ");
  }
  assert.deepEqual(kinds.get("a phrase"), ["看词选义", "看词选义"]);
  assert.deepEqual(kinds.get("no-meaning"), ["遮词", "遮词"]);
  assert.deepEqual(kinds.get("glossed"), ["看词选义", "看义选词"]);
});
test("按时长预算安排到期词，完成后不会被剩余积压改成未完成", async () => {
  const extra={'set:dailyMinutes':10};
  for(const lid of ['u07-l01','u08-l01']){
    const lesson=json(`data/lessons/${lid}.json`);
    for(const g of lesson.groups)for(const e of g.entries)extra['srs:'+e.word]={...SRS.freshCard(yesterday,e.word),k:lesson.id,g:g.no,o:e.no,f:e.freq};
  }
  const saved=fullBookDone(extra);
  const h=await harness('#/',saved).render();
  const p=copy(h.data.get('plan:'+day));
  assert.equal(p.items.length, 30);
  await h.navigate('#/drill/due');
  let count=0;
  while(count++<80){
    if(h.word()){h.click({recallReveal:'1'});h.click({recallRate:'independent'});}
    else if(h.html.includes('id="nextRound"')){h.click({id:'nextRound'});await new Promise(setImmediate);}
    else break;
  }
  assert.ok(count<80);await h.navigate('#/');assert.match(h.html,/今日计划已完成/);assert.match(h.html,/剩余词会自动安排/);
  assert.doesNotMatch(h.html,/今天可以安心结束/);
  assert.ok([...h.data].filter(([k,c])=>k.startsWith('srs:')&&c.d<=day).length>0);
});
function dueFixture(n, extra = {}) {
  const data = {"srs:specific":0, "srs:dose":0, "set:minNew":0, "set:dailyMinutes":30, "set:roundSize":15,
    ["log:"+yesterday]:{revTime:{n:10,sec:360}}, ...extra};
  const words = [];
  for (const k of ["u07-l01","u08-l01","u08-l02","u07-l02"]) {
    for (const g of json("data/lessons/"+k+".json").groups) for (const e of g.entries) {
      if (words.includes(e.word)) continue;
      const word = e.word;
      data["srs:"+word] = {...SRS.freshCard(yesterday,word), k, g:g.no, o:e.no, f:e.freq};
      words.push(word);
      if (words.length === n) return {words,data};
    }
  }
  assert.fail("演示词不足");
}
function rateToday(h,result="independent") {
  assert.match(h.html,/dcard locked/);
  h.click({recallReveal:"1"});
  h.click({recallRate:result});
}
test("旧首页预览补到另一设备的昨日新词后，首屏直接显示 15，第一轮按计划出完才接重学", async () => {
  const {words,data} = dueFixture(115);
  for (const [i,w] of words.slice(0,100).entries()) {
    const c = data["srs:"+w];
    Object.assign(c,{s:5, d:SRS.add(day,-2), recall:{...c.recall,level:5}});
    if (i<15) data["srs:"+w] = SRS.rateRecall(c,"failed",yesterday);
  }
  const h = await harness("#/",data).render(), key = "plan:"+day;
  const old = h.data.get(key);
  h.data.set(key,{...old,items:old.items.map(x => ({...x,kind:"review"})).reverse()});
  await h.navigate("#/");
  assert.match(h.html.split('<details class="today-details">')[0],/昨日新学 15 · 遗忘重学 15 · 到期复习 20/);
  h.context.S.drillOrder = "alpha";
  await h.navigate("#/drill/due");
  const locked = copy(h.data.get(key));
  assert.deepEqual(h.data.get("drill:due").w, words.slice(-15));
  for (const word of words.slice(-15)) {
    assert.equal(h.word(),word);
    assert.match(h.html,/昨日新学/);
    rateToday(h);
  }
  assert.match(h.html,/继续今日计划/);
  assert.doesNotMatch(h.html,/再复习一轮/);
  await h.navigate("#/");
  h.context.S.dailyMinutes=5;
  await h.navigate("#/drill/due");
  assert.match(h.html,/遗忘重学/);
  assert.deepEqual(h.data.get(key),locked);
});

test("基础完成后续刷按真实余量，跨轮、刷新和清零都推进正式排期，不改计划分母", async () => {
  const {data,words} = dueFixture(54,{"set:roundSize":3});
  for(const w of words.slice(0,15)) data["srs:"+w]=SRS.rateRecall(data["srs:"+w],"failed",yesterday);
  const h = await harness("#/",data).render(), key="plan:"+day;
  const p = {...h.data.get(key),startedAt:1};
  h.data.set(key,p);
  assert.equal(p.items.length,50);
  assert.equal(p.items.filter(x=>x.kind==="new").length,35);
  for (const {word,life} of p.items.slice(0,-1)) {
    h.data.set("srs:"+word,SRS.rateRecall(data["srs:"+word],"independent",day,{id:SRS.dailyAttempt(day,life)}));
    h.data.set(SRS.taskKey(day,life),{d:day,word,life,first:{result:"independent",planned:true}});
  }
  await h.navigate("#/drill/due");
  rateToday(h);
  const check = (page,n) => {
    assert.match(page.html,new RegExp('variant="brand"[^>]*>再复习一轮 · '+n+'<'));
    assert.match(page.html,new RegExp("还有 "+n+" 词到期未复习"));
    assert.match(page.html,/href="#\/drill\/learn" appearance="outlined">继续学新词/);
  };
  check(h,4);
  await h.navigate("#/");
  check(h,4);
  await h.navigate("#/drill/more");
  assert.deepEqual(h.data.get("drill:more").w,words.slice(-4,-1));
  assert.match(h.html,/昨日新学/);
  const first=h.word(), c=data["srs:"+first];
  rateToday(h);
  assert.equal(h.data.get("srs:"+first).d,SRS.add(day,3));
  const task=h.data.get(SRS.taskKey(day,c.life));
  assert.equal(task.first.task,"more");
  assert.equal(task.first.planned,false);
  assert.equal(task.first.counted,true);
  assert.equal(task.first.schedule.s,1);
  h.click({recallReveal:"1"});
  const resumed=await harness("#/",Object.fromEntries(h.data)).render();
  check(resumed,3);
  assert.match(resumed.html,/计划内首答 50\/50 词 · 加练首答 1 词/);
  assert.match(resumed.html,/51<\/strong><span>独立想起/);
  await resumed.navigate("#/drill/more");
  assert.equal(resumed.word(),words.at(-3));
  assert.match(resumed.html,/data-recall-rate=/);
  resumed.click({recallRate:"independent"});
  rateToday(resumed);
  check(resumed,1);
  resumed.click({id:"moreRound"}); await new Promise(setImmediate);
  assert.equal(resumed.word(),words.at(-1));
  rateToday(resumed);
  for (const hash of ["#/drill/more","#/"]) {
    if(hash==="#/") await resumed.navigate(hash);
    assert.doesNotMatch(resumed.html,/再复习一轮/);
    assert.match(resumed.html,/href="#\/drill\/learn" variant="brand">继续学新词/);
  }
  assert.match(resumed.html,/50 \/ 50 词已完成/);
  assert.match(resumed.html,/另加练 4 词/);
  assert.deepEqual(resumed.data.get(key),p);
  assert.equal(resumed.data.get("drill:more"),0);
  assert.equal(resumed.data.get("log:"+day).tasks.more.independent,4);
  assert.equal(resumed.data.get("log:"+day).dv,5);
});

test("加练失败恢复两步回炉，最后一词已首答时只提示回炉，断点丢失也不重复评分", async () => {
  const {data,words}=dueFixture(1);
  const plan = {...SRS.makeDailyPlan([],day), startedAt:1,roundSize:10};
  data["plan:"+day] = plan;
  const h = await harness("#/drill/more",data).render(), w=words[0], card=data["srs:"+w];
  rateToday(h,"failed");
  assert.ok(h.progress().current.retry);
  chooseCorrect(h,w);h.key(" ");
  const key=SRS.taskKey(day,card.life);
  assert.equal(h.data.get(key).retryProgress.step,1);
  h.data.delete("drill:more");
  const resumed = await harness("#/",Object.fromEntries(h.data)).render();
  assert.match(resumed.html,/今日计划已完成/);
  assert.match(resumed.html,/继续回炉 · 1/);
  assert.doesNotMatch(resumed.html,/到期未复习/);
  await resumed.navigate("#/drill/more");
  assert.match(resumed.html,/回炉 第 2\/2 步/);
  chooseCorrect(resumed,w);resumed.key(" ");
  assert.equal(resumed.data.get(key).retry.passed,true);
  assert.equal(resumed.data.get("srs:"+w).recall.history.length,1);
  assert.equal(resumed.data.get("srs:"+w).d,SRS.add(day,1));
  assert.equal(resumed.data.get("log:"+day).dv,1);
  assert.equal(resumed.data.get("log:"+day).tasks.more.failed,1);
  assert.match(resumed.html,/继续学新词/);
  assert.doesNotMatch(resumed.html,/继续回炉|再复习一轮/);
});

test("分轮设置为不限时，加练每轮取 10 词，跨日不重放旧卡", async () => {
  const {data,words}=dueFixture(13);
  const p={...SRS.makeDailyPlan([],day), startedAt:1,roundSize:0};
  data["plan:"+day]=p;
  const h=await harness("#/drill/more",data).render();
  assert.deepEqual(h.progress().w,words.slice(0,10));
  h.click({recallReveal:"1"});
  h.setDay(SRS.add(day,1)); h.click({recallRate:"failed"});
  assert.match(h.html,/已进入新的学习日/);
  assert.deepEqual(h.data.get("srs:"+words[0]),data["srs:"+words[0]]);
  assert.equal(h.data.has("log:"+day),false);
});

test("书本和单卡最后一轮学完，仍有计划外到期词时都主推正式加练", async () => {
  for (const mode of ["cards","book"]) {
    const h=await harness("#/",{"set:newStudy":mode}).render();
    const key="plan:"+day, plan=h.data.get(key), row=plan.newItems[0];
    h.data.set(key,{...plan,items:[],newItems:[row],startedAt:1});
    await h.navigate("#/");
    assert.doesNotMatch(h.html,/再复习一轮/);
    await h.navigate("#/drill/due");
    if (mode==="book") {
      const round=h.context.Study.openBook(row.section);
      for (const x of round.rows.slice(1)) h.context.known.add(x.word);
      const group=json("data/lessons/"+row.lid+".json").groups.find(x=>x.no===round.rows[0].group);
      h.context.Study.beginBookQuiz(round,group);
      await h.navigate(h.context.location.hash);
    } else h.click({studied:"1"});
    chooseCorrect(h,h.word()); h.click({next:"1"});
    assert.match(h.html,/今日计划已完成/);
    assert.match(h.html,/href="#\/drill\/more" variant="brand">再复习一轮 · 2/);
    assert.match(h.html,/href="#\/drill\/learn" appearance="outlined">继续学新词/);
    assert.equal(h.data.get("srs:"+row.word).d,SRS.add(day,1));
  }
});

test("结束页随远端首答刷新，不能清掉远端新开的加练断点，过期词单不重放", async () => {
  const {data,words}=dueFixture(4);
  const [a,b,c,d]=words, ref=w=>({word:w,life:data["srs:"+w].life,kind:"new"});
  data["plan:"+day]={...SRS.makeDailyPlan([],day),items:[ref(a)],startedAt:1,roundSize:2};
  const h=await harness("#/drill/due",data).render();
  rateToday(h);
  assert.match(h.html,/再复习一轮 · 3/);
  const round=Recall.create([b,c].map(word=>({word,card:data["srs:"+word]})),day,"remote");
  const checkpoint=Recall.snapshot(round,{[b]:"new",[c]:"new"});
  h.data.set("drill:more",checkpoint);
  for (const word of [b,c]) {
    const life=ref(word).life;
    h.data.set("srs:"+word,SRS.rateRecall(data["srs:"+word],"independent",day,{id:SRS.dailyAttempt(day,life)}));
    h.data.set(SRS.taskKey(day,life),{d:day,word,life,first:{task:"more",result:"independent",planned:false}});
    h.context.Study.refresh(["srs:"+word]);
    assert.deepEqual(h.data.get("drill:more"),checkpoint);
  }
  assert.match(h.html,/再复习一轮 · 1/);
  await h.navigate("#/drill/more");
  assert.equal(h.word(),d);
  assert.deepEqual(h.data.get("drill:more").w,[d]);
  rateToday(h);
  assert.match(h.html,/今日到期复习已完成/);
  assert.doesNotMatch(h.html,/再复习一轮/);
});

test("跨凌晨四点评分不会写入错误学习日，显示返回首页提示", async () => {
  const h=await harness().render();h.click({recallReveal:'1'});h.setDay(SRS.add(day,1));h.click({recallRate:'independent'});
  assert.match(h.html,/已进入新的学习日/);assert.equal(h.data.get('log:'+day),undefined);assert.equal(h.data.get('log:'+SRS.add(day,1)),undefined);
});
test("旧晚间记录与历史迁移键保留兼容，首页不再显示晚间或旧词校准界面", async () => {
  const night={finished:true,items:{old:{word:'old',first:'independent'}}};
  const saved=fullBookDone({['evening:'+yesterday]:night,'migration:state':{v:1,mode:'active',started:yesterday,cohort:[{word:'specific',life:'s'}]}});
  const h=await harness('#/',saved).render();
  assert.deepEqual(h.data.get('evening:'+yesterday),night);
  assert.doesNotMatch(h.html,/晚间巩固|今天跳过|data-migration-exit|旧词记忆校准/);
});

test('同步另一份词单已完成的主任务抵扣推荐量，外部未完成补测能继续而不重复计分', async () => {
  const dose={...SRS.freshCard(yesterday,'dose'),k:'u08-l01',g:1,o:1,f:1};
  const graded=SRS.rateRecall(dose,'failed',day,{id:SRS.dailyAttempt(day,dose.life),at:100});
  const saved={['srs:dose']:graded,['plan:'+day]:{v:1,d:day,id:'canonical',created:1,credited:0,items:[{word:'specific',life:'specific|0',kind:'review'}],budget:{limit:1,cap:1,minutes:20,seconds:20,retryLimit:5}},
    [SRS.taskKey(day,dose.life)]:{d:day,word:'dose',life:dose.life,first:{result:'failed',planned:true,at:100},retryWanted:true}};
  const h=await harness('#/drill/due',saved).render();assert.equal(h.word(),'dose');assert.equal(h.progress().current.retry,true);
  chooseCorrect(h); h.key(" ");
  chooseCorrect(h); h.key(" ");
  assert.match(h.html,/今日计划已完成/);assert.equal(h.data.get('srs:dose').recall.result,'failed');assert.equal(h.data.get('log:'+day),undefined);
  await h.navigate('#/');assert.match(h.html,/今日计划已完成/);
});

test('单卡兼容模式按 roundSize 取词、不限时默认 10 词，过关即建卡且跨刷新续做', async () => {
  const h = harness('#/drill/learn', {'set:newStudy':'cards', 'set:roundSize': 2, 'set:learnStages': 1});
  await h.render();
  const sv = h.data.get('drill:learn');
  assert.equal(sv.extraNew, 1);
  assert.equal(sv.w.length, 2);
  const w1 = h.word();
  h.click({studied: '1'});
  const w2 = h.word();
  assert.notEqual(w2, w1);
  h.click({studied: '1'});
  const qWord = h.word();
  const ref = h.context.BOOK.search[qWord];
  const lesson = json(`data/lessons/${ref[0]}.json`);
  const entry = lesson.groups.flatMap(g => g.entries).find(e => e.word === qWord);
  const sense0 = entry.prons[0].senses[0].mean;
  const optMatches = [...h.html.matchAll(/data-opt="(\d)"[^>]*><kbd>\d<\/kbd><span>([^<]+)<\/span>/g)];
  const ansOpt = optMatches.find(m => m[2].includes(sense0))[1];
  h.click({opt: ansOpt});
  assert.equal(h.data.get('srs:' + qWord).p, day);
  const other = qWord === w1 ? w2 : w1;
  const restored = await harness('#/drill/learn', Object.fromEntries(h.data)).render();
  assert.equal(restored.word(), other);
  const unlim = await harness('#/drill/learn', {'set:newStudy':'cards', 'set:roundSize': 0}).render();
  assert.equal(unlim.data.get('drill:learn').w.length, 10);
});

test("干扰项不足四项时新学和自由抽查仍可选答，只有回炉回退到遮词", async () => {
  const lid = "u07-l01", file = `data/lessons/${lid}.json`, example = json(file);
  const words = ["specific", "doctor"], group = example.groups.find(g => g.entries.some(e => e.word === words[0]));
  const entries = group.entries.filter(e => words.includes(e.word));
  const limitPool = h => {
    h.context.BOOK.search = Object.fromEntries(words.map(w => [w, h.context.BOOK.search[w]]));
    h.context.fetchJSON = async url => {
      if (url === file) return {...example, groups: [{...group, entries}]};
      if (url.startsWith("data/lessons/")) throw new Error("其他课不可用");
      return json(url);
    };
    return h.render();
  };
  const learn = await limitPool(harness("#/drill/learn", {"set:newStudy":"cards", "srs:specific": 0, "srs:dose": 0}));
  for (const _ of words) learn.click({studied: "1"});
  for (const _ of words) {
    const w = learn.word();
    assert.equal((learn.html.match(/class="qopt"/g) || []).length, 2);
    chooseCorrect(learn, w);
    assert.equal(learn.data.get("srs:" + w).p, day);
    learn.click({next: "1"});
  }
  assert.match(learn.html, /本轮新词完成/);
  const quiz = await limitPool(harness("#/drill/all?practice=recognition", {"srs:dose": 0}));
  assert.equal((quiz.html.match(/class="qopt"/g) || []).length, 2);
  chooseCorrect(quiz, quiz.word());
  assert.match(quiz.html, /答对了/);
  const recall = await limitPool(harness("#/drill/all?practice=meaning", {"srs:dose": 0}));
  answerRound(recall, "failed");
  assert.match(recall.html, /回炉 第 1\/2 步/);
  assert.match(recall.html, /data-recall-reveal=/);
  assert.doesNotMatch(recall.html, /class="qopts"/);
  answerRound(recall);
  assert.match(recall.html, /class="dcard"/);
  assert.match(recall.html, /data-next=/);
});

test('今日首答后立即显示回顾入口，旧巩固路由转入词表', async () => {
  const h = await harness('#/drill/due', fullBookDone()).render();
  const first = h.word();
  answerRound(h, 'failed');
  await h.navigate('#/');
  assert.match(h.html, /计划内首答 1\/2 词/);
  assert.match(h.html, /待巩固 1/);
  assert.match(h.html, /继续学习/);
  assert.match(h.html, /href="#\/drill\/recap-quick"[^>]*>.*抽空快刷/);
  assert.match(h.html, /href="#\/drill\/recap-night"[^>]*>.*睡前回顾/);
  assert.doesNotMatch(h.html, /继续巩固/);
  const before = copy([...h.data]);
  await h.navigate('#/drill/strengthen');
  assert.equal(h.context.location.hash, '#/list/recap');
  await h.navigate(h.context.location.hash);
  assert.deepEqual(recapWords(h.html), [first]);
  assert.deepEqual([...h.data], before);
});

test('首页精简三层结构，巩固完成或全对完成时有未学词直接引导继续学新词', async () => {
  const h = await harness('#/drill/due', {'set:dailyMinutes': 10, 'set:minNew': 0}).render();
  // 先构造一个仅含复习的今日计划（全书仍有大量未学词），全对完成
  const plan = h.data.get('plan:' + day);
  h.data.set('plan:' + day, {...plan, newItems: []});
  await h.navigate('#/drill/due');
  let count = 0;
  while (h.word() && count++ < 10) { h.click({recallReveal: '1'}); h.click({recallRate: 'independent'}); }
  assert.match(h.html, /今日计划已完成/);
  assert.match(h.html, /href="#\/drill\/learn"[^>]*>继续学新词/);
  assert.doesNotMatch(h.html, /再练全部/);
  await h.navigate('#/');
  assert.match(h.html, /href="#\/drill\/learn"[^>]*>继续学新词/);
  assert.doesNotMatch(h.html, /自由学习|再练全部/);
  assert.equal((h.html.match(/href="#\/week"/g) || []).length > 0, true);
  assert.doesNotMatch(h.html, /class="lk"><b>📅 周总结/);
  assert.match(h.html, /class="mod links tools-bar"/);
  assert.match(h.html, /href="#\/log">学习记录/);
  assert.match(h.html, /继续上次课件/);
});

test('当日计划固定每轮数量，设置变化次日才影响新计划', async () => {
  const h=await harness('#/', {'set:dailyCap':2}).render();
  const p=copy(h.data.get('plan:'+day)); assert.equal(p.roundSize,25);
  h.context.S.roundSize=1; await h.navigate('#/drill/due');
  assert.equal(h.data.get("drill:due").rc.w.length,2);
  const {startedAt, ...plan} = h.data.get('plan:'+day);
  assert.ok(startedAt);
  assert.deepEqual(plan,p);
  h.setDay(SRS.add(day,1));await h.navigate('#/');
  assert.equal(h.data.get('plan:'+SRS.add(day,1)).roundSize,1);
});

test("未开始时按新时长/保底/目标日重算推荐量，进入首题之后锁定", async () => {
  const extra = {"set:dailyMinutes": 10};
  for (const lid of ["u07-l01", "u08-l01"]) {
    const lesson = json(`data/lessons/${lid}.json`);
    for (const g of lesson.groups) for (const e of g.entries)
      extra["srs:" + e.word] = {...SRS.freshCard(yesterday, e.word), k: lesson.id, g: g.no, o: e.no, f: e.freq};
  }
  const saved = fullBookDone(extra);
  const h = await harness("#/", saved).render(), key = "plan:" + day;
  assert.match(h.html, /今天推荐 30 词/);
  h.context.S.dailyMinutes = 30;
  const sum = copy(h.context.Study.timeSummary());
  assert.equal(sum.started, false);
  assert.equal(sum.minutes, 30);
  assert.equal(sum.words, 90);
  assert.equal(h.data.get(key).budget.minutes, 10);
  await h.navigate("#/");
  assert.match(h.html, /今天推荐 90 词/);
  assert.match(h.html, /预算 30 分钟/);
  await h.navigate("#/drill/due");
  const plan = h.data.get(key), checkpoint = h.data.get("drill:due");
  assert.equal(plan.items.length, 90);
  assert.equal(plan.budget.minutes, 30);
  assert.ok(plan.startedAt);
  h.context.S.dailyMinutes = 10;
  assert.equal(h.context.Study.timeSummary().started, true);
  assert.equal(h.context.Study.timeSummary().minutes, 30);
  await h.navigate("#/");
  assert.match(h.html, /预算 30 分钟/);
  assert.deepEqual(h.data.get(key), plan);
  const {startedAt, ...legacyPlan} = plan;
  const legacy = await harness("#/", {...Object.fromEntries(h.data), [key]: legacyPlan}).render();
  assert.equal(legacy.data.get(key).id, plan.id);
  assert.match(legacy.html, /预算 30 分钟/);
  assert.deepEqual(legacy.data.get("drill:due"), checkpoint);
  h.setDay(SRS.add(day, 1));
  await h.navigate("#/");
  assert.match(h.html, /预算 10 分钟/);
  assert.match(h.html, /今天推荐 30 词/);
});

test("书本模式大量积压时，未开始前切换先清复习/保底 1 段立即按整段重算，开始后锁定", async () => {
  const extra = {"set:dailyMinutes": 20, "set:minNew": 5};
  for (const lid of ["u07-l01", "u08-l01"]) {
    const lesson = json(`data/lessons/${lid}.json`);
    for (const g of lesson.groups) for (const e of g.entries)
      extra["srs:" + e.word] = {...SRS.freshCard(yesterday, e.word), k: lesson.id, g: g.no, o: e.no, f: e.freq};
  }
  const h = await harness("#/", extra).render(), key = "plan:" + day;
  const firstPlan = h.data.get(key);
  assert.equal(firstPlan.bookMode, true);
  assert.equal(firstPlan.budget.minNewSections, 1);
  assert.ok(firstPlan.newItems.length >= 4 && firstPlan.newItems.length <= 12);
  assert.equal(new Set(firstPlan.newItems.map(x => x.section)).size, 1);
  const fullSectionLen = firstPlan.newItems.length;
  // 切换为先清复习：未开始前立即重算为 0 新词
  h.context.S.minNew = 0;
  const sum0 = h.context.Study.timeSummary();
  assert.equal(sum0.newWords, 0);
  assert.equal(sum0.reviewWords, 60);
  await h.navigate("#/");
  assert.match(h.html, /今天推荐 60 词/);
  // 切回保底 1 段并进入首题锁定
  h.context.S.minNew = 5;
  await h.navigate("#/drill/due");
  const locked = h.data.get(key);
  assert.equal(locked.newItems.length, fullSectionLen);
  assert.ok(locked.startedAt);
  // 开始后切换设置不影响今日已锁定计划，明日预览实时更新
  h.context.S.minNew = 0;
  const after = h.context.Study.timeSummary();
  assert.equal(after.started, true);
  assert.equal(after.newWords, fullSectionLen);
  assert.equal(after.next.newWords, 0);
});

test("设置预览包含复习与自动新词，已锁定时仍实时估算明日安排且不提前保存计划", async () => {
  const h = harness("#/settings", fullBookDone());
  const s1 = copy(h.context.Study.timeSummary());
  assert.deepEqual({started: s1.started, minutes: s1.minutes, words: s1.words, reviewWords: s1.reviewWords, newWords: s1.newWords, allAvailable: s1.allAvailable},
    {started: false, minutes: 20, words: 2, reviewWords: 2, newWords: 0, allAvailable: true});
  assert.deepEqual(s1.next, {minutes: 20, words: 2, reviewWords: 2, newWords: 0, allAvailable: true});
  h.context.S.dailyMinutes = 15;
  const s2 = copy(h.context.Study.timeSummary());
  assert.deepEqual({started: s2.started, minutes: s2.minutes, words: s2.words, reviewWords: s2.reviewWords, newWords: s2.newWords, allAvailable: s2.allAvailable},
    {started: false, minutes: 15, words: 2, reviewWords: 2, newWords: 0, allAvailable: true});
  assert.equal(h.data.has("plan:" + day), false);
  const h2 = harness("#/settings", {"set:newStudy":"cards", "set:dailyMinutes": 20, "set:minNew": 5});
  const s20 = h2.context.Study.timeSummary();
  assert.ok(s20.newWords >= 20 && s20.reviewWords === 2);
  h2.context.S.dailyMinutes = 60;
  const s60 = h2.context.Study.timeSummary();
  assert.equal(s60.newWords, 30);
  assert.equal(h2.data.has("plan:" + day), false);
  // 锁定今日计划后，切时长时 next 立即跟随变化，原计划不变
  await h2.navigate("#/drill/due");
  const locked = h2.data.get("plan:" + day);
  h2.context.S.dailyMinutes = 15;
  const sLocked = h2.context.Study.timeSummary();
  assert.equal(sLocked.started, true);
  assert.equal(sLocked.minutes, locked.budget.minutes);
  assert.equal(sLocked.next.minutes, 15);
  assert.ok(sLocked.next.newWords > 0 && sLocked.next.newWords <= 20);
});

test('计划外首答单列，历史抵扣和退役词不冒充首答', async () => {
  const h=await harness('#/').render();
  const a=h.data.get('srs:specific'), b=h.data.get('srs:dose');
  h.data.set('plan:'+day,{v:1,d:day,id:'old',created:1,credited:1,items:[{word:'retired',life:'retired|1',kind:'review'}],budget:{limit:2,cap:2,minutes:20,seconds:20,retryLimit:0},roundSize:20});
  for(const [word,card] of [['specific',a],['dose',b]]) h.data.set(SRS.taskKey(day,card.life),{d:day,word,life:card.life,first:{result:'failed',planned:true,at:1}});
  await h.navigate('#/');
  assert.match(h.html,/计划内首答 0\/2 词/); assert.match(h.html,/计划外首答 2 词/);
  assert.match(h.html,/历史抵扣、已退役或抵扣的计划词不计入首答/);
  assert.match(h.html,/待巩固 2/);
  await h.navigate('#/list/recap?show=all');
  assert.deepEqual(recapWords(h.html).sort(), ['dose','specific']);
  assert.equal((h.html.match(/计划外首答<\/span>/g) || []).length, 2);
});

const recapWords = html => [...html.matchAll(/<article class="lrow recap-row" data-w="([^"]+)"/g)].map(m => m[1]);
async function recapFixture(first = {specific:'failed', dose:'independent'}) {
  const h = await harness('#/').render();
  for (const [word, result] of Object.entries(first)) {
    const c = h.data.get('srs:'+word);
    h.data.set('srs:'+word, result === 'chopped' ? SRS.chop(c,day,word,h.context.S.examDate) : SRS.rateRecall(c,result,day,{id:SRS.dailyAttempt(day,c.life),at:100}));
    h.data.set(SRS.taskKey(day,c.life), {d:day,word,life:c.life,first:{result,at:100}});
  }
  return h;
}

test('按当前分类复制单词，并提示复制失败', async () => {
  const h = await recapFixture({specific:'hinted', dose:'independent'});
  await h.navigate('#/list/recap?show=strengthen');
  assert.match(h.html, /复制需巩固单词/);
  h.click({recapCopy:'1'}); await new Promise(setImmediate);
  assert.equal(h.copied.at(-1), 'specific,');
  assert.equal(h.messages.at(-1), '已复制单词');
  await h.navigate('#/list/recap?show=independent');
  assert.match(h.html, /复制独立想起单词/);
  h.click({recapCopy:'1'}); await new Promise(setImmediate);
  assert.equal(h.copied.at(-1), 'dose,');
  await h.navigate('#/list/recap?show=all');
  assert.match(h.html, /复制全部单词/);
  h.click({recapCopy:'1'}); await new Promise(setImmediate);
  assert.equal(h.copied.at(-1), 'specific,dose,');
  h.context.navigator.clipboard.writeText = async () => { throw new Error('denied'); };
  h.click({recapCopy:'1'}); await new Promise(setImmediate);
  assert.equal(h.messages.at(-1), '复制失败，请检查剪贴板权限');
  const empty = await recapFixture({specific:'independent', dose:'independent'});
  await empty.navigate('#/list/recap');
  assert.doesNotMatch(empty.html, /复制需巩固单词/);
});

test('今日回顾与首页首答一致，默认只看薄弱词，切换分类和读音不改学习数据', async () => {
  const h = await recapFixture();
  await h.navigate('#/');
  assert.match(h.html, /href="#\/list\/recap\?show=all"[^>]*>查看词表/);
  const before = copy([...h.data]);
  assert.equal(h.context.Study.isStudy('#/list/recap?show=all'), true);
  await h.navigate('#/list/recap');
  assert.deepEqual(recapWords(h.html), ['specific']);
  assert.match(h.html, /class="recap-result needs-work">复习没想起<\/span>/);
  assert.match(h.html, /首答需巩固<span>1<\/span>/);
  assert.match(h.html, /首答独立想起<span>1<\/span>/);
  assert.match(h.html, /全部<span>2<\/span>/);
  const lesson = json('data/lessons/u07-l01.json');
  const entry = lesson.groups.flatMap(g => g.entries).find(e => e.word === 'specific');
  assert.ok(h.html.includes(entry.prons[0].senses[0].mean));
  assert.match(h.html, /href="#\/u07-l01\/w\/specific"/);
  h.click({w:'specific',say:'1'});
  assert.equal(h.plays.length + h.speech.length, 1);
  await h.navigate('#/list/recap?show=independent');
  assert.deepEqual(recapWords(h.html), ['dose']);
  await h.navigate('#/list/recap?show=all');
  assert.deepEqual(recapWords(h.html).sort(), ['dose','specific']);
  await h.navigate('#/list/recap?show=invalid');
  assert.deepEqual(recapWords(h.html), ['specific']);
  assert.deepEqual([...h.data], before);
});

test('回顾保留提示和费劲的首答区别，同日补测成功不改变首答分类', async () => {
  const h = await recapFixture({specific:'hinted',dose:'effort'});
  const c = h.data.get('srs:specific'), key = SRS.taskKey(day,c.life);
  h.data.set(key, {...h.data.get(key),retry:{result:'independent',at:200}});
  await h.navigate('#/list/recap');
  assert.deepEqual(recapWords(h.html), ['specific']);
  assert.match(h.html, /首答：提示后想起/);
  assert.match(h.html, /轮内回炉：独立想起/);
  assert.match(h.html, /复习没想起/);
  await h.navigate('#/list/recap?show=independent');
  assert.deepEqual(recapWords(h.html), ['dose']);
  assert.match(h.html, /首答：独立但费劲/);
});

test('巩固仍未想起只包含当日已练且最新结果未独立想起的词', async () => {
  const h = await recapFixture({specific:'failed', dose:'hinted'});
  const card = h.data.get('srs:specific'), key = 'drill:strengthen-result:' + encodeURIComponent(card.life);
  await h.navigate('#/list/recap?show=still-weak');
  assert.deepEqual(recapWords(h.html), []);
  assert.match(h.html, /这个分类里还没有单词/);
  h.data.set(key, {d:day, life:card.life, word:'specific', result:'hinted'});
  await h.navigate('#/list/recap?show=still-weak');
  assert.deepEqual(recapWords(h.html), ['specific']);
  h.data.set(key, {d:day, life:card.life, word:'specific', result:'independent'});
  await h.navigate('#/list/recap?show=still-weak');
  assert.deepEqual(recapWords(h.html), []);
  h.data.set(key, {d:yesterday, life:card.life, word:'specific', result:'failed'});
  await h.navigate('#/list/recap?show=still-weak');
  assert.deepEqual(recapWords(h.html), []);
});

test('没有首答和全独立想起时有明确空状态，跨学习日不混入昨天的词', async () => {
  const h = await harness('#/list/recap').render();
  assert.deepEqual(recapWords(h.html), []);
  assert.match(h.html, /今天还没有学习或复习记录/);
  const done = await recapFixture({specific:'independent',dose:'effort'});
  await done.navigate('#/list/recap');
  assert.match(done.html, /今天的首答没有需要巩固的词/);
  await done.navigate('#/list/recap?show=all');
  assert.equal(recapWords(done.html).length, 2);
  done.setDay(SRS.add(day,1));
  await done.navigate('#/list/recap?show=all');
  assert.deepEqual(recapWords(done.html), []);
  assert.match(done.html, /今天还没有学习或复习记录/);
});

test('只有卡片当日回忆历史时可回顾，已斩词单列而不冒充独立想起', async () => {
  const h = await recapFixture({specific:'failed',dose:'chopped'});
  const c = h.data.get('srs:specific');
  h.data.delete(SRS.taskKey(day,c.life));
  await h.navigate('#/list/recap');
  assert.deepEqual(recapWords(h.html), ['specific']);
  await h.navigate('#/list/recap?show=all');
  assert.deepEqual(recapWords(h.html).sort(), ['dose','specific']);
  assert.match(h.html, /首答：已斩/);
  await h.navigate('#/list/recap?show=independent');
  assert.deepEqual(recapWords(h.html), []);
});

test('取消或重建的词保留当日首答，不借用新生命周期的巩固结果', async () => {
  const h = await recapFixture();
  const c = h.data.get('srs:specific');
  h.data.set('srs:specific', {...c,life:'rebuilt'});
  h.data.set('drill:strengthen-result:'+encodeURIComponent(c.life), {d:day,life:c.life,word:'specific',result:'independent'});
  const before = copy([...h.data]);
  await h.navigate('#/list/recap');
  assert.deepEqual(recapWords(h.html), ['specific']);
  assert.match(h.html, /已不在当前复习词单，仅保留今日首答/);
  assert.doesNotMatch(h.html, /自愿巩固：独立想起|data-say=/);
  assert.deepEqual([...h.data], before);
});

test('生词本首答同样进入回顾，释义使用现有生词解析', async () => {
  const h = await recapFixture();
  const card = {...SRS.freshCard(yesterday,'phrase-life'),w:'a phrase',x:'a phrase',k:'u07-l01',e:'specific',m:'n. 演示词组',at:day,o:1};
  h.data.set('vocab:a phrase',card);
  h.data.set(SRS.taskKey(day,card.life), {d:day,word:card.w,life:card.life,first:{result:'failed',at:200,planned:true}});
  const before = copy([...h.data]);
  await h.navigate('#/list/recap');
  assert.ok(recapWords(h.html).includes('a phrase'));
  assert.match(h.html, /演示词组/);
  assert.match(h.html, /生词本 · 查看出处/);
  assert.match(h.html, /计划外首答/);
  assert.deepEqual([...h.data], before);
});

test('课文加载失败仍能回顾完整首答词单，其他课的释义继续显示', async () => {
  const saved = Object.fromEntries((await recapFixture()).data);
  const h = harness('#/list/recap?show=all', saved);
  h.context.fetchJSON = async file => {
    if (file === 'data/lessons/u07-l01.json') throw new Error('offline');
    return json(file);
  };
  const before = copy([...h.data]);
  await h.render();
  assert.deepEqual(recapWords(h.html).sort(), ['dose','specific']);
  assert.match(h.html, /释义暂不可用/);
  assert.match(h.html, /href="#\/u08-l01\/w\/dose"/);
  assert.deepEqual([...h.data], before);
});

test('离开回顾页后，尚未完成的词条加载不会覆盖新页面', async () => {
  const saved = Object.fromEntries((await recapFixture()).data);
  const h = harness('#/list/recap?show=all', saved);
  let release;
  h.context.fetchJSON = file => file === 'data/lessons/u07-l01.json'
    ? new Promise(resolve => {release = () => resolve(json(file));}) : Promise.resolve(json(file));
  const pending = h.render();
  await new Promise(setImmediate);
  assert.equal(typeof release,'function');
  await h.navigate('#/');
  release(); await pending;
  assert.match(h.html, /class="home"/);
  assert.doesNotMatch(h.html, /<h1>今日单词回顾/);
});

test("只学了新词和生词时首页仍有回顾入口，空日不显示区块", async () => {
  const empty = await harness("#/", {"set:minNew": 0}).render();
  assert.doesNotMatch(empty.html, /class="today-recap"/);
  const {cards, words} = reviewSeed(2);
  cards["srs:" + words[0]].p = day;
  cards["srs:" + words[0]].d = SRS.add(day, 1);
  cards["srs:" + words[1]].d = SRS.add(day, 1);
  cards[`learn:u07-l01:g${cards["srs:" + words[1]].g}`] = day;
  cards["vocab:new phrase"] = {...SRS.freshCard(day, "new phrase"), w: "new phrase", m: "n. 新词组", at: day, k: "u07-l01"};
  const h = await harness("#/", fullBookDone({...cards, "known:dose": 1, ...(!cards["srs:specific"] ? {"known:specific": 1} : {})})).render();
  assert.match(h.html, /今天暂无到期词/);
  assert.match(h.html, /查看词表 · 3 词/);
  await h.navigate("#/list/recap?show=new");
  assert.deepEqual(recapWords(h.html).sort(), [...words, "new phrase"].sort());
  assert.match(h.html, /抽空快刷/);
  assert.match(h.html, /睡前回顾/);
  h.click({recapMask: "1"});
  await h.navigate("#/list/recap?show=all");
  assert.match(h.html, /class="recap listv hide"/);
});

function recapModeSeed() {
  const {cards, words} = reviewSeed(12);
  for (const [i, word] of words.entries()) {
    const key = "srs:" + word, c = cards[key];
    if (i >= 3 && i <= 6) { cards[key] = {...c, p: day, d: SRS.add(day, 1)}; continue; }
    const result = i < 2 ? "failed" : "independent";
    cards[key] = SRS.rateRecall(c, result, day, {id: SRS.dailyAttempt(day, c.life), at: 100});
    cards[SRS.taskKey(day, c.life)] = {d: day, word, life: c.life, first: {result, at: 100},
      ...(i === 0 ? {retry: {result: "failed", stubborn: true, passed: false, tries: 3, step: 0, at: 200}} : {})};
  }
  return {cards, words};
}
const formalRecords = h => copy([...h.data].filter(([k]) => /^(srs|vocab|log|task):/.test(k)));

test("回顾词表分别筛选顽固、错词、新学和已想起词", async () => {
  const {cards, words} = recapModeSeed(), h = await harness("#/list/recap", cards).render();
  assert.deepEqual(recapWords(h.html), words.slice(0, 2));
  await h.navigate("#/list/recap?show=stubborn");
  assert.deepEqual(recapWords(h.html), words.slice(0, 1));
  await h.navigate("#/list/recap?show=new");
  assert.deepEqual(recapWords(h.html), words.slice(3, 7));
  await h.navigate("#/list/recap?show=independent");
  assert.deepEqual(recapWords(h.html), [words[2], ...words.slice(7)]);
});

test("中途优先抽薄弱词，每批最多 8 词，刷新续答后轮换且不改变正式记录", async () => {
  const {cards, words} = recapModeSeed();
  const priorityWeak = words[11];
  cards["evening:" + day] = {v: 2, d: day, finished: true, scope: "all", seen: [priorityWeak], weak: [priorityWeak], items: {}};
  const hash = "#/drill/recap-quick", key = "drill:recap-quick", rotation = "recap:" + day;
  let h = await harness(hash, cards).render();
  const first = h.data.get(key).w, formal = formalRecords(h);
  assert.equal(first.length, 8);
  assert.deepEqual(first.slice(0, 3), [words[0], words[1], priorityWeak]);
  assert.deepEqual(first.slice(3, 7), words.slice(3, 7));
  assert.match(h.html, /看词选义/);
  assert.equal((h.html.match(/data-opt="[0-3]"/g) || []).length, 4);
  h.key("0");
  assert.match(h.html, /看一下释义.*class="dback"/s);
  assert.equal(h.data.get(key).current, first[0]);
  h = await harness(hash, Object.fromEntries(h.data)).render();
  assert.equal(h.data.get(key).current, first[0]);
  assert.match(h.html, /看一下释义/);
  h.key(" ");
  assert.match(h.html, /看义选词/);
  for (let i = 1; i < 8; i++) { h.key("0"); h.key(" "); }
  assert.match(h.html, /这一批回顾完成/);
  h.click({recapAgain: "1"}); await new Promise(setImmediate);
  const second = h.data.get(key).w;
  assert.equal(second.length, 4);
  assert.ok(second.every(w => !first.includes(w)));
  for (const word of second) { assert.equal(h.data.get(key).current, word); h.key("0"); h.key(" "); }
  h.click({recapAgain: "1"}); await new Promise(setImmediate);
  assert.equal(h.data.get(rotation).batches, 3);
  assert.deepEqual(h.data.get(rotation).seen, first);
  assert.deepEqual(formalRecords(h), formal);
  h.setDay(SRS.add(day, 1)); h.key("0");
  assert.match(h.html, /新的学习日.*回首页/);
  assert.equal(h.data.get(key), 0);
  assert.equal(h.data.get("recap:" + SRS.add(day, 1)), undefined);
});

test("睡前默认重点，可切全部、回看、跨刷新续做，完成后可再看还不熟词", async () => {
  const {cards, words} = recapModeSeed(), hash = "#/drill/recap-night", key = "drill:recap-night";
  let h = await harness(hash, cards).render();
  const formal = formalRecords(h), focus = [...words.slice(0, 2), ...words.slice(3, 7)];
  assert.deepEqual(h.data.get(key).w, focus);
  assert.equal(h.data.get(key).scope, "focus");
  assert.match(h.html, /class="drill recall flipped recap-drill recap-night"/);
  assert.match(h.html, /class="dcard locked".*点模糊区或空格看释义/s);
  assert.doesNotMatch(h.html, /data-revealing/);
  assert.match(h.html, /class="recap-subbar".*class="seg"/s);
  assert.match(h.html, /variant="success" data-night-rate="pass">过<\/wa-button>/);
  assert.equal((h.html.match(/data-night-rate=/g) || []).length, 2);
  assert.doesNotMatch(h.html, /data-recall-rate=|data-opt=/);
  h.key(" ");
  assert.match(h.html, /class="dcard"><div class="dmeta">.*class="dback"/s);
  assert.doesNotMatch(h.html, /data-revealing|dcard locked/);
  h.click({nightRate: "weak"});
  assert.doesNotMatch(h.html, /data-revealing/);
  h.key("ArrowLeft");
  assert.equal(h.data.get(key).current, words[0]);
  h.click({nightRate: "weak"});
  h = await harness(hash, Object.fromEntries(h.data)).render();
  assert.equal(h.data.get(key).current, words[1]);
  assert.equal(h.data.get("evening:" + day), undefined);
  await h.navigate("#/list/recap?show=night");
  assert.deepEqual(recapWords(h.html), [words[0]]);
  assert.match(h.html, /睡前标记还不熟/);
  await h.navigate(hash);
  assert.equal(h.word(), words[1]);
  h.click({recapScope: "all"}); await new Promise(setImmediate);
  assert.equal(h.data.get(key).w.length, 12);
  for (let i = 0; i < 12 && h.data.get(key); i++) h.click({nightRate: "pass"});
  assert.match(h.html, /今晚已回顾 ✓/);
  const evening = h.data.get("evening:" + day);
  assert.equal(evening.v, 2); assert.equal(evening.finished, true); assert.equal(evening.scope, "all");
  assert.equal(evening.seen.length, 12);
  assert.deepEqual(evening.weak, [words[0]]);
  assert.equal(evening.items[words[0]].weak, true);
  h.click({recapScope: "weak"}); await new Promise(setImmediate);
  assert.equal(h.word(), words[0]);
  h.click({nightRate: "pass"});
  assert.deepEqual(h.data.get("evening:" + day).weak, []);
  const keyEvening = "evening:" + day, updated = h.data.get(keyEvening);
  // 模拟旧记录里的弱项名单滞后于逐词结果，抽空回顾仍应按逐词结果排序。
  h.data.set(keyEvening, {...updated, weak: [words[0], words[11]]});
  await h.navigate("#/");
  assert.match(h.html, /睡前回顾<span class="recap-done">✓ 已回顾<\/span>/);
  await h.navigate("#/drill/recap-quick");
  assert.deepEqual(h.data.get("drill:recap-quick").w.slice(0, 6), focus);
  assert.deepEqual(formalRecords(h), formal);
});

function fakeNightAudio(h) {
  const timers = new Map(), audio = [];
  let seq = 0, stops = 0;
  h.context.setTimeout = run => { timers.set(++seq, run); return seq; };
  h.context.clearTimeout = id => timers.delete(id);
  h.context.stopAll = () => stops++;
  h.context.playFile = (key, done, rate) => { audio.push([rate === 1 && key.includes("/z") ? "zh-file" : "file", key]); done?.(); };
  h.context.speakTTS = (text, lang, done) => { audio.push([lang, text]); done?.(); };
  const tick = () => {
    const entry = timers.entries().next().value;
    if (entry) { timers.delete(entry[0]); entry[1](); }
  };
  return {timers, audio, tick, get stops() { return stops; }};
}

test("睡前连播可按开关、操作键和离开课件路由立即停止，无语音支持也会结束", async () => {
  const {cards} = recapModeSeed(), h = harness("#/drill/recap-night", cards);
  h.context.fetchJSON = async file => {
    if (file.startsWith("data/audio/")) throw new Error("no audio manifest");
    return json(file);
  };
  const sound = fakeNightAudio(h);
  await h.render();
  const formal = formalRecords(h);
  h.click({recapPlay: "1"});
  assert.equal(sound.audio[0][0], "en");
  assert.match(h.html, /停止连播/);
  sound.tick();
  assert.equal(sound.audio[1][0], "zh");
  h.click({recapPlay: "1"});
  assert.equal(sound.timers.size, 0); assert.equal(sound.stops, 1);
  h.click({recapPlay: "1"}); h.key("Escape");
  assert.equal(sound.timers.size, 0); assert.equal(sound.stops, 2);
  h.click({recapPlay: "1"}); h.click({nightRate: "weak"});
  assert.equal(sound.timers.size, 0); assert.ok(sound.stops > 2);
  h.click({recapPlay: "1"}); h.leave("#/u07-l01");
  assert.equal(sound.timers.size, 0);
  await h.navigate("#/drill/recap-night");
  h.click({recapPlay: "1"});
  for (let i = 0; i < 20 && sound.timers.size; i++) sound.tick();
  assert.equal(sound.timers.size, 0);
  assert.match(h.html, /今晚已回顾 ✓/);
  assert.equal(h.data.get("evening:" + day).weak.length, 1);
  assert.deepEqual(formalRecords(h), formal);
});

test("睡前只有已想起词时默认全部，凌晨换日的断点失效", async () => {
  const h = await recapFixture({specific:"independent", dose:"effort"});
  await h.navigate("#/drill/recap-night");
  const key = "drill:recap-night";
  assert.equal(h.data.get(key).scope, "all");
  h.setDay(SRS.add(day, 1));
  h.click({nightRate: "pass"});
  assert.match(h.html, /新的学习日.*回首页/);
  assert.equal(h.data.get(key), 0);
  assert.equal(h.data.get("evening:" + day), undefined);
});

test("旧回顾页面发现换日时保留另一设备已同步的今日断点", async () => {
  const tomorrow = SRS.add(day, 1);
  for (const scope of ["recap-quick", "recap-night"]) {
    const {cards} = recapModeSeed(), h = await harness("#/drill/" + scope, cards).render();
    const key = "drill:" + scope, old = h.data.get(key);
    assert.equal(old.d, day);
    h.setDay(tomorrow);
    const synced = {...old, d: tomorrow, current: old.w[1], done: [old.w[0]]};
    h.data.set(key, synced);
    h.key(" ");
    assert.match(h.html, /新的学习日.*回首页/);
    assert.deepEqual(h.data.get(key), synced);
  }
});

test('例句只保留单个无边框朗读按钮，并按设置语速播放', async () => {
  const h = await harness('#/drill/due').render();
  h.context.S.rate = 0.75;
  h.click({reveal: '1'});
  assert.match(h.html, /class="example-set/);
  assert.equal((h.html.match(/data-sent="book"/g) || []).length, 1);
  assert.doesNotMatch(h.html, /0\.75×|慢速|data-slow/);
  h.speech.length = 0; h.readRates.length = 0;
  h.click({sent: 'book'});
  assert.equal(h.speech.length, 1);
  assert.deepEqual(h.readRates, [0.75]);
});

test('学习新词默认显示并朗读助记补充，教材例句可切换', async () => {
  const h = harness('#/drill/learn', {'set:newStudy':'cards'});
  h.context.S.autoEx = true;
  h.context.S.rate = 0.9;
  await h.render();
  assert.match(h.html, /class="example-set/);
  assert.match(h.html, /value="added"[^>]* checked><span>助记补充<\/span>.*value="book"/);
  assert.match(h.html, /id="study-example-\d+-added">/);
  assert.match(h.html, /id="study-example-\d+-book" hidden>/);
  assert.match(h.html, /data-sent="added:0"/);
  const [, no, lid] = h.html.match(/id="study-example-(\d+)-added">[\s\S]*?data-lid="(u\d+-l\d+)"/);
  const sentence = json(`data/examples/${lid}.json`).entries[no][0].en;
  assert.deepEqual(h.speech, [sentence]);
  h.speech.length = 0; h.readRates.length = 0;
  h.click({sent: 'added:0'});
  assert.deepEqual(h.speech, [sentence]);
  assert.deepEqual(h.readRates, [0.9]);
  const ctx = await h.context.Study.lookupCtx('u01-l01');
  assert.equal(typeof ctx.exampleGloss, 'object');
});

test('遮义卡首帧静态模糊锁定，揭晓时直接清晰显示、不附加动效标记', async () => {
  const h = await harness('#/drill/due').render();
  assert.match(h.html, /class="dcard locked"/);
  assert.doesNotMatch(h.html, /data-revealing/);
  h.click({recallReveal: '1'});
  assert.doesNotMatch(h.html, /data-revealing|dcard locked/);
  h.click({recallRate: 'independent'});
  assert.doesNotMatch(h.html, /data-revealing/);
  if (h.html.includes('data-next=')) h.click({next: '1'});
  assert.match(h.html, /class="dcard locked"/);
  assert.doesNotMatch(h.html, /data-revealing/);
});

test('我的笔记：回忆卡正面模糊遮挡，揭晓后在例句下方显示，我的笔记页路由可渲染', async () => {
  const h = await harness('#/drill/due', {
    'memo:specific': {w: 'specific', t: '谐音记法：特别具体的', ln: ['dose'], k: 'u07-l01', src: 'back', at: day, u: 1000},
  }).render();
  if (h.word() === 'specific') {
    assert.match(h.html, /class="dmemo recall-cover"/);
    assert.doesNotMatch(h.html, /data-memo-open/);
  } else {
    assert.doesNotMatch(h.html, /dmemo/);
  }
  h.click({recallReveal: '1'});
  if (h.word() === 'specific') {
    assert.match(h.html, /class="dmemo"/);
    assert.doesNotMatch(h.html, /class="dmemo recall-cover"/);
    assert.match(h.html, /谐音记法：特别具体的/);
    assert.match(h.html, /data-msay="dose"/);
    assert.ok(h.html.indexOf('class="example-set') < h.html.indexOf('class="dmemo"'));
  } else {
    assert.match(h.html, /写一句自己的记法/);
  }
  assert.equal(h.context.Study.isStudy('#/notes'), true);
  assert.equal(h.context.Study.isStudy('#/notes?q=specific'), true);
  await h.navigate('#/notes');
  assert.match(h.html, /我的笔记/);
  assert.match(h.html, /notesList/);
});
