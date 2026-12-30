/* 背词：首页（门户）、巩固模式、浏览、周总结，以及学习记录和复习卡片的读写。
   复习规则在 srs.js；这里只负责数据进出和页面。依赖 app.js 里的工具（$、esc、S、BOOK、播放等）。

   同步数据（都走 sync.js；导出备份文件里的字段说明在 backup.js 的 FIELDS，改下面的字段时一起改）：
     learn:<课id>:g<词群号> = 学的日期 YYYY-MM-DD（取消记 0）
     srs:<词> = {a 学习日, s 已过站数, d 到期日, l 忘记次数, r 最近评分, n 复习次数, v 记进熟练度的次数, t 最近复习日,
                h 最近 6 次第一遍结果, q 答对过的最难题型, z 斩, p 学习新词整群过关的日期（手动勾的词群没有）, cf 易混词,
                k 课id, g 词群号, f 火苗, o 词条序号, life 生命周期, recall 新回忆等级/跨天证据/首次结果, skills 各专项成绩, attempts 已计分标识}（取消记 0）
     log:<日期> = {g, m, f 当天评分次数, dv 当天复习的到期词数, mv 其中首次复习的词数（保留历史统计，不再豁免每日预算）, recall 新回忆计数, tasks 分今日复习/加练/旧晚间/自由回忆, skills 专项计数, dailyBase 新调度前当日计数基线}
     plan:<日期> = 当日固定词单与预算（items 复习 + newItems 自动新词），startedAt 标记已开始；plan:goal = 首轮目标日基线；task:<日期>:<life> = 首次及补测
     migration:state / quick:* = 历史过渡与快速过书记录（仅兼容读取与合并，不再写入）
     evening:<日期> = 晚间独立任务（items 按卡片 life 保存首次及补测，finished 完成，skipped 跳过）；browse:<日期> = 被动浏览
     drill:<范围> = 巩固做到一半的进度（同一天有效，做完记 0），字段见 progSave
     recap:<日期> = 中途抽空的当日词单轮换，drill:recap-* 保存当日练习断点
     set:<名字> = 设置（app.js 的 DEFAULTS）；这里用到学习新词、复习的几项：dailyMinutes minNew targetDate learnStages learnSize autoSay autoEx autoNext slowMode quizListen quizSpell contextChunks roundSize drillMode drillOrder practiceType
     context:<课id>:<词> = 最近提交的词块测试句原文，下次换一句
     （学习新词页的词群速览 = 点击「群」打开课文页同款浮层，见 lpSrc；速览本身不存学习数据）
     vocab:<原形> = 生词本：{w 原形, x 点到的写法, m 释义, p 音标, k 出处课id, e 出处词条（空 = 没有例句，如扩展词）,
                at 加入日期, o 加入时刻, bk 书中位置 [课id, 词条序号, 是否扩展词], ph 1 = 例句里标出的词组（w 是词组原形，x 是句中写法、拆开的用「 … 」连）} + 复习卡字段 a s d l r n t（移出记 0）。
                加入当天算学习日，复习规则和书上的词一样（原形含空格的按词组卡出题，见 srs.js isPhrase）；这个词所在的词群记为学过时，它从生词本「毕业」（记 0），以书上的卡为准
     memo:<原形> = 我的笔记：{w 原形, t 记法正文(<=300字), ln 相关词数组(<=5个), k 首次记录课id, src 来源(confuse/back/list), at 首次学习日, u 修改时间戳}（删除记 0） */
"use strict";
const Study = (() => {
  const T = () => SRS.today();
  const wordSeed = text => {
    let hash = 5381;
    for (const ch of text) hash = (hash * 33 + ch.charCodeAt(0)) >>> 0;
    return hash;
  };
  const newId = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const practiceOf = () => { const p = new URLSearchParams(location.hash.split("?")[1] || "").get("practice"); return ["meaning", "recognition", "reverse", "listen", "spell", "context"].includes(p) ? p : ""; };
  const nightKey = () => "evening:" + T();
  const nightRecord = () => {
    const r = Sync.get(nightKey(), 0), saved = r?.d === T() ? r : null;
    return {d: T(), finished: false, skipped: false, ...saved, items: saved?.items || {}};
  };
  const pad2 = n => String(n).padStart(2, "0");
  const WEEK = ["日", "一", "二", "三", "四", "五", "六"];
  const md = d => `${+d.slice(5, 7)}/${+d.slice(8)}`;
  const lesTitle = k => `U${+k.slice(1, 3)} L${+k.slice(5, 7)}`;
  const ord = c => (+c.k.slice(1, 3)) * 1e6 + (+c.k.slice(5, 7)) * 1e4 + c.g * 100 + c.o;

  /* ---------- 数据 ---------- */
  const learnMarks = () => Sync.entries("learn:").filter(([, d]) => d);          // [["u07-l01:g3", "2026-10-01"], …]
  const learnDate = (k, g) => Sync.get(`learn:${k}:g${g}`, 0) || "";
  const allCards = () => Sync.entries("srs:").filter(([, c]) => c).map(([word, card]) => ({word, card, freq: card.f, order: ord(card)}));
  /* 生词本：火苗记 0，同一天到期时排在书上的词后面；课件顺序里排在所有书上的词之后，按加入先后 */
  const vocabMarks = () => Sync.entries("vocab:").filter(([, v]) => v);
  const vocabGet = w => Sync.get("vocab:" + w, 0) || null;
  const vocabCards = () => vocabMarks().filter(([w]) => !known.has(w) && !Sync.get("srs:" + w, 0))
    .map(([word, card]) => ({word, card, freq: 0, order: 1e13 + (card.o || 0), vocab: true}));
  const liveCards = () => [...allCards().filter(x => !known.has(x.word)), ...vocabCards()];   // 已会的不出现
  const cardKey = x => (x.vocab ? "vocab:" : "srs:") + x.word;
  /* r = {w, x, m, p, k, e, bk}：加入当天算学习日，明天第一次复习 */
  function addVocab(r) {
    const t = T();
    if (known.has(r.w)) setKnown(r.w, false);       // 标过已会又遇到不认识，说明没会
    Sync.set("vocab:" + r.w, {...SRS.freshCard(t, newId()), ...r, at: t, o: Date.now()});
  }
  const removeVocab = w => Sync.set("vocab:" + w, 0);
  /* 书上已在复习的词又不认识了：记一次忘了，明天再来、进难词本 */
  function forgetBook(w) {
    const c = Sync.get("srs:" + w, 0); if (!c) return;
    if (known.has(w)) setKnown(w, false);
    Sync.set("srs:" + w, SRS.rateRecall(c, "failed", T(), {id: newId(), key: w, exam: S.examDate}));
  }
  const logOf = d => Sync.get("log:" + d, null) || {g: 0, m: 0, f: 0, dv: 0};
  const groupInfo = (k, g) => {
    for (const p of BOOK.parts) for (const u of p.units) for (const l of u.lessons) if (l.id === k) return l.groups.find(x => x.no === g);
    return null;
  };

  /* 把某课的几个词群记为 date 那天学的：每个主词条建一张卡（已有卡的词不动）；生词本里的这些词毕业 */
  function markGroups(les, groupNos, date) {
    const pairs = [];
    for (const g of les.groups) {
      if (!groupNos.includes(g.no)) continue;
      pairs.push([`learn:${les.id}:g${g.no}`, date]);
      pairs.push(...clearBookGroup(les.id, g.no));
      for (const e of g.entries) {
        const v = vocabGet(e.word);
        if (v && !(v.bk && v.bk[2])) pairs.push(["vocab:" + e.word, 0]);
        if (Sync.get("srs:" + e.word, 0)) continue;
        // 生词毕业只换书中元数据，保留其排期、历史和能力；vocab.p 是音标，不能复制成新学日期。
        const base = v && !(v.bk && v.bk[2]) ? Object.fromEntries(Object.entries(v).filter(([key]) => ["a", "s", "d", "l", "r", "n", "v", "h", "q", "t", "z", "cf", "life", "recall", "skills", "attempts"].includes(key))) : SRS.freshCard(date, newId());
        pairs.push(["srs:" + e.word, {...base, k: les.id, g: g.no, f: e.freq, o: e.no}]);
      }
    }
    Sync.setMany(pairs);
  }
  /* 取消记录：只删这个词群自己建的卡 */
  function unmarkGroups(les, groupNos) {
    const pairs = [];
    for (const g of les.groups) {
      if (!groupNos.includes(g.no)) continue;
      pairs.push([`learn:${les.id}:g${g.no}`, 0]);
      pairs.push(...clearBookGroup(les.id, g.no));
      const words = new Set(g.entries.map(e => e.word));
      for (const [key, event] of Sync.entries("quick:check:")) if (event && words.has(event.word)) pairs.push(["quick:check:" + key, 0]);
      for (const e of g.entries) {
        const c = Sync.get("srs:" + e.word, 0);
        if (c && c.k === les.id && c.g === g.no) pairs.push(["srs:" + e.word, 0]);
      }
    }
    Sync.setMany(pairs);
  }
  /* 按「词群键 → 要不要记」批量保存：新勾的记为 date 那天学的，取消的删掉 */
  async function saveMarks(want, date) {
    const byLes = {};
    for (const [key, on] of want) { const [lid, g] = key.split(":g"); (byLes[lid] = byLes[lid] || {add: [], del: []})[on ? "add" : "del"].push(+g); }
    for (const [lid, {add, del}] of Object.entries(byLes)) {
      const {les} = await getLesson(lid);
      if (add.length) markGroups(les, add, date);
      if (del.length) unmarkGroups(les, del);
    }
  }

  /* 书上所有词群按顺序排开（只算已生成的课） */
  const seq = () => BOOK.parts.flatMap(p => p.units.flatMap(u => u.lessons.filter(l => l.ready)
    .flatMap(l => l.groups.map(g => ({lid: l.id, no: g.no, title: g.title, key: `${l.id}:g${g.no}`})))));
  /* 接下来要学的词群（环形续推）：优先接续半途未完的词群，其次从最近一次学过的词群往后按书序推，
     走到 U10 末尾自动绕回 U1–U6 补齐未勾词群；一个都没学过就从上次读的那课开始 */
  function nextGroups(n) {
    const all = seq(), learned = new Set(learnMarks().map(([k]) => k));
    const idxByKey = new Map(all.map((g, i) => [g.key, i]));
    let best = null;
    const consider = (date, at, idx, includeCurrent = false) => {
      if (idx === undefined || idx < 0 || !date) return;
      if (!best || date > best.date || (date === best.date && (at > best.at || (at === best.at && idx > best.idx)))) {
        best = {date, at, idx, includeCurrent};
      }
    };
    for (const [k, d] of learnMarks()) consider(d, 0, idxByKey.get(k), false);
    for (const x of allCards()) {
      const gKey = `${x.card.k}:g${x.card.g}`;
      if (x.card.p && !learned.has(gKey)) consider(x.card.p, x.card.pAt || 0, idxByKey.get(gKey), true);
    }
    let start = -1;
    if (best) start = best.includeCurrent ? best.idx - 1 : best.idx;
    else { const i = all.findIndex(g => g.lid === store.get("last")); start = i > 0 ? i - 1 : -1; }
    const ordered = start >= 0 ? [...all.slice(start + 1), ...all.slice(0, start + 1)] : all;
    return ordered.filter(g => !learned.has(g.key)).slice(0, n);
  }
  /* 词群的词数要读课文才知道：先空着，读到再填上 */
  const counts = new Map();
  async function fillCounts(lids, then) {
    for (const lid of new Set(lids)) {
      if ([...counts.keys()].some(k => k.startsWith(lid + ":"))) continue;
      try { const {les} = await getLesson(lid); for (const g of les.groups) counts.set(`${lid}:g${g.no}`, g.entries.length); } catch { /* 没网就不显示词数 */ }
    }
    $$("[data-qn]", view()).forEach(el => { const n = counts.get(el.dataset.qn); if (n) el.textContent = n + " 词"; });
    then && then();
  }
  const wordsOf = keys => keys.reduce((a, k) => a + (counts.get(k) || 0), 0);

  /* 某个范围里的卡：优先按逐词新学日期 p，未记 p 的按词群学习日期筛（忘了重来不改 p 和词群日期）；生词按加入日期 */
  function inLearnRange(from, to) {
    const lm = new Map(learnMarks());
    return liveCards().filter(x => {
      if (x.vocab) return x.card.at >= from && x.card.at <= to;
      const d = x.card.p || lm.get(`${x.card.k}:g${x.card.g}`) || "";
      return d >= from && d <= to;
    });
  }
  const roundN = () => +S.roundSize || Infinity;
  const offTypes = () => [...(S.quizListen ? [] : [SRS.TYPE.LISTEN]), ...(S.quizSpell ? [] : [SRS.TYPE.SPELL])];
  const lvOpt = () => ({off: offTypes()});
  const SLOW_K = {loose: 1.5, std: 1, strict: 0.75, off: 0};
  const taskRecord = (life, day = T()) => Sync.get(SRS.taskKey(day, life), 0) || {};
  const taskRecords = day => Object.fromEntries(Sync.entries("task:" + day + ":").filter(([, r]) => r?.life).map(([, r]) => [r.life, r]));
  const recallSchedule = c => ({...Object.fromEntries(Object.entries(c).filter(([k]) => ["a", "s", "d", "l", "r", "n", "t", "h", "v", "z"].includes(k))),
    recall: Object.fromEntries(Object.entries(c.recall).filter(([k]) => ["level", "days", "day", "result"].includes(k)))});
  let indexedBook, indexedWords;
  function bookWords() {
    if (indexedBook === BOOK) return indexedWords;
    const index = new Map();
    for (const p of BOOK.parts) for (const u of p.units) for (const l of u.lessons.filter(x => x.ready)) {
      const refs = [];
      for (const g of l.groups) for (let i = 0; i < g.count; i++) refs.push(SRS.bookSection(l.id, g.no, i, g.count));
      index.set(l.id, refs);
    }
    indexedBook = BOOK;
    indexedWords = Object.entries(BOOK.search).filter(([, ref]) => !ref[2])
      .map(([word, [lid, no]]) => ({word, lid, no, ...index.get(lid)?.[no - 1], order: +lid.slice(1, 3) * 1e6 + +lid.slice(5) * 1e4 + no}))
      .sort((a, b) => a.order - b.order);
    return indexedWords;
  }
  const bookMode = (settings = S) => settings.newStudy !== "cards" && !!bookWords()[0]?.section;
  const bookRecords = () => Sync.entries("book:").filter(([, v]) => v?.v === 1);
  const clearBookGroup = (lid, g) => bookRecords().filter(([id]) => id.startsWith(`${lid}-g${g}-`)).map(([id]) => ["book:" + id, 0]);
  function recentTiming(day) {
    let revN = 0, revSec = 0, newN = 0, newSec = 0;
    for (let i = 0; i < 7; i++) {
      const lg = logOf(SRS.add(day, -i));
      if (lg.revTime?.n > 0) { revN += lg.revTime.n; revSec += lg.revTime.sec || 0; }
      if (lg.newTime?.n > 0) { newN += lg.newTime.n; newSec += lg.newTime.sec || 0; }
    }
    return {recentReviewSec: revN >= 5 ? revSec / revN : 0, recentNewSec: newN >= 3 ? newSec / newN : 0};
  }
  function planGoal(day, book, preview, target) {
    if (!target) return null;
    const old = Sync.get("plan:goal", 0);
    if (old && old.target === target && old.started && old.initialRemaining > 0) return old;
    const rem = SRS.circularNewWords(book, allCards(), {known, learnMarks: learnMarks(), lastLesson: store.get("last")}).length;
    const goal = {target, started: day, initialRemaining: rem};
    if (!preview && rem > 0) Sync.set("plan:goal", goal);
    return goal;
  }
  function buildPlanOpt(day, base = {}, preview = false, settings = S) {
    const book = bookWords(), timing = recentTiming(day);
    const minutes = Math.max(5, Math.min(180, +settings.dailyMinutes || 20));
    const minNew = Math.max(0, Math.min(30, settings.minNew === 0 ? 0 : (+settings.minNew || 5)));
    const targetDate = typeof settings.targetDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(settings.targetDate) ? settings.targetDate : "";
    const learnStages = bookMode(settings) ? 1 : Math.min(3, Math.max(1, +settings.learnStages || 1));
    const goal = planGoal(day, book, preview, targetDate);
    return {minutes, minNew, targetDate, goal, learnStages, book, allCards: allCards(), known,
      bookMode: bookMode(settings), bookRecords: bookRecords(), records: taskRecords(day),
      learnMarks: learnMarks(), lastLesson: bookMode(settings) ? null : store.get("last"), ...timing, ...base};
  }
  // 首页已按默认设置生成过未开始的词单。首次确认时连同分轮和目标基线一起替换。
  function firstPlan(settings) {
    const day = T(), opt = buildPlanOpt(day, {id: newId(), created: Date.now()}, true, settings);
    const plan = {...SRS.makeDailyPlan(liveCards(), day, opt), roundSize: settings.roundSize, learnStages: opt.learnStages};
    return {plan, goal: opt.goal};
  }
  // 旧版预览和已开始的词单格式相同，用已有正式进度或当日新学词识别是否开始。
  const dailyStarted = p => !!(p.startedAt || progGet("due") || progGet("due-new") || p.credited
    || Sync.entries("task:" + p.d + ":").some(([, r]) => r?.first?.planned)
    || (p.newItems || []).some(ref => Sync.get("srs:" + ref.word, 0)?.p === p.d));
  function dailyPlan({start = false, preview = false} = {}) {
    const day = T(), key = "plan:" + day;
    const learnStages = bookMode() ? 1 : Math.min(3, Math.max(1, +S.learnStages || 1));
    let p = Sync.get(key, 0);
    if (!p || p.v !== 1 || p.d !== day || !Array.isArray(p.items) || !Number.isFinite(p.budget?.limit)) {
      const opt = buildPlanOpt(day, {id: newId(), created: Date.now()}, preview);
      // 只恢复日志时保留旧抵扣。逐词的主任务另由 dailyStatus 抵扣，加练不抵扣。
      const accounted = Object.values(opt.records).filter(({first}) => first?.counted && first.due && (first.planned || first.task === "more" || first.task === "due")).length;
      opt.credited = Math.max(0, (logOf(day).dv || 0) - accounted);
      p = {...SRS.makeDailyPlan(liveCards(), day, opt), roundSize: +S.roundSize || 0, learnStages};
      if (!preview) Sync.set(key, p);
    } else {
      if (!Number.isFinite(p.roundSize)) {
        p = {...p, roundSize: +S.roundSize || 0};
        if (!preview) Sync.set(key, p);
      }
      if (p.startedAt) return p;
      // 未开始时同步可能刚补来昨晚的新卡，旧版预览也应立即采用新顺序。已有断点则原样锁定。
      if (!dailyStarted(p)) {
        const opt = buildPlanOpt(day, {credited: p.credited, id: p.id, created: p.created}, preview);
        const updated = SRS.makeDailyPlan(liveCards(), day, opt);
        const floorChanged = updated.bookMode ? p.budget.minNewSections !== updated.budget.minNewSections : p.budget.minNew !== updated.budget.minNew;
        // 仅勾选已会时仍按原新词单结算，避免往今天的阅读段里自动补词。
        if (p.budget.minutes !== opt.minutes || floorChanged || (p.targetDate || "") !== opt.targetDate
            || p.learnStages !== learnStages || !Array.isArray(p.newItems) || !!p.bookMode !== opt.bookMode
            || p.available !== updated.available || JSON.stringify(p.items) !== JSON.stringify(updated.items)) {
          p = {...p, ...updated, id: start ? newId() : p.id, learnStages};
          if (!updated.bookMode) delete p.bookMode;
        }
      }
    }
    // 重算的词单在开始时才写回，沿用当天的分轮大小。
    if (start && !preview) { p = {...p, startedAt: Date.now(), learnStages}; Sync.set(key, p); }
    return p;
  }
  function planStatus(includeRemaining = false) {
    const p = dailyPlan(), records = taskRecords(p.d);
    const srsWords = new Set(allCards().map(x => x.word));
    return {...SRS.dailyStatus(p, liveCards(), records, {includeRemaining, quickWords: quickChecks().filter(x => x.d === p.d).map(x => x.word), srsWords, known}), plan: p};
  }
  const dueAll = () => SRS.dueList(liveCards(), T());
  function dueStat() {
    const due = dueAll(), must = due.filter(x => SRS.isMust(x.card, T())), lg = logOf(T());
    const L = due.length + (lg.dv || 0);
    return {due, must, rest: due.filter(x => !SRS.isMust(x.card, T())), lg, L, tier: SRS.loadTier(L, Math.max(1, dailyPlan().budget.limit))};
  }
  const dailyRoundN = () => dailyPlan().roundSize || Infinity;
  const dueRound = () => planStatus().rows.filter(x => !x.done || x.pendingRetry).slice(0, dailyRoundN()).map(x => x.x).filter(Boolean);
  const dueRoundN = () => Math.min(planStatus().todo, dailyRoundN());
  const strengthenKey = life => "drill:strengthen-result:" + encodeURIComponent(life);
  const strengthenRecord = life => { const r = Sync.get(strengthenKey(life), 0); return r?.d === T() && r.life === life ? r : null; };
  const extraNewRoundN = () => (+S.roundSize > 0 ? +S.roundSize : 10);
  const pendingNewWords = () => SRS.circularNewWords(bookWords(), allCards(), {known, learnMarks: learnMarks(), lastLesson: store.get("last")});
  // 加练断点仅保留原轮有效的卡。另一端已完成整轮时直接取下一批，丢失断点也能从 task 恢复回炉。
  function moreRound(status, saved) {
    const {plan, remainingDue, extraRows} = status;
    const pending = [...extraRows.filter(row => row.pendingRetry), ...remainingDue];
    if (saved?.rc?.refs && Array.isArray(saved.w)) {
      const byWord = new Map([...extraRows, ...remainingDue].filter(row => row.x).map(row => [row.word, row]));
      const kept = saved.w.map(w => byWord.get(w)).filter(row => row && row.life === saved.rc.refs[row.word]);
      if (kept.some(row => !row.done || row.pendingRetry)) return kept;
    }
    return pending.slice(0, plan.roundSize || 10);
  }
  const isRound = sc => sc === "due" || sc === "more";

  /* 范围：due 今日计划 / more 正式加练 / learn 学习新词 / today / yesterday / week 本周 / lastweek / weeks 本周+上周 / hard / all / vocab 生词本 /
     w:<周一> 那一周 / w2:<周一> 那一周+前一周 / lv:<0～5> 某个熟练度 / uNN 某单元 / uNN-lNN 某课 */
  function scopeInfo(sc) {
    const t = T(), mon = SRS.monday(t);
    let m;
    if (sc === "due") return {title: "今日学习", items: dueRound};
    if (sc === "more") return {title: "再复习一轮", items: () => moreRound(planStatus(true)).map(row => row.x)};
    if (sc === "learn") return {title: "学习新词", items: () => []};   // 取词见 learnItems
    if (sc === "today") return {title: "今天学的", items: () => inLearnRange(t, t)};
    if (sc === "yesterday") { const y = SRS.add(t, -1); return {title: "昨天学的", items: () => inLearnRange(y, y)}; }
    if (sc === "week") return {title: "本周学的", items: () => inLearnRange(mon, SRS.add(mon, 6))};
    if (sc === "lastweek") return {title: "上周学的", items: () => inLearnRange(SRS.add(mon, -7), SRS.add(mon, -1))};
    if (sc === "weeks") return {title: "本周 + 上周", items: () => inLearnRange(SRS.add(mon, -7), SRS.add(mon, 6))};
    if (sc === "hard") return {title: "难词本", items: () => liveCards().filter(x => SRS.isHard(x.card))};
    if (sc === "all") return {title: "全部已学", items: () => liveCards()};
    if (sc === "vocab") return {title: "生词本", items: () => vocabCards()};
    if (sc === "notes") return {title: "有笔记的词", notes: true, items: () => []};
    if ((m = sc.match(/^lv:([0-5])$/))) return {title: "熟练度 · " + LV_NAME[+m[1]], items: () => liveCards().filter(x => SRS.level(x.card, lvOpt()) === +m[1])};
    if ((m = sc.match(/^w(2?):(\d{4}-\d\d-\d\d)$/))) {
      const a = m[1] ? SRS.add(m[2], -7) : m[2];
      return {title: `${md(a)}–${md(SRS.add(m[2], 6))}${m[1] ? "（两周）" : ""}`, items: () => inLearnRange(a, SRS.add(m[2], 6))};
    }
    if ((m = sc.match(/^u(\d\d)(?:-l(\d\d))?$/))) return {title: m[2] ? `Unit ${+m[1]} · Lesson ${+m[2]}` : `Unit ${+m[1]}`, book: sc};
    return null;
  }

  /* ---------- 课文缓存：巩固、浏览要用别的课的释义和音频 ---------- */
  const cache = new Map(), lessonData = new Map();
  function getLesson(id) {
    if (!cache.has(id)) cache.set(id, Promise.all([
      fetchJSON(`data/lessons/${id}.json`),
      fetchJSON(`data/audio/${id}.json`).catch(() => ({w: {}, s: {}, z: {}, voices: []})),
      fetchJSON(`data/roots/${id}.json`).catch(() => ({words: {}})),
      fetchJSON(`data/gloss/${id}.json`).catch(() => ({words: {}})),
      fetchJSON(`data/notes/${id}.json`).catch(() => ({sents: {}})),
      fetchJSON(`data/video/${id}.json`).catch(() => null),   // 讲解视频跳转（规则见 video.js），没有这一课的数据就是 null
      fetchJSON(`data/examples/${id}.json`).catch(() => null),
      BOOK?.contextLessons?.includes(id) ? fetchJSON(`data/context/${id}.json`).catch(() => null) : null,
    ]).then(([les, aud, rt, gl, nt, vd, ex, context]) => {
      const by = new Map(), ext = new Map(), map = new Map();   // map：查词用，和 app.js 的 WORDMAP 一样
      for (const g of les.groups) for (const e of g.entries) {
        e.root = rt.words?.[e.word]; if (!by.has(e.word)) by.set(e.word, {e, g});
        for (const x of e.ext || []) if (!ext.has(x.word)) ext.set(x.word, {x, e, g});
        map.set(e.word, {word: e.word, senses: e.prons.flatMap(p => p.senses), ipa: e.prons.map(p => p.ipa).join(" "), no: e.no, entry: e, ext: false});
        for (const x of e.ext || []) if (!map.has(x.word)) map.set(x.word, {word: x.word, senses: x.senses, ipa: x.ipa, no: e.no, entry: e, ext: true});
      }
      const data = {les, aud, by, ext, map, gloss: gl.words || {}, exampleGloss: gl.examples || {}, notes: {sents: nt.sents || {}}, video: vd, examples: ex?.entries || {}, context};   // notes：例句词组与语法解析（书外补充）
      lessonData.set(id, data);
      return data;
    }).catch(err => { cache.delete(id); throw err; }));   // 失败的不缓存，下次重试
    return cache.get(id);
  }
  /* 例句点词查义用的那课数据（app.js 的 lookup） */
  const lookupCtx = lid => getLesson(lid).then(x => ({lid, gloss: x.gloss, exampleGloss: x.exampleGloss, map: x.map, aud: x.aud, notes: x.notes}));
  /* 卡片列表 → 带上书上的词条内容 */
  async function resolve(items) {
    const ids = new Set();
    for (const x of items) { ids.add(x.card.k); if (x.vocab && x.card.bk) ids.add(x.card.bk[0]); }
    const ls = Object.fromEntries(await Promise.all([...ids].map(async id => [id, await getLesson(id)])));
    return items.map(x => {
      if (x.vocab) return resolveVocab(x, ls);
      const L2 = ls[x.card.k], hit = L2.by.get(x.word);
      return hit && {...x, lid: x.card.k, e: hit.e, grp: hit.g, aud: L2.aud, notes: L2.notes, video: L2.video, examples: L2.examples?.[hit.e.no] || []};
    }).filter(Boolean);
  }
  /* 生词：书上有这个词条就用书上的完整内容，是扩展词就用扩展词的释义，都不是就用逐词释义；
     另带上遇见它的那句例句（src） */
  function resolveVocab(x, ls) {
    const c = x.card, S2 = ls[c.k], B = c.bk && ls[c.bk[0]];
    const hit = c.e && S2 && S2.by.get(c.e);
    const src = hit && hit.e.ex ? {ex: hit.e.ex, lid: c.k, entry: c.e, x: c.x, aud: S2.aud, notes: S2.notes} : null;
    let e, grp = null, aud = S2 ? S2.aud : {w: {}, s: {}}, notes = S2 ? S2.notes : null, examples = [];
    const main = B && !c.bk[2] && B.by.get(c.w), ext = B && c.bk[2] && B.ext.get(c.w);
    if (main) { e = main.e; grp = main.g; aud = B.aud; notes = B.notes; examples = B.examples?.[main.e.no] || []; }
    else if (ext) { e = {word: c.w, prons: [{ipa: ext.x.ipa, senses: ext.x.senses}], freq: 0, extOf: ext.e}; grp = ext.g; aud = B.aud; }
    else e = {word: c.w, prons: [{ipa: c.p || "", senses: Vocab.senses(c.m)}], freq: 0, gloss: true, ph: !!c.ph};   // ph：释义来自例句词组（notes）
    return {...x, lid: c.bk ? c.bk[0] : c.k, e, grp, aud, notes, examples, src, nb: true, video: main || ext ? B.video : null};   // nb：按生词显示（书上范围里的生词仍按词群显示）；video：书上有这个词才有视频
  }
  /* 按书上的课 / 单元取词（包括还没记为学过的；没记过的只能看，不排复习） */
  async function bookItems(sc) {
    const [, u, l] = sc.match(/^u(\d\d)(?:-l(\d\d))?$/);
    const ids = BOOK.parts.flatMap(p => p.units).filter(x => x.no === +u).flatMap(x => x.lessons).filter(x => x.ready && (!l || x.no === +l)).map(x => x.id);
    const out = [];
    for (const id of ids) {
      const L2 = await getLesson(id);
      for (const g of L2.les.groups) for (const e of g.entries) {
        if (known.has(e.word)) continue;
        const c = Sync.get("srs:" + e.word, 0), v = !c && vocabGet(e.word);   // 还没学、但在生词本里的，评分算进生词卡
        out.push({word: e.word, card: c || v || null, vocab: !!v, freq: e.freq, order: (+u) * 1e6 + L2.les.lesson * 1e4 + g.no * 100 + e.no, lid: id, e, grp: g, aud: L2.aud, notes: L2.notes, video: L2.video, examples: L2.examples?.[e.no] || []});
      }
    }
    return out;
  }
  async function noteItems() {
    const memos = Memo.all(), cards = [], extra = [];
    for (const m of memos) {
      const w = m.w, c = Sync.get("srs:" + w, 0), v = !c && vocabGet(w);
      if (c) cards.push({word: w, card: c, freq: c.f, order: ord(c)});
      else if (v) cards.push({word: w, card: v, freq: 0, order: 1e13 + (v.o || 0), vocab: true});
      else if (Object.hasOwn(BOOK.search, w)) extra.push([w, BOOK.search[w]]);
    }
    const out = cards.length ? await resolve(cards) : [];
    if (extra.length) {
      const ids = [...new Set(extra.map(([, ref]) => ref[0]))];
      const ls = Object.fromEntries(await Promise.all(ids.map(async id => [id, await getLesson(id)])));
      for (const [w, ref] of extra) {
        const L2 = ls[ref[0]]; if (!L2) continue;
        const hit = !ref[2] ? L2.by.get(w) : null, ext = ref[2] ? L2.ext.get(w) : null;
        if (hit) out.push({word: w, card: null, freq: hit.e.freq, order: (+ref[0].slice(1, 3)) * 1e6 + L2.les.lesson * 1e4 + hit.g.no * 100 + hit.e.no, lid: ref[0], e: hit.e, grp: hit.g, aud: L2.aud, notes: L2.notes, video: L2.video, examples: L2.examples?.[hit.e.no] || []});
        else if (ext) out.push({word: w, card: null, freq: 0, order: 1e12, lid: ref[0], e: {word: w, prons: [{ipa: ext.x.ipa, senses: ext.x.senses}], freq: 0, extOf: ext.e}, grp: ext.g, aud: L2.aud, notes: L2.notes, video: L2.video, examples: []});
      }
    }
    return out;
  }
  const itemsOf = sc => { const info = scopeInfo(sc); return info.notes ? noteItems() : info.book ? bookItems(info.book) : resolve(info.items()); };
  /* 学习新词：按设置一次学 1 群 / 2 群 / 至少 15 词（learnSize；不够 15 就按书顺序接下一群，最后一群整群带上），
     取下一个没勾的词群（手动勾过的跳过）；今天做到一半、还没勾完的那几群优先接着做（这时不按新的 learnSize 重取）。
     已会的、别的词群里已经有复习卡的词不出；几群里重复的词只出一次（算在前一群）。
     新词由用户自选，学习量始终按 learnSize；首页的复习建议不覆盖用户设置 */
  const learnN = () => +S.learnSize || 1;
  const svKeys = sv => (sv && sv.g ? [].concat(sv.g) : []);   // 进度里的 g：旧版是一个词群键，一次学多群时是数组
  function learnResume() {
    const all = seq();
    return svKeys(progGet("learn")).filter(k => !Sync.get("learn:" + k, 0)).map(k => all.find(x => x.key === k)).filter(Boolean);
  }
  /* 几个词群的名字：同一课的合在一起（U1 L1 第 3、4 群），跨课用 + 连 */
  function grpLabel(gs) {
    const by = [];
    for (const g of gs) { const last = by[by.length - 1]; if (last && last.lid === g.lid) last.nos.push(g.no); else by.push({lid: g.lid, nos: [g.no]}); }
    return by.map(b => `${lesTitle(b.lid)} 第 ${b.nos.join("、")} 群`).join(" + ");
  }
  /* 一次学多群（或接着做的是多群）时，首页、巩固页、结束页显示「下一批」的文字；一次一群返回 "" 照旧显示「下一群」 */
  function nextBatch() {
    const n = learnN(), r = learnResume();
    if (r.length && (n > 1 || r.length > 1)) return grpLabel(r);
    if (n === 1) return "";
    const gs = nextGroups(n === 2 ? 2 : 1);
    return gs.length ? grpLabel(gs) + (n > 2 ? ` 起，至少 ${n} 词` : "") : "";
  }
  async function learnItems() {
    const n = learnN(), resumed = learnResume();
    const gs = resumed.length ? resumed : nextGroups(n > 2 ? 60 : n);   // 至少 n 词：先多拿一些，够数就停
    const parts = [], items = [], seen = new Set();
    for (const g of gs) {
      if (!resumed.length && n > 2 && items.length >= n) break;
      const L2 = await getLesson(g.lid), grp = L2.les.groups.find(x => x.no === g.no);
      const its = grp.entries.filter(e => !known.has(e.word) && !Sync.get("srs:" + e.word, 0) && !seen.has(e.word))
        .map(e => ({word: e.word, card: null, freq: e.freq, order: parts.length * 1e4 + e.no, lid: g.lid, e, grp, aud: L2.aud, notes: L2.notes, video: L2.video, map: L2.map, examples: L2.examples?.[e.no] || []}));   // map：词群速览的导图查表
      for (const x of its) seen.add(x.word);
      parts.push({g, les: L2.les, words: its.map(x => x.word)});
      items.push(...its);
    }
    return {g: parts.length ? parts[0].g : null, gs: parts, items};   // gs：这一轮的每一群 {g 词群, les 课, words 这群要学的词}
  }

  /* ---------- 巩固进度：drill:<范围> = {d 日期, w 这一轮的词单（按出题顺序）, done 本轮已过关的词, st 学习新词每个词 {seen 看过词卡, stage 过了几关, err 错几次},
     rated 第一遍成绩, g 学习新词的词群键（一群是字符串，多群是数组）, mk 今天到期这一轮开始时每个词的类型 {词: SRS.mustKind}（结束页按类型统计；旧进度没有就不统计）}；
     答一个存一个，同一天再进同一范围接着做，日期不是今天就作废；一轮做完记 0 ---------- */
  const progKey = sc => "drill:" + sc;
  const progGet = sc => { const v = Sync.get(progKey(sc), 0); return v && v.d === T() ? v : null; };
  function progSave(extra = []) {
    if (!D || !D.save) return;
    if (D.rc && D.rc.d !== T()) return;
    if (D.rc) {
      // 当前卡随后还会展开提示/揭晓，保存快照，不能和 Sync 文档共用对象导致“值相同”而漏写。
      Sync.setMany([...extra, [progKey(D.progressScope), Recall.snapshot(D.rc, D.mk)]]);
      return;
    }
    const st = {}; for (const [w, s] of D.st) st[w] = {...s};   // 拷一份：D.st 里的对象之后还会改
    Sync.setMany([...extra, [progKey(D.progressScope || D.sc), {d: T(), id: D.attemptId, ...(D.dailyNew ? {dailyNew: D.plan.id, w: D.items.map(x => x.word)} : D.extraNew ? {extraNew: 1, w: D.items.map(x => x.word)} : D.learn ? {} : {w: D.items.map(x => x.word)}), done: [...D.done], st, rated: Object.fromEntries(D.rated), ...(D.lg && D.lg.gs.length ? {g: D.lg.gs.length === 1 ? D.lg.gs[0].g.key : D.lg.gs.map(p => p.g.key)} : {}), ...(D.mk ? {mk: D.mk} : {})}]]);
  }
  const progClear = sc => Sync.set(progKey(sc), 0, true);

  function sortBy(list, how) {
    const a = [...list];
    if (how === "alpha") a.sort((x, y) => x.word.localeCompare(y.word));
    else if (how === "freq") a.sort((x, y) => (y.freq || 0) - (x.freq || 0) || x.order - y.order);
    else if (how === "random") for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    else a.sort((x, y) => x.order - y.order);
    return a;
  }

  /* ---------- 发音（用词所在那课的音频清单） ---------- */
  function sayWord(x, w = x.word, onEnd) {   // w：读这个词的扩展词时传进来；onEnd：读完（出错也算）时调用
    const key = pickVoice(x.aud.w[w] || x.aud.w[w.toLowerCase()]);
    key ? playFile(key, onEnd, rate(), x.aud) : speakTTS(w, "en", onEnd);
  }
  /* source：book 书上例句 / added:i 助记补充第 i 条 / src 生词遇见的那句；和课文页一样逐词高亮 */
  function saySent(x, source, btn) {
    if (source === "src" && x.src) {
      readSent(btn?.closest?.(".ex") || view().querySelector(".ex.meet"), x.src.ex.en, null, rate(), x.src.aud);
      return;
    }
    if (source.startsWith("added:")) {
      const idx = +source.slice(6), ex = x.examples?.[idx];
      if (ex) readSent(btn?.closest?.(".ex") || view().querySelector(`.ex.supp-item[data-ex-idx="${idx}"]`), ex.en, null, rate(), x.aud);
      return;
    }
    if (!x.e.ex) return;
    readSent(btn?.closest?.(".ex") || view().querySelector(".ex.book-ex") || view().querySelector(".ex:not(.meet)"), x.e.ex.en, null, rate(), x.aud);
  }

  /* ---------- 公共片段 ---------- */
  const view = () => $("#studyView");
  const senseHTML = e => e.prons.map(p => p.senses.map((s, i) =>
    `<div class="dsense">${e.prons.length > 1 && i === 0 ? `<span class="ipa">${esc(p.ipa)}</span>` : ""}<span class="pos">${esc(s.pos)}</span>${meanHTML(s.mean)}</div>`).join("")).join("");
  const ipaOf = e => e.prons.map(p => p.ipa).join(" ");
  /* 讲解视频按钮（app.js 的 videoHTML）：x.video 是词条所在那课的视频数据；扩展词用主词条的号，逐词释义的生词不在书里，没有 */
  const videoOf = (x, mini) => videoHTML(x.video, Video.noOf(x.e), mini, x.word);
  /* 生词：遇见它的那句例句，生词高亮，可朗读 */
  const meetHTML = (x, id = "meet-example") => {
    if (!x.src) return "";
    const title = `遇见 · ${lesTitle(x.src.lid)} ${esc(x.src.entry)} 的例句`;
    return `<div class="example-set meet-source"><div class="example-sources"><span class="source-name">${title}</span>
      <button type="button" class="source-name meet-toggle" aria-controls="${id}" aria-expanded="true" hidden>${title}<span aria-hidden="true"></span></button></div>
      <div class="ex meet" id="${id}">${sentenceSpeaker(x.src.ex.en, "src")}<div><span class="sent" lang="en" data-lid="${x.src.lid}" data-src="${esc(x.src.entry)}">${sentenceHTML(x.src.ex.en, x.card.ph ? [] : [x.src.x], noteOf(x.src.notes, x.src.ex.en), x.card.ph ? x.card.w : "")}</span></div><div class="dzh">${esc(x.src.ex.zh)}</div>${Sent.anBlock(noteOf(x.src.notes, x.src.ex.en), x.src.ex.zh, x.src.ex.en, x.card.ph ? [] : [x.src.x], x.card.ph ? x.card.w : "")}</div></div>`;
  };
  /* 生词的来历：哪天加的、书上有没有 */
  const vocabMeta = x => `生词 · ${md(x.card.at)} 加入${x.card.bk ? ` · 书中 ${lesTitle(x.card.bk[0])} #${x.card.bk[1]}${x.card.bk[2] ? " 的扩展词" : ""}` : ""}`;
  const fl = n => `<span class="fl" title="考频 ${n}/3">${icon("flame").repeat(n)}</span>`;
  const LV_NAME = ["新学", "生疏", "认识", "熟悉", "掌握", "牢记"];
  const lvDot = n => `<span class="lvdot${n ? "" : " hollow"}" style="--c:var(--lv${n})" title="熟练度：${LV_NAME[n]}"></span>`;
  const btn = (href, text, attrs = 'appearance="filled"', size = "small") => `<wa-button size="${size}" href="${href}" ${attrs}>${text}</wa-button>`;   // 工具栏默认小号；结束页整组用中号，链接与操作按钮保持同尺寸
  const loadFail = err => { view().innerHTML = `<p class="empty">加载失败：${esc(err.message)}<br>检查网络后 <a href="javascript:location.reload()">重新加载</a></p>`; };
  const HOME_TITLE = document.title;   // 首页用 index.html 里写给搜索引擎的完整标题
  function setHead(title) { $("#crumb").textContent = title.replace(/^巩固 · /, ""); document.title = title === "首页" ? HOME_TITLE : title + " · 四级词汇"; }

  /* ---------- 首页：一个个板块，按顺序画；以后加功能就往 MODULES 里加一项 ---------- */
  function streak() {
    const days = new Set(Sync.entries("log:").filter(([, v]) => v && (v.g + v.m + v.f) > 0).map(([d]) => d));
    for (const e of quickChecks()) days.add(e.d);
    for (const [, d] of learnMarks()) days.add(d);
    for (const x of allCards()) if (x.card.p) days.add(x.card.p);
    for (const [, v] of vocabMarks()) days.add(v.at);
    let t = T(), n = 0;
    if (!days.has(t)) t = SRS.add(t, -1);   // 今天还没学不算断
    while (days.has(t)) { n++; t = SRS.add(t, -1); }
    return n;
  }
  function modHero() {
    const t = T(), left = S.examDate ? SRS.diff(S.examDate, t) : null, n = streak();
    return `<div class="hero">
      <div>${left === null ? "" : `<div class="cd">${left > 0 ? `距四级 <b>${left}</b> 天` : left === 0 ? "今天考试，加油！" : "考试已结束"}</div>`}
        <small>${S.examDate ? esc(S.examDate) + " · " : ""}今天 ${md(t)} 周${WEEK[SRS.dow(t)]}</small></div>
      ${n ? `<div class="streak" title="连续学习天数">${icon("flame")} 连续 ${n} 天</div>` : ""}</div>`;
  }
  // 首答来自分词记录；已退役或抵扣的词不凭计划进度推算回忆表现。
  function planResults(status) {
    const base = status.rows.filter(row => !row.waived && !row.extra && row.record.first);
    const rows = [...base, ...status.extraRows];
    const count = result => rows.filter(row => row.record.first.result === result).length;
    const mastered = rows.filter(row => row.x && SRS.level(row.x.card, lvOpt()) >= 4).length;
    return {rows, completed: base.filter(row => !row.external).length, external: base.filter(row => row.external).length,
      extra: status.extraRows.length, independent: count("independent") + count("effort"), hinted: count("hinted"), failed: count("failed"),
      strengthen: rows.filter(row => ["hinted", "failed"].includes(row.record.first.result)), mastered,
      accumulating: rows.filter(row => row.x && SRS.level(row.x.card, lvOpt()) < 4).length};
  }
  const RECAP_LABEL = {stubborn: "今日顽固", failed: "复习没想起", new: "今日新学", recalled: "今日已想起"};
  const RECAP_ORDER = Object.keys(RECAP_LABEL);
  function todayWords(status) {
    const day = T(), live = liveCards(), current = new Map(live.map(x => [x.word, x]));
    const groups = new Set(learnMarks().filter(([, d]) => d === day).map(([key]) => key));
    const fresh = new Set(live.filter(x => x.vocab ? x.card.at === day :
      x.card.p ? x.card.p === day : groups.has(`${x.card.k}:g${x.card.g}`)).map(x => x.word));
    const planned = new Map([...(status?.rows || []), ...(status?.extraRows || [])].filter(row => !row.waived && row.record.first).map(row => [row.life, row]));
    const rows = new Map();
    const take = (word, life, record) => {
      const x = current.get(word)?.card.life === life ? current.get(word) : null;
      const previous = rows.get(word);
      if (previous && Number(!!previous.x) > Number(!!x)) return;
      const row = {word, life, x, record, external: planned.get(life)?.external || record.first?.planned && !planned.has(life)};
      if (previous && !!previous.x === !!x && (previous.record.first?.at || 0) > (record.first?.at || 0)) return;
      rows.set(word, row);
    };
    for (const row of planned.values()) take(row.word, row.life, row.record);
    for (const [, record] of Sync.entries("task:" + day + ":")) {
      if (record?.word && (!record.d || record.d === day) && (record.first || record.retry?.stubborn)) take(record.word, record.life, record);
    }
    for (const x of live) {
      const first = SRS.firstToday(x.card, day);
      if (first && !rows.has(x.word)) take(x.word, x.card.life, {first});
    }
    for (const word of fresh) {
      const x = current.get(word);
      if (!rows.has(word)) rows.set(word, {word, life: x.card.life, x, record: {}});
    }
    for (const row of rows.values()) {
      const result = row.record.first?.result;
      row.category = row.record.retry?.stubborn ? "stubborn" : ["failed", "hinted"].includes(result) ? "failed" :
        fresh.has(row.word) && row.x ? "new" : ["independent", "effort", "chopped"].includes(result) ? "recalled" : "";
    }
    return [...rows.values()].filter(row => row.category).sort((a, b) =>
      RECAP_ORDER.indexOf(a.category) - RECAP_ORDER.indexOf(b.category));
  }
  const recapNightDone = () => {
    const record = nightRecord();
    return record.v === 2 && record.d === T() && record.finished && !record.skipped;
  };
  function todayRecap(status) {
    const all = todayWords(status);
    if (!all.length) return "";
    const live = all.filter(row => row.x);
    const focus = live.filter(row => row.category !== "recalled").length;
    const done = recapNightDone();
    const quick = Sync.get(progKey(RECAP_QUICK), 0);
    const night = Sync.get(progKey(RECAP_NIGHT), 0);
    const quickHint = quick?.d === T() ? "继续上次 · 四选一" : `最多 ${Math.min(8, live.length)} 词 · 四选一`;
    const nightHint = night?.d === T() ? "继续上次 · 翻卡或听词" : done ? "今晚已完成，可再看一遍" :
      `${focus ? "重点 " + focus : "全部 " + live.length} 词 · 翻卡或听词`;
    return `<section class="today-recap" aria-label="回顾今日单词">
      <div class="today-section-label"><b>回顾今日单词</b><a href="#/list/recap?show=all">查看词表 · ${all.length} 词 ›</a></div>
      ${live.length ? `<div class="today-recap-grid">
        <a class="today-recap-card quick" href="#/drill/recap-quick">${icon("bolt")}<div><b>抽空快刷</b><small>${quickHint}</small></div><span class="recap-arrow" aria-hidden="true">›</span></a>
        <a class="today-recap-card night" href="#/drill/recap-night">${icon("moon")}<div><b>睡前回顾${done ? '<span class="recap-done">✓ 已回顾</span>' : ""}</b><small>${nightHint}</small></div><span class="recap-arrow" aria-hidden="true">›</span></a>
      </div>` : ""}</section>`;
  }
  // 计划完成数包含跳过的熟词。实际新学只数今天通过学习流程建卡的词，补录整群不算加学。
  function newSummary(plan) {
    const day = T(), planned = new Set(plan.newItems?.map(x => x.word));
    const fresh = allCards().filter(x => x.card.p === day && !known.has(x.word));
    const extra = planned.size && fresh.filter(x => !planned.has(x.word)).length;
    return fresh.length ? `今天新学 ${fresh.length} 词${extra ? `，含加学 ${extra} 词` : ""}` : "";
  }
  const REVIEW_LABELS = {new: "昨日新学", late: "补首次复习", relearn: "遗忘重学", review: "到期复习", calibrate: "旧词校准"};
  // 首页、回忆、单卡和书本收尾用同一份实时余量。只剩回炉时，不把已首答词说成仍然到期。
  function followUp(status, hasNew) {
    if (!status.finished) return {actions: "", note: ""};
    const due = status.remainingDue.length, retry = status.extraRows.filter(row => row.pendingRetry).length;
    const offer = due || retry;
    const headline = due ? `还有 ${due} 词到期未复习${retry ? `，另有 ${retry} 词待回炉` : ""}`
      : retry ? `加练还有 ${retry} 词待回炉` : "";
    const note = headline && `${headline}，${retry ? "可以接着上次做" : "有空可以再来一轮"}。`;
    const label = due ? `再复习一轮 · ${due}` : `继续回炉 · ${retry}`;
    const review = !offer ? "" : location.hash === "#/drill/more"
      ? `<wa-button size="medium" variant="brand" id="moreRound">${label}</wa-button>`
      : btn("#/drill/more", label, 'variant="brand"', "medium");
    const variant = offer ? 'appearance="outlined"' : 'variant="brand"';
    const learn = !hasNew ? "" : location.hash === "#/drill/learn"
      ? `<wa-button size="medium" ${variant} id="nextGroup">继续学新词</wa-button>`
      : btn("#/drill/learn", "继续学新词", variant, "medium");
    return {actions: review + learn, note, headline};
  }
  function modToday() {
    const status = planStatus(true), {plan, total, completed, finished, pendingRetries, retries, reviewTotal, reviewCompleted, reviewTodo, newTotal, newCompleted, newTodo} = status;
    const results = planResults(status), recap = todayRecap(status);
    const book = bookWords(), totalBook = plan.totalBook || book.length;
    const remaining = totalBook ? SRS.circularNewWords(book, allCards(), {known, learnMarks: learnMarks(), lastLesson: store.get("last")}).length : 0;
    const covered = Math.max(0, totalBook - remaining), bookPct = totalBook ? Math.round(covered / totalBook * 100) : 0;
    const subText = totalBook
      ? (!remaining ? "首轮已过完" : plan.finish ? `已学 ${covered}/${totalBook} · 预计 ${md(plan.finish)} 过完` : `已学 ${covered} / ${totalBook} 词`)
      : "日常学习";
    const learned = bookMode() && newSummary(plan);
    const nx = bookMode() && !reviewTodo && remaining ? nextBook(plan) : null;
    const resume = nx ? `${esc(nx.label)} · ${nx.quiz ? "接着抽查" : nx.active ? "上次读到 " + esc(nx.word) : "从 " + esc(nx.word) + " 开始"}` : "";
    const follow = followUp(status, remaining > 0);
    if (!total && !results.rows.length && !follow.note) {
      const next = remaining > 0 ? (progGet("learn") || nx?.active || learned ? "继续学新词" : "开始学新词") : "";
      return `<wa-card class="mod today"><div slot="header" class="mh"><b>今日学习</b><span class="sub">${subText}</span></div>
        <div class="today-next"><div><b>今天暂无到期词${learned ? " · " + learned : ""}</b>${!remaining && totalBook ? `<p>全书 ${totalBook} 词已完成首轮，可在自由抽查里巩固。</p>` : `<p>${resume || "可直接按小轮推进新词，随时可停。"}</p>`}</div>
        <div class="today-action">${next ? btn("#/drill/learn", next, 'variant="brand"', "medium") : btn("#/drill", "自由抽查", 'appearance="outlined"', "medium")}</div></div>${recap}</wa-card>`;
    }
    const breakdown = [
      ...Object.entries(REVIEW_LABELS).map(([kind, label]) => {
        const n = plan.items.filter(x => x.kind === kind).length;
        return n ? `${label} ${n}` : "";
      }),
      newTotal ? `自动新词 ${newTotal}` : "",
    ].filter(Boolean).join(" · ");
    const retryText = pendingRetries ? ` · 还有 ${pendingRetries} 词待消化` : retries ? ` · 已回炉 ${retries} 词` : "";
    const hasMoreNew = remaining > 0;
    const nextTitle = !finished ? (reviewTodo ? "按自己的节奏，分次完成" : reviewTotal ? "复习已完成，继续学今日新词" : "按自己的节奏，开始今天的新词")
      : follow.headline || learned || (hasMoreNew ? "接着学新词" : "今天的复习已完成");
    const nextNote = follow.note ? "有空可以再来一轮，随时可停。" : resume || (!finished
      ? (reviewTodo && newTodo ? "先完成到期复习，再学今日新词；每轮随时可停。" : "剩余计划可分次完成。")
      : hasMoreNew ? `有余力可以再学一轮新词（每轮 ${extraNewRoundN()} 词），随时可停。`
      : totalBook ? "全书首轮已过完，可在自由抽查里按需练习。" : "");
    const partText = newTotal ? (reviewTotal ? `复习 ${reviewCompleted}/${reviewTotal} · ` : "") + `新词 ${newCompleted}/${newTotal}` : "";
    const progress = [reviewTotal ? `计划内首答 ${results.completed}/${reviewTotal} 词${retryText}` : "",
      newTotal ? `今日新词 ${newCompleted}/${newTotal} 词` : "", results.external ? `计划外首答 ${results.external} 词` : "",
      results.extra ? `加练首答 ${results.extra} 词` : ""].filter(Boolean).join(" · ");
    const adjustment = plan.credited || status.rows.some(row => row.waived || !row.x && !row.record.first);
    const deferNote = plan.targetDate && plan.finish && plan.finish > plan.targetDate
      ? `<p>已按每日时长预算自动顺延，预计 ${md(plan.finish)} 过完（原目标 ${md(plan.targetDate)}）。</p>` : "";
    const hasRecall = reviewTotal > 0 || results.rows.length > 0;
    const todayAction = !finished ? btn("#/drill/due", progGet("due") || progGet("due-new") || completed || nx?.active ? "继续学习" : "开始学习", 'variant="brand"', "medium")
      : follow.actions || btn("#/drill", "自由抽查", 'appearance="outlined"', "medium");
    return `<wa-card class="mod today"><div slot="header" class="mh"><b>今日学习</b><span class="sub">${subText}</span></div>
      ${totalBook ? `<div class="today-book"><div class="today-book-meta"><span>全书首轮进度</span><b>${covered} / ${totalBook}</b></div><wa-progress-bar value="${bookPct}"></wa-progress-bar></div>` : ""}
      <div class="today-status"><span class="today-dot${finished ? " done" : ""}" aria-hidden="true">${finished ? "✓" : `<svg viewBox="0 0 40 40"><circle class="today-ring-track" cx="20" cy="20" r="16"/><circle class="today-ring-value" cx="20" cy="20" r="16" pathLength="100" stroke-dasharray="${total ? completed / total * 100 : 0} 100"/></svg>`}</span>
        <div><b>${finished ? "今日计划已完成" : completed ? "今日计划进行中" : `今天推荐 ${total} 词`}</b>
        ${total ? `<small>${completed} / ${total} 词已完成${partText ? `（${partText}）` : ""}${pendingRetries ? ` · 待消化 ${pendingRetries} 词` : ""}</small>` : ""}
        ${results.extra ? `<small>另加练 ${results.extra} 词</small>` : ""}
        ${breakdown ? `<small class="today-breakdown">${breakdown}</small>` : ""}</div>
        ${finished ? '<span class="today-badge">计划完成</span>' : ""}</div>
      ${hasRecall ? `<div class="today-memory"><div class="today-section-label"><b>今日首答</b></div><div class="today-metrics">
        <div class="today-independent"><strong>${results.independent}</strong><span>独立想起</span></div><div class="today-strengthen"><strong>${results.strengthen.length}</strong><span>需巩固</span></div></div></div>` : ""}
      <div class="today-next${follow.note ? " today-more" : ""}"><div><b>${nextTitle}</b>${nextNote ? `<p>${nextNote}</p>` : ""}</div>
        <div class="${follow.note ? "plan-actions" : "today-action"}">${todayAction}</div></div>${recap}
      <details class="today-details"><summary><span>查看详细数据</span><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></summary><div class="today-detail-content">
        <p>${progress}</p>${hasRecall ? `<div class="today-stats"><span>想起来了 ${results.independent}</span><span>待巩固 ${results.strengthen.length}</span><span>已达到掌握标准 ${results.mastered}</span><span>尚在积累证据 ${results.accumulating}</span>${results.hinted ? `<span>历史提示 ${results.hinted}</span>` : ""}<span>没想起来 ${results.failed}</span></div>` : ""}
        ${deferNote}${hasRecall ? `<p>待巩固指首答没想起来或历史提示。加练首答照常更新排期，回炉不重复计分。</p>` : ""}
        ${status.quickCredit ? `<p>历史快速检查已抵扣 ${status.quickCredit} 个任务，只计工作量，不计正式回忆成绩。</p>` : ""}${adjustment ? `<p>历史抵扣、已退役或抵扣的计划词不计入首答。</p>` : ""}<p>${finished ? follow.note ? "今天想停也可以，剩余词会自动安排。" : "今日到期复习已完成。" : `预算 ${plan.budget.minutes} 分钟 · 可分次完成`}</p></div></details></wa-card>`;
  }
  function weekCounts(mon) {
    const lm = new Map(learnMarks()), learned = {};
    for (const x of allCards()) {
      const d = x.card.p || lm.get(`${x.card.k}:g${x.card.g}`);
      if (d) learned[d] = (learned[d] || 0) + 1;
    }
    const vocab = {};
    for (const [w, v] of vocabMarks()) (vocab[v.at] = vocab[v.at] || []).push(w);
    const quick = quickChecks();
    return Array.from({length: 7}, (_, i) => { const d = SRS.add(mon, i), lg = logOf(d); return {d, learned: learned[d] || 0, vocab: vocab[d] || [], reviewed: lg.g + lg.m + lg.f, quick: quick.filter(e => e.d === d).length}; });
  }
  function modWeek() {
    const t = T(), days = weekCounts(SRS.monday(t));
    const cell = (x, i) => `<a class="day${x.d === t ? " now" : ""}" href="#/week">
      <span class="wd">${WEEK[(i + 1) % 7]}</span><b>${x.learned + x.vocab.length || (x.d > t ? "" : "·")}</b><small>${x.reviewed ? "复 " + x.reviewed : ""}${x.quick ? ` 速 ${x.quick}` : ""}</small></a>`;
    const sum = days.reduce((a, x) => a + x.learned + x.vocab.length, 0);
    return `<wa-card class="mod"><div slot="header" class="mh"><b>本周</b><span class="sub">新学 ${sum} 词</span><a href="#/week">周总结 →</a></div>
      <div class="weekstrip">${days.map(cell).join("")}</div><p class="note">新学词数含生词 · 复＝复习次数 · 速＝快速检查次数</p></wa-card>`;
  }
  function modLinks() {
    const hard = liveCards().filter(x => SRS.isHard(x.card)).length, nv = vocabCards().length, nm = Memo.all().length;
    return `<nav class="mod links tools-bar" aria-label="词库与工具">
      <a href="#/list/hard" class="lk"><b>${icon("bookmark")} 难词本 ${hard ? `<wa-badge pill variant="danger">${hard}</wa-badge>` : ""}</b><small>易忘与易混词</small></a>
      <a href="#/list/vocab" class="lk"><b>${icon("notebook")} 生词本 ${nv ? `<wa-badge pill variant="neutral">${nv}</wa-badge>` : ""}</b><small>例句点词收藏</small></a>
      <a href="#/notes" class="lk"><b>${icon("edit")} 我的笔记 ${nm ? `<wa-badge pill variant="neutral">${nm}</wa-badge>` : ""}</b><small>自创记法与对比</small></a>
      <a href="#/drill" class="lk"><b>${icon("shuffle")} 自由抽查</b><small>按范围专项练习</small></a></nav>`;
  }
  function modUnits() {
    const per = {};
    for (const x of allCards()) { const u = +x.card.k.slice(1, 3); per[u] = (per[u] || 0) + 1; }
    const units = BOOK.parts.flatMap(p => p.units), last = store.get("last") || nextGroups(1)[0]?.lid;
    return `<wa-card class="mod"><div slot="header" class="mh"><b>课程</b><span class="sub">环里是已经学过的词</span><span class="mh-links">${last ? `<a href="#/${last}/cont">继续上次课件</a>` : ""}<a href="#/log">学习记录</a></span></div>
      <div class="units">${units.map(u => { const n = per[u.no] || 0, pct = u.words ? Math.round(n / u.words * 100) : 0, first = u.lessons.find(l => l.ready);
        return `<a class="unit" href="${first ? "#/" + first.id : "#/"}"><wa-progress-ring value="${pct}" style="--size:56px;--track-width:5px;--indicator-width:5px">${n || ""}</wa-progress-ring>
          <span>Unit ${u.no}</span><small>${u.words} 词</small></a>`; }).join("")}</div></wa-card>`;
  }
  /* 熟练度分布：一根分段条 + 图例（带数量），点哪一段就看那一档的词 */
  function modMastery() {
    const cards = liveCards();
    if (!cards.length) return "";
    const n = [0, 0, 0, 0, 0, 0];
    for (const x of cards) n[SRS.level(x.card, lvOpt())]++;
    const order = [1, 2, 3, 4, 5, 0];                   // 生疏在最前，新学放最后
    const seg = i => n[i] ? `<a href="#/list/lv:${i}" style="flex:${n[i]};${i ? `background:var(--lv${i})` : "box-shadow:inset 0 0 0 1.5px var(--lv0)"}" title="${LV_NAME[i]} ${n[i]} 个"></a>` : "";
    return `<wa-card class="mod"><div slot="header" class="mh"><b>熟练度</b><span class="sub">共 ${cards.length} 词 · 掌握以上 ${n[4] + n[5]} 个</span></div>
      <div class="lvbar">${order.map(seg).join("")}</div>
      <div class="lvlegend">${order.map(i => `<a href="#/list/lv:${i}">${lvDot(i)}${LV_NAME[i]} <b>${n[i]}</b></a>`).join("")}</div>
      <p class="note">熟练度随回忆表现更新，点标签查看对应单词。</p></wa-card>`;
  }
  const MODULES = [modHero, modToday, modMastery, modWeek, modLinks, modUnits];
  const FOOT = `<p class="foot">课件以刘晓艳《英语四级 · 你还在背单词吗》的词汇和词群编排为基础，加入了大量自行整理、改写和补充的学习内容。非官方课件，仅供个人学习，不可商用。 <a href="https://github.com/Owenwoow/cet4-vocab-courseware" target="_blank" rel="noopener">GitHub 项目</a></p>`;

  function renderHome() {
    setHead("首页");
    view().innerHTML = `<div class="home">${MODULES.map(f => f()).join("")}</div>` + FOOT;
    const nx = nextGroups(1)[0];
    if (nx && !counts.has(nx.key)) fillCounts([nx.lid]);   // 「下一群」的词数
  }

  /* ---------- 记录页：像书的目录，Unit → Lesson → 词群，一行一个，勾上就是学过（跳着学、补记、取消用） ---------- */
  let W = null;   // 还没保存的改动：{want: 词群键 → 勾不勾, day}
  function renderLog(focus) {
    setHead("学习记录");
    if (!W) W = {want: new Map(), day: "today"};
    const learned = new Map(learnMarks()), all = seq();
    const partial = new Map();
    for (const {card} of allCards()) {
      const key = `${card.k}:g${card.g}`;
      partial.set(key, (partial.get(key) || 0) + 1);
    }
    const fLid = focus || (nextGroups(1)[0] || {}).lid || store.get("last") || (all[0] || {}).lid;
    const fU = fLid ? +fLid.slice(1, 3) : 1;
    const on = key => (W.want.has(key) ? W.want.get(key) : learned.has(key));
    const units = BOOK.parts.flatMap(p => p.units);
    view().innerHTML = `<div class="logv">
      <div class="vh"><h1>学习记录</h1><span class="seg">${[["today", "今天"], ["yesterday", "昨天"]].map(([v, l]) =>
        `<button data-lday="${v}" class="${W.day === v ? "on" : ""}">记为${l}学的</button>`).join("")}</span></div>
      <p class="note">取消勾选并保存会删除该词群的学习记录和复习进度。</p>
      ${units.map(u => {
        const ls = u.lessons.filter(l => l.ready), keys = ls.flatMap(l => l.groups.map(g => `${l.id}:g${g.no}`)), n = keys.filter(k => learned.has(k)).length;
        return `<details class="lunit" data-u="${u.no}"${u.no === fU ? " open" : ""}><summary>Unit ${u.no}<small>已记 ${n}/${keys.length} 个词群</small></summary>
          ${ls.map(l => `<div class="lles" id="log-${l.id}"><div class="llh">Lesson ${l.no}</div>${l.groups.map(g => {
            const key = `${l.id}:g${g.no}`, d = learned.get(key);
            const part = !d && partial.get(key);
            return `<label class="lrec${on(key) ? " on" : ""}"><input type="checkbox" data-g="${key}"${on(key) ? " checked" : ""}>
              <span class="lno">${g.no}</span><span class="gt">${esc(g.title)}</span>
              ${d ? `<span class="ld" title="${d} 记为学过">${md(d)} 学过</span>` : part ? `<span class="ld">${part} 词已学</span>` : ""}<span class="qn" data-qn="${key}">${counts.has(key) ? counts.get(key) + " 词" : ""}</span></label>`; }).join("")}</div>`).join("")}</details>`; }).join("")}
      <div class="logbar"><span id="logInfo"></span><wa-button size="small" variant="brand" id="logSave">保存</wa-button></div></div>`;
    paintLogBar();
    const open = units.find(u => u.no === fU);
    if (open) fillCounts(open.lessons.filter(l => l.ready).map(l => l.id), paintLogBar);
    if (focus) setTimeout(() => document.getElementById("log-" + focus)?.scrollIntoView({block: "start"}), 0);
  }
  function logDiff() {
    const learned = new Map(learnMarks()), add = [], del = [];
    for (const [k, v] of W.want) { if (v && !learned.has(k)) add.push(k); if (!v && learned.has(k)) del.push(k); }
    return {add, del};
  }
  function paintLogBar() {
    const el = $("#logInfo"); if (!el || !W) return;
    const {add, del} = logDiff(), w = wordsOf(add);
    el.innerHTML = add.length || del.length
      ? `${add.length ? `新勾 <b>${add.length}</b> 个词群${w ? ` · ${w} 词` : ""}` : ""}${add.length && del.length ? "；" : ""}${del.length ? `取消 <b>${del.length}</b> 个` : ""}`
      : "勾上学过的词群";
    $("#logSave").disabled = !add.length && !del.length;
  }

  /* 今日首答详情：复用首页统计，补测及自愿巩固只作旁注，不改变首答分类。 */
  let recapRender = 0, recapMasked = false;
  const weakNightWords = (record = nightRecord()) => new Set(record.v === 2
    ? (record.weak || []).filter(w => record.items?.[w]?.weak !== false) : []);
  // 词表和续做读取同一份睡前标记，途中退出也能看到刚标过的词。
  function nightProgress(record, saved) {
    const weak = weakNightWords(record);
    const itemsSeen = Object.fromEntries(Object.entries(saved?.items || {}).filter(([word, item]) =>
      item.at >= (record.items[word]?.at || 0)));
    for (const [word, item] of Object.entries(itemsSeen)) {
      if (item.weak) weak.add(word);
      else weak.delete(word);
    }
    return {weak, itemsSeen};
  }
  async function renderRecap() {
    const hash = location.hash, day = T(), turn = ++recapRender;
    const all = todayWords(planStatus()), saved = Sync.get(progKey(RECAP_NIGHT), 0);
    const nightWeak = nightProgress(nightRecord(), saved?.d === day ? saved : null).weak;
    const requested = new URLSearchParams(hash.split("?")[1] || "").get("show");
    const filters = {
      all: ["全部", "复制全部单词", () => true],
      strengthen: ["首答需巩固", "复制需巩固单词", row => row.category === "stubborn" || row.category === "failed"],
      stubborn: ["今日顽固", "复制顽固词", row => row.category === "stubborn"],
      new: ["今日新学", "复制新学词", row => row.category === "new"],
      independent: ["首答独立想起", "复制独立想起单词", row => Recall.independent(row.record.first?.result)],
      ...(nightWeak.size ? {night: ["睡前还不熟", "复制睡前还不熟的词", row => row.x && nightWeak.has(row.word)]} : {}),
      "still-weak": ["巩固仍未想起", "复制巩固仍未想起单词", row => row.category === "stubborn" ||
        !!row.x && (nightWeak.has(row.word) || ["hinted", "failed"].includes(strengthenRecord(row.life)?.result))],
    };
    const filter = Object.hasOwn(filters, requested) ? requested : "strengthen";
    const rows = all.filter(filters[filter][2]);
    const labels = {independent: "独立想起", effort: "独立但费劲", hinted: "提示后想起", failed: "未想起/想错", chopped: "已斩"};
    const label = result => Object.hasOwn(labels, result) ? labels[result] : "未分类";
    setHead("今日单词回顾");
    view()._items = [];
    view().innerHTML = `<p class="empty">加载中…</p>`;
    // 一课不可用时仍展示词单和首答；已退役的词不借用同名新卡的内容与巩固结果。
    const details = await Promise.all(rows.map(async row => {
      if (!row.x) return null;
      try { return (await resolve([row.x]))[0] || null; } catch { return null; }
    }));
    if (location.hash !== hash || turn !== recapRender) return;
    if (T() !== day) return renderRecap();
    const content = rows.map((row, i) => {
      const x = details[i], first = row.record.first?.result;
      const practice = row.x && strengthenRecord(row.life), retry = row.record.retry?.result;
      const target = x?.nb && !x.card.bk ? x.card.e : row.word;
      const source = x ? (x.nb ? "生词本" : `${lesTitle(x.lid)} · 词群 ${x.grp.no}`) : "";
      const meaning = x ? x.e.prons.flatMap(p => p.senses).map(s => `<span class="pos">${esc(s.pos)}</span>${meanHTML(s.mean)}`).join("　") : "";
      const badgeCls = row.category === "stubborn" || row.category === "failed" ? " needs-work" : row.category === "new" ? " is-new" : row.category === "recalled" ? " recalled" : "";
      const firstNote = first && !(row.category === "failed" && first === "failed") && !(row.category === "recalled" && first === "independent") ? `<span>首答：${label(first)}</span>` : "";
      const retryNote = retry ? `<span>轮内回炉：${row.record.retry?.stubborn ? "达 3 次上限" : row.record.retry?.passed ? "已通过" : label(retry)}</span>` : "";
      return `<article class="lrow recap-row" data-w="${esc(row.word)}">
        <div class="recap-wordline">${x ? `<button class="recap-word" data-say="1" aria-label="朗读 ${esc(row.word)}">${esc(row.word)} ${SPEAKER_SVG}</button><span class="ipa">${esc(ipaOf(x.e))}</span>` : `<b class="recap-word">${esc(row.word)}</b>`}</div>
        <span class="recap-result${badgeCls}">${RECAP_LABEL[row.category]}</span>
        <button type="button" class="lm" ${recapMasked ? 'aria-label="显示本词释义"' : "disabled"}><span>${meaning || `<span class="recap-unavailable">${x ? "暂无现成释义" : row.x ? "释义暂不可用，可稍后重试" : "已不在当前复习词单，仅保留今日首答"}</span>`}${x?.e.gloss ? `<span class="src add">补充</span>` : ""}</span></button>
        <div class="recap-followup">${firstNote}${retryNote}${practice ? `<span>自愿巩固：${label(practice.result)}</span>` : ""}${row.x && nightWeak.has(row.word) ? "<span>睡前标记还不熟</span>" : ""}${row.external ? `<span>计划外首答</span>` : ""}</div>
        ${x && (x.e.ex || x.examples?.length || x.src) ? `<details class="recap-ex" data-index="${i}"><summary>查看例句</summary></details>` : ""}
        ${source ? `<div class="lsrc">${target ? `<a href="#/${encodeURIComponent(x.lid)}/w/${encodeURIComponent(target)}">${esc(source)} · 查看出处 →</a>` : esc(source)}</div>` : ""}</article>`;
    }).join("");
    const empty = !all.length ? "今天还没有学习或复习记录，学过单词后可以来这里回顾。" :
      filter === "strengthen" ? "今天的首答没有需要巩固的词，可以切换查看其他单词。" : "这个分类里还没有单词。";
    const scenes = all.some(row => row.x) ? `<nav class="recap-scenes" aria-label="回顾今日全部词单">
      <a href="#/drill/recap-quick">抽空快刷 ›</a><a href="#/drill/recap-night">睡前回顾 ›</a></nav>` : "";
    const visibleFilters = Object.entries(filters).filter(([key, [, , match]]) => key !== "still-weak" || filter === "still-weak" || all.some(row => row.category !== "stubborn" && match(row)));
    view().innerHTML = `<div class="recap listv${recapMasked ? " hide" : ""}"><a class="recap-back" href="#/">← 回首页</a>
      <div class="vh"><h1>今日单词回顾 <small>${md(day)} · ${all.length} 词</small></h1>${scenes}</div>
      ${all.length ? `<nav class="recap-filters" aria-label="今日单词分类">${visibleFilters.map(([key, [title, , match]]) => `<a href="#/list/recap?show=${key}"${key === filter ? ' aria-current="page"' : ""}>${title}<span>${all.filter(match).length}</span></a>`).join("")}</nav>` : ""}
      ${rows.length ? `<div class="recap-tools">
        <input type="search" id="recapSearch" placeholder="在本组搜单词或释义" aria-label="在本组搜单词或释义">
        <button type="button" class="recap-tool" data-recap-mask="1" aria-pressed="${recapMasked}">${recapMasked ? "显示释义" : "遮住释义"}</button>
        <button type="button" class="recap-tool" data-recap-copy="1" data-category="${filters[filter][1]}" title="${filters[filter][1]}">复制 ${rows.length} 词</button>
      </div><div class="recap-list">${content}</div><p class="empty" role="status" hidden>本组没有匹配的词，试试其他单词或释义。</p>` : `<p class="empty">${empty}</p>`}</div>`;
    view()._items = details.filter(Boolean);
    view()._recapWords = rows.map(row => row.word);
  }

  /* 今日回顾只保存词单和浏览进度，题目练习不调用正式评分。 */
  const RECAP_QUICK = "recap-quick", RECAP_NIGHT = "recap-night";
  const recapRound = sc => sc === RECAP_QUICK || sc === RECAP_NIGHT;
  const recapListButton = () => btn("#/list/recap", "回顾今日单词", undefined, "medium");
  const recapHomeButton = () => btn("#/", "回首页", 'appearance="outlined"', "medium");
  let recapLoad = 0;
  function recapExpired() {
    stopNightPlayback();
    const stored = Sync.get(progKey(D.sc), 0);
    if (stored && stored.d < T()) progClear(D.sc);
    D = null;
    view().innerHTML = `<div class="drill end recap-end"><p class="empty">已进入新的学习日，请回首页查看今天的任务。</p>
      <div class="ops">${recapHomeButton()}</div></div>`;
  }
  async function startRecap(sc, scope, restart = false) {
    const day = T(), hash = location.hash, load = ++recapLoad, quick = sc === RECAP_QUICK;
    stopNightPlayback(); stopAuto(); D = null;
    const saved = Sync.get(progKey(sc), 0), keep = !restart && saved?.d === day ? saved : null;
    const title = quick ? "抽空快刷" : "睡前回顾";
    setHead(title);
    const isCurrent = () => location.hash === hash && load === recapLoad;
    if (saved?.d && saved.d !== day) { D = {sc}; recapExpired(); return; }
    const all = todayWords().filter(row => row.x);
    if (!all.length) {
      view().innerHTML = `<div class="drill end recap-end"><h1>${title}</h1><p class="empty">今天还没有可练的单词。</p>
        <div class="ops">${recapListButton()}${recapHomeButton()}</div></div>`;
      return;
    }
    const nextState = {sc, hash, day, title, recap: true, quick, index: 0, q: null, seen: new Set(keep?.done || []), allCount: all.length};
    const byWord = new Map(all.map(row => [row.word, row]));
    let batch, rows;
    if (quick) {
      const key = "recap:" + day, savedRotation = Sync.get(key, 0);
      const rotation = savedRotation?.d === day ? savedRotation : {d: day, seen: [], batches: 0};
      const old = (keep?.w || []).map(w => byWord.get(w)).filter(Boolean);
      if (old.length) {
        rows = old;
        nextState.batchNumber = keep.batchNumber || rotation.batches || 1;
      } else {
        const weak = weakNightWords();
        const priority = row => row.category === "stubborn" ? 0 : weak.has(row.word) || row.category === "failed" ? 1 : row.category === "new" ? 2 : 3;
        const ordered = all.slice().sort((a, b) => priority(a) - priority(b));
        const seen = new Set(rotation.seen || []);
        const remaining = ordered.filter(row => !seen.has(row.word)), updatedAt = Date.now();
        rows = (remaining.length ? remaining : ordered).slice(0, 8);
        if (!remaining.length) seen.clear();
        rows.forEach(row => seen.add(row.word));
        nextState.seen.clear();
        nextState.batchNumber = (rotation.batches || 0) + 1;
        // 跨设备继续沿用本次轮换，旧一轮的 seen 不再被并回来。
        batch = [key, {...rotation, seen: [...seen], batches: nextState.batchNumber, updatedAt,
          ...(!remaining.length ? {reset: Math.max(updatedAt, (rotation.reset || 0) + 1)} : {})}];
      }
    } else {
      const record = nightRecord();
      nextState.scope = scope || keep?.scope || "focus";
      Object.assign(nextState, nightProgress(record, keep));
      (record.v === 2 ? record.seen || [] : []).forEach(w => nextState.seen.add(w));
      const focus = all.filter(row => row.category !== "recalled");
      nextState.focusCount = focus.length;
      if (!focus.length && nextState.scope === "focus") nextState.scope = "all";
      rows = nextState.scope === "weak" ? all.filter(row => nextState.weak.has(row.word)) : nextState.scope === "focus" ? focus : all;
    }
    view().innerHTML = '<p class="empty">加载中…</p>';
    const items = await Promise.all(rows.map(async row => {
      let x;
      try { [x] = await resolve([row.x]); } catch { /* 课件暂时不可用时仍可过词 */ }
      return {...(x || {...row.x, e: fakeEntry(row.word, row.x.vocab ? row.x.card.m : ""),
        nb: row.x.vocab, aud: {w: {}, s: {}, z: {}}}), category: row.category};
    }));
    if (!isCurrent()) return;
    if (quick) {
      nextState.pool = await buildPool(items, true);
      const phrasePool = items.some(isPh) ? await buildPhrasePool(items) : {phs: [], vbs: []};
      Object.assign(nextState, phrasePool, {cf: new Map()});
    }
    if (!isCurrent()) return;
    D = {...nextState, items};
    if (T() !== day) { recapExpired(); return; }
    const resumed = keep && (!scope || keep.scope === scope) ? items.findIndex(x => x.word === keep.current) : -1;
    const pending = items.findIndex(x => !D.seen.has(x.word));
    D.index = resumed >= 0 ? resumed : Math.max(0, pending);
    if (!items.length) { endRecap(); return; }
    openRecapCard(resumed >= 0 ? keep : null);
    saveRecap(batch ? [batch] : []);
  }
  function saveRecap(extra = []) {
    const {sc, day, items, q, seen, quick} = D;
    Sync.setMany([...extra, [progKey(sc), {d: day, w: items.map(x => x.word), done: [...seen],
      current: q.x.word, revealed: q.state === "done", ...(quick ? {batchNumber: D.batchNumber, ok: q.r === "g"} :
        {scope: D.scope, weak: [...D.weak], items: D.itemsSeen})}]]);
  }
  function openRecapCard(keep) {
    const x = D.items[D.index];
    if (!x) { endRecap(); return; }
    const kinds = allowRecapListen() ? ["mean", "listen", "reverse"] : ["mean", "reverse"];
    const kind = D.quick && meanText(x.e) ? isPh(x) ? "mean" : kinds[(D.index + D.batchNumber - 1) % kinds.length] : "browse";
    D.q = makeQ(x, kind);
    if (D.q.opts && D.q.opts.length < 4) D.q = makeQ(x, "browse");
    if (keep?.revealed) { D.q.state = "done"; D.q.r = keep.ok ? "g" : "f"; }
    showRecapCard();
    if (D.q.state === "ask" && (D.q.kind === "listen" || D.q.kind === "mean" && S.autoSay)) sayWord(x);
  }
  // 所有答题页共用一行进度。窄屏只展示数字，回忆的阶段、待消化数可按需查看。
  function drillBar(value, total, {label = "", prefix = "", pending = 0, restart = "", save = false} = {}) {
    const count = `${value}/${total}`;
    const status = `${prefix}${count}${pending ? ` · 待消化 ${pending}` : ""}`;
    const detail = label || pending || prefix ? `<details class="dprogress"><summary aria-label="${count}，查看进度详情">${count}</summary><div>${label ? label + " · " : ""}${status}</div></details>` : `<span class="dcount">${count}</span>`;
    const exit = save ? "退出并保存" : "退出练习";
    return `<div class="dbar"><span class="dtitle">${esc(D.title)}${label ? " · " + label : ""}</span>
      ${detail}<wa-progress-bar label="练习进度" value="${total ? Math.round(value / total * 100) : 0}"></wa-progress-bar>
      <span class="dstatus">${status}</span>${restart}
      ${D.learn ? `<div class="fabs"><button class="fab" id="lpFab" title="词群速览：本群导图和词表（M）" aria-label="词群速览：本群导图和词表（M）" aria-controls="peek" aria-expanded="false">${icon("list")}</button></div>` : ""}
      <a href="${D.recap ? "#/list/recap" : "#/"}" class="dx" title="${exit}" aria-label="${exit}">退出</a></div>`;
  }
  const recapProgress = () => drillBar(D.index + 1, D.items.length, {save: true});
  const recapScopeSeg = () => `<span class="seg" role="group" aria-label="睡前词单范围">
    ${[["focus", `今日重点${D.focusCount ? " " + D.focusCount : ""}`], ["all", `今日全部${D.allCount ? " " + D.allCount : ""}`]].map(([key, text]) => `<button type="button" data-recap-scope="${key}" class="${D.scope === key ? "on" : ""}" aria-pressed="${D.scope === key}">${text}</button>`).join("")}</span>`;
  function showRecapCard() {
    const q = D.q, x = q.x, done = q.state === "done";
    const loc = x.nb ? "生词本" : x.lid ? lesTitle(x.lid) : "";
    const source = [RECAP_LABEL[x.category], loc].filter(Boolean).join(" · ");
    const bar = recapProgress();
    if (D.quick && q.opts) {
      renderQuiz(q, {bar, meta: questionMeta(q, source), ops: done ? continueButton : unknownButton});
      return;
    }
    const back = (meanText(x.e) ? "" : '<p class="note">暂无现成释义</p>') + backHTML(x, {past: true, covered: !D.quick && !done});
    if (D.quick) {
      renderPractice({bar, mode: "quiz recap-drill", content: `<div class="dmeta">${source}</div>${wordHead(x, done)}${back}`, ops: continueButton});
      return;
    }
    const meta = `<div class="dmeta"><span>${source}</span>${!done ? '<span class="night-hint">点模糊区或空格看释义</span>' : ""}</div>`;
    const prevBtn = D.index ? '<wa-button appearance="outlined" data-recap-prev="1">← 上一张</wa-button>' : "";
    const ops = `<div class="recall-ratings">${prevBtn}<wa-button variant="success" data-night-rate="pass">过</wa-button><wa-button appearance="outlined" data-night-rate="weak">还不熟</wa-button></div>`;
    const tools = `<div class="recap-subbar">${recapScopeSeg()}<button type="button" class="recap-listen-btn${D.playing ? " on" : ""}" data-recap-play="1" aria-pressed="${!!D.playing}">${nightPlayLabel(D.playing)}</button></div>`;
    renderPractice({bar, mode: "recall flipped recap-drill recap-night", tools, locked: !done, content: meta + wordHead(x, done) + back, ops});
  }
  const nightPlayLabel = playing => playing ? `${icon("stop")} 停止连播` : `${icon("headphones")} 连播磨耳朵`;
  function revealRecapCard() {
    if (D.q.state === "done") return;
    D.q.state = "done"; showRecapCard(); saveRecap();
  }
  function answerQuick(pick) {
    const q = D.q;
    if (!q.opts || q.state === "done") return;
    stopAll();
    q.pick = pick; q.r = pick === q.ans ? "g" : "f";
    revealRecapCard();
    sayReverseAnswer(q);
  }
  function advanceRecap(result) {
    const w = D.q.x.word;
    D.seen.add(w);
    if (!D.quick && (result === "weak" || result === "pass")) {
      if (result === "weak") D.weak.add(w);
      if (result === "pass") D.weak.delete(w);
      D.itemsSeen = {...D.itemsSeen, [w]: {word: w, weak: D.weak.has(w), at: Date.now()}};
    }
    if (D.playing) {
      D.index++;
    } else {
      stopAll();
      // 范围切换后先从未看的词续做，跑到末尾时补齐前面尚未看的卡。
      const pending = D.items.findIndex((x, i) => i <= D.index && !D.seen.has(x.word));
      D.index = D.index + 1 === D.items.length && pending >= 0 ? pending : D.index + 1;
      if (D.index >= D.items.length) endRecap();
      else { openRecapCard(); saveRecap(); }
    }
  }
  function endRecap() {
    stopNightPlayback();
    D.q = null;
    const {quick, day, scope, seen, weak, itemsSeen} = D, pairs = [[progKey(D.sc), 0]];
    if (!quick && D.items.length) {
      const record = nightRecord(), at = Date.now();
      const changed = Object.entries(itemsSeen).filter(([word, item]) => item.at >= (record.items[word]?.at || 0));
      const merged = {...(record.v === 2 ? record.items : {}), ...Object.fromEntries(changed)};
      for (const word of weakNightWords(record)) weak.add(word);
      for (const word of weak) if (merged[word]?.weak === false) weak.delete(word);
      pairs.push([nightKey(), {...record, v: 2, d: day, finished: true, finishedAt: at, skipped: false,
        scope: scope === "weak" ? record.scope || "focus" : scope, seen: [...new Set([...(record.seen || []), ...seen])],
        weak: [...weak], items: merged}]);
    }
    Sync.setMany(pairs);
    const again = quick ? '<wa-button size="medium" variant="brand" data-recap-again="1">再刷下一批</wa-button>'
      : weak.size ? '<wa-button size="medium" variant="brand" data-recap-scope="weak">再瞄一遍还不熟</wa-button>'
      : scope === "focus" && D.allCount > seen.size ? '<wa-button size="medium" appearance="outlined" data-recap-scope="all">改看今日全部</wa-button>' : "";
    view().innerHTML = `<div class="drill end recap-end"><h1>${quick ? "这一批回顾完成" : "今晚已回顾 ✓"}</h1>
      <p class="note">${quick ? `已回顾 ${seen.size} 词` : weak.size ? `还不熟：${[...weak].map(esc).join("、")}` : "今晚就看到这里，早点休息。"}</p>
      <div class="ops">${again}${btn("#/list/recap", "回顾今日单词", again ? 'appearance="outlined"' : 'variant="brand"', "medium")}${recapHomeButton()}</div></div>`;
  }
  function stopNightPlayback() {
    if (!D?.playing) return false;
    D.playing = null;
    clearTimeout(D.playTimer); D.playTimer = null;
    stopAll();
    const play = view().querySelector("[data-recap-play]");
    if (play) { play.innerHTML = nightPlayLabel(false); play.classList?.remove?.("on"); play.setAttribute?.("aria-pressed", "false"); }
    return true;
  }
  function playNight() {
    const state = D, token = {}, current = () => D === state && state.playing === token && location.hash === state.hash;
    D.playing = token;
    const waitFor = (play, next, gap) => {
      let done = false;
      const finish = () => {
        if (!current() || done) return;
        done = true; clearTimeout(state.playTimer);
        state.playTimer = setTimeout(() => { if (current()) next(); }, gap);
      };
      state.playTimer = setTimeout(finish, 15000);
      try { play(finish, () => current() && !done); } catch { finish(); }
    };
    const speech = (key, text, lang, speed, aud) => (done, active) => {
      const fallback = () => text ? speakTTS(text, lang, done) : done();
      if (!key) { fallback(); return; }
      let settled = false;
      playFile(key, () => {
        if (settled || !active()) return;
        settled = true;
        if (typeof player !== "undefined" && player.error) fallback();
        else done();
      }, speed, aud);
    };
    const nextWord = () => {
      if (!current()) return;
      if (D.day !== T()) { recapExpired(); return; }
      const x = D.items[D.index];
      if (!x) {
        stopNightPlayback();
        const pending = D.items.findIndex(item => !D.seen.has(item.word));
        if (pending < 0) endRecap();
        else { D.index = pending; openRecapCard(); saveRecap(); }
        return;
      }
      D.q = makeQ(x, "browse"); D.q.state = "done";
      showRecapCard(); saveRecap();
      const wordKey = pickVoice(x.aud.w[x.word] || x.aud.w[x.word.toLowerCase()]);
      waitFor(speech(wordKey, x.word, "en", rate(), x.aud), () => {
        if (D.day !== T()) { recapExpired(); return; }
        const meaning = x.aud.m?.[x.word] || meanText(x.e);
        const key = x.aud.z?.[meaning];
        waitFor(speech(key, plainMean(meaning), "zh", 1, x.aud),
          () => {
            if (D.day !== T()) { recapExpired(); return; }
            advanceRecap("heard"); nextWord();
          }, 600);
      }, 350);
    };
    nextWord();
  }
  function recapClick(target) {
    if (D.day !== T()) { recapExpired(); return; }
    const stopped = stopNightPlayback(), q = D.q;
    const scope = target.closest("[data-recap-scope]");
    if (scope) {
      if (scope.dataset.recapScope !== D.scope || !q) startRecap(D.sc, scope.dataset.recapScope);
      return;
    }
    if (target.closest("[data-recap-again]")) { startRecap(D.sc, undefined, true); return; }
    if (!q) return;
    if (target.closest("[data-recap-play]")) { if (!stopped) playNight(); return; }
    if (target.closest("[data-recap-prev]")) { prevRecapCard(); return; }
    if (target.closest("[data-recap-reveal], [data-recall-cover]")) { revealRecapCard(); return; }
    const rating = target.closest("[data-night-rate]");
    if (rating) { advanceRecap(rating.dataset.nightRate); return; }
    if (target.closest("[data-next]") && (!q.opts || q.state === "done")) { advanceRecap(); return; }
    const option = target.closest("[data-opt]");
    if (option) { answerQuick(+option.dataset.opt); return; }
    const sentence = target.closest("[data-sent]"), ext = target.closest("[data-sayx]");
    if (sentence) saySent(q.x, sentence.dataset.sent, sentence);
    else if (ext) sayWord(q.x, ext.dataset.sayx);
    else if (target.closest("[data-say]")) sayWord(q.x);
    else if (!D.quick && q.state !== "done" && target.closest(".dback") && !target.closest("button,a,input,label,summary,wa-button")) revealRecapCard();
  }
  function recapKey(e) {
    if (D.day !== T()) { recapExpired(); return; }
    stopNightPlayback();
    const q = D.q;
    if (!q || e.target.closest?.("input,select,textarea") || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key.toLowerCase() === "r") sayWord(q.x);
    if (D.quick && /^[0-4]$/.test(e.key) && q.opts && +e.key <= q.opts.length) answerQuick(+e.key - 1);
    if (e.key === " " || e.key === "Enter") {
      if (e.target.closest?.("button,a,wa-button")) return;
      if (D.quick && (!q.opts || q.state === "done")) { e.preventDefault(); advanceRecap(); }
      if (!D.quick && q.state !== "done") { e.preventDefault(); revealRecapCard(); }
    }
    if (!D.quick && e.key === "ArrowLeft" && D.index > 0) { e.preventDefault(); prevRecapCard(); }
  }
  function prevRecapCard() {
    if (!D.index) return;
    stopAll();
    D.index--;
    openRecapCard({revealed: D.seen.has(D.items[D.index].word)});
    saveRecap();
  }

  /* ---------- 浏览（途中看）：紧凑列表，可遮住释义 ---------- */
  async function renderList(sc) {
    if (sc === "recap") return renderRecap();
    if (sc === "today") Sync.set("browse:" + T(), {at: Date.now()});
    const info = scopeInfo(sc);
    if (!info) { location.hash = "#/"; return; }
    setHead(info.title);
    view().innerHTML = `<p class="empty">加载中…</p>`;
    let items;
    const vpage = sc === "vocab";   // 生词本页：新加的在前，带「移出」
    try { items = sortBy(await itemsOf(sc), "course"); if (vpage) items.reverse(); } catch (err) { loadFail(err); return; }
    const hide = !!store.get("listHide", false), fold = !!store.get("listFold", false);
    const lvOf = x => (x.card ? SRS.level(x.card, lvOpt()) : -1);
    const nFold = items.filter(x => lvOf(x) >= 4).length;
    let lastG = "";
    const rows = items.map(x => {
      const gk = x.nb ? "v:" + x.card.at : `${x.lid}:${x.grp.no}`;
      const head = gk === lastG ? "" : `<div class="lgh">${x.nb ? `生词 · ${md(x.card.at)} 加入` : `${lesTitle(x.lid)} · 词以群记 ${x.grp.no} ${esc(x.grp.title)}`}</div>`;
      lastG = gk;
      const bk = x.nb && x.card.bk, w = encodeURIComponent(x.word);
      const from = x.nb ? `<div class="lsrc">${x.src ? `遇见于 <a href="#/${x.src.lid}/w/${encodeURIComponent(x.src.entry)}">${lesTitle(x.src.lid)} ${esc(x.src.entry)}</a> 的例句` : ""}
        ${bk ? `${x.src ? " · " : ""}书中 <a href="#/${bk[0]}/w/${w}">${lesTitle(bk[0])} #${bk[1]}${bk[2] ? " 扩展词" : ""}</a>` : ""}
        ${vpage ? `<button class="vdel" data-vdel="${esc(x.word)}">移出</button>` : ""}</div>` : "";
      const ms = x.e.prons.flatMap(p => p.senses);
      const lv = lvOf(x), mm = Memo.get(x.word);
      return `${head}<div class="lrow${lv >= 0 ? " lv" + lv : ""}" data-w="${esc(x.word)}">${lv >= 0 ? lvDot(lv) : ""}<span class="lw" data-say="1">${esc(x.word)}</span><span class="ipa">${esc(ipaOf(x.e))}</span>${fl(x.nb ? x.e.freq || 0 : x.freq)}
        ${x.vocab && !vpage ? `<span class="vt">生词</span>` : ""}${x.card && x.card.l ? `<span class="lapse" title="忘过 ${x.card.l} 次">✗${x.card.l}</span>` : ""}${mm ? `<a class="memo-mark" aria-label="查看笔记" href="#/notes?q=${w}" title="${esc((mm.t || "有笔记").slice(0, 40))}">${icon("edit")}</a>` : ""}${videoOf(x, true)}
        <div class="lm">${ms.length ? ms.map(s => `<span class="pos">${esc(s.pos)}</span>${meanHTML(s.mean)}`).join("　") : "（没有现成释义，看例句）"}${x.e.gloss ? `<span class="src add">补充</span>` : ""}</div>${from}</div>`;
    }).join("");
    view().innerHTML = `<div class="listv${hide ? " hide" : ""}${fold ? " fold" : ""}">
      <div class="vh"><h1>${esc(info.title)} <small>${items.length} 词</small></h1>
        <div class="ops"><wa-button size="small" appearance="filled" id="listHide">${hide ? "显示释义" : "遮住释义"}</wa-button>
        ${nFold ? `<wa-button size="small" appearance="filled" id="listFold">${fold ? "展开已掌握" : "折叠已掌握"}</wa-button>` : ""}
        ${items.length ? btn(`#/drill/${encodeURIComponent(sc)}`, "巩固模式过一遍", 'variant="brand"') : ""}</div></div>
      ${hide ? `<p class="note">点单词读音，点释义的位置显示释义</p>` : `<p class="note">点单词读音</p>`}
      ${fold && nFold ? `<p class="foldnote">已折叠 ${nFold} 个掌握 / 牢记的词</p>` : ""}
      ${rows || `<p class="empty">这里还没有词。${sc === "today" ? "在「学习记录」里勾上今天学的词群，或者在例句里点生词加进生词本。" : vpage ? "读例句时点不认识的词，在弹出的释义里点「＋ 生词本」。" : ""}</p>`}</div>`;
    view()._items = items;
  }

  /* ---------- 巩固模式：一轮循环到全部答对；学习新词每个词先看一遍词卡，再过 learnStages 关（默认两关：看词选义 + 听音选义，见 learnKind）才算过关 ----------
     题型按熟练度出（SRS.pickType），只记每个词这一轮的第一遍作答；答错的隔 3～5 张再出。
     中途关掉：答一个存一个（进度见 progSave），同一天再进来只剩没过关的，学习新词还记得过到第几关；「从头再来」清掉进度。
     学习新词每一群的词全部过关就把那一群记为今天学的（learnGroupsDone，不等整轮）；答对（记得）后可以 1.5 秒自动下一题（autoNext） */
  let D = null;   // 当前这一轮
  const quickChecks = () => Sync.entries("quick:check:").map(([, e]) => e).filter(e => e?.word);
  function timeSummary() {
    const day = T(), plan = dailyPlan({preview: true});
    const reviewWords = plan.items.length + (plan.credited || 0), newWords = (plan.newItems || []).length;
    const started = dailyStarted(plan);
    const nextDay = started ? SRS.add(day, 1) : day;
    const nextPlan = started ? SRS.makeDailyPlan(liveCards(), nextDay, buildPlanOpt(nextDay, {credited: 0}, true)) : plan;
    const nextReview = nextPlan.items.length + (nextPlan.credited || 0), nextNew = (nextPlan.newItems || []).length;
    return {started, minutes: plan.budget.minutes, words: reviewWords + newWords, reviewWords, newWords,
      allAvailable: plan.items.length === plan.available && newWords === (plan.remaining || 0),
      next: {minutes: nextPlan.budget.minutes, words: nextReview + nextNew, reviewWords: nextReview, newWords: nextNew,
        allAvailable: nextPlan.items.length === nextPlan.available && nextNew === (nextPlan.remaining || 0)}};
  }
  const WINDOW = 8, HIST = 30, AUTO_MS = 1500;      // 学新词同时在背最多 8 个；「上一个」最多回看 30 个；答对后自动下一题停 1.5 秒（复习每轮几个见 roundN）
  const KIND_NO = {mean: 0, listen: 1, cloze: 2, chunks: 2, reverse: 2, spell: 3, flip: 4};
  const KIND_NAME = {study: "新词", mean: "看词选义", listen: "听音选义", cloze: "例句填空", chunks: "中文词块排序", reverse: "看义选词", spell: "拼写", flip: "翻卡自评"};
  const skillFor = kind => kind === "mean" || kind === "reverse" ? "recognition" : ["cloze", "chunks"].includes(kind) ? "context" : kind;
  const ORDERS = [["course", "课件顺序"], ["alpha", "字母顺序"], ["freq", "重要性"], ["random", "随机"]];
  const MODES = [["quiz", "智能出题"], ["flip", "翻卡自评"]];
  const PRACTICES = [["meaning", "词义回忆"], ["recognition", "看词选义"], ["reverse", "看义选词"], ["listen", "听音"], ["spell", "拼写"], ["context", "语境"]];
  function renderPicker() {
    setHead("巩固模式");
    const n = sc => scopeInfo(sc).items().length;
    const remNew = pendingNewWords().length, learnSv = progGet("learn");
    const dueSv = progGet("due"), due = dueSv?.w ? dueSv.w.length - dueSv.done.length : dueRoundN(dueStat());
    const scopes = [["today", "今天学的"], ["yesterday", "昨天学的"], ["week", "本周学的"],
      ["lastweek", "上周学的"], ["weeks", "本周 + 上周"], ["hard", "难词本"], ["vocab", "生词本"], ["all", "全部已学"]];
    const units = BOOK.parts.flatMap(p => p.units), practice = S.practiceType || "meaning";
    const options = (key, choices, selected) => choices.map(([v, l]) =>
      `<button data-${key}="${v}" aria-pressed="${selected === v}" class="${selected === v ? "on" : ""}">${l}</button>`).join("");
    const scope = (route, label, count, note) =>
      `<a class="sc${count ? "" : " off"}" ${count ? `href="#/drill/${route}"` : 'aria-disabled="true"'}><b>${label}</b><small>${note || count + " 词"}</small></a>`;
    view().innerHTML = `<div class="picker">
      <h1>自由抽查</h1>
      <section class="picker-options"><h2>练什么</h2>
        <div class="seg" role="group" aria-label="题型">${options("practice", PRACTICES, practice)}</div>
        <p class="note">${practice === "meaning" ? "首次回忆的表现会影响已学词的复习时间。" : "只记录专项成绩，不改变词义复习时间和今日计划进度。"}</p>
        <h2>抽查顺序</h2>
        <div class="seg order" role="group" aria-label="抽查顺序">${options("order", ORDERS, S.drillOrder)}</div></section>
      <section><h2>选范围开始</h2><div class="scopes">
        ${scopes.map(([v, l]) => scope(`${v}?practice=${practice}`, l, n(v))).join("")}</div>
        <div class="row"><span><b>按书上的范围</b><small>未学词也能抽查，不安排复习</small></span>
          <select id="bookScope"><option value="">选单元或课…</option>${units.map(u => `<option value="u${pad2(u.no)}">Unit ${u.no}</option>` +
            u.lessons.filter(l => l.ready).map(l => `<option value="${l.id}">　Unit ${u.no} · Lesson ${l.no}</option>`).join("")).join("")}</select></div></section>
      <section class="picker-tasks"><h2>其他学习入口</h2><p class="note">以下入口按各自的流程出题，不受上方设置影响。</p>
        <div class="scopes">${scope("due", "今日学习", due)}${scope("learn", "学习新词", remNew,
          remNew ? (learnSv?.extraNew ? "继续本轮新词" : bookMode() ? "按词群读书，再抽查" : `每轮 ${extraNewRoundN()} 词`) : "全部学完")}</div>
      </section></div>`;
  }

  /* ---------- 出题用的小工具 ---------- */
  const sensesOf = e => e.prons.flatMap(p => p.senses);
  const meanText = e => sensesOf(e).slice(0, 3).map(s => `${s.pos} ${plainMean(s.mean)}`.trim()).join("；");
  const mainPos = e => (sensesOf(e)[0] || {}).pos || "";
  /* 干扰项的候选：这一轮涉及的课里所有书上词条 + 这一轮的词 */
  async function buildPool(items, fourChoices = false) {
    const pool = new Map();
    const load = async id => {
      try { for (const [w, {e, g}] of (await getLesson(id)).by) if (!pool.has(w) && meanText(e)) pool.set(w, {e, g}); } catch { /* 没网就只用已加载的词 */ }
    };
    const ids = new Set(items.map(x => x.lid).filter(Boolean));
    for (const id of ids) await load(id);
    for (const x of items) if (!pool.has(x.word) && meanText(x.e)) pool.set(x.word, {e: x.e, g: x.grp});
    if (fourChoices && pool.size && pool.size < 4) {
      const fallback = seq().find(g => !ids.has(g.lid));
      if (fallback) await load(fallback.lid);
    }
    return [...pool.values()];
  }
  /* 挑 3 个干扰项（每个带 tag，见 SRS.distractorTag）：和正确答案有共同义项的不要（只差词性的除外）；
     形近 / 同词群 / 词性辨析合计最多 1 个，混淆过的词（卡片 cf、本轮刚混淆的）优先占这个名额；其次同词性（词性辨析的词按同词性算，不然总被同词群挤掉），同分随机 */
  function distractors(x) {
    const me = meanText(x.e), pos = mainPos(x.e), t = {word: x.word, mean: me}, seen = new Set([me]), out = [];
    const cf = new Set([...(D.cf.get(x.word) || []), ...((x.card && x.card.cf) || [])]);
    const cands = D.pool.filter(p => p.e.word.toLowerCase() !== x.word.toLowerCase())
      .map(p => { const m = meanText(p.e); return {e: p.e, m, tag: SRS.distractorTag(t, {word: p.e.word, mean: m}, !!x.grp && p.g === x.grp)}; })
      .filter(c => c.tag !== "bad")
      .map(c => ({...c, s: (c.tag && cf.has(c.e.word) ? 10 : 0) + (c.tag ? 3 : 0) + (c.tag === "pos" || mainPos(c.e) === pos ? 2 : 0) + Math.random() * 1.5}))
      .sort((a, b) => b.s - a.s);
    let near = false;
    for (const c of cands) {
      if (seen.has(c.m) || (c.tag && near)) continue;
      if (c.tag) near = true;
      seen.add(c.m); out.push(c); if (out.length === 3) break;
    }
    return out;
  }
  /* 词组卡：生词本里原形含空格的（含以前从逐词释义划选的短语），或从例句词组加进来的（ph） */
  const isPh = x => !!(x.vocab && x.card && SRS.isPhrase(x.card));
  const contextKey = x => `context:${x.lid}:${x.word}`;
  const contextRows = x => ContextQuiz.available(lessonData.get(x.lid)?.context, x.word,
    S.contextChunks === true && !isPh(x) && !x.e.gloss && !x.e.extOf);
  const fakeEntry = (word, m, ipa = "") => ({word, prons: [{ipa, senses: Vocab.senses(m)}]});
  /* 词组卡的干扰项候选：phs = 这一轮涉及的课的 notes 里所有词组 + 生词本里别的词组；vbs = 生词本里的单词 */
  async function buildPhrasePool(items) {
    const ph = new Map();
    for (const id of new Set(items.flatMap(x => [x.lid, x.card && x.card.k]).filter(Boolean))) {
      try { for (const n of Object.values((await getLesson(id)).notes.sents)) for (const p of n.ph || []) if (p.b && p.m && !ph.has(p.b)) ph.set(p.b, p.m); } catch { /* 没网就少一些候选 */ }
    }
    const vs = vocabMarks();
    for (const [w, v] of vs) if (SRS.isPhrase(v) && v.m && !ph.has(w)) ph.set(w, v.m);
    return {phs: [...ph].map(([b, m]) => fakeEntry(b, m)), vbs: vs.filter(([, v]) => !SRS.isPhrase(v) && v.m).map(([w, v]) => fakeEntry(w, v.m, v.p))};
  }
  /* 看词组选义的 3 个干扰项：先取别的词组的释义，不够从生词释义补，再不够从书上词条补；同一原形、相同释义的不要 */
  function phraseDistractors(x) {
    const me = meanText(x.e), lw = x.word.toLowerCase(), seen = new Set([me]), out = [];
    const take = list => {
      for (const e of shuffle(list.slice())) {
        if (out.length >= 3) return;
        const m = meanText(e);
        if (!m.trim() || seen.has(m) || e.word.toLowerCase() === lw) continue;
        seen.add(m); out.push({e, tag: null});
      }
    };
    take(D.phs); take(D.vbs); take(D.pool.map(p => p.e));
    return out;
  }
  const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  /* 例句挖空：生词用遇见它的那句，书上的词用词条例句；找不到这个词就返回 null */
  function clozeOf(x) {
    const ex = x.nb && x.src ? x.src.ex : x.e.ex;
    if (!ex) return null;
    const keys = (x.nb && x.src ? [x.src.x] : ex.key && ex.key.length ? ex.key : [x.word]).slice().sort((a, b) => b.length - a.length);
    let en = ex.en; const forms = [];
    for (const k of keys) en = en.replace(new RegExp("(?<![A-Za-z])" + k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![A-Za-z])", "gi"), hit => { forms.push(hit); return "\u0000"; });
    let i = 0;
    return forms.length ? {html: esc(en).replace(/\u0000/g, '<span class="blank"><span>?</span></span>'), filled: esc(en).replace(/\u0000/g, () => `<mark>${esc(forms[i++])}</mark>`), forms: [...new Set(forms)], full: ex.en, zh: ex.zh} : null;
  }
  /* 这个词这次出什么题 */
  function kindFor(x) {
    if (D.book) return "mean";
    if (D.learn && !(D.st.get(x.word) || {}).seen) return "study";   // 学习新词：先看一遍词卡
    if (!meanText(x.e)) return "flip";               // 没有现成释义的生词出不了选择题
    if (D.learn) return learnKind(x, (D.st.get(x.word) || {}).stage || 0);
    if (D.practice) return {recognition: "mean", reverse: "reverse", listen: "listen", spell: "spell", context: "cloze"}[D.practice] || "mean";
    if (D.flip) return "flip";
    if (D.kind.has(x.word)) return D.kind.get(x.word);   // 答错再来：同一种题
    const ty = x.card ? SRS.pickType(x.card, {phrase: isPh(x), off: offTypes()}) : SRS.TYPE.MEAN;   // 词组卡只会是看词组选义或翻卡；关掉的题型 pickType 会换掉
    if (ty === SRS.TYPE.CONTEXT) return clozeOf(x) && SRS.reviews(x.card) % 2 === 0 ? "cloze" : "reverse";
    return ["mean", "listen", null, "spell", "flip"][ty];
  }
  function learnKind(x, st) {
    return ContextQuiz.learnKind(st, D.stages, {enabled: S.contextChunks === true, hasContext: !!contextRows(x).length,
      phrase: isPh(x), listen: S.quizListen, spell: S.quizSpell && !/\s/.test(x.word), hasCloze: !!clozeOf(x)});
  }
  function makeQ(x, kind) {
    const q = {x, kind, state: "ask", t0: 0};
    if (kind === "chunks") {
      const saved = (D.rc?.current || D.st.get(x.word))?.chunkDraft;
      q.chunks = ContextQuiz.create(contextRows(x), Sync.get(contextKey(x), ""), saved);
      if (q.chunks) return q;
      q.kind = kind = "mean";
    }
    if (kind === "mean" || kind === "listen" || kind === "cloze" || kind === "reverse") {
      const cs = shuffle([{e: x.e, tag: null}, ...(isPh(x) ? phraseDistractors(x) : distractors(x))]);
      q.es = cs.map(c => c.e); q.tags = cs.map(c => c.tag);
      q.ans = q.es.indexOf(x.e);
      q.opts = q.es.map(e => (kind === "mean" || kind === "listen" ? meanText(e) : e.word));
      if (kind === "cloze") q.cloze = clozeOf(x);
    }
    return q;
  }

  /* 书本初学。每天的计划只决定推荐范围，续学、主动加学、翻书选群共用分段与断点。
     读到的位置不代表学会，覆盖始终按 known / srs 逐词计算。 */
  const coveredWord = w => known.has(w) || !!Sync.get("srs:" + w, 0);
  const bookKey = id => "book:" + id;
  const bookState = id => Sync.get(bookKey(id), 0);
  // 两台设备分别完成同一段最后几个词时，两边都可能没有独自勾完整群。
  function reconcileBook(changed) {
    if (!changed.some(k => /^(srs|known|book):/.test(k))) return;
    const records = bookRecords().filter(([, v]) => v.quizAt);
    if (!records.length) return;
    const groups = new Map(), pairs = [];
    for (const x of bookWords()) {
      const key = `${x.lid}:g${x.group}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(x.word);
    }
    for (const [id, v] of records) {
      if (!v.words.every(coveredWord)) continue;
      const key = id.replace(/-g(\d+)-\d+$/, ":g$1");
      if (!v.finished) pairs.push([bookKey(id), {...v, finished: v.at}]);
      const group = groups.get(key);
      if (!Sync.get("learn:" + key, 0) && group?.every(coveredWord)) {
        const day = group.map(w => Sync.get("srs:" + w, 0)?.p || "").concat(v.d).sort().at(-1);
        pairs.push(["learn:" + key, day]);
      }
    }
    if (pairs.length) Sync.setMany(pairs);
  }
  const readURL = row => `#/${row.lid}/read${row.group}-${row.part}`;
  const quizURL = id => "#/drill/book/" + id;
  const sectionLabel = x => `词群 ${x.group}${x.parts > 1 ? " · 第 " + x.part + "/" + x.parts + " 段" : ""}`;
  function nextBook(plan = dailyPlan()) {
    const book = bookWords(), records = bookRecords();
    const pending = SRS.circularNewWords(book, allCards(), {known, learnMarks: learnMarks()});
    const ordered = SRS.bookOrder(book, pending, records);
    const byWord = new Map(ordered.map(x => [x.word, x]));
    const active = ordered.find(x => {
      const v = bookState(x.section);
      return v && !v.finished && v.words.includes(x.word);
    });
    const planned = plan.newItems?.find(x => byWord.has(x.word));
    const row = active || byWord.get(planned?.word) || ordered[0];
    if (!row) return null;
    const v = active && bookState(row.section);
    return {row, active: !!active, quiz: !!v?.quizAt, href: v?.quizAt ? quizURL(row.section) : readURL(row),
      label: lesTitle(row.lid) + " · " + sectionLabel(row), word: v?.point || row.word};
  }
  function bookLink(lid, g) {
    const available = bookWords().filter(x => x.lid === lid && x.group === g.no && !coveredWord(x.word));
    if (!available.length) return "";
    const row = available[0], v = bookState(row.section);
    const active = v && !v.finished && available.some(x => v.words.includes(x.word));
    const label = active ? (v.quizAt ? "继续抽查" : "继续读") : available.length < g.entries.length ? "接着学" : "从这群学";
    return `<a class="read-link" href="${active && v.quizAt ? quizURL(row.section) : readURL(row)}">${icon("book")} ${label} · ${available.length} 词</a>`;
  }
  function openBook(id) {
    const rows = bookWords().filter(x => x.section === id);
    if (!rows.length) return null;
    const plan = dailyPlan({start: true}), planned = new Set(plan.newItems?.map(x => x.word));
    let v = bookState(id);
    const pending = rows.filter(x => !coveredWord(x.word));
    if (!v || v.finished || !v.words.some(w => !coveredWord(w))) {
      if (!pending.length) return null;
      const recommended = pending.filter(x => planned.has(x.word));
      const batch = recommended.length && pending.length - recommended.length > 2 ? recommended : pending;
      v = {v: 1, d: T(), at: Date.now(), reset: v ? Date.now() : 0, words: batch.map(x => x.word), point: "", seconds: 0, missed: {}};
      Sync.set(bookKey(id), v);
    }
    const batch = rows.filter(x => v.words.includes(x.word));
    return {id, v, rows: batch, label: sectionLabel(rows[0]), planned: batch.some(x => planned.has(x.word))};
  }
  function rememberBook(round, point, seconds) {
    const v = bookState(round.id);
    if (!v || v.finished || v.quizAt || round.v.reset !== v.reset || !v.words.includes(point) && point) return;
    if (point === v.point && seconds <= v.seconds) return;
    const at = Date.now();
    Sync.set(bookKey(round.id), {...v, point, seconds: Math.max(v.seconds, seconds), at, d: T(),
      ...(point !== v.point ? {pointAt: at} : {})});
    round.v = bookState(round.id);
  }
  function beginBookQuiz(round, group) {
    const v = bookState(round.id);
    if (!v || v.reset !== round.v.reset) { location.replace("#/"); return; }
    const pairs = [], now = Date.now();
    if (!v.quizAt) {
      const order = shuffle(v.words.filter(w => !coveredWord(w)));
      pairs.push([bookKey(round.id), {...v, order, quizAt: now, at: now, d: T(), ...(order.length ? {} : {finished: now})}]);
    }
    const {lid} = round.rows[0];
    if (!learnDate(lid, group.no) && group.entries.every(e => coveredWord(e.word))) pairs.push([`learn:${lid}:g${group.no}`, T()]);
    Sync.setMany(pairs);
    location.replace(quizURL(round.id));
  }
  function continueBook() {
    const next = nextBook(dailyPlan({start: true}));
    if (!next) { location.replace("#/"); return; }
    D = null;
    location.replace(next.href);
  }
  // 旧单卡轮已开始就让它自然结束，下一轮才换为书本。显式切换方式也不清另一种方式的断点。
  function newRoute(extra, hash) {
    const plan = dailyPlan({start: true});
    if (bookMode()) {
      const saved = progGet("due-new");
      if (saved?.dailyNew === plan.id && saved.w?.some(w => !coveredWord(w))) return startDailyNew(plan, planStatus(), hash);
      const free = progGet("learn");
      if (!free?.extraNew || !free.w?.some(w => !coveredWord(w))) return continueBook();
      return startExtraNew(hash);
    }
    return extra ? startExtraNew(hash) : startDailyNew(plan, planStatus(), hash);
  }
  async function startBookQuiz(id, hash) {
    const v = bookState(id), batch = bookWords().filter(x => x.section === id && v?.words?.includes(x.word));
    if (!batch.length || !v.quizAt) { location.replace(batch.length ? readURL(batch[0]) : "#/"); return; }
    D = null;
    setHead("新词抽查");
    view().innerHTML = '<p class="empty">正在准备抽查…</p>';
    let loaded;
    try { loaded = await loadNewBatch(batch); } catch (err) { loadFail(err); return; }
    if (hash !== location.hash) return;
    if (bookState(id) !== v) return startBookQuiz(id, hash);
    const {items, pool} = loaded, byWord = new Map(items.map(x => [x.word, x]));
    if (items.length !== batch.length) return loadFail(new Error("课文已更新，请重新打开本轮"));
    const order = [...new Set([...v.order, ...v.words])].map(w => byWord.get(w)).filter(x => x && !known.has(x.word));
    const queue = order.filter(x => !coveredWord(x.word)).sort((a, b) => (v.missed[a.word] || 0) - (v.missed[b.word] || 0));
    const done = new Set(order.filter(x => coveredWord(x.word)).map(x => x.word));
    const st = new Map(order.map(x => [x.word, {seen: 1, err: v.missed[x.word] || 0}]));
    const wordClock = new Map(order.map(x => [x.word, v.seconds / Math.max(1, order.length)]));
    D = {sc: "book", book: id, bookReset: v.reset, hash, day: T(), title: sectionLabel(batch[0]), attemptId: id + ":" + v.quizAt,
      learn: true, items: order, pool, queue, st, done, passed: done.size, wordClock, kind: new Map(), rated: new Map(), cf: new Map(),
      q: null, hist: [], back: 0};
    next();
  }
  function settleBook(x, ok, grade) {
    const v = bookState(D.book), word = x.word, now = Date.now();
    const missed = {...v.missed};
    const retries = missed[word] || 0;
    if (!ok) missed[word] = retries + 1;
    D.st.set(word, {seen: 1, err: missed[word] || 0});
    D.queue.shift();
    if (!ok && !retries) D.queue.push(x);
    else D.done.add(word);
    D.passed = D.done.size;
    const update = {...v, missed, d: T(), at: now, ...(!D.queue.length ? {finished: now} : {})};
    const pairs = [[bookKey(D.book), update]];
    if (!ok && !retries) Sync.setMany(pairs);
    else commitNewWord(x, {skills: {mean: missed[word] ? "f" : grade}}, pairs);
  }
  function endBook() {
    closePeek();
    const v = bookState(D.book);
    if (!v) { location.replace("#/"); return; }
    const status = planStatus(true), nx = nextBook(status.plan), follow = followUp(status, !!nx);
    const wrong = D.items.filter(x => v.missed[x.word]), weak = wrong.filter(x => v.missed[x.word] > 1);
    const skipped = v.words.length - D.items.length;
    const title = !nx ? "全书首轮已读完" : status.finished ? "今日计划已完成" : "本轮新词完成";
    const action = nx ? (nx.quiz ? "继续抽查" : nx.active ? "继续阅读" : "学下一轮") : "";
    const more = follow.note || (nx ? `下轮 · ${esc(nx.label)} · ${esc(nx.word)}` : "可在自由抽查里巩固");
    const today = status.reviewTodo ? `还有 ${status.reviewTodo} 个复习任务` : status.newTodo ? `今日推荐还剩 ${status.newTodo} 词` : newSummary(status.plan) || "今天可以在这里收尾";
    const review = D.items.length ? "今晚可在睡前回顾里再看，新卡明天开始复习。" : "这轮都已会，无需抽查。";
    view().innerHTML = `<section class="drill end recall-end book-end">
      <div class="round-overview"><div class="round-heading">
        <h1><span class="round-check" aria-hidden="true">✓</span>${title}</h1>
        <p class="round-progress">${esc(D.title)} · ${today}</p></div>
        <div class="tally round-tally"><span class="g"><b>${D.items.length - wrong.length}</b>一次答对</span>
          <span class="m"><b>${wrong.length - weak.length}</b>再试答对</span><span class="f"><b>${weak.length}</b>仍需巩固</span>
          ${skipped ? `<span><b>${skipped}</b>已会跳过</span>` : ""}</div></div>
      ${wrong.length ? `<p class="book-errors">再看一眼 · ${wrong.map(x => `<button data-review-word="${esc(x.word)}">${esc(x.word)}</button>`).join(" ")}</p>` : ""}
      <p class="note">${review}</p><p class="book-next">${more}</p>
      <div class="ops">${follow.actions || (nx ? btn(nx.href, action, 'variant="brand"', "medium") : "")}
      ${btn("#/", "回首页", nx || follow.actions ? 'appearance="outlined"' : 'variant="brand"', "medium")}</div>
      ${D.items.length ? '<a class="read-link" href="#/drill/recap-night">睡前回顾</a>' : ""}</section>`;
    scrollBack(0, D.hash);
  }
  async function loadNewBatch(batch) {
    const lids = [...new Set(batch.map(r => r.lid))];
    const ls = Object.fromEntries(await Promise.all(lids.map(async id => [id, await getLesson(id)])));
    const items = batch.map((r, idx) => {
      const L2 = ls[r.lid], hit = L2?.by.get(r.word);
      return hit && {word: hit.e.word, card: null, freq: hit.e.freq, order: idx, lid: r.lid, e: hit.e, grp: hit.g,
        aud: L2.aud, notes: L2.notes, video: L2.video, map: L2.map, examples: L2.examples?.[hit.e.no] || []};
    }).filter(Boolean);
    const pool = await buildPool(items);
    const pp = items.some(isPh) ? await buildPhrasePool(items) : {phs: [], vbs: []};
    return {items, pool, pp};
  }
  async function startDailyNew(plan, status, hash) {
    setHead("今日学习 · 今日新词");
    view().innerHTML = `<p class="empty">加载中…</p>`;
    const pendingRows = status.newRows.filter(r => !r.done);
    const sv = progGet("due-new"), keep = sv && sv.dailyNew === plan.id && Array.isArray(sv.w) ? sv : null;
    const pendingByWord = new Map(pendingRows.map(r => [r.word, r]));
    const kept = keep ? keep.w.map(w => pendingByWord.get(w)).filter(Boolean) : [];
    const batch = kept.length ? kept : pendingRows.slice(0, dailyRoundN());
    if (!batch.length) {
      progClear("due-new");
      view().innerHTML = `<div class="drill end"><h1>今日计划已完成</h1><p class="note">今日复习与新词都已完成。</p><div class="ops">${btn("#/", "回首页", 'variant="brand"', "medium")}</div></div>`;
      return;
    }
    let loaded;
    try { loaded = await loadNewBatch(batch); } catch (err) { loadFail(err); return; }
    if (location.hash !== hash) return;
    if (dailyPlan().id !== plan.id) return startDrill("due");
    const st = new Map(kept.length && keep?.st ? Object.entries(keep.st).filter(([w]) => pendingByWord.has(w)) : []);
    D = {sc: "due", progressScope: "due-new", practice: "", daily: true, dailyNew: true, extraNew: false, day: T(), plan, attemptId: keep?.id || newId(),
      mk: null, title: "今日新词", items: loaded.items, learn: true, lg: null, save: true, flip: false, pool: loaded.pool, ...loaded.pp, hash,
      stages: Math.min(3, Math.max(1, +(plan.learnStages || S.learnStages) || 1)),
      queue: loaded.items.slice(0, WINDOW), pending: loaded.items.slice(WINDOW),
      st, kind: new Map(), cf: new Map(), rated: new Map(), done: new Set(), passed: 0, res: {g: 0, m: 0, f: 0},
      q: null, hist: [], back: 0, wordClock: new Map()};
    progSave();
    next();
  }
  async function startExtraNew(hash) {
    setHead("巩固 · 学习新词");
    view().innerHTML = `<p class="empty">加载中…</p>`;
    const pending = pendingNewWords();
    if (!pending.length) {
      progClear("learn");
      view().innerHTML = `<div class="drill end"><h1>全书新词已学完</h1><p class="note">Part 01 的词已全部完成首轮覆盖。</p><div class="ops">${btn("#/", "回首页", 'variant="brand"', "medium")}${btn("#/drill", "自由抽查", undefined, "medium")}</div></div>`;
      return;
    }
    const sv = progGet("learn"), keep = sv && sv.extraNew && Array.isArray(sv.w) ? sv : null;
    const pendingByWord = new Map(pending.map(r => [r.word, r]));
    const kept = keep ? keep.w.map(w => pendingByWord.get(w)).filter(Boolean) : [];
    const batch = kept.length ? kept : pending.slice(0, extraNewRoundN());
    let loaded;
    try { loaded = await loadNewBatch(batch); } catch (err) { loadFail(err); return; }
    if (location.hash !== hash) return;
    const st = new Map(kept.length && keep?.st ? Object.entries(keep.st).filter(([w]) => pendingByWord.has(w)) : []);
    D = {sc: "learn", progressScope: "learn", practice: "", daily: false, dailyNew: false, extraNew: true, day: T(), plan: null, attemptId: keep?.id || newId(),
      mk: null, title: "学习新词", items: loaded.items, learn: true, lg: null, save: true, flip: false, pool: loaded.pool, ...loaded.pp, hash,
      stages: Math.min(3, Math.max(1, +S.learnStages || 1)),
      queue: loaded.items.slice(0, WINDOW), pending: loaded.items.slice(WINDOW),
      st, kind: new Map(), cf: new Map(), rated: new Map(), done: new Set(), passed: 0, res: {g: 0, m: 0, f: 0},
      q: null, hist: [], back: 0, wordClock: new Map()};
    progSave();
    next();
  }
  async function startDrill(sc, preset) {
    if (!preset && sc === "quick") return startDrill("due");
    if (!preset && sc.startsWith("book/")) return startBookQuiz(sc.slice(5), location.hash);
    if (!preset && sc === "learn") return newRoute(true, location.hash);
    const info = preset ? {title: preset.title} : scopeInfo(sc);
    if (!info) { location.hash = "#/drill"; return; }
    setHead("巩固 · " + info.title);
    view().innerHTML = `<p class="empty">加载中…</p>`;
    const learn = !preset && sc === "learn", hash = location.hash, practice = learn ? "" : practiceOf();
    const daily = isRound(sc) && !practice && !preset, extraReview = daily && sc === "more";
    const plan = daily ? dailyPlan({start: true}) : null;
    const progressScope = practice ? `practice:${practice}:${sc}` : sc, sv = preset ? null : progGet(progressScope);
    const status = daily ? planStatus(extraReview) : null;
    if (extraReview && !status.finished) { location.replace("#/drill/due"); return; }
    if (daily && !status.reviewTodo && status.newTodo > 0) return newRoute(false, hash);
    const batch = extraReview ? moreRound(status, sv) : null;
    let items, pool = [], pp = {phs: [], vbs: []}, lg = null;
    try {
      if (learn) { lg = await learnItems(); items = lg.items; }
      else if (extraReview) items = await resolve(batch.map(row => row.x));
      else {
        items = preset ? preset.items : await itemsOf(sc);
        if (sv && sv.w) {   // 接着做：按上次的词单出（到期的词答完就排到以后、现取会换一批）；别的范围后来新进来的词接在后面
          const pos = new Map(sv.w.map((w, i) => [w, i])), cur = isRound(sc) ? [] : items, have = new Set(cur.map(x => x.word));
          const scopeRows = daily ? status.rows : [];
          const allowed = x => !daily || scopeRows.some(ref => !ref.waived && !ref.extra && ref.x && ref.word === x.word && ref.life === x.card.life);
          const old = [...cur.filter(x => pos.has(x.word) && allowed(x)), ...await resolve(liveCards().filter(x => pos.has(x.word) && !have.has(x.word) && allowed(x)))];
          items = [...old.sort((a, b) => pos.get(a.word) - pos.get(b.word)), ...sortBy(cur.filter(x => !pos.has(x.word)), S.drillOrder)];
        } else if (sv) {   // 旧版进度没存词单   // 上次答错、还没答对的（比如到期的词答错已排到明天，范围里就没有了）接着出
          const have = new Set(items.map(x => x.word));
          const back = liveCards().filter(x => sv.rated?.[x.word] && !(sv.done || []).includes(x.word) && !have.has(x.word));
          if (back.length) items = [...await resolve(back), ...items];
        }
      }
      if (!preset && !isRound(sc) && !(sv && sv.w)) items = sortBy(items, learn ? "course" : S.drillOrder);   // 到期的已按熟练度排好
      if (practice === "context") items = items.filter(x => clozeOf(x));
      pool = await buildPool(items, !learn && (!practice || practice === "meaning"));
      if (items.some(isPh)) pp = await buildPhrasePool(items);
    } catch (err) { loadFail(err); return; }
    if (location.hash !== hash) return;              // 加载期间去了别的页
    if (daily && dailyPlan().id !== plan.id) return startDrill(sc);   // 加载期间同步到了另一份已开始的词单
    const keep = sv && (!learn || (lg.g && lg.gs.every(p => svKeys(sv).includes(p.g.key)))) ? sv : null;   // 学习新词换了一批，旧进度不用
    const done = new Set(keep ? keep.done : []), rest = items.filter(x => !done.has(x.word)), rated = new Map(keep ? Object.entries(keep.rated || {}) : []);
    const res = {g: 0, m: 0, f: 0}; for (const r of rated.values()) res[r]++;
    // 今天到期：这一轮开始时给每个词定类型（评分后 s、d 就变了），接着做沿用进度里的；旧进度没有就不按类型统计
    const mk = daily ? Object.fromEntries((batch || status.rows).map(x => [x.word, x.kind])) : !isRound(sc) || preset ? null : keep ? keep.mk || null : Object.fromEntries(items.filter(x => x.card).map(x => [x.word, SRS.mustKind(x.card, T())]));
    D = {sc, progressScope, practice, daily, extraReview, plan, attemptId: keep?.id || newId(), mk, title:learn && lg.g ? `学习新词 · ${grpLabel(lg.gs.map(p => p.g))}` : `${info.title}${practice ? " · " + PRACTICES.find(([p]) => p === practice)[1] : ""}`, items, learn, lg, save: !preset, flip: false, pool, ...pp, hash,
      stages: learn ? Math.min(3, Math.max(1, +S.learnStages || 1)) : 0,   // 学习新词每个词过几关（这一轮开始时定下）
      queue: learn ? rest.slice(0, WINDOW) : rest, pending: learn ? rest.slice(WINDOW) : [],
      st: new Map(keep ? Object.entries(keep.st || {}) : []), kind: new Map(), cf: new Map(), rated, done, passed: items.length - rest.length, res, q: null, hist: [], back: 0};
    if (learn && !lg.g) {
      view().innerHTML = `<div class="drill"><p class="empty">Part 01 的词群都记为学过了</p><p class="empty">${btn("#/", "回首页")} ${btn("#/log", "学习记录")}</p></div>`;
      return;
    }
    if (!learn && (!practice || practice === "meaning")) {
      const {retryLimit: oldLimit, ...snapshot} = keep?.rc || {};
      D.rc = Recall.create(items, T(), newId(), keep?.rc ? snapshot : keep);
      if (sc === "today" && !practice && !keep?.rc && nightRecord().v !== 2) {
        const nr = nightRecord(), restored = new Set(), records = {...nr.items};
        for (const x of items) {
          const prev = nr.items[x.card.life];
          if (prev) { restored.add(x.word); D.rc.first[x.word] = {result: prev.first, hints: prev.hints || []}; if (prev.retry) D.rc.retry[x.word] = {result: prev.retry}; }
          else if (D.rc.first[x.word]?.result === "legacy") records[x.card.life] = {word: x.word, first: "legacy", grade: D.rc.first[x.word].grade};
        }
        D.rc.queue = D.rc.queue.filter(q => !restored.has(q.w)); D.rc.current = null; Recall.begin(D.rc);
        progSave([[nightKey(), {...nr, items: records}]]);
      }
      progSave(); nextRecall(); return;
    }
    if (!items.length && !learn) {
      view().innerHTML = `<div class="drill"><p class="empty">「${esc(info.title)}」里没有要抽的词。</p><p class="empty">${btn("#/", "回首页")} ${btn("#/drill", "换个范围")}</p></div>`;
      return;
    }
    if (learn) learnGroupsDone();                    // 没有要学的词的群（都已会）、上次已全部过关还没记的群：先记为学过
    next();                                          // 学习新词这一批的词都已会：直接结束、记为学过
  }
  function next() {
    if (D.rc) { D.rc = Recall.next(D.rc); progSave(); nextRecall(); return; }
    stopAll();                                       // 上一题没读完的词、例句（连同高亮）停掉
    const pq = D.q;
    if (pq && pq.auto) { clearTimeout(pq.auto); pq.auto = null; }
    if (pq && (pq.state === "done" || pq.r || pq.chopped)) { D.hist.push(pq); if (D.hist.length > HIST) D.hist.shift(); }
    D.back = 0; D.memoEdit = null;
    if (D.book) {
      const v = bookState(D.book);
      if (!v || v.reset !== D.bookReset) { location.replace("#/"); return; }
      D.queue = D.queue.filter(x => !coveredWord(x.word));
      D.passed = D.items.length - D.queue.length;
    }
    if (!D.queue.length) { D.q = null; endDrill(); return; }
    const x = D.queue[0], kind = kindFor(x);
    if (!D.learn) D.kind.set(x.word, kind);
    D.q = makeQ(x, kind);
    if (D.learn) D.q.lst = (D.st.get(x.word) || {}).stage || 0;   // 出题时在第几关（答完 stage 已加一，标签仍按出题时的显示）
    if (D.q.chunks) saveChunkDraft(D.q);
    showCard();
  }

  /* ---------- 我的笔记（卡片背面与查询） ---------- */
  const memoTextHTML = t => esc(t || "").replace(/\n/g, "<br>");
  function lookupWordInfo(w) {
    const lw = Memo.normWord(w);
    if (!lw) return null;
    const ref = BOOK?.search && Object.hasOwn(BOOK.search, lw) ? BOOK.search[lw] : null;
    if (ref && lessonData.has(ref[0])) {
      const L2 = lessonData.get(ref[0]), hit = L2.map.get(lw);
      if (hit) return {word: hit.word, ipa: hit.ipa || "", senses: hit.senses || [], aud: L2.aud, lid: ref[0]};
    }
    if (D) {
      const it = D.items?.find(x => x.word === lw);
      if (it) return {word: it.word, ipa: ipaOf(it.e), senses: sensesOf(it.e), aud: it.aud, lid: it.lid};
      const po = D.pool?.find(p => p.e?.word === lw);
      if (po) return {word: po.e.word, ipa: ipaOf(po.e), senses: sensesOf(po.e), aud: null, lid: ""};
    }
    const v = vocabGet(lw);
    if (v) return {word: lw, ipa: v.p || "", senses: Vocab.senses(v.m), aud: null, lid: v.bk?.[0] || v.k || ""};
    return null;
  }
  function lookupMeanSync(w) {
    const info = lookupWordInfo(w);
    if (!info || !info.senses.length) return "";
    return info.senses.slice(0, 2).map(s => `${s.pos} ${plainMean(s.mean)}`.trim()).join("；");
  }
  function speakAnyWord(w) {
    const info = lookupWordInfo(w);
    if (info?.aud) { sayWord({word: w, aud: info.aud}, w); return; }
    const ref = BOOK?.search && Object.hasOwn(BOOK.search, w) ? BOOK.search[w] : null;
    if (ref && !lessonData.has(ref[0])) {
      getLesson(ref[0]).then(L2 => sayWord({word: w, aud: L2.aud}, w)).catch(() => speakTTS(w, "en"));
      return;
    }
    speakTTS(w, "en");
  }
  function hydrateMemoMeans() {
    const els = [...(view().querySelectorAll?.("[data-memo-mean]") || [])];
    if (!els.length) return;
    const lids = new Set();
    for (const el of els) {
      const w = el.dataset.memoMean, ref = BOOK?.search && Object.hasOwn(BOOK.search, w) ? BOOK.search[w] : null;
      if (ref && !lessonData.has(ref[0])) lids.add(ref[0]);
    }
    if (!lids.size) return;
    Promise.all([...lids].map(id => getLesson(id).catch(() => null))).then(() => {
      for (const el of view().querySelectorAll?.("[data-memo-mean]") || []) {
        const m = lookupMeanSync(el.dataset.memoMean);
        if (m) el.textContent = " " + m;
      }
    });
  }
  function focusMemoInput() {
    if (!D?.memoEdit) return;
    setTimeout(() => {
      if (!D?.memoEdit) return;
      const ta = view().querySelector?.("#memoText");
      if (ta) { ta.focus(); try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch {} }
    }, 0);
  }
  function memoEditorHTML(ed, mode = "drill") {
    const len = (ed.t || "").length, tid = mode === "drill" ? "memoText" : "noteEditText", lid = mode === "drill" ? "memoLinks" : "noteEditLinks";
    const saveAttr = mode === "drill" ? 'data-memo-save="1"' : `data-nsave="${esc(ed.word)}"`;
    const cancelAttr = mode === "drill" ? 'data-memo-cancel="1"' : 'data-ncancel="1"';
    return `<div class="dmemo editing"><div class="dmemo-hd"><span>${icon("edit")} 我的记法</span><small class="dmemo-cnt">${len}/${Memo.MAX_LEN}</small></div>
      <textarea id="${tid}" class="dmemo-ta" rows="3" maxlength="${Memo.MAX_LEN}" placeholder="写一句自己的记法或易混区分…">${esc(ed.t || "")}</textarea>
      <div class="dmemo-ln-row"><label for="${lid}">相关词</label><input id="${lid}" class="dmemo-in" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="逗号分隔，如 dentist（最多 5 个）" value="${esc(ed.ln || "")}"></div>
      <div class="dmemo-ops"><button type="button" class="dmemo-act ghost" ${cancelAttr}>取消</button><button type="button" class="dmemo-act primary" ${saveAttr}>保存</button></div>
      <div class="dmemo-hint">Ctrl+Enter 保存 · Esc 取消</div></div>`;
  }
  function memoChipsHTML(links, {showRel = true, skip = null} = {}) {
    const list = (links || []).filter(lw => !skip || !skip.has(lw));
    if (!list.length) return "";
    const chips = list.map(lw => {
      const m = lookupMeanSync(lw);
      return `<span class="dmemo-chip" data-msay="${esc(lw)}" title="点读音"><b>${esc(lw)}</b>${m ? `<span class="dmemo-cm"> ${esc(m)}</span>` : `<span class="dmemo-cm" data-memo-mean="${esc(lw)}"></span>`}</span>`;
    }).join("");
    const rels = showRel ? list.map(lw => {
      const lm = Memo.get(lw);
      if (!lm || !lm.t) return "";
      return `<details class="dmemo-rel"><summary>展开 ${esc(lw)} 的记法</summary><div class="dmemo-rel-body">${memoTextHTML(lm.t)}</div></details>`;
    }).join("") : "";
    return `<div class="dmemo-chips">${chips}</div>${rels}`;
  }
  function memoHTML(x, opt = {}) {
    if (opt.hideMemo) return "";
    const word = x.word, past = !!opt.past, covered = !!opt.covered, m = Memo.get(word);
    if (!past && !covered && D?.memoEdit?.word === word) return memoEditorHTML(D.memoEdit, "drill");
    if (m) {
      const covAttrs = covered ? ` data-recall-cover="reveal" role="button" tabindex="0" aria-label="点击显示我的记法"` : "";
      return `<div class="dmemo${covered ? " recall-cover" : ""}"${covAttrs}><div class="dmemo-hd"><span>${icon("edit")} 我的记法</span>${past || covered ? "" : `<button type="button" class="dmemo-btn" data-memo-open="${esc(word)}">编辑</button>`}</div>
        ${m.t ? `<div class="dmemo-body">${memoTextHTML(m.t)}</div>` : ""}${memoChipsHTML(m.ln)}</div>`;
    }
    if (past || covered) return "";
    return `<div class="dmemo dmemo-empty"><button type="button" class="dmemo-add" data-memo-open="${esc(word)}">${icon("edit")} 写一句自己的记法 <kbd>N</kbd></button></div>`;
  }
  function openMemoEdit(x, {link = "", src = "back"} = {}) {
    if (!D || !x) return;
    stopAuto();
    const m = Memo.get(x.word);
    const mergedLinks = Memo.normLinks([...(m?.ln || []), ...(link ? [link] : [])], x.word);
    D.memoEdit = {word: x.word, t: m?.t || "", ln: mergedLinks.join(", "), src: m?.src || src, k: x.lid || x.card?.k || ""};
    rerenderDrill();
  }
  function saveMemoEdit() {
    if (!D?.memoEdit) return;
    const ed = D.memoEdit, ta = view().querySelector?.("#memoText"), inp = view().querySelector?.("#memoLinks");
    const t = ta ? ta.value : ed.t, ln = inp ? inp.value : ed.ln;
    const saved = Memo.save(ed.word, {t, ln}, {k: ed.k, src: ed.src, at: T()});
    D.memoEdit = null;
    toast(saved ? "已保存记法" : "已清空记法");
    rerenderDrill();
  }
  function cancelMemoEdit() {
    if (!D?.memoEdit) return;
    D.memoEdit = null;
    rerenderDrill();
  }
  function rerenderDrill() {
    if (!D) return;
    if (D.rc) showRecall();
    else showCard();
  }

  /* 卡片背面：释义、记忆法、词根、例句、我的笔记、扩展词、生词出处（翻卡和答错后都用） */
  function backHTML(x, opt = {}) {
    const meaning = `${senseHTML(x.e)}${x.e.gloss ? `<div class="dnote">${x.e.prons[0].senses.length ? "" : "没有现成释义，看例句 · "}<span class="src add">补充</span> ${x.e.ph ? "例句词组释义" : "例句逐词释义"}</div>` : ""}
    ${x.e.extOf ? `<div class="dnote">书上 #${x.e.extOf.no} ${esc(x.e.extOf.word)} 的扩展词</div>` : ""}`;
    const more = `${x.e.tip ? `<div class="tip"><span class="tag ${esc(x.e.tip.type)}">${esc(x.e.tip.type)}</span>${esc(x.e.tip.text)}</div>` : ""}
    ${x.e.root ? `<div class="tip root"><span class="tag 构词">词根</span>${esc(x.e.root)}<span class="src add">补充</span></div>` : ""}
    ${cardExamples(x.e, {examples: x.examples || [], notes: x.notes, lid: x.lid, zhClass: "dzh", prefix: "study-example", study: true, active: D?.q?.x === x ? D.q.exTab : ""})}
    ${memoHTML(x, opt)}
    ${x.e.ext && x.e.ext.length ? `<div class="dext">${x.e.ext.map(y => `<div class="dextrow"><span class="tag">扩</span><b data-sayx="${esc(y.word)}">${esc(y.word)}</b>
      <span class="ipa">${esc(y.ipa)}</span><button class="spk sm" data-sayx="${esc(y.word)}" title="朗读" aria-label="朗读">${SPEAKER_SVG}</button>
      <span class="dext-mean">${y.senses.map(s => `<span class="pos">${esc(s.pos)}</span>${meanHTML(s.mean)}`).join("　")}</span></div>`).join("")}</div>` : ""}
    ${meetHTML(x)}`.trim();
    // 遮义、初学、回看及需要纠错时保留完整上下文。答对也始终保留全部释义。
    const fold = opt.compact && more && meanText(x.e) && !D.memoEdit;
    return `<div class="dback">${meaning}${fold ? `<details class="feedback-fold"${curQ().feedbackExpanded ? " open" : ""}>
      <summary>完整词卡</summary><div class="feedback-clip">${more}</div></details>` : more}</div>`;
  }
  /* vid：翻开 / 答完以后才在朗读按钮旁边放讲解视频按钮（答题前放出来就等于给了答案） */
  const wordHead = (x, vid) => `<div class="dword" data-say="1">${esc(x.word)}</div>
    <div class="dipa"><span class="ipa">${esc(ipaOf(x.e))}</span> <button class="spk" data-say="1" title="读（R）" aria-label="朗读 ${esc(x.word)}">${SPEAKER_SVG}</button>${vid ? videoOf(x) : ""} ${fl(x.nb ? x.e.freq || 0 : x.freq)}</div>`;

  const RECALL_LABEL = {independent: "想起来了", effort: "想得费劲", hinted: "提示后想起", failed: "没想起来", legacy: "旧版选择成绩", chopped: "人工斩词"};
  function nextRecall() {
    stopAll();
    if (D.rc.d !== T()) { stopCardLayout(); D.q = null; view().innerHTML = `<p class="empty">已进入新的学习日，请${btn("#/", "回首页")}重新开始；已记成绩保留。</p>`; return; }
    if (D.extraReview) {
      const records = {};
      for (const x of D.items) {
        const c = Sync.get(cardKey(x), 0);
        if (!c || c.life !== D.rc.refs[x.word] || known.has(x.word)) return startDrill("more");
        const saved = taskRecord(c.life), first = saved.first || SRS.firstToday(c, T());
        if (first) records[x.word] = {...saved, first};
        else if (!SRS.isDue(c, T())) return startDrill("more");
      }
      D.rc = Recall.restoreDaily(D.rc, records);
    } else if (D.daily) {
      const status = planStatus(), rows = status.rows.filter(row => row.life === D.rc.refs[row.word]);
      if (rows.some(row => row.waived || row.extra)) { startDrill("due"); return; }
      D.rc = Recall.restoreDaily(D.rc, Object.fromEntries(rows.filter(row => row.x).map(row => [row.word, row.record])));
    }
    let c = D.rc.current;
    if (c?.retry && c.answered) {
      D.rc = Recall.next(D.rc);
      progSave();
      c = D.rc.current;
    }
    if (!c) { D.q = null; endRecall(); return; }
    const x = D.items.find(x => x.word === c.w);
    if (D.daily && (dailyPlan().id !== D.plan.id || !Sync.get(cardKey(x), 0) || Sync.get(cardKey(x), 0).life !== D.rc.refs[x.word] || known.has(x.word))) {
      startDrill(D.sc); return;
    }
    if (!c.answered) c.hints = c.hints.filter(h => h !== "audio");
    D.memoEdit = null;
    D.clock = Date.now();
    const p = c.retry ? D.rc.active[x.word] : null;
    const kind = p ? Recall.pickRetryKind(p.step, p.lastKind, {hasMean: !!meanText(x.e),
      isPhrase: isPh(x), allowListen: allowRecapListen(), hasContext: !!contextRows(x).length,
      contextUsed: Recall.usedContext(p), seed: wordSeed(x.word + "|" + p.tries)}) : "recall";
    D.q = makeQ(x, kind);
    if (D.q.opts && D.q.opts.length < 4) D.q = makeQ(x, "recall");
    if (D.q.chunks) saveChunkDraft(D.q);
    else progSave();
    showRecall();
    if (D.q.kind === "recall" || D.q.kind === "listen" || D.q.kind === "mean" && S.autoSay) sayWord(x);
  }
  const allowRecapListen = () => S.autoSay !== false && S.quizListen !== false;
  const retryChop = '<wa-button appearance="outlined" data-chop="1" title="结束这个词的本轮回炉">斩 <kbd>S</kbd></wa-button>';
  const recallBar = (s, label) => drillBar(s.completed, s.total, {
    label, prefix: "已首答 ", pending: s.activeCount, save: D.daily,
  });
  const continueButton = '<wa-button variant="brand" data-next="1">继续 <kbd>空格</kbd></wa-button>';
  const unknownButton = '<wa-button appearance="outlined" data-opt="-1">不认识 <kbd>0</kbd></wa-button>';
  const chunkOps = q => unknownButton + `<wa-button variant="brand" data-chunk-check="1"${q.chunks.draft.selected.length ? "" : " disabled"}>检查 <kbd>↵</kbd></wa-button>`;

  function saveChunkDraft(q) {
    const {en, order, selected} = q.chunks.draft;
    const draft = {en, order: order.slice(), selected: selected.slice()};
    if (D.rc) D.rc.current.chunkDraft = draft;
    else D.st.set(q.x.word, {...D.st.get(q.x.word), chunkDraft: draft});
    progSave();
  }
  const chunkButtons = ({choices, draft}) => draft.selected.map(i =>
    `<button type="button" class="qchunk" data-chunk="${i}" aria-label="退回 ${esc(choices[i])}">${esc(choices[i])}</button>`).join("");
  function chunkPrompt(q, done) {
    const {row, choices, draft} = q.chunks;
    const [before, target, after] = ContextQuiz.splitSentence(row.en, row.form);
    const sentence = `<div class="qsent chunk-sentence"><span lang="en">${esc(before)}<mark>${esc(target)}</mark>${esc(after)}</span></div>`;
    if (done) return sentence;
    return sentence + `<div class="chunk-answer" role="group" aria-label="作答区，按中文语序点选词块">${chunkButtons(q.chunks)}</div>
      <div class="chunk-pool" role="group" aria-label="候选词块">${draft.order.map(i => {
        const used = draft.selected.includes(i);
        return `<button type="button" class="qchunk" data-chunk="${i}"${used ? ' disabled aria-hidden="true"' : ""}>${esc(choices[i])}</button>`;
      }).join("")}</div>`;
  }
  function chunkFeedback(q) {
    const {row, choices, draft} = q.chunks, {ok, distractors} = q.chunkResult;
    const start = row.chunks.slice(0, row.target).join("").length;
    const end = start + row.chunks[row.target].length;
    return `<div class="chunk-feedback">
      ${!ok && q.pick !== -1 ? `<p class="note">你的排序：${draft.selected.map(i => esc(choices[i])).join(" · ")}</p>` : ""}
      <div class="dzh">${esc(row.zh.slice(0, start))}<mark>${esc(row.zh.slice(start, end))}</mark>${esc(row.zh.slice(end))}</div>
      <p class="note"><b>${esc(row.form)}</b> 在本句中是「${esc(row.sense)}」。</p>
      ${distractors.map(d => `<p class="note chunk-distractor"><b>「${esc(d.text)}」</b>：${esc(d.hint)}</p>`).join("")}
    </div>`;
  }
  function changeChunk(q, id, fromKeyboard = false) {
    const draft = q.chunks.draft, used = draft.selected.includes(id);
    if (!ContextQuiz.toggle(q.chunks, id)) return;
    const root = view();
    const answer = root.querySelector(".chunk-answer");
    answer.innerHTML = chunkButtons(q.chunks);
    const option = root.querySelector(`.chunk-pool [data-chunk="${id}"]`);
    option.disabled = !used;
    if (used) option.removeAttribute("aria-hidden");
    else option.setAttribute("aria-hidden", "true");
    const check = root.querySelector("[data-chunk-check]");
    check.toggleAttribute("disabled", !draft.selected.length);
    if (fromKeyboard) {
      const focus = used ? option : root.querySelector(".chunk-pool .qchunk:not(:disabled)") || check;
      focus.focus({preventScroll: true});
    }
    saveChunkDraft(q);
  }
  function submitChunk(q, unknown = false) {
    if (q.state !== "ask" || (!unknown && !q.chunks.draft.selected.length)) return;
    if (D.rc) answerRetry(unknown ? -1 : 0);
    else answer(unknown ? -1 : 0);
  }
  function chunkClick(q, t, fromKeyboard) {
    if (!q.chunks) return false;
    if (D.back || q.state !== "ask") return false;
    const block = t.closest("[data-chunk]");
    if (block) { changeChunk(q, +block.dataset.chunk, fromKeyboard); return true; }
    const opt = t.closest("[data-opt]");
    if (t.closest("[data-chunk-check]") || opt?.dataset.opt === "-1") {
      submitChunk(q, !!opt); return true;
    }
    return false;
  }
  const recallRateKeys = ["independent", "effort", "failed"];
  const hasThreeRatings = c => !c.choiceWrong && !c.hints.length;
  function showRecall() {
    const q = D.rc.current, x = D.q.x, s = Recall.summary(D.rc);
    const retry = D.rc.active[x.word] || D.rc.retry[x.word];
    const step = q.retry ? `回炉 第 ${Math.min(D.rc.stepsRequired, D.q.step ?? (retry?.step || 0) + 1)}/${D.rc.stepsRequired} 步` : "";
    const verdict = q.answered ? `<p class="recall-verdict">${D.rc.retry[x.word]?.stubborn ? "列入今日顽固词" : RECALL_LABEL[q.answered]}</p>` : "";
    if (D.q.kind !== "recall") {
      const card = D.q;
      renderQuiz(card, {bar: recallBar(s, step), meta: questionMeta(card, questionSource(x), step),
        ops: q.answered ? continueButton : (card.chunks ? chunkOps(card) : unknownButton) + retryChop});
      return;
    }
    // 沿用原词卡，英文例句保持明文，中文答案区（含译文）一次遮盖；视频入口揭晓后再显示，稳定保留三个评分按钮。
    const open = !!(q.revealed || q.answered);
    const head = `${wordHead(x, open)}${backHTML(x, {covered: !open})}`;
    const kindLabel = D.daily ? REVIEW_LABELS[D.mk[x.word]] || "" : "";
    const rate = (r, variant) => {
      const key = hasThreeRatings(q) ? recallRateKeys.indexOf(r) + 1 : 0;
      return `<wa-button variant="${variant}" data-recall-rate="${r}"${key ? ` aria-keyshortcuts="${key}"` : ""}>${RECALL_LABEL[r]}${key ? ` <kbd>${key}</kbd>` : ""}</wa-button>`;
    };
    const controls = q.answered ? verdict + continueButton : open
      ? `<div class="recall-ratings">${q.choiceWrong ? "" : q.hints.length ? rate("hinted", "warning") : rate("independent", "success") + rate("effort", "brand")}${rate("failed", "danger")}</div>`
      : `<wa-button variant="brand" data-recall-reveal="1">揭晓 <kbd>空格</kbd></wa-button>${q.retry ? retryChop : chopBtn(x)}`;
    renderPractice({bar: recallBar(s, step || kindLabel), mode: "recall flipped", locked: !open, content: head, ops: controls});
  }
  function revealRecall() {
    if (!D.rc.current || D.rc.current.answered) return;
    D.rc.current.revealed = true; stopAll(); progSave(); showRecall();
  }
  function chopRecall() {
    const q = D.rc.current, x = D.q.x, c = Sync.get(cardKey(x), 0);
    if (D.rc.d !== T()) { nextRecall(); return; }
    if (!q || q.answered || !c || c.life !== D.rc.refs[x.word] || known.has(x.word)) return;
    if (q.retry) {
      q.answered = "chopped";
      D.rc = Recall.next(D.rc);
      progSave(retryPairs(x, c));
      nextRecall();
      return;
    }
    const record = taskRecord(c.life);
    if (D.daily && (record.first || SRS.firstToday(c, T()))) return nextRecall();
    if (D.daily && (dailyPlan().id !== D.plan.id || D.extraReview && !SRS.isDue(c, T()))) return startDrill(D.sc);
    const u = SRS.chop(c, T(), x.word, S.examDate), pairs = [[cardKey(x), u]];
    D.rc.first[x.word] ||= {result: "chopped", hints: q.hints}; q.answered = "chopped";
    pairs.push([SRS.taskKey(T(), c.life), {...record, d: T(), life: c.life, word: x.word, first: record.first || {result: "chopped", hints: q.hints, at: Date.now(),
      ...(D.extraReview ? {task: "more", planned: false, kind: D.mk[x.word]} : {})}}]);
    if (D.sc === "today" && !D.practice && nightRecord().v !== 2) {
      const nr = nightRecord(); pairs.push([nightKey(), {...nr, finished: false, skipped: false, items: {...nr.items, [c.life]: {word: x.word, first: "chopped"}}}]);
    }
    progSave(pairs); next();
  }
  function recallClick(t) {
    const q = D.rc.current;
    const op = t.closest("[data-opt]");
    if (op && D.q.opts) { answerRetry(+op.dataset.opt); return; }
    if (t.closest("[data-next]")) { if (q.answered) next(); return; }
    // 揭晓和评分后共用同一套播放处理，扩展词也按自己的词匹配音频。
    const sx = t.closest("[data-sayx]");
    if (sx) { sayWord(D.q.x, sx.dataset.sayx); return; }
    if (q.revealed || q.answered) {
      const sent = t.closest("[data-sent]");
      if (sent) { saySent(D.q.x, sent.dataset.sent, sent); return; }
      if (t.closest("[data-say]")) { sayWord(D.q.x); return; }
    }
    if (q.answered) return;
    if (t.closest("[data-recall-reveal]")) { revealRecall(); return; }
    const covered = t.closest("[data-recall-cover]");
    if (covered) { revealRecall(); return; }
    if (t.closest("[data-say]")) { sayWord(D.q.x); return; }
    const rating = t.closest("[data-recall-rate]"); if (rating) { answerRecall(rating.dataset.recallRate); return; }
    if (t.closest("[data-chop]")) { chopRecall(); return; }
    const sentence = t.closest("[data-sent]");
    if (sentence) { saySent(D.q.x, sentence.dataset.sent, sentence); return; }
  }
  function retryPairs(x, c) {
    if (!c) return [];
    const {retryProgress, ...record} = taskRecord(c.life);
    if (record.retry) return [];
    const at = Date.now(), terminal = D.rc.retry[x.word], p = D.rc.active[x.word];
    return [[SRS.taskKey(T(), c.life), {...record, d: T(), word: x.word, life: c.life, retryWanted: true,
      ...(terminal ? {retry: {...terminal, at}} : {retryProgress: {step: p.step, tries: p.tries, lastKind: p.lastKind,
        ...(Recall.usedContext(p) ? {contextUsed: true} : {}), at}})}]];
  }
  function answerRetry(pick, recalled = false) {
    if (D.rc.d !== T()) { nextRecall(); return; }
    const q = D.q, x = q.x, current = D.rc.current, c = Sync.get(cardKey(x), 0);
    if (!current?.retry || current.answered) return;
    if (D.daily && dailyPlan().id !== D.plan.id || x.card && (c?.life !== D.rc.refs[x.word] || known.has(x.word))) { startDrill(D.sc); return; }
    const saved = c && taskRecord(c.life), progress = D.rc.active[x.word], remote = saved?.retryProgress;
    if (saved?.retry || Recall.retryAhead(remote, progress) || q.chunks && Recall.usedContext(remote) && !Recall.usedContext(progress)) {
      D.rc = Recall.restoreDaily(D.rc, {[x.word]: saved});
      nextRecall();
      return;
    }
    if (q.chunks) q.chunkResult = ContextQuiz.grade(q.chunks, pick === -1);
    const ok = q.chunks ? q.chunkResult.ok : q.kind === "recall" ? recalled : pick === q.ans;
    q.step = progress.step + 1;
    q.pick = pick;
    q.conf = !ok && q.tags?.[pick] ? {tag: q.tags[pick], e: q.es[pick]} : null;
    D.rc = Recall.answerRetry(D.rc, ok, q.kind);
    q.state = "done";
    stopAll();
    const pairs = retryPairs(x, c);
    if (q.chunks) {
      const pair = [contextKey(x), q.chunks.row.en];
      if (D.save) pairs.push(pair);
      else Sync.set(...pair);
    }
    progSave(pairs);
    showRecall();
    sayReverseAnswer(q);
    if (q.chunks) view().querySelector(".qverdict")?.focus({preventScroll: true});
  }
  function answerRecall(result) {
    if (D.rc.d !== T()) { nextRecall(); return; }
    if (D.rc.current?.answered || !D.rc.current?.revealed) return;
    if (D.rc.current.retry) { answerRetry(-1, Recall.independent(result)); return; }
    const q = D.rc.current, x = D.q.x, key = cardKey(x), c = Sync.get(key, 0), pairs = [];
    if (D.daily && dailyPlan().id !== D.plan.id) { startDrill(D.sc); return; }
    if (x.card && (!c || c.life !== D.rc.refs[x.word] || known.has(x.word))) { startDrill(D.sc); return; }
    const id = c ? SRS.dailyAttempt(T(), c.life) : `${D.rc.id}:${x.word}:first`;
    const savedTask = c ? taskRecord(c.life) : {}, at = Date.now();
    let schedule = null, taskKind = "free";
    // 断点比卡片旧（例如另一端已完成同一题）时，以已落盘的首次结果为准，不能只跳过计数却显示新成绩。
    const recorded = savedTask.first || (c && SRS.firstToday(c, T())) || c?.recall?.results?.[id];
    if (D.extraReview && !recorded && !SRS.isDue(c, T())) return startDrill(D.sc);
    if (recorded) { q.hints = recorded.hints || []; q.choiceWrong = recorded.result === "failed"; result = recorded.result; }
    D.rc = Recall.answer(D.rc, result); result = D.rc.current.answered;
    if (!recorded && c && c.life === D.rc.refs[x.word] && !known.has(x.word)) {
      const next = SRS.rateRecall(c, result, T(), {id, at, hints: q.hints, key: x.word, exam: S.examDate});
      if (next !== c) {
        const lg = {...logOf(T())}, r = SRS.recallGrade(result);
        lg.dailyBase ||= JSON.parse(JSON.stringify({g: lg.g || 0, m: lg.m || 0, f: lg.f || 0, dv: lg.dv || 0, mv: lg.mv || 0, recall: lg.recall || {}, tasks: lg.tasks || {}}));
        lg[r] = (lg[r] || 0) + 1;
        if (SRS.isDue(c, T())) lg.dv = (lg.dv || 0) + 1;
        if (SRS.isMust(c, T())) lg.mv = (lg.mv || 0) + 1;
        lg.recall = {...lg.recall, [result]: (lg.recall?.[result] || 0) + 1};
        const task = D.daily ? D.sc : D.sc === "today" && !D.practice ? "evening" : "free";
        taskKind = task;
        const oldTask = lg.tasks?.[task] || {};
        lg.tasks = {...lg.tasks, [task]: {...oldTask, [result]: (oldTask[result] || 0) + 1}};
        const sec = Math.max(3, Math.min(90, Math.round((at - (D.clock || at)) / 1000)));
        lg.revTime = {n: (lg.revTime?.n || 0) + 1, sec: (lg.revTime?.sec || 0) + sec};
        pairs.push([key, next], ["log:" + T(), lg]); x.card = next;
        schedule = recallSchedule(next);
      }
    }
    if (c && c.life === D.rc.refs[x.word] && !known.has(x.word)) {
      const first = savedTask.first || (recorded ? {...recorded, at: recorded.at || 0} : {result, hints: q.hints, at, due: SRS.isDue(c, T()), must: SRS.isMust(c, T()), task: taskKind, planned: D.daily && !D.extraReview, kind: D.mk?.[x.word], counted: !!schedule, ...(schedule ? {schedule} : {})});
      const wanted = D.rc.queue.some(entry => entry.w === x.word && entry.retry);
      pairs.push([SRS.taskKey(T(), c.life), {...savedTask, d: T(), life: c.life, word: x.word, first,
        retryWanted: !!(savedTask.retryWanted || wanted)}]);
    }
    if (D.sc === "today" && !D.practice && nightRecord().v !== 2 && c && c.life === D.rc.refs[x.word] && !known.has(x.word)) {
      const nr = nightRecord(), old = nr.items[c.life] || {};
      pairs.push([nightKey(), {...nr, skipped: false, finished: false, items: {...nr.items, [c.life]: {...old, word: x.word, ...(q.retry ? {retry: result} : {first: result, hints: q.hints})}}}]);
    }
    D.q.state = "done"; progSave(pairs); next();
  }
  function endRecall(refreshOnly = false) {
    stopCardLayout();
    const s = Recall.summary(D.rc), pairs = [];
    if (D.sc === "today" && !D.practice && nightRecord().v !== 2) pairs.push([nightKey(), {...nightRecord(), finished: true, skipped: false}]);
    if (D.save && !refreshOnly) Sync.setMany([...pairs, [progKey(D.progressScope), 0]]);
    const tally = s.independent + s.effort + s.hinted + s.failed ? `<div class="tally round-tally" role="group" aria-label="本轮首次作答">
      <span class="g"><b>${s.independent + s.effort}</b>独立想起</span>
      <span class="m"><b>${s.hinted}</b>提示后想起</span>
      <span class="f"><b>${s.failed}</b>未想起</span></div>` : "";
    const progress = [
      s.total ? `本轮首答 ${s.completed} / ${s.total} 词` : "",
      s.legacy ? `旧版成绩 ${s.legacy} 词` : "",
      s.chopped ? `已斩 ${s.chopped} 词` : ""
    ].filter(Boolean).join(" · ");
    function renderResult(title, remainingText, actions, details, detailsLabel = "练习详情") {
      const status = [progress, remainingText].filter(Boolean).join(" · ");
      view().innerHTML = `<section class="drill end recall-end" aria-labelledby="roundTitle">
        <div class="round-overview"><div class="round-heading">
          <h1 id="roundTitle">${s.completed ? '<span class="round-check" aria-hidden="true">✓</span>' : ""}${title}</h1>
          ${status ? `<p class="round-progress">${status}</p>` : ""}</div>${tally}</div>
        <div class="round-toolbar"><div class="ops">${actions}</div>
          ${details ? `<button class="round-toggle" aria-expanded="false" aria-controls="roundDetails">${detailsLabel}</button>` : ""}</div>
        ${details ? `<div class="round-details" id="roundDetails" hidden>${details}</div>` : ""}</section>`;
    }
    const hasMoreNew = pendingNewWords().length > 0;
    const st = D.daily ? planStatus(true) : null;
    const more = st?.todo || 0, follow = st && followUp(st, hasMoreNew);
    const dailyResults = D.daily ? planResults(st) : null;
    const types = D.mk ? MK.map(([kind, label]) => {
      const words = D.rc.w.filter(w => D.mk[w] === kind); if (!words.length) return "";
      const records = words.map(w => D.rc.first[w]);
      return `<li><b>${label} ${words.length}</b>：独立 ${records.filter(r => Recall.independent(r?.result)).length} · 提示 ${records.filter(r => r?.result === "hinted").length} · 未想起 ${records.filter(r => r?.result === "failed").length}${records.some(r => r?.result === "legacy") ? "（含旧版成绩）" : ""}</li>`;
    }).join("") : "";
    const nextToNew = D.daily && !st.reviewTodo && st.newTodo > 0;
    const nextAction = more ? `<wa-button size="medium" variant="brand" id="nextRound">${nextToNew ? "学今日新词" : "继续今日计划"}</wa-button>`
      : follow?.actions || "";
    const stubborn = [...new Set([...s.stubborn, ...Sync.entries("task:" + T() + ":")
      .filter(([, r]) => r?.retry?.stubborn && r.word).map(([, r]) => r.word)])];
    const detail = [
      s.strengthen.length ? `<p><b>本轮待巩固（${s.strengthen.length}）</b><br>${s.strengthen.map(esc).join("、")}</p>` : "",
      s.effort ? `<p>独立想起的词中，有 ${s.effort} 个想得较慢。</p>` : "",
      D.rc.added ? `<p><b>回炉通过 ${s.retrySuccess} 词</b></p>` : "",
      types ? `<ul class="ktally">${types}</ul>` : "",
      dailyResults ? `<p><b>今日首次作答</b><br>独立想起 ${dailyResults.independent} · 提示后想起 ${dailyResults.hinted} · 未想起 ${dailyResults.failed}<br>待巩固 ${dailyResults.strengthen.length} · 已达到掌握标准 ${dailyResults.mastered} · 尚在积累证据 ${dailyResults.accumulating}</p>` : ""
    ].join("");
    const title = D.extraReview ? "本轮加练完成" : D.daily && !more ? "今日计划已完成" : s.total ? "本轮练习完成" : "暂无待做词";
    const remainingText = nextToNew ? `计划内复习已完成 · 今日还有 ${st.newTodo} 个新词` : more ? `今日还剩 ${more} 词` : follow?.note || (D.extraReview ? "今日到期复习已完成" : "");
    const actions = `${nextAction}${s.total ? btn("#/list/recap", "回顾今日单词", nextAction ? undefined : 'variant="brand"', "medium") : ""}${btn("#/", "回首页", nextAction || s.total ? undefined : 'variant="brand"', "medium")}`;
    const mastery = s.total ? `本轮已搞会 ${s.mastered}/${s.total} 词` : "";
    const weak = stubborn.length ? `今日顽固词 ${stubborn.length} 个` : "";
    renderResult(title, [mastery, weak, remainingText].filter(Boolean).join(" · "), actions,
      (weak ? `<p><b>今日顽固词</b><br>${stubborn.map(esc).join("、")}</p>` : "") + detail +
      '<a class="round-free" href="#/drill">自由抽查</a>', detail || weak ? "练习详情" : "更多选项");
  }

  /* 正在看的那一题：回看时是历史里的，否则是当前题 */
  const curQ = () => (D.back ? D.hist[D.hist.length - D.back] : D.q);
  const RESULT = {g: "✓ 记得", m: "≈ 模糊", f: "✗ 忘了"};
  const RUBRIC = `<details class="rubric"><summary>评分说明</summary>忘了 = 主要意思想不起来或想错｜模糊 = 想了一会儿才想起，或只记得主要意思｜记得 = 很快想起主要意思（次要意思不要求）</details>`;
  /* ---------- 学习新词的词群速览：点「群」或按 M，打开和课文页一样的浮层（本群书上导图 + 词表），默认收起 ----------
     显示当前这个词所在的那一群；当前词高亮，已过关打 ✓。题目没答完（选择题没作答、翻卡没翻开）时释义全遮住，点了只读音，免得泄露答案 */
  const lpMasked = q => !D.back && q.kind !== "study" && (q.kind === "flip" ? !q.flipped : q.state === "ask");
  function lpSrc() {
    const q = curQ(), x = q.x, g = x.grp, k = g.entries.findIndex(e => e.word === x.word);
    const rows = g.entries.map(e => {
      const here = e.word === x.word, ok = !here && (D.done.has(e.word) || !!Sync.get("srs:" + e.word, 0));
      const mark = here ? `<span class="pkhere">▸ ${q.kind === "study" ? "正在学" : "正在考"}</span>` : ok ? `<span class="pkok">✓</span>` : "";
      return peekRow(e, here ? " here" : "", mark, false);
    }).join("");
    return {g, map: x.map, rows, tab: ` · 第 ${k + 1}/${g.entries.length} 个`, masked: lpMasked(q), say: w => sayWord(x, w)};
  }
  const lpToggle = () => (peekOpen() ? closePeek() : openPeek(lpSrc()));
  const meetChoices = new WeakMap();   // 同一张卡揭晓或评分重绘后仍保留手动展开状态
  let stopMeetLayout;
  const stopCardLayout = () => stopMeetLayout?.();
  function watchMeetLayout() {
    const toggle = view().querySelector(".meet-toggle");
    if (!toggle || toggle.closest(".quiz")) return;
    const question = curQ(), title = toggle.previousElementSibling, example = $("#meet-example");
    const card = toggle.closest(".dcard"), drill = card.parentElement;
    const bar = drill.querySelector(".dbar"), actions = drill.querySelector(".dops"), header = $(".top");
    const viewport = window.visualViewport;
    function showExample(open) {
      example.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
    }
    function fit() {
      if (!card.isConnected || view().hidden) return;
      // 以完整例句的高度判断。操作栏可能吸底，测量它在正常文档流中的占用。
      example.hidden = false;
      const controls = actions.getBoundingClientRect().height + parseFloat(getComputedStyle(actions).marginTop);
      const content = card.getBoundingClientRect().bottom - drill.getBoundingClientRect().top + controls;
      const insets = header.offsetHeight + parseFloat(getComputedStyle(drill.closest(".wrap")).paddingTop) + parseFloat(getComputedStyle(actions).bottom);
      const crowded = Math.ceil(content + insets) > (viewport?.height ?? window.innerHeight);
      toggle.hidden = !crowded;
      title.hidden = crowded;
      showExample(!crowded || meetChoices.get(question) === true || example.contains(document.activeElement));
    }
    toggle.addEventListener("click", () => {
      const open = example.hidden;
      meetChoices.set(question, open);
      showExample(open);
    });
    const events = new AbortController();
    window.addEventListener("resize", fit, {signal: events.signal});
    viewport?.addEventListener("resize", fit, {signal: events.signal});
    const observer = new ResizeObserver(fit);
    for (const element of [card, bar, actions]) observer.observe(element);
    stopMeetLayout = () => { observer.disconnect(); events.abort(); stopMeetLayout = null; };
    fit();
  }
  // 原生 details 保留键盘操作和内容节点。动画中反向点击从当前高度接着走。
  function bindFeedback(fold, question) {
    const clip = fold.querySelector(".feedback-clip");
    let animation;
    fold.querySelector("summary").onclick = event => {
      event.preventDefault();
      stopAuto();
      const open = animation ? !question.feedbackExpanded : !fold.open;
      question.feedbackExpanded = open;
      const from = fold.open ? clip.getBoundingClientRect().height : 0;
      animation?.cancel();
      animation = null;
      if (!clip.animate || matchMedia("(prefers-reduced-motion: reduce)").matches) {
        fold.open = open;
        return;
      }
      fold.open = true;
      const to = open ? clip.scrollHeight : 0;
      animation = clip.animate([{height: from + "px"}, {height: to + "px"}],
        {duration: 240, easing: "cubic-bezier(.22,.65,.32,1)"});
      animation.onfinish = () => { fold.open = open; animation = null; };
    };
  }

  // 所有练习入口共用骨架。换题回到题首，同题展开、编辑不重置阅读位置。
  function renderPractice({bar, mode, content, ops, tools = "", locked = false}) {
    stopCardLayout();
    const question = curQ();
    view().innerHTML = `<div class="drill${mode ? " " + mode : ""}" data-kind="${question.kind}">${bar}${tools}<div class="dcard${locked ? " locked" : ""}">${content}</div><div class="dops">${ops}</div></div>`;
    if (D.shown !== question || (D.waiting && question.state === "done")) scrollBack(0, D.hash);
    D.shown = question;
    D.waiting = question.state === "ask";
    const fold = view().querySelector(".feedback-fold");
    if (fold) bindFeedback(fold, question);
    if (locked) {
      for (const el of view().querySelectorAll(".recall.flipped :is(.dsense,.dext-mean,.dnote,.tip,.dzh)")) {
        el.classList.add("recall-cover");
        el.dataset.recallCover = "reveal";
        el.setAttribute("role", "button"); el.tabIndex = 0;
        el.setAttribute("aria-label", "点击显示释义和参考");
      }
    } else {
      focusMemoInput(); hydrateMemoMeans();
    }
    watchMeetLayout();
    if (D.learn && peekOpen()) openPeek(lpSrc());
  }

  const questionSource = x => x.nb ? vocabMeta(x) : `${lesTitle(x.lid)} · 词群 ${x.grp.no}<span class="group-name"> ${esc(x.grp.title)}</span>`;
  function questionMeta(q, source, stage = "", note = "") {
    return `<div class="dmeta"><b class="qk">${KIND_NAME[q.kind]}</b>${stage ? `<span class="stage">${stage}</span>` : ""}${note}<span class="qsource">${source}</span></div>`;
  }
  function clozePrompt(q, filled) {
    const sentence = `<div class="qsent" lang="en">${filled ? q.cloze.filled : q.cloze.html}</div>`;
    if (filled) {
      const forms = q.cloze.forms.filter(form => form !== q.x.word);
      return sentence + `<div class="dzh">${esc(q.cloze.zh)}</div>` +
        (forms.length ? `<p class="note">本句词形：${forms.map(esc).join("、")} · 原形：${esc(q.x.word)}</p>` : "");
    }
    return sentence + (D.practice === "context" ? '<div class="context-help"><button data-context-study="1">学习例句</button><span>计为使用帮助</span></div>' : "");
  }
  function quizPrompt(q) {
    const x = q.x;
    if (q.chunks) return chunkPrompt(q, false);
    const listen = `<button class="replay" type="button" data-say="1" title="再听一遍（R）">${SPEAKER_SVG} 再听一遍<kbd>R</kbd></button>`;
    const meaning = `<div class="qmean">${esc(meanText(x.e))}</div>`;
    if (q.kind === "spell") return meaning + `<div class="spellbox"><input id="spell" aria-label="输入英文拼写" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="done" placeholder="${esc(x.word[0] + " _".repeat(Math.max(0, x.word.length - 1)))}"></div>${listen}`;
    const prompt = q.kind === "mean" ? wordHead(x, false) : q.kind === "listen" ? listen : q.kind === "reverse" ? meaning :
      clozePrompt(q, q.contextStudy) + (q.contextStudy ? wordHead(x, true) : "");
    return prompt + `<div class="qopts">${q.opts.map((o, i) => `<button class="qopt" data-opt="${i}"><kbd>${i + 1}</kbd><span>${esc(o)}</span></button>`).join("")}</div>`
      + (q.contextStudy ? backHTML(x) : "");
  }

  // 展示依据实际对错。选对但耗时长、看过提示都可能记为模糊，拼写差一字母则仍需纠错。
  function quizCorrect(q) {
    if (q.chunks) return q.chunkResult.ok;
    if (q.opts && q.pick != null) return q.pick === q.ans;
    return q.r === "g";  // 拼写或刷新后恢复的快刷反馈
  }
  function quizVerdict(q, ok) {
    if (q.conf) return confHTML(q.x, q.conf);
    if (D.rc) {
      const retry = D.rc.retry[q.x.word];
      if (retry?.stubborn) return "已达 3 次上限，列入今日顽固词";
      if (retry?.passed) return "✓ 本轮已记住";
      if (ok) return "✓ 第 1/2 步通过，稍后再确认";
      return q.pick === -1 ? "✗ 不认识，再看一遍词卡" : "✗ 答错了，再记一下";
    }
    if (q.kind === "spell") return ok ? "✓ 拼对了" : `${q.input ? `你写的：<s>${esc(q.input)}</s>` : "没写"}${q.r === "m" ? " · 差一个字母，算模糊" : ""}`;
    if (!ok) return D.recap ? "看一下释义" : q.pick === -1 ? "✗ 不认识" : "✗ 答错了";
    if (q.r === "m") return q.contextStudy ? "✓ 使用完整例句帮助后完成" : "✓ 答对了，但想得有点久（记为模糊）";
    return "✓ 答对了";
  }
  function quizFeedback(q, ok, past) {
    const x = q.x;
    const verdict = `<div class="qverdict ${ok ? "ok" : "bad"}" role="status" tabindex="-1">${quizVerdict(q, ok)}</div>`;
    const missed = !ok && !q.conf && q.opts && q.pick >= 0 ? `<p class="note missed">你选了 ${esc(q.opts[q.pick])}</p>` : "";
    const context = q.chunks ? chunkPrompt(q, true) + chunkFeedback(q) : q.cloze ? clozePrompt(q, true) : "";
    const confPrompt = q.conf && !D.rc && !past && D.memoEdit?.word !== x.word
      ? `<div class="dmemo-conf"><span>记一下怎么区分 <b>${esc(x.word)}</b> 和 <b>${esc(q.conf.e.word)}</b>？</span><button type="button" class="dmemo-btn" data-memo-open="${esc(x.word)}" data-memo-link="${esc(q.conf.e.word)}" data-memo-src="confuse">${icon("edit")} 写区分记法</button></div>` : "";
    const revisit = D.book && !ok ? `<div class="book-correction"><span>${bookState(D.book)?.missed[x.word] > 1 ? "已记下，今晚再看" : "轮末再试一次"}</span>
      <button data-book-map="1">${icon("book")} 回看词群导图</button></div>` : "";
    return verdict + missed + revisit + context + wordHead(x, !D.recap) + (q.conf ? cmpHTML(q.conf.e) : "") + confPrompt
      + backHTML(x, {past: past || D.recap, compact: ok && !past});
  }
  function renderQuiz(q, {bar, meta, ops, past = false}) {
    const done = q.state === "done", ok = done && quizCorrect(q);
    const mode = "quiz" + (D.rc ? " recall" : D.recap ? " recap-drill" : "") + (done ? ok ? " right" : " wrong" : "") + (past ? " past" : "");
    renderPractice({bar, mode, locked: !done && !q.contextStudy, ops,
      content: meta + (done ? quizFeedback(q, ok, past) : quizPrompt(q))});
  }
  function showCard() {
    if (D.rc) { showRecall(); return; }
    const past = D.back > 0, q = curQ(), x = q.x, c = x.card, total = D.items.length;
    const retry = !past && q.state === "ask" && (D.learn ? (D.st.get(x.word) || {}).err : D.rated.has(x.word));
    const stage = D.book ? "" : D.learn && !past ? (q.kind === "study" ? "先看一遍" : `第 ${(q.lst || 0) + 1}/${D.stages} 关`) : "";
    const restart = D.save && !D.dailyNew && !D.extraNew && (D.passed || D.rated.size || [...D.st.values()].some(s => s.seen)) ? `<button class="drestart" data-restart="1" title="清掉这一轮的进度，从头再来">从头再来</button>` : "";
    pop.style.display = "none";
    const bar = drillBar(D.passed, total, {prefix: D.book ? "已抽查 " : D.learn ? "过关 " : "", restart, save: D.book || D.dailyNew || D.extraNew});
    const note = past ? `<b class="pastk">回看 · 上 ${D.back} 个 ${q.chopped ? "已斩" : RESULT[q.r] || ""}</b>` :
      retry ? '<b class="again">再来一次</b>' : !c && !D.learn ? '<span>未记为学过</span>' : "";
    const meta = questionMeta(q, questionSource(x), stage, note);
    const prevBtn = D.back < D.hist.length ? `<wa-button appearance="outlined" data-prev="1" title="回看上一个词">← 上一个</wa-button>` : "";
    const pastOps = `${prevBtn}<wa-button variant="brand" data-fwd="1">${D.back > 1 ? "下一个 →" : "回到当前 →"} <kbd>空格</kbd></wa-button>`;
    if (q.kind === "study") {                        // 学习新词的词卡：全部摊开，看完再考
      renderPractice({bar, mode: past ? "flipped past" : "flipped", content: meta + wordHead(x, true) + backHTML(x, {past}),
        ops: past ? pastOps : prevBtn + '<wa-button variant="brand" data-studied="1">继续 <kbd>空格</kbd></wa-button>'});
      if (!past) q.t0 = Date.now();
      if (!past && !q.said) { q.said = true; studySay(q); }
      return;
    }
    if (q.kind === "flip" || (past && q.state !== "done")) {   // 翻卡；回看时没作答就斩掉的题也按翻卡样子展示
      const open = q.flipped || past;
      const ops = past ? pastOps : q.flipped
        ? `${prevBtn}<wa-button variant="danger" data-rate="f">忘了 <kbd>1</kbd></wa-button><wa-button variant="warning" data-rate="m">模糊 <kbd>2</kbd></wa-button>
           <wa-button variant="success" data-rate="g">记得 <kbd>3</kbd></wa-button>${chopBtn(x)}`
        : `${prevBtn}<wa-button variant="brand" class="flip" data-flip="1">翻开 <kbd>空格</kbd></wa-button>${chopBtn(x)}`;
      renderPractice({bar, mode: past ? "flipped past" : open ? "flipped" : "", locked: !open, ops,
        content: meta + wordHead(x, open) + (open ? backHTML(x, {past}) + (past ? "" : RUBRIC) : "")});
      if (!past && !q.flipped && !q.said) { q.said = true; if (S.autoSay) sayWord(x); }
      return;
    }
    const done = q.state === "done";
    const ops = past ? pastOps : done ? prevBtn + continueButton
      : q.kind === "spell" ? `${prevBtn}<wa-button appearance="outlined" data-opt="-1">不会 <kbd>Esc</kbd></wa-button><wa-button variant="brand" data-spell="1">提交 <kbd>Enter</kbd></wa-button>${chopBtn(x)}`
      : q.chunks ? chunkOps(q) : prevBtn + unknownButton + chopBtn(x);
    renderQuiz(q, {bar, meta, ops, past});
    if (!done) {
      q.t0 = Date.now();                               // 从回看回来重新计时
      if (!q.said) { q.said = true; if (q.kind === "listen" || q.kind === "spell" || (q.kind === "mean" && S.autoSay)) sayQ(q); }
      if (q.kind === "spell") $("#spell").focus();
    }
  }
  /* 学习新词的词卡：按设置读单词和当前显示的第一条例句；已经翻到别的卡就不读了 */
  function studySay(q) {
    const x = q.x;
    const ex = S.autoEx && (x.examples?.length || x.e.ex) ? () => {
      if (D?.q !== q || D.back) return;
      const showBook = q.exTab === "book" && x.e.ex;
      saySent(x, x.examples?.length && !showBook ? "added:0" : "book");
    } : undefined;
    if (S.autoSay) sayWord(x, x.word, ex); else ex?.();
  }
  // 看义选词只在提交时读正确单词，重绘反馈或恢复断点不重播。
  function sayReverseAnswer(q) {
    if (q.kind === "reverse" && S.autoSay) sayWord(q.x);
  }
  /* 读当前题的词：听音题从第一次读完（出错也算）才开始计时，之后按 R 重听不重新计时 */
  function sayQ(q) {
    if (q.kind !== "listen" || q.heard) { sayWord(q.x); return; }
    sayWord(q.x, q.x.word, () => { if (q.heard) return; q.heard = true; if (q.state === "ask") q.t0 = Date.now(); });
  }
  /* 上一个 / 往回翻到头再往前：只看不改 */
  function goBack() { if (D.back < D.hist.length) { stopAll(); D.memoEdit = null; D.back++; showCard(); } }
  function goFwd() { if (D.back > 0) { stopAll(); D.memoEdit = null; D.back--; showCard(); } }

  function dailyNewExpired() {
    const expired = (D?.dailyNew && D.plan.d !== T()) || (D?.extraNew && D.day && D.day !== T());
    if (!expired) return false;
    stopCardLayout(); D.q = null;
    view().innerHTML = `<p class="empty">已进入新的学习日，请${btn("#/", "回首页")}重新开始；已学词卡已保留。</p>`;
    return true;
  }
  function addWordClock(w, ms) {
    if (!D?.wordClock || !Number.isFinite(ms) || ms <= 0) return;
    D.wordClock.set(w, Math.min(180, (D.wordClock.get(w) || 0) + Math.min(90, ms / 1000)));
  }
  /* 作答：i 是选项序号（-1 = 不认识 / 不会）；拼写传 input */
  function answer(i, input) {
    const q = D.q; if (!q || q.state !== "ask") return;
    if (D.book) {
      const v = bookState(D.book);
      if (!v || D.bookReset !== v.reset || coveredWord(q.x.word) || (v.missed[q.x.word] || 0) !== D.st.get(q.x.word).err)
        return startBookQuiz(D.book, D.hash);
    }
    if (dailyNewExpired()) return;
    const x = q.x, ms = Date.now() - q.t0;
    addWordClock(x.word, ms);
    if (q.chunks) {
      q.pick = i;
      q.chunkResult = ContextQuiz.grade(q.chunks, i === -1);
      q.r = q.chunkResult.ok ? "g" : "f";
      stopAll();
    } else if (q.kind === "spell") { q.input = input || ""; q.r = i === -1 || !q.input.trim() ? "f" : SRS.gradeSpell(q.input, x.word); }
    else {
      q.pick = i;
      const tag = i >= 0 && i !== q.ans ? q.tags[i] : null;   // 选中易混的干扰项：算混淆，记模糊，不按忘了重来
      if (tag) { q.conf = {tag, e: q.es[i]}; q.r = D.practice ? "f" : "m"; } else q.r = SRS.gradeChoice(i === q.ans, ms, q.kind, {slow: SLOW_K[S.slowMode] ?? 1});
      if (q.contextStudy && q.r === "g") q.r = "m";
    }
    q.state = "done";                                // 答对时精简反馈，按「继续」再走
    const context = q.chunks ? [[contextKey(x), q.chunks.row.en]] : [];
    settle(x, q.r, q.kind, !!q.conf, context);
    if (q.es) noteConf(x, q);
    showCard();
    if (q.chunks) view().querySelector(".qverdict")?.focus({preventScroll: true});
    if (q.kind === "reverse") sayReverseAnswer(q);
    else if (!q.chunks && q.r !== "f" && q.kind !== "mean") sayWord(x);
    if (!q.chunks && S.autoNext && q.r === "g" && !q.conf) armAuto(q);
  }
  /* 答对后自动下一题：停 AUTO_MS 再走；期间按任意键、点页面就停在这张卡（stopAuto） */
  function armAuto(q) {
    const el = view().querySelector(".drill .qverdict");
    if (el) el.insertAdjacentHTML("beforeend", `<small class="autonext">${AUTO_MS / 1000} 秒后切题 · 轻触或按键暂停</small>`);
    q.auto = setTimeout(() => { q.auto = null; if (D && D.q === q && !D.back && location.hash === D.hash) next(); }, AUTO_MS);
  }
  function stopAuto() {
    const q = D && D.q; if (!q || !q.auto) return false;
    clearTimeout(q.auto); q.auto = null;
    // 保留提示行高度，展开词卡时释义和开关不会跳动。
    const n = view().querySelector(".autonext"); if (n) n.textContent = "自动切题已暂停";
    return true;
  }
  /* 斩：太简单了，直接升到牢记，45 天后（或考前窗口）抽查一次；算本轮过关，不计入复习次数 */
  const chopBtn = x => (x.card && !x.card.z ? `<wa-button appearance="outlined" data-chop="1" title="太简单，直接标为牢记，45 天后抽查">斩 <kbd>S</kbd></wa-button>` : "");
  function chopCur() {
    const q = D.q, x = q && q.x;
    if (D.back || !x || !x.card || (q.kind !== "flip" && q.state !== "ask")) return;
    const key = cardKey(x), c = Sync.get(key, 0); if (!c) return;
    const t = T(), u = SRS.chop(c, t, x.word, S.examDate);
    Sync.set(key, D.learn ? {...u, p: t} : u); x.card = Sync.get(key);
    q.chopped = true;
    D.res.z = (D.res.z || 0) + 1; D.passed++; D.done.add(x.word); (D.chopped = D.chopped || new Set()).add(x.word); progSave();
    D.queue = D.queue.filter(y => y.word !== x.word);
    if (D.learn && D.pending.length) D.queue.push(D.pending.shift());
    toast(`已斩 ${x.word}：${md(x.card.d)} 抽查`);
    next();
  }
  /* 学习新词：词卡看完，隔几张再考 */
  function studied() {
    const q = D.q; if (!q || q.kind !== "study" || D.back) return;
    if (dailyNewExpired()) return;
    const x = q.x, s = D.st.get(x.word) || {stage: 0, err: 0};
    addWordClock(x.word, q.t0 ? Date.now() - q.t0 : 0);
    s.seen = 1; D.st.set(x.word, s); q.state = "done";
    D.queue.shift(); reinsert(x); progSave();
    next();
  }
  /* 今日新词逐词过关：立刻建 srs 卡（生词本同词毕业保留原记录），记用时，整群都过完自动勾词群 */
  function commitNewWord(x, s = {}, pairs = []) {
    const t = T(), key = "srs:" + x.word;
    if (!Sync.get(key, 0)) {
      const v = vocabGet(x.word);
      if (v && !(v.bk && v.bk[2])) pairs.push(["vocab:" + x.word, 0]);
      const base = v && !(v.bk && v.bk[2])
        ? Object.fromEntries(Object.entries(v).filter(([k]) => ["a", "s", "d", "l", "r", "n", "v", "h", "q", "t", "z", "cf", "life", "recall", "skills", "attempts"].includes(k)))
        : SRS.freshCard(t, D.book ? `book:${x.word}:${t}:${D.bookReset}` : newId());
      let u = {...base, k: x.lid, g: x.grp.no, f: x.e.freq, o: x.e.no, p: t, pAt: Date.now(), ...(D.book ? {bookSource: D.book} : {})};
      for (const [kind, r] of Object.entries(s.skills || {})) {
        const ability = skillFor(kind);
        u = SRS.rateSkill(u, ability, r, t, {id: `${D.attemptId}:${x.word}:learn:${kind}`, key: x.word});
      }
      pairs.push([key, u]);
    }
    const sec = Math.max(8, Math.min(180, Math.round(D?.wordClock?.get(x.word) || 0)));
    if (sec > 0) {
      const lg = {...logOf(t)};
      lg.newTime = {n: (lg.newTime?.n || 0) + 1, sec: (lg.newTime?.sec || 0) + sec};
      pairs.push(["log:" + t, lg]);
    }
    const groupDone = x.grp && x.lid && x.grp.entries.every(e => e.word === x.word || known.has(e.word) || !!Sync.get("srs:" + e.word, 0));
    if (groupDone && !learnDate(x.lid, x.grp.no)) pairs.push([`learn:${x.lid}:g${x.grp.no}`, t]);
    if (pairs.length) Sync.setMany(pairs);
  }
  function rateFlip(r) {
    const q = D.q, x = q.x;
    q.r = r;
    settle(x, r, "flip");
    next();
  }
  /* 记成绩、排队：复习只记第一遍；学新词 D.stages 关都过（或错满 3 次后再对一次）才过关 */
  function settle(x, r, kind, conf = false, extra = []) {
    const ok = r !== "f" && !conf;                   // 混淆：成绩记模糊，但这一轮还要再答对一次
    if (D.book) return settleBook(x, ok, r);
    D.queue.shift();
    let pairs = [];
    if (!D.rated.has(x.word)) { D.rated.set(x.word, r); D.res[r]++; if (!D.learn) pairs = record(x, r, kind, conf); }
    if (D.learn) {
      const s = D.st.get(x.word) || {stage: 0, err: 0};
      delete s.chunkDraft;
      s.skills = {...s.skills};
      if (!s.skills[kind] && KIND_NO[kind] !== undefined && kind !== "flip") s.skills[kind] = r;
      if (ok) s.stage++; else { s.stage = 0; if (!conf) s.err++; }   // 混淆不算错次数
      D.st.set(x.word, s);
      if (ok && (s.stage >= D.stages || s.err >= 3 || kind === "flip")) { D.passed++; D.done.add(x.word); if (D.pending.length) D.queue.push(D.pending.shift()); (D.dailyNew || D.extraNew) ? commitNewWord(x, s) : learnGroupsDone(); }
      else reinsert(x);
    } else if (ok) { D.passed++; D.done.add(x.word); }
    else reinsert(x);
    progSave([...pairs, ...extra]);
  }
  /* 对比复习：混淆的词记进卡片 cf，下次出这个词的选择题固定放进干扰项；带着它答对就删掉 */
  function noteConf(x, q) {
    if (D.practice) return;                         // 专项错误不写词义混淆状态
    if (q.conf) D.cf.set(x.word, SRS.confAdd(D.cf.get(x.word), q.conf.e.word));
    const key = cardKey(x), c = Sync.get(key, 0);
    if (!c) return;
    let cf = c.cf || [];
    if (q.conf) cf = SRS.confAdd(cf, q.conf.e.word);
    else if (q.pick === q.ans) for (const e of q.es) cf = SRS.confDrop(cf, e.word);
    if (cf.join() === (c.cf || []).join()) return;
    const u = {...c, cf};
    if (!cf.length) delete u.cf;
    Sync.set(key, u); x.card = u;
  }
  const posText = e => [...SRS.posSet(meanText(e))].join("、") || "?";
  const confHTML = (x, {tag, e}) => (tag === "pos"
    ? `✗ 词性混淆：${esc(x.word)} 是 ${esc(posText(x.e))}，${esc(e.word)} 是 ${esc(posText(e))}`
    : `✗ 近义混淆：你选的 ${esc(e.word)} 是「${esc(meanText(e))}」`) + `<small>${D.practice ? "只记本专项未通过，不改变词义熟练度和排期" : "记为模糊，下次会把两个词放在一起考"}</small>`;
  const cmpHTML = e => `<div class="dcmp"><span class="tag">对比</span><b data-sayx="${esc(e.word)}">${esc(e.word)}</b>
    <span class="ipa">${esc(ipaOf(e))}</span><button class="spk sm" data-sayx="${esc(e.word)}" title="朗读" aria-label="朗读">${SPEAKER_SVG}</button>
    <span>${sensesOf(e).map(s => `<span class="pos">${esc(s.pos)}</span>${meanHTML(s.mean)}`).join("　")}</span></div>`;
  const reinsert = x => D.queue.splice(Math.min(D.queue.length, 3 + Math.floor(Math.random() * 3)), 0, x);
  function record(x, r, kind, hold = false) {        // hold：混淆，站数不变、2 天后再来
    const key = cardKey(x), c = Sync.get(key, 0);
    if (!c || c.life !== x.card?.life || known.has(x.word)) return [];  // 已删除/重建的卡不能被旧练习写回
    const t = T();
    const ability = ["recognition", "reverse"].includes(D.practice) ? "recognition" : D.practice;
    const id = `${D.attemptId}:${x.word}:skill`, next = SRS.rateSkill(c, ability, r, t, {id, key: x.word});
    if (next === c) return [];
    const lg = {...logOf(t)}; lg.skills = {...lg.skills, [ability]: (lg.skills?.[ability] || 0) + 1};
    x.card = next;
    return [[key, next], ["log:" + t, lg]];
  }
  /* 学习新词一群过关：记为今天学的，每张卡记 p；各关首次成绩归相应专项。
     同轮错误次数只控制原有学习循环，不把听音/拼写/选择识别错误写成词义遗忘。 */
  function finishGroup(part) {
    const {g, les, words} = part, t = T();
    if (Sync.get("learn:" + g.key, 0)) return;       // 已经记过（回到结束页会再调一次）
    markGroups(les, [g.no], t);
    const pairs = [];
    for (const w of words) {
      const key = "srs:" + w, c = Sync.get(key, 0), s = D.st.get(w) || {err: 0};
      if (!c) continue;
      let u = {...c, p: t};
      for (const [kind, r] of Object.entries(s.skills || {})) {
        const ability = skillFor(kind);
        u = SRS.rateSkill(u, ability, r, t, {id: `${D.attemptId}:${w}:learn:${kind}`, key: w});
      }
      pairs.push([key, u]);
    }
    Sync.setMany(pairs);
  }
  /* 这一批里词全部过关的群马上记为学过（不等整轮；中途退出已完成的群照样算）。
     只按书上顺序记前缀：前面的群没过完，后面的群过完了也先不记。否则隔天进度作废后，nextGroups 从最后一个记过的群往后取，前面那群就被跳过；
     两群共有的词只算在前一群，后一群先记还会提前给它建卡 */
  function learnGroupsDone() {
    if (!D || !D.learn || !D.lg) return;
    for (const p of D.lg.gs) { if (!p.words.every(w => D.done.has(w))) break; finishGroup(p); }
  }
  const finishLearn = () => D.lg.gs.forEach(finishGroup);
  /* 当天的评分计数；wasDue 到期复习记进 dv，wasMust 其中的必做再记进 mv（只作历史统计，计划预算不再豁免首次复习） */
  function bump(r, wasDue, wasMust) {
    const d = T(), lg = {...logOf(d)};
    lg[r] = (lg[r] || 0) + 1; if (wasDue) lg.dv = (lg.dv || 0) + 1; if (wasMust) lg.mv = (lg.mv || 0) + 1;
    Sync.set("log:" + d, lg);
  }
  /* 今天到期这一轮的结束页：按这一轮开始时定的类型分行统计（D.mk），没有的类型不显示；没评分就过关的是斩掉的 */
  const MK = [...Object.entries(REVIEW_LABELS), ["lapse", "昨天忘的"], ["over", "积压词"], ["due", "今天到期的"]];
  function kindTally() {
    if (!D.mk) return "";
    const rows = MK.map(([k, label]) => {
      const ws = D.items.filter(x => D.mk[x.word] === k), n = {g: 0, m: 0, f: 0, z: 0};
      if (!ws.length) return "";
      for (const x of ws) n[D.rated.get(x.word) || "z"]++;
      return `<li><b>${label} ${ws.length}</b>：<span class="g">记得 ${n.g}</span> · <span class="m">模糊 ${n.m}</span> · <span class="f">忘了 ${n.f}</span>${n.z ? ` · 斩 ${n.z}` : ""}</li>`;
    }).join("");
    return rows ? `<ul class="ktally">${rows}</ul>` : "";
  }
  function endDrill(refreshOnly = false) {
    if (D.rc) { endRecall(refreshOnly); return; }
    stopCardLayout();
    if (D.book) return endBook();
    const {g, m, f} = D.res;
    if (D.save && !refreshOnly) progClear(D.progressScope || D.sc);
    if (D.dailyNew) {
      const missed = D.items.filter(x => (D.st.get(x.word) || {}).err), st = planStatus(true);
      const more = st.newTodo > 0, doneAll = st.finished, hasMoreNew = pendingNewWords().length > 0;
      const follow = followUp(st, hasMoreNew);
      const nextAction = more ? `<wa-button size="medium" variant="brand" id="nextRound">继续学今日新词</wa-button>`
        : follow.actions;
      view().innerHTML = `<div class="drill end"><h1>${doneAll ? "今日计划已完成" : "本轮新词完成"}</h1>
        <p class="note">${more ? `今日还剩 ${st.newTodo} 个新词，已过关的词已建卡、次日开始复习。` : follow.note || "今日复习与新词都已完成，过关新词次日开始复习。"}</p>
        <div class="tally"><span>本轮新学 <b>${D.passed}</b></span><span class="g">一次就过 <b>${D.items.filter(x => !(D.st.get(x.word) || {}).err).length}</b></span><span class="f">错过才过 <b>${missed.length}</b></span></div>
        ${missed.length ? `<p class="note">本轮需要多练的：${missed.map(x => esc(x.word)).join("、")}。成绩分专项保留，不把听音或拼写错误当成词义遗忘。</p>` : ""}
        <div class="ops">${nextAction}${btn("#/", "回首页", nextAction ? undefined : 'variant="brand"', "medium")} ${btn("#/list/recap", "回顾今日单词", undefined, "medium")}</div></div>`;
      return;
    }
    if (D.extraNew) {
      const missed = D.items.filter(x => (D.st.get(x.word) || {}).err), rem = pendingNewWords().length;
      const follow = followUp(planStatus(true), rem > 0);
      const nextBtn = follow.actions || (rem ? `<wa-button size="medium" variant="brand" id="nextGroup">再学一轮新词</wa-button>` : "");
      view().innerHTML = `<div class="drill end"><h1>本轮新词完成</h1>
        <p class="note">${follow.note || (rem ? `已过关的词已建卡、次日开始复习；全书还剩 ${rem} 个未学词。` : "Part 01 的词已全部完成首轮覆盖")}</p>
        <div class="tally"><span>本轮新学 <b>${D.passed}</b></span><span class="g">一次就过 <b>${D.items.filter(x => !(D.st.get(x.word) || {}).err).length}</b></span><span class="f">错过才过 <b>${missed.length}</b></span></div>
        ${missed.length ? `<p class="note">本轮需要多练的：${missed.map(x => esc(x.word)).join("、")}。成绩分专项保留，不把听音或拼写错误当成词义遗忘。</p>` : ""}
        <div class="ops">${nextBtn}${btn("#/", "回首页", nextBtn ? undefined : 'variant="brand"', "medium")} ${btn("#/list/today", "浏览今天的词", undefined, "medium")}</div></div>`;
      return;
    }
    if (D.learn) {
      finishLearn();
      const missed = D.items.filter(x => (D.st.get(x.word) || {}).err), gs = D.lg.gs.map(p => p.g), G = gs[0], nx = nextGroups(1)[0], batch = nx && nextBatch();
      const tier = dueStat().tier, few = tier !== "easy";   // 复习偏多 / 积压太多：「接着学」换成不显眼的「仍要再学 1 群」
      const nextBtn = !nx ? `<p class="note">Part 01 的词群全部学完了</p>`
        : few ? `<wa-button size="medium" appearance="outlined" id="nextGroup">再学一群</wa-button>`
        : `<wa-button size="medium" variant="brand" id="nextGroup">${batch ? "学习下一批" : "学习下一群"}</wa-button>`;
      view().innerHTML = `<div class="drill end"><h1>${gs.length > 1 ? `${gs.length} 个词群` : `第 ${G.no} 群`}过关</h1>
        <p class="note">${gs.length > 1 ? esc(grpLabel(gs)) : `${lesTitle(G.lid)} · 第 ${G.no} 群「${esc(G.title)}」`}已记为今天学的，次日开始复习。</p>
        <div class="tally"><span>过关 <b>${D.passed}</b></span><span class="g">一次就过 <b>${D.items.filter(x => !(D.st.get(x.word) || {}).err && !(D.chopped && D.chopped.has(x.word))).length}</b></span><span class="f">错过才过 <b>${missed.length}</b></span>${D.res.z ? `<span>斩 <b>${D.res.z}</b></span>` : ""}</div>
        ${missed.length ? `<p class="note">本轮需要多练的：${missed.map(x => esc(x.word)).join("、")}。成绩分专项保留，不把听音或拼写错误当成词义遗忘。</p>` : ""}
        ${few && nx ? `<p class="note">${tier === "busy" ? "今天复习偏多，学新 1 群就够了" : "今天积压太多，本来先不学新词"}；想多学也可以再学 1 群。</p>` : ""}
        ${nx ? `<p class="note">${!few && batch ? `下一批：${batch}` : `下一群：${lesTitle(nx.lid)} 第 ${nx.no} 群`}</p>` : ""}
        <div class="ops">${few ? "" : nextBtn}
          ${btn("#/", "回首页", nx && !few ? undefined : 'variant="brand"', "medium")} ${btn("#/list/today", "浏览今天的词", undefined, "medium")}${few ? nextBtn : ""}</div></div>`;
      return;
    }
    const again = D.items.filter(x => ["f", "m"].includes(D.rated.get(x.word)));
    view().innerHTML = `<div class="drill end"><h1>这一轮结束</h1>
      <div class="tally"><span class="g">答对 <b>${g}</b></span><span class="m">需帮助或较慢 <b>${m}</b></span><span class="f">未通过 <b>${f}</b></span>${D.res.z ? `<span>斩 <b>${D.res.z}</b></span>` : ""}</div>
      ${isRound(D.sc) ? kindTally() : ""}
      <p class="note">本轮为专项练习，成绩只计入对应能力，不改变词义等级、到期日期或早晚任务完成状态。未学词不创建复习卡。</p>
      ${again.length ? `<p class="note">未通过或需帮助：${again.length} 个</p>` : ""}
      <div class="ops">
        ${again.length ? `<wa-button size="medium" variant="brand" id="redo">再练一遍</wa-button>` : ""}
        ${btn("#/", "回首页", undefined, "medium")} ${btn("#/drill", "换个范围", undefined, "medium")}</div></div>`;
    D.again = again;
  }

  /* ---------- 周总结 ---------- */
  async function renderWeek(mon) {
    const t = T();
    mon = mon ? SRS.monday(mon) : SRS.monday(t);
    const end = SRS.add(mon, 6), days = weekCounts(mon);
    setHead("周总结");
    const marks = learnMarks().filter(([, d]) => d >= mon && d <= end);
    const byDay = {};
    for (const [k, d] of marks) { const [lid, g] = k.split(":g"); (byDay[d] = byDay[d] || []).push({lid, g: +g, info: groupInfo(lid, +g)}); }
    const tot = days.reduce((a, x) => ({learned: a.learned + x.learned, vocab: a.vocab + x.vocab.length, g: a.g + logOf(x.d).g, m: a.m + logOf(x.d).m, f: a.f + logOf(x.d).f}), {learned: 0, vocab: 0, g: 0, m: 0, f: 0});
    const rv = tot.g + tot.m + tot.f, pct = n => rv ? Math.round(n / rv * 100) : 0;
    const recalls = {independent: 0, effort: 0, hinted: 0, failed: 0};
    for (const x of days) for (const k of Object.keys(recalls)) recalls[k] += logOf(x.d).recall?.[k] || 0;
    const recallN = Object.values(recalls).reduce((a, b) => a + b, 0), quickN = days.reduce((n, x) => n + x.quick, 0);
    const weekCards = inLearnRange(mon, end);
    const worst = weekCards.filter(x => x.card.l || x.card.r === "f" || x.card.r === "m")
      .sort((a, b) => (b.card.l || 0) - (a.card.l || 0) || (a.card.r === "f" ? -1 : 1)).slice(0, 20);
    const fc = [];
    if (mon === SRS.monday(t)) {                          // 只给本周预告下周
      const live = liveCards();
      for (let i = 1; i <= 7; i++) { const d = SRS.add(t, i); fc.push({d, n: live.filter(x => (i === 1 ? x.card.d <= d : x.card.d === d)).length}); }
    }
    const maxF = Math.max(1, ...fc.map(x => x.n));
    view().innerHTML = `<div class="weekv">
      <div class="vh"><a class="nav" href="#/week/${SRS.add(mon, -7)}">← 上一周</a><h1>${md(mon)}–${md(end)}</h1>
        ${mon < SRS.monday(t) ? `<a class="nav" href="#/week/${SRS.add(mon, 7)}">下一周 →</a>` : `<span class="nav"></span>`}</div>
      <div class="kpis"><div><b>${tot.learned + tot.vocab}</b><small>新学词${tot.vocab ? `（含生词 ${tot.vocab}）` : ""}</small></div><div><b>${marks.length}</b><small>词群</small></div><div><b>${rv}</b><small>复习次数</small></div>
        <div><b>${pct(tot.g)}%</b><small>记得</small></div></div>
      ${rv ? `<div class="ratebar"><span class="g" style="width:${pct(tot.g)}%"></span><span class="m" style="width:${pct(tot.m)}%"></span><span class="f" style="width:${pct(tot.f)}%"></span></div>
        <p class="note">总评分：记得 ${tot.g} · 模糊/提示 ${tot.m} · 忘了 ${tot.f}（含旧版选择成绩，不等同独立回忆）</p>` : ""}
      <p class="note">新回忆：独立 ${recalls.independent + recalls.effort}（其中费劲 ${recalls.effort}）· 提示后 ${recalls.hinted} · 未想起 ${recalls.failed}；旧版评分 ${rv - recallN} 次保留原义。</p>
      ${quickN ? `<p class="note">本周快速检查 ${quickN} 次，识别与正式回忆分别记录。</p>` : ""}
      <div class="ops">${btn(`#/drill/${encodeURIComponent("w2:" + mon)}`, "开始周复习（本周 + 上周）", 'variant="brand"')} ${btn(`#/list/${encodeURIComponent("w:" + mon)}`, "浏览本周的词")}</div>
      <section class="panel"><h2>每天学了什么</h2>${days.map((x, i) => `<div class="drow${x.d === t ? " now" : ""}"><span class="dd">周${WEEK[(i + 1) % 7]} ${md(x.d)}</span>
        <span class="dg">${(byDay[x.d] || []).map(g => `<a href="#/${g.lid}/g${g.g}">${lesTitle(g.lid)} · ${g.g} ${esc(g.info ? g.info.title : "")}</a>`).join("")}${x.vocab.length ? `<span class="dv">生词：${x.vocab.map(esc).join("、")}</span>` : ""}${(byDay[x.d] || x.vocab.length) ? "" : x.learned ? `<small>每日新词</small>` : x.reviewed ? `<small>仅复习</small>` : `<small>${x.d > t ? "" : i === 6 ? "复习日" : "没记录"}</small>`}</span>
        <span class="dn">${x.learned ? x.learned + " 词" : ""}${x.vocab.length ? `${x.learned ? " + " : ""}生词 ${x.vocab.length}` : ""}${x.reviewed ? ` · 复 ${x.reviewed}` : ""}</span></div>`).join("")}</section>
      <section class="panel"><h2>本周最常忘的词</h2>${worst.length ? `<div class="worst">${worst.map(x => `<span data-w="${esc(x.word)}">${esc(x.word)}${x.card.l ? ` <small>✗${x.card.l}</small>` : ""}</span>`).join("")}</div>
        ${btn(`#/list/hard`, "打开难词本")}` : `<p class="note">还没有忘过的词</p>`}</section>
      ${fc.length ? `<section class="panel"><h2>接下来 7 天要复习</h2><div class="fc">${fc.map(x => `<div><span class="bar" style="height:${Math.round(x.n / maxF * 60) + 2}px"></span><b>${x.n}</b><small>${WEEK[SRS.dow(x.d)]}</small></div>`).join("")}</div>
        <p class="note">明天那一格包括之前拖下来没做的；所有到期复习与自动新词共用每日时长预算；积压会分批安排，也可在自由学习里加练新词</p></section>` : ""}</div>`;
  }

  /* ---------- 我的笔记页（#/notes） ---------- */
  let N = null;
  const MEMO_SRC = {confuse: "来自混淆", back: "来自卡片", list: "来自词表"};
  const memoDate = d => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? `${+d.slice(5, 7)} 月 ${+d.slice(8)} 日写` : "");
  function notesFilter(all) {
    const fullGroups = Memo.group(all);
    const confuseWords = new Set();
    for (const g of fullGroups) if (g.length > 1 || g.some(m => (m.ln || []).length > 0)) for (const m of g) confuseWords.add(m.w);
    const filtered = all.filter(m => {
      if (N.kind === "confuse" && !confuseWords.has(m.w)) return false;
      if (N.kind === "own" && confuseWords.has(m.w)) return false;
      if (N.unit && !(m.k || "").startsWith(N.unit)) return false;
      return Memo.match(m, N.q, lookupMeanSync);
    });
    return {groups: Memo.group(filtered), total: all.length, shown: filtered.length, confuseWords};
  }
  function noteItemHTML(m, groupWords) {
    if (N?.edit?.word === m.w) return `<div class="nitem editing">${memoEditorHTML(N.edit, "notes")}</div>`;
    const info = lookupWordInfo(m.w);
    const senses = info?.senses?.length
      ? `<div class="nm">${info.senses.slice(0, 3).map(s => `<span class="pos">${esc(s.pos)}</span>${meanHTML(s.mean)}`).join("　")}</div>` : "";
    const meta = [];
    if (m.k) meta.push(`<a href="#/${esc(m.k)}/w/${encodeURIComponent(m.w)}">${esc(m.k)}</a>`);
    const dt = memoDate(m.at); if (dt) meta.push(dt);
    if (MEMO_SRC[m.src]) meta.push(MEMO_SRC[m.src]);
    const extraLinks = memoChipsHTML(m.ln, {showRel: false, skip: groupWords});
    return `<div class="nitem" data-nw="${esc(m.w)}">
      <div class="nhead"><b class="nw" data-msay="${esc(m.w)}">${esc(m.w)}</b>${info?.ipa ? `<span class="ipa">${esc(info.ipa)}</span>` : ""}
        <button type="button" class="spk sm" data-msay="${esc(m.w)}" title="朗读" aria-label="朗读">${SPEAKER_SVG}</button>
        <div class="nacts"><button type="button" class="dmemo-btn" data-nedit="${esc(m.w)}">编辑</button><button type="button" class="dmemo-btn danger" data-ndel="${esc(m.w)}">删除</button></div></div>
      ${senses}
      ${m.t ? `<div class="nt">${memoTextHTML(m.t)}</div>` : ""}
      ${extraLinks}
      ${meta.length ? `<div class="nmeta">${meta.join(" · ")}</div>` : ""}</div>`;
  }
  function paintNotesList() {
    if (!N) return;
    const all = Memo.all(), {groups, total, shown} = notesFilter(all);
    const countEl = view().querySelector?.("#notesCount"), listEl = view().querySelector?.("#notesList"), footEl = view().querySelector?.("#notesFoot");
    if (countEl) countEl.textContent = total ? (shown === total ? `${total} 条` : `${shown} / ${total} 条`) : "0 条";
    if (!listEl) return;
    if (!total) {
      listEl.innerHTML = `<div class="nempty"><p>还没有写过记法笔记。</p><p class="note">背词翻开卡片，或答错混淆时，点「${icon("edit")} 写一句自己的记法」（快捷键 <kbd>N</kbd>）就能记下来，之后复习到这个词会自动显示。</p></div>`;
    } else if (!groups.length) {
      listEl.innerHTML = `<p class="empty">没有匹配的笔记，换个关键词或筛选试试。</p>`;
    } else {
      listEl.innerHTML = groups.map(g => {
        const gSet = new Set(g.map(m => m.w));
        const pairWords = [...new Set([...g.map(m => m.w), ...g.flatMap(m => m.ln || [])])];
        const isPair = pairWords.length > 1;
        return `<section class="ncard${isPair ? " ncard-pair" : ""}">
          ${isPair ? `<div class="ncard-hd"><span class="tag 联想">易混词组</span><span class="ncard-pair-w">${pairWords.map(esc).join(" ↔ ")}</span></div>` : ""}
          ${g.map(m => noteItemHTML(m, gSet)).join("")}</section>`;
      }).join("");
    }
    if (footEl) footEl.innerHTML = total ? btn("#/drill/notes", "只练有笔记的词", 'variant="brand"', "medium") : "";
    for (const b of view().querySelectorAll?.("[data-nkind]") || []) b.classList.toggle("on", b.dataset.nkind === N.kind);
    if (N.edit) {
      const ta = view().querySelector?.("#noteEditText");
      if (ta) { ta.focus(); try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch {} }
    }
  }
  async function renderNotes(initialQ = "") {
    setHead("我的笔记");
    const params = new URLSearchParams(location.hash.split("?")[1] || "");
    const q = params.get("q") || initialQ || "";
    N = {q, kind: "all", unit: "", edit: null};
    const all = Memo.all();
    const lids = new Set();
    const readyLids = new Set(BOOK.parts.flatMap(p => p.units.flatMap(u => u.lessons)).filter(l => l.ready).map(l => l.id));
    for (const m of all) {
      for (const w of [m.w, ...(m.ln || [])]) {
        const ref = BOOK.search && Object.hasOwn(BOOK.search, w) ? BOOK.search[w] : null;
        if (ref && readyLids.has(ref[0]) && !lessonData.has(ref[0])) lids.add(ref[0]);
      }
      if (m.k && readyLids.has(m.k) && !lessonData.has(m.k)) lids.add(m.k);
    }
    if (lids.size) {
      view().innerHTML = `<p class="empty">加载中…</p>`;
      await Promise.all([...lids].map(id => getLesson(id).catch(() => null)));
      if (!/^#\/notes/.test(location.hash)) return;
    }
    const units = BOOK.parts.flatMap(p => p.units);
    const kinds = [["all", "全部"], ["confuse", "易混词组"], ["own", "自己的记法"]];
    view().innerHTML = `<div class="notesv">
      <div class="vh"><h1>${icon("edit")} 我的笔记 <small id="notesCount"></small></h1><a class="back-home" href="#/">← 回首页</a></div>
      <div class="ntools">
        <input id="notesQ" class="nsearch" type="search" autocomplete="off" spellcheck="false" placeholder="搜单词、释义或笔记内容…" value="${esc(N.q)}">
        <div class="nfilters">
          <div class="nchips" role="group" aria-label="按类型筛选">${kinds.map(([k, label]) => `<button type="button" data-nkind="${k}" class="${N.kind === k ? "on" : ""}">${label}</button>`).join("")}</div>
          <select id="notesUnit" aria-label="按单元筛选"><option value="">全部单元</option>${units.map(u => `<option value="u${pad2(u.no)}">Unit ${u.no}</option>`).join("")}</select>
        </div>
      </div>
      <div id="notesList"></div>
      <div id="notesFoot" class="nfoot"></div></div>`;
    paintNotesList();
  }
  function saveNotePageEdit(w) {
    if (!N?.edit) return;
    const ta = view().querySelector?.("#noteEditText"), inp = view().querySelector?.("#noteEditLinks");
    const t = ta ? ta.value : N.edit.t, ln = inp ? inp.value : N.edit.ln;
    const saved = Memo.save(w, {t, ln}, {k: N.edit.k, src: N.edit.src, at: T()});
    N.edit = null;
    toast(saved ? "已保存记法" : "已删除记法");
    paintNotesList();
  }

  /* ---------- 路由入口：#/、#/drill[/范围]、#/list/范围、#/week[/周一]、#/log[/课id]、#/notes ---------- */
  function isStudy(h) { return h === "" || h === "#" || h === "#/" || /^#\/(drill|list|week|log|notes)(\/|$|\?)/.test(h); }
  /* y：回到这个页面时接着上次滚到的位置（app.js 按地址记），新打开为 0 */
  async function render(h, y = 0) {
    stopCardLayout();
    if (D?.recap && D.hash !== h) { stopNightPlayback(); D = null; }
    const m = h.match(/^#\/(drill|list|week|log|notes)(?:\/([^?]+))?(?:\?.*)?$/);
    if (!m || m[1] !== "log") W = null;   // 离开记录页，没保存的勾选作废
    if (!m || m[1] !== "notes") N = null;
    if (!m) { D = null; renderHome(); scrollBack(y, h); return; }
    const arg = m[2] && decodeURIComponent(m[2]);
    if (m[1] === "drill" && arg === "strengthen") { location.replace("#/list/recap"); return; }
    if (m[1] === "drill" && recapRound(arg)) {
      if (!D || D.hash !== h) await startRecap(arg);
      else if (D.day !== T()) recapExpired();
      scrollBack(0, h);
      return;
    }
    if (m[1] === "log") { D = null; renderLog(arg); if (!arg || y) scrollBack(y, h); return; }
    if (m[1] === "notes") { D = null; await renderNotes(arg); scrollBack(y, h); return; }
    if (m[1] === "drill") { if (!arg) { D = null; renderPicker(); } else { y = 0; if (!D || D.book || D.hash !== h || D.dailyNew && D.plan.d !== T() || D.extraNew && D.day !== T()) await startDrill(arg); else if (D.q) showCard(); else endDrill(); } }
    else if (m[1] === "list") { D = null; await renderList(arg); }
    else { D = null; await renderWeek(arg); }
    scrollBack(y, h);   // 加载期间又去了别的页就不动
  }
  /* 别的设备同步过来新数据：首页、周总结重画；正在巩固的不打断 */
  function refresh(changed = []) {
    const h = location.hash;
    if (D?.book && D.hash === h && changed.some(k => k === bookKey(D.book) || D.items.some(x => k === "srs:" + x.word || k === "known:" + x.word))) {
      stopAuto();
      closePeek();
      return startBookQuiz(D.book, h);
    }
    // 收尾页也跟随另一端的正式进度，但重画不能抹掉另一端刚开启的新一轮。
    if (/^#\/drill\/./.test(h)) {
      if (D?.hash === h && !D.q && (D.daily || D.extraNew || D.book) && (D.rc?.d || D.day) === T()
          && changed.some(k => /^(task|srs|vocab|known|plan):/.test(k))) endDrill(true);
      return;
    }
    if (/^#\/(list|log|notes)/.test(h)) return;         // 浏览、记录、笔记页不重画，免得滚动位置和未保存编辑丢掉
    render(h, scrollY);
  }

  /* ---------- 交互 ---------- */
  function chunkKey(q, e) {
    if (!q.chunks) return false;
    if (/^r$/i.test(e.key)) return true;
    if (q.state !== "ask") return false;
    if (e.key === "0") submitChunk(q, true);
    else if (e.key === "Backspace") {
      const last = q.chunks.draft.selected.at(-1);
      if (last !== undefined) changeChunk(q, last, !!e.target.closest?.(".qchunk"));
    } else if (e.key === "Enter") submitChunk(q);
    else return e.key === " ";
    e.preventDefault();
    return true;
  }
  function drillKey(e) {
    if ((e.key === " " || e.key === "Enter") && e.target.closest?.(".meet-toggle, summary, .dbar a, #lpFab, [data-book-map]")) {
      stopAuto();
      return;
    }
    if (D?.recap && D.hash === location.hash) { recapKey(e); return; }
    const tid = e.target?.id;
    if (tid === "memoText" || tid === "memoLinks") {
      if (e.key === "Escape") { e.preventDefault(); cancelMemoEdit(); }
      else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); saveMemoEdit(); }
      return;
    }
    if (tid === "noteEditText" || tid === "noteEditLinks") {
      if (e.key === "Escape" && N?.edit) { e.preventDefault(); N.edit = null; paintNotesList(); }
      else if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && N?.edit) { e.preventDefault(); saveNotePageEdit(N.edit.word); }
      return;
    }
    if (!D || !D.q || !/^#\/drill\/./.test(location.hash) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (stopAuto()) { e.preventDefault(); return; }  // 答对后正等着自动下一题：按任意键只是停在这张卡
    const q = D.q;
    if ((e.key === " " || e.key === "Enter") && e.target.closest?.("button, wa-button, a") && (q.chunks || e.target.closest?.(".feedback-fold"))) return;
    if (D.rc) {
      const c = D.rc.current;
      if (e.target.closest?.("input,select,textarea")) return;
      if (e.repeat && /^[1-3]$/.test(e.key)) return; // 按住评分键切到回炉题时，不能顺带选中答案。
      if (chunkKey(q, e)) return;
      const covered = e.target.closest?.("[data-recall-cover]");
      if (covered && (e.key === " " || e.key === "Enter")) { e.preventDefault(); revealRecall(); return; }
      if ((e.key === "n" || e.key === "N") && (c.revealed || c.answered)) { e.preventDefault(); openMemoEdit(q.x); return; }
      if (e.key === "r" || e.key === "R") { sayWord(q.x); }
      else if (e.key === "s" || e.key === "S") chopRecall();
      else if (e.key === " " || e.key === "Enter") {
        if (q.opts && !c.answered) return;
        e.preventDefault();
        if (c.answered) next(); else if (!c.revealed) revealRecall();
      }
      else if (q.kind === "recall" && c.revealed && !c.answered && hasThreeRatings(c) && /^[1-3]$/.test(e.key)) {
        if (e.isComposing || e.shiftKey || e.defaultPrevented || e.target.isContentEditable || D.memoEdit) return;
        e.preventDefault();
        answerRecall(recallRateKeys[+e.key - 1]);
      }
      else if (q.opts && /^[0-4]$/.test(e.key) && +e.key <= q.opts.length) answerRetry(+e.key - 1);
      return;
    }
    if (e.target.id === "spell") {                   // 拼写框：Enter 提交、Esc 不会，其余照常打字
      if (e.key === "Enter") { e.preventDefault(); answer(0, e.target.value); }
      else if (e.key === "Escape") answer(-1, "");
      return;
    }
    if (e.target.closest && e.target.closest("input,select,textarea")) return;
    if (D.learn && (e.key === "m" || e.key === "M")) { lpToggle(); return; }
    if (peekOpen()) return;                          // 速览开着时不答题
    if (e.key === "ArrowLeft") { goBack(); return; }
    if (D.back) {                                    // 回看中：只能翻页、听读音
      if (e.key === "ArrowRight" || e.key === " " || e.key === "Enter") { e.preventDefault(); goFwd(); }
      else if ((e.key === "r" || e.key === "R") && !curQ().chunks) sayWord(curQ().x);
      return;
    }
    if (chunkKey(q, e)) return;
    const backShown = q.kind === "study" || q.state === "done" || q.contextStudy || (q.kind === "flip" && q.flipped);
    if ((e.key === "n" || e.key === "N") && backShown) { e.preventDefault(); openMemoEdit(q.x, q.conf ? {link: q.conf.e.word, src: "confuse"} : {}); return; }
    if (e.key === "r" || e.key === "R") { sayQ(q); return; }
    if (e.key === "s" || e.key === "S") { chopCur(); return; }
    if (q.kind === "study") { if (e.key === " " || e.key === "Enter") { e.preventDefault(); studied(); } return; }
    if (q.kind === "flip") {
      if (e.key === " " || e.key === "Enter") { e.preventDefault(); if (!q.flipped) { q.flipped = true; showCard(); } return; }
      if (q.flipped && "123".includes(e.key)) rateFlip({1: "f", 2: "m", 3: "g"}[e.key]);
      return;
    }
    if (q.state === "done") { if (e.key === " " || e.key === "Enter") { e.preventDefault(); next(); } return; }
    if (e.key === "0") { answer(-1); return; }
    if (q.opts && /^[1-9]$/.test(e.key) && +e.key <= q.opts.length) answer(+e.key - 1);
  }
  function onClick(e) {
    const t = e.target, v = view();
    const progress = v.querySelector(".dprogress[open]");
    if (progress && !progress.contains(t)) progress.open = false;
    if (D?.recap && D.hash === location.hash) { recapClick(t); return; }
    const roundToggle = t.closest(".round-toggle");
    if (roundToggle) {
      const details = v.querySelector("#roundDetails");
      details.hidden = !details.hidden;
      roundToggle.setAttribute("aria-expanded", String(!details.hidden));
      return;
    }
    const msay = t.closest("[data-msay]");
    if (msay && !t.closest(".recall-cover")) { speakAnyWord(msay.dataset.msay); return; }
    if (t.closest("[data-recap-copy]")) {
      const text = (v._recapWords || []).map(word => word + ",").join("");
      if (text) Promise.resolve().then(() => navigator.clipboard.writeText(text)).then(() => toast("已复制单词"), () => toast("复制失败，请检查剪贴板权限"));
      return;
    }
    const mask = t.closest("[data-recap-mask]");
    if (mask) {
      recapMasked = !recapMasked;
      v.querySelector(".recap")?.classList.toggle("hide", recapMasked);
      v.querySelectorAll(".recap .lm").forEach(el => {
        el.classList.remove("show");
        el.disabled = !recapMasked;
        if (recapMasked) el.setAttribute("aria-label", "显示本词释义");
        else el.removeAttribute("aria-label");
      });
      if (recapMasked) v.querySelectorAll(".recap-ex[open]").forEach(el => el.open = false);
      mask.textContent = recapMasked ? "显示释义" : "遮住释义";
      mask.setAttribute?.("aria-pressed", String(recapMasked));
      return;
    }
    if (t.closest("#nightSkip")) { Sync.set(nightKey(), {...nightRecord(), skipped: true, finished: false}); renderHome(); return; }
    if (D && /^#\/drill\/./.test(location.hash)) {
      const q = D.q, x = q && q.x;
      stopAuto();                                    // 点页面：不再自动下一题（点的按钮照常生效）
      if (t.closest("#redo")) { startDrill(D.sc, {title: "再过一遍", items: D.again}); return; }
      if (t.closest("#nextRound")) { startDrill("due"); return; }
      if (t.closest("#moreRound")) { startDrill("more"); return; }
      if (t.closest("#nextGroup")) { scrollTo(0, 0); startDrill("learn"); return; }
      if (D.learn && q && t.closest("#lpFab")) { lpToggle(); return; }
      if (D.book && t.closest("[data-book-map]")) {
        openPeek(lpSrc(), "map"); highlightBookWord(curQ().x.word); return;
      }
      const review = t.closest("[data-review-word]");
      if (D.book && review) {
        const x = D.items.find(item => item.word === review.dataset.reviewWord);
        openPeek({g: x.grp, map: x.map, tab: "", rows: x.grp.entries.map(e => peekRow(e, e.word === x.word ? " here open" : "", "", false)).join(""), say: w => sayWord(x, w)}, "list");
        highlightBookWord(x.word); return;
      }
      if (!q) return;
      const mo = t.closest("[data-memo-open]"); if (mo && x && !D.back) { openMemoEdit(x, {link: mo.dataset.memoLink || "", src: mo.dataset.memoSrc || "back"}); return; }
      if (t.closest("[data-memo-save]")) { saveMemoEdit(); return; }
      if (t.closest("[data-memo-cancel]")) { cancelMemoEdit(); return; }
      if (chunkClick(curQ(), t, e.detail === 0)) return;
      if (D.rc) { recallClick(t); return; }
      if (t.closest("[data-context-study]")) { q.contextStudy = true; showCard(); return; }
      if (t.closest("[data-restart]")) {
        if (!confirm("从头再来？这一轮的进度清掉，所有词重新出（已经记下的复习成绩不撤销）。")) return;
        progClear(D.progressScope || D.sc); startDrill(D.sc); return;
      }
      if (t.closest("[data-prev]")) { goBack(); return; }
      if (t.closest("[data-fwd]")) { goFwd(); return; }
      if (D.back) {                                  // 回看中：只响应读音和例句
        const px = curQ().x, sx = t.closest("[data-sayx]"), s = t.closest("[data-sent]");
        if (sx) sayWord(px, sx.dataset.sayx); else if (s) saySent(px, s.dataset.sent, s); else if (t.closest("[data-say]")) sayWord(px);
        return;
      }
      if (q.kind === "flip" && (t.closest("[data-flip]") || (!q.flipped && t.closest(".dcard") && !t.closest("[data-say]")))) { q.flipped = true; showCard(); return; }
      const sx = t.closest("[data-sayx]"); if (sx) { sayWord(x, sx.dataset.sayx); return; }
      const s = t.closest("[data-sent]"); if (s) { saySent(x, s.dataset.sent, s); return; }
      if (t.closest("[data-say]")) { sayQ(q); return; }
      const r = t.closest("[data-rate]"); if (r) { rateFlip(r.dataset.rate); return; }
      if (t.closest("[data-chop]")) { chopCur(); return; }
      if (t.closest("[data-studied]")) { studied(); return; }
      const op = t.closest("[data-opt]"); if (op && q.state === "ask") { answer(+op.dataset.opt, ""); return; }
      if (t.closest("[data-spell]")) { answer(0, ($("#spell") || {}).value); return; }
      if (t.closest("[data-next]")) { next(); return; }
    }
    if (N) {
      const nk = t.closest("[data-nkind]"); if (nk) { N.kind = nk.dataset.nkind; paintNotesList(); return; }
      const ne = t.closest("[data-nedit]");
      if (ne) {
        const m = Memo.get(ne.dataset.nedit);
        if (m) { N.edit = {word: m.w, t: m.t || "", ln: (m.ln || []).join(", "), k: m.k || "", src: m.src || "back"}; paintNotesList(); }
        return;
      }
      const ns = t.closest("[data-nsave]"); if (ns) { saveNotePageEdit(ns.dataset.nsave); return; }
      if (t.closest("[data-ncancel]")) { N.edit = null; paintNotesList(); return; }
      const nd = t.closest("[data-ndel]");
      if (nd) {
        const w = nd.dataset.ndel;
        if (!confirm(`删除「${w}」的记法笔记？`)) return;
        Memo.remove(w); if (N.edit?.word === w) N.edit = null;
        toast(`已删除 ${w} 的记法`); paintNotesList(); return;
      }
    }
    const ld = t.closest("[data-lday]"); if (ld && W) { W.day = ld.dataset.lday; $$("[data-lday]", v).forEach(b => b.classList.toggle("on", b === ld)); return; }
    if (t.closest("#logSave") && W) {
      const {add, del} = logDiff();
      if (!add.length && !del.length) return;
      if (del.length && !confirm(`取消 ${del.length} 个词群的学习记录？这些词的复习进度也会删掉。`)) return;
      const day = W.day === "today" ? T() : SRS.add(T(), -1), label = W.day === "today" ? "今天" : "昨天";
      saveMarks([...add.map(k => [k, true]), ...del.map(k => [k, false])], day).then(() => {
        toast(add.length ? `已记为${label}学的：${add.length} 个词群${del.length ? `，取消 ${del.length} 个` : ""}` : `已取消 ${del.length} 个词群`);
        const y = scrollY; W = null; renderLog(); scrollTo(0, y);
      }).catch(err => toast("保存失败：" + err.message));
      return;
    }
    const o = t.closest("[data-order]"); if (o) { setS("drillOrder", o.dataset.order); renderPicker(); return; }
    const dm = t.closest("[data-dmode]"); if (dm) { setS("drillMode", dm.dataset.dmode); renderPicker(); return; }
    const pr = t.closest("[data-practice]"); if (pr) { setS("practiceType", pr.dataset.practice); renderPicker(); return; }
    if (t.closest("#listHide")) { store.set("listHide", !store.get("listHide", false)); renderList(decodeURIComponent(location.hash.split("/")[2])); return; }
    if (t.closest("#listFold")) { store.set("listFold", !store.get("listFold", false)); renderList(decodeURIComponent(location.hash.split("/")[2])); return; }
    const vd = t.closest("[data-vdel]");
    if (vd) {
      const w = vd.dataset.vdel;
      if (!confirm(`把「${w}」移出生词本？它的复习进度也会删掉。`)) return;
      removeVocab(w); toast(`已移出 ${w}`);
      const y = scrollY; renderList("vocab").then(() => scrollTo(0, y));
      return;
    }
    const row = t.closest(".lrow");
    if (row && v._items) {
      const x = v._items.find(q => q.word === row.dataset.w);
      if (t.closest("[data-say]")) { x && sayWord(x); return; }
      const sentence = t.closest("[data-sent]");
      if (sentence && x) { saySent(x, sentence.dataset.sent, sentence); return; }
      const meaning = t.closest(".lm");
      if (meaning) {
        const shown = meaning.classList.toggle("show");
        if (meaning.matches?.("button")) {
          if (shown) meaning.removeAttribute("aria-label");
          else meaning.setAttribute("aria-label", "显示本词释义");
        }
        return;
      }
    }
    const lv = t.closest("#leaveBtn");
    if (lv) {
      const n = parseInt(prompt("往后顺延几天？所有词的复习日期整体后移，相当于这几天请假了。", lv.dataset.gap), 10);
      if (n > 0 && n < 60) { Sync.setMany([...allCards(), ...vocabMarks().map(([word, card]) => ({word, card, vocab: true}))].map(x => [cardKey(x), SRS.shift(x.card, n)])); toast(`已整体顺延 ${n} 天`); renderHome(); }
    }
  }
  function onInput(e) {
    const t = e.target;
    if (t.id === "recapSearch") {
      const list = t.closest(".recap"), query = t.value.trim().toLowerCase();
      const words = [];
      for (const row of list.querySelectorAll(".recap-row")) {
        const word = row.dataset.w;
        row.hidden = !word.toLowerCase().includes(query) && !row.querySelector(".lm").textContent.toLowerCase().includes(query);
        if (!row.hidden) words.push(word);
      }
      view()._recapWords = words;
      const copy = list.querySelector("[data-recap-copy]");
      copy.disabled = !words.length;
      copy.title = query ? "复制搜索结果" : copy.dataset.category;
      copy.textContent = `复制 ${words.length} 词`;
      list.querySelector(".empty").hidden = !!words.length;
      list.querySelector(".recap-list").hidden = !words.length;
      return;
    }
    if (t.id === "notesQ" && N) { N.q = t.value; paintNotesList(); return; }
    if (t.id === "memoText" || t.id === "noteEditText") {
      const cnt = t.closest?.(".dmemo")?.querySelector?.(".dmemo-cnt");
      if (cnt) cnt.textContent = `${t.value.length}/${Memo.MAX_LEN}`;
    }
  }
  function onChange(e) {
    const t = e.target;
    if (t.id === "notesUnit" && N) { N.unit = t.value; paintNotesList(); return; }
    if (t.matches && t.matches(".example-sources input")) {
      stopNightPlayback();
      stopAll();
      showExampleSource(t);
      if (D?.q) D.q.exTab = t.value;
      return;
    }
    if (t.id === "bookScope" && t.value) location.hash = "#/drill/" + t.value + "?practice=" + (S.practiceType || "meaning");
    if (t.dataset.g && W) {
      const learned = !!Sync.get("learn:" + t.dataset.g, 0);
      t.checked === learned ? W.want.delete(t.dataset.g) : W.want.set(t.dataset.g, t.checked);
      t.closest(".lrec").classList.toggle("on", t.checked);
      paintLogBar();
    }
  }
  /* 记录页展开别的单元时再读词数（toggle 事件不冒泡，用捕获） */
  function onToggle(e) {
    const d = e.target;
    if (!d.open || !d.matches) return;
    if (d.matches(".recap-ex")) {
      if (d.querySelector(".example-set")) return;
      const word = d.closest(".recap-row").dataset.w;
      const x = view()._items?.find(item => item.word === word);
      if (!x) return;
      const prefix = "recap-" + d.dataset.index;
      const examples = cardExamples(x.e, {examples: x.examples || [], notes: x.notes, lid: x.lid,
        zhClass: "dzh", prefix, study: true});
      d.insertAdjacentHTML("beforeend", examples + meetHTML(x, prefix + "-meet"));
      return;
    }
    if (!d.matches("details.lunit")) return;
    const u = BOOK.parts.flatMap(p => p.units).find(x => x.no === +d.dataset.u);
    if (u) fillCounts(u.lessons.filter(l => l.ready).map(l => l.id), paintLogBar);
  }
  document.addEventListener("keydown", drillKey);
  const leaveRecap = () => {
    if (D?.recap && location.hash !== D.hash) { stopNightPlayback(); D = null; }
  };
  globalThis.addEventListener?.("hashchange", leaveRecap);
  globalThis.addEventListener?.("pagehide", stopNightPlayback);
  const bind = () => { view().addEventListener("click", onClick); view().addEventListener("input", onInput); view().addEventListener("change", onChange); view().addEventListener("toggle", onToggle, true); };
  bind();

  return {isStudy, render, refresh, firstPlan, timeSummary, lookupCtx, markGroups, unmarkGroups, learnDate, nextGroups, vocabGet, addVocab, removeVocab, forgetBook,
    bookLink, openBook, rememberBook, beginBookQuiz, nextBook, reconcileBook};
})();
