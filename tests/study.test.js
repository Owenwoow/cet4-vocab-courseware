"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const SRS = require("../site/srs.js"), Recall = require("../site/recall.js"), Video = require("../site/video.js"), Vocab = require("../site/vocab.js");
const day = "2026-10-31", yesterday = SRS.add(day, -1);
const read = file => fs.readFileSync(path.join(__dirname, "../site", file), "utf8");
const json = file => JSON.parse(read(file));
const copy = value => JSON.parse(JSON.stringify(value));
const studySource = read("study.js");
const memoSource = read("memo.js");
// 加载真正的课文点击处理器，与学习页监听器一起测试同一次冒泡；不复制处理逻辑。
const app = read("app.js");
const courseClicks = app.slice(app.indexOf('document.addEventListener("click", e => {', app.indexOf("/* ---------- 其他点击")), app.indexOf("/* ---------- 设置页"));
const exampleHelpers = app.slice(app.indexOf("const SPEAKER_SVG ="), app.indexOf("function cardHTML")) + "\n"
  + app.slice(app.indexOf("function showExampleSource("), app.indexOf('$("#groups").addEventListener("change"'));

function harness(hash = "#/drill/due", saved = {}) {
  const data = new Map(Object.entries(copy(saved))), plays = [], speech = [], readRates = [], copied = [], messages = [], listeners = new Map();
  const ids = new Map(), handlers = {};
  let generation = 0, studyDay = day;
  const view = {
    _html: "", get innerHTML() { return this._html; }, set innerHTML(html) { this._html = html; generation++; },
    querySelectorAll: () => [], querySelector: () => null,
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
    if (!data.has(`learn:${lid}:g${group.no}`)) data.set(`learn:${lid}:g${group.no}`, day);
  }
  const known = new Set(Sync.entries("known:").filter(([, v]) => v).map(([w]) => w));
  const context = vm.createContext({
    SRS: {...SRS, today: () => studyDay}, Recall, Video, Vocab, Sync, URLSearchParams, setTimeout, clearTimeout,
    navigator: {clipboard: {writeText: async text => { copied.push(text); }}},
    location: {hash}, document: {title: "测试", addEventListener(type, fn, capture) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push({fn, capture: !!capture});
    }},
    $, $$: () => [], known, pop: {style: {}, contains: () => false},
    BOOK: json("data/book.json"), store: {get: (key, fallback) => fallback},
    S: {examDate: "2026-12-12", targetDate: Sync.get("set:targetDate", ""), voice: "ava", rate: 1, roundSize: Sync.get("set:roundSize", 25), dailyMinutes: Sync.get("set:dailyMinutes", 20), minNew: Sync.get("set:minNew", 5), learnStages: Sync.get("set:learnStages", 1), quizListen: true, quizSpell: true, autoSay: false, autoEx: false},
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
  vm.runInContext(exampleHelpers, context);
  vm.runInContext(memoSource + "\nglobalThis.Memo = Memo;", context);
  vm.runInContext(studySource + "\nglobalThis.Study = Study;", context);
  vm.runInContext(courseClicks, context);
  const h = {
    data, plays, speech, readRates, copied, messages, context,
    setDay: d => studyDay = d,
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
    key(key) { for (const {fn} of listeners.get("keydown") || []) fn({key, target: {closest: () => null}, preventDefault() {}}); },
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

test("统一今日学习：先完成复习轮，再无缝进入今日新词，逐词建卡且跨刷新续做、跨日拦截", async () => {
  const h = await harness("#/", {"set:dailyMinutes": 10, "set:minNew": 2, "set:roundSize": 2, "set:learnStages": 1}).render();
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
  const h = await harness("#/drill/due", {...saved, "set:roundSize": 1, "set:learnStages": 1}).render();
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
    const h = await harness(hash).render();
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
});

test("新学和独立听音、拼写、看义选词不受回忆卡修复影响，点击与 R 都读当前词", async () => {
  for (const hash of ["#/drill/learn", "#/drill/all?practice=listen", "#/drill/all?practice=spell", "#/drill/all?practice=reverse"]) {
    const h = await harness(hash).render();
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

test("今日计划跨轮固定，补测只计实际负担，刷新与自由练习不重复正式评分", async () => {
  let h = await harness("#/drill/due", fullBookDone()).render();
  const plan=h.data.get("plan:"+day), first=h.word();
  h.click({recallReveal:"1"}); h.click({recallRate:"failed"});
  assert.equal(h.data.get("log:"+day).f,1);
  h=await harness("#/drill/due",Object.fromEntries(h.data)).render();
  let n=0;
  while(h.word() && n++<10) {h.click({recallReveal:"1"});h.click({recallRate:"independent"});}
  assert.ok(n<10); assert.match(h.html,/今日计划已完成/);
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
test("按时长预算安排到期词，完成后不会被剩余积压改成未完成", async () => {
  const extra={'set:dailyMinutes':10};
  for(const lid of ['u07-l01','u08-l01']){
    const lesson=json(`data/lessons/${lid}.json`);
    for(const g of lesson.groups)for(const e of g.entries)extra['srs:'+e.word]={...SRS.freshCard(yesterday,e.word),k:lesson.id,g:g.no,o:e.no,f:e.freq};
  }
  const saved=fullBookDone(extra);
  const h=await harness('#/',saved).render();
  const p=copy(h.data.get('plan:'+day));
  assert.equal(p.items.length, 25);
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
  h.click({recallReveal:'1'});h.click({recallRate:'independent'});
  assert.match(h.html,/今日计划已完成/);assert.equal(h.data.get('srs:dose').recall.result,'failed');assert.equal(h.data.get('log:'+day),undefined);
  await h.navigate('#/');assert.match(h.html,/今日计划已完成/);
});

test('学习新词统一为逐词按轮续推：按 roundSize 取词、不限时默认 10 词，过关即建卡且跨刷新续做', async () => {
  const h = harness('#/drill/learn', {'set:roundSize': 2, 'set:learnStages': 1});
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
  const unlim = await harness('#/drill/learn', {'set:roundSize': 0}).render();
  assert.equal(unlim.data.get('drill:learn').w.length, 10);
});

test('今日首答与待巩固保留，额外巩固不重计成绩或改排期', async () => {
  const h = await harness('#/drill/due', fullBookDone()).render();
  const first=h.word();
  assert.match(h.html,/今天到这里/);
  h.click({recallReveal:'1'}); h.click({recallRate:'failed'});
  await h.navigate('#/');
  assert.match(h.html,/计划内首答 1\/2 词/); assert.match(h.html,/待巩固 1/); assert.match(h.html,/继续学习/);
  await h.navigate('#/drill/due');
  let count=0;
  while(h.word() && count++<10){h.click({recallReveal:'1'});h.click({recallRate:'independent'});}
  assert.match(h.html,/今日计划已完成/); assert.match(h.html,/待巩固 1/);
  assert.match(h.html,/已达到掌握标准 0/); assert.match(h.html,/继续巩固/);
  const card=copy(h.data.get('srs:'+first)), log=copy(h.data.get('log:'+day));
  await h.navigate('#/drill/strengthen'); assert.equal(h.word(),first);
  assert.doesNotMatch(h.html,/data-chop/); h.key('S'); h.click({chop:'1'});
  assert.equal(h.word(),first); assert.deepEqual(h.data.get('srs:'+first),card);
  h.click({recallReveal:'1'});h.click({recallRate:'independent'});
  assert.deepEqual(h.data.get('srs:'+first),card); assert.deepEqual(h.data.get('log:'+day),log);
  assert.match(h.html,/自愿巩固只供练习/);
  await h.navigate('#/');assert.match(h.html,/待巩固 1/);
  assert.match(h.html,/本次巩固已完成/); assert.match(h.html,/自由抽查/); assert.doesNotMatch(h.html,/继续巩固|再练全部/);
  await h.navigate('#/list/recap');
  assert.match(h.html,/data-strengthen-restart="1"[^>]*>再练全部/);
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

async function readyStrengthen() {
  const h = await harness('#/drill/due', fullBookDone()).render();
  let count = 0;
  while (h.word() && count++ < 10) {
    const retry = h.progress().current.retry;
    h.click({recallReveal:'1'}); h.click({recallRate: retry ? 'independent' : 'failed'});
  }
  assert.ok(count < 10); assert.match(h.html,/今日计划已完成/);
  return h;
}

test('巩固每轮各练一次，下一轮只出未独立想起的词，首页保留首答并更新剩余量', async () => {
  const h = await readyStrengthen();
  const formal = copy([...h.data].filter(([k]) => /^(srs:|task:|log:|plan:)/.test(k)));
  await h.navigate('#/drill/strengthen');
  const first = h.word(); h.click({recallReveal:'1'}); h.click({recallRate:'effort'});
  const second = h.word(); assert.notEqual(second,first);
  h.click({recallReveal:'1'}); h.click({recallRate:'failed'});
  assert.equal(h.word(),undefined); assert.match(h.html,/还有 <b>1<\/b> 个词待巩固/);
  assert.match(h.html,/查看剩余词/); assert.doesNotMatch(h.html,/补测|自由抽查/);
  await h.navigate('#/');
  assert.match(h.html,/还有 1 个词待巩固/); assert.match(h.html,/已独立想起 1 \/ 2 词/);
  assert.match(h.html,/待巩固 2/);
  await h.navigate('#/drill/strengthen'); assert.equal(h.word(),second);
  h.click({recallReveal:'1'}); h.click({recallRate:'failed'});
  assert.equal(h.word(),undefined); // 不再自动插入同日补测，避免一轮内反复出现。
  h.click({strengthenContinue:'1'}); await new Promise(setImmediate);
  assert.equal(h.word(),second);
  h.click({recallReveal:'1'}); h.click({recallRate:'independent'});
  assert.match(h.html,/本次巩固已完成/); assert.doesNotMatch(h.html,/继续巩固|查看剩余词/);
  await h.navigate('#/'); assert.match(h.html,/本次巩固已完成/); assert.match(h.html,/待巩固 2/);
  assert.deepEqual([...h.data].filter(([k]) => /^(srs:|task:|log:|plan:)/.test(k)),formal);
  h.click({strengthenRestart:'1'}); await h.navigate(h.context.location.hash);
  assert.equal(h.data.get('drill:strengthen').rc.w.length,2); // 再练全部确实恢复完整名单。
  assert.deepEqual([...h.data].filter(([k]) => /^(srs:|task:|log:|plan:)/.test(k)),formal);
});

test('巩固可退出续练，刷新和旧断点不会复活已独立想起的词，结果仅当日有效', async () => {
  const h = await readyStrengthen(); await h.navigate('#/drill/strengthen');
  const stale = copy(h.data.get('drill:strengthen')), first = h.word();
  h.click({recallReveal:'1'}); h.click({recallRate:'independent'});
  const second = h.word(); h.click({recallReveal:'1'});
  const restored = await harness('#/drill/strengthen',Object.fromEntries(h.data)).render();
  assert.equal(restored.word(),second); assert.doesNotMatch(restored.html,/data-recall-reveal/);
  h.data.set('drill:strengthen',stale);
  await h.navigate('#/drill/strengthen'); assert.equal(h.word(),second);
  h.setDay(SRS.add(day,1)); await h.navigate('#/drill/due');
  let count = 0;
  while (h.word() && count++ < 10) { const retry = h.progress().current.retry; h.click({recallReveal:'1'}); h.click({recallRate:retry ? 'independent':'failed'}); }
  await h.navigate('#/drill/strengthen');
  assert.ok(h.data.get('drill:strengthen').rc.w.includes(first));
});

test('备份保留当日逐词巩固结果，跨日导入不会误判为巩固完成', async () => {
  const Backup = require('../site/backup.js');
  const h = await readyStrengthen(); await h.navigate('#/drill/strengthen');
  h.click({recallReveal:'1'}); h.click({recallRate:'independent'});
  const entries = [...h.data].filter(([k]) => k.startsWith('drill:strengthen-result:'));
  assert.equal(entries.length,1);
  const [key,value] = entries[0], stamp = Date.parse(day+'T12:00:00Z');
  const doc = Object.fromEntries([...h.data].map(([k,v]) => [k,[v,stamp]]));
  const imported = Backup.plan({},doc,['study'],'merge',stamp);
  assert.deepEqual(imported.find(([k]) => k===key)[1][0],value);
  const tomorrow = Backup.plan({},doc,['study'],'merge',stamp+86400000);
  assert.equal(tomorrow.find(([k]) => k===key),undefined);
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
  assert.match(h.html, /今天推荐 25 词/);
  h.context.S.dailyMinutes = 30;
  const sum = copy(h.context.Study.timeSummary());
  assert.equal(sum.started, false);
  assert.equal(sum.minutes, 30);
  assert.equal(sum.words, 85);
  assert.equal(h.data.get(key).budget.minutes, 10);
  await h.navigate("#/");
  assert.match(h.html, /今天推荐 85 词/);
  assert.match(h.html, /预算 30 分钟/);
  await h.navigate("#/drill/due");
  const plan = h.data.get(key), checkpoint = h.data.get("drill:due");
  assert.equal(plan.items.length, 85);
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
  assert.match(h.html, /今天推荐 25 词/);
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
  const h2 = harness("#/settings", {"set:dailyMinutes": 20, "set:minNew": 5});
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
  assert.match(h.html, /href="#\/list\/recap">回顾今日单词/);
  const before = copy([...h.data]);
  assert.equal(h.context.Study.isStudy('#/list/recap?show=all'), true);
  await h.navigate('#/list/recap');
  assert.deepEqual(recapWords(h.html), ['specific']);
  assert.match(h.html, /首答：未想起\/想错/);
  assert.match(h.html, /尚未巩固/);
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
  assert.match(h.html, /同日补测：独立想起/);
  assert.match(h.html, /尚未自愿巩固/);
  await h.navigate('#/list/recap?show=independent');
  assert.deepEqual(recapWords(h.html), ['dose']);
  assert.match(h.html, /首答：独立但费劲/);
});

test('自愿巩固后想起的薄弱词仍可回顾，逐词结果刷新保留且不重计首答', async () => {
  const h = await readyStrengthen();
  await h.navigate('#/drill/strengthen');
  const success = h.word();
  h.click({recallReveal:'1'}); h.click({recallRate:'independent'});
  const failed = h.word();
  h.click({recallReveal:'1'}); h.click({recallRate:'failed'});
  const saved = Object.fromEntries(h.data), restored = await harness('#/list/recap',saved).render();
  const before = copy([...restored.data]);
  assert.deepEqual(recapWords(restored.html).sort(), [success,failed].sort());
  assert.match(restored.html, /自愿巩固：独立想起/);
  assert.match(restored.html, /自愿巩固：未想起\/想错/);
  assert.match(restored.html, /自愿巩固已独立想起 1 \/ 2 词/);
  assert.equal((restored.html.match(/首答：未想起\/想错/g) || []).length, 2);
  await restored.navigate('#/list/recap?show=still-weak');
  assert.deepEqual(recapWords(restored.html), [failed]);
  assert.match(restored.html, /复制巩固仍未想起单词/);
  restored.click({recapCopy:'1'}); await new Promise(setImmediate);
  assert.equal(restored.copied.at(-1), failed + ',');
  await restored.navigate('#/list/recap?show=independent');
  assert.deepEqual(recapWords(restored.html), []);
  assert.deepEqual([...restored.data], before);
});

test('巩固仍未想起只包含当日已练且最新结果未独立想起的词', async () => {
  const h = await recapFixture({specific:'failed', dose:'hinted'});
  const card = h.data.get('srs:specific'), key = 'drill:strengthen-result:' + encodeURIComponent(card.life);
  await h.navigate('#/list/recap?show=still-weak');
  assert.deepEqual(recapWords(h.html), []);
  assert.match(h.html, /尚未巩固的词不计入此处/);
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
  assert.match(h.html, /今天还没有首答记录/);
  const done = await recapFixture({specific:'independent',dose:'effort'});
  await done.navigate('#/list/recap');
  assert.match(done.html, /今天的首答没有需要巩固的词/);
  await done.navigate('#/list/recap?show=all');
  assert.equal(recapWords(done.html).length, 2);
  done.setDay(SRS.add(day,1));
  await done.navigate('#/list/recap?show=all');
  assert.deepEqual(recapWords(done.html), []);
  assert.match(done.html, /今天还没有首答记录/);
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
  const h = harness('#/drill/learn');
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
