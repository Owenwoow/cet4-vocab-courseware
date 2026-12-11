"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../site/srs.js"), R = require("../site/recall.js"), B = require("../site/backup.js");
const day = "2026-10-28", fresh = () => S.freshCard("2026-10-27", "test");
const items = n => Array.from({length: n}, (_, i) => ({word: "word" + i, card: {...fresh(), life: "life" + i}}));
function answer(s, result) { s.current.revealed = true; return R.next(R.answer(s, result)); }

test("保存独立快照，后续展开与揭晓不能原地改掉已存文档而漏写", () => {
  const s = R.hint(R.create(items(1), day, "task"), "memory"), saved = R.snapshot(s);
  s.current.layer = 1; s.current.revealed = true;
  assert.equal(saved.rc.current.layer, 0); assert.equal(saved.rc.current.revealed, false);
  assert.notDeepEqual(R.snapshot(s), saved);
  const reloaded = R.create(items(1), day, "other", R.snapshot(s).rc);
  assert.equal(reloaded.current.layer, 1); assert.equal(reloaded.current.revealed, true);
});

test("提示永久保存；直接揭晓不算提示；四选一错不能自评成功", () => {
  let s = R.create(items(2), day, "one");
  s = R.hint(s, "audio"); s = R.hint(s, "memory"); s = R.hint(s, "audio");
  s = R.create(items(2), day, "other", JSON.parse(JSON.stringify(s)));
  assert.deepEqual(s.current.hints, ["audio", "memory"]);
  s.current.revealed = true; s = R.answer(s, "independent");
  assert.equal(s.first.word0.result, "hinted");
  assert.deepEqual(R.answer(s, "failed"), s);         // 双击不能覆盖首次
  s = R.next(s); s.current.revealed = true; s.current.choiceWrong = true;
  s = R.answer(s, "hinted"); assert.equal(s.first.word1.result, "failed");
});
test("十五词全忘，前五词消化一词才发第六词，全员回炉且小窗始终不超限", () => {
  let s = R.create(items(15), day, "daily");
  let first = 0, questions = 0, maxActive = 0;
  const history = [];
  while (s.current) {
    const {w, retry} = s.current;
    assert.ok(++questions <= 45);
    if (!retry) {
      assert.equal(w, "word" + first);
      if (++first === 6) assert.ok(items(5).some(x => s.retry[x.word]?.passed));
    } else {
      const previous = history.lastIndexOf(w);
      if (Object.keys(s.active).length > 1) assert.notEqual(history.at(-1), w);
      if (first === 5) assert.ok(history.length - previous > 3);
    }
    history.push(w);
    s.current.revealed = true;
    s = R.answer(s, retry ? "independent" : "failed");
    maxActive = Math.max(maxActive, Object.keys(s.active).length);
    assert.ok(maxActive <= R.WINDOW_LIMIT);
    s = R.next(s);
    assert.ok(Object.keys(s.active).length <= R.WINDOW_LIMIT);
  }
  const result = R.summary(s);
  assert.equal(maxActive, 5); assert.equal(questions, 45);
  assert.equal(result.failed, 15); assert.equal(result.retrySuccess, 15);
  assert.equal(result.strengthen.length, 15); assert.equal(result.mastered, 15);
  assert.equal(result.activeCount, 0); assert.equal(result.pendingFirst, 0); assert.ok(result.finished);
});
test("默认两步只排四选一，兼容旧填空标记与静音、词组、无释义", () => {
  assert.equal(R.pickRetryKind(0, null), "mean");
  assert.equal(R.pickRetryKind(0, "cloze"), "mean");
  assert.equal(R.pickRetryKind(0, "mean", {allowListen: false}), "reverse");
  assert.equal(R.pickRetryKind(1, "reverse"), "listen");
  assert.equal(R.pickRetryKind(1, "cloze", {allowListen: false}), "reverse");
  assert.equal(R.pickRetryKind(1, "reverse", {allowListen: false}), "mean");
  assert.equal(R.pickRetryKind(1, "mean", {isPhrase: true}), "mean");
  assert.equal(R.pickRetryKind(1, "mean", {isPhrase: true, hasMean: false}), "recall");
  const kinds = Array.from({length: 9}, (_, seed) => R.pickRetryKind(1, "mean", {seed}));
  assert.deepEqual(new Set(kinds), new Set(["reverse", "listen"]));
});
test("进阶回炉词块只排一次，答错后换四选一且保留已完成步数", () => {
  const caps = {hasContext: true}, w = "word0";
  assert.equal(R.pickRetryKind(0, null, caps), "listen");
  assert.equal(R.pickRetryKind(0, null, {...caps, allowListen: false}), "mean");
  assert.equal(R.pickRetryKind(1, "mean", caps), "chunks");
  assert.equal(R.pickRetryKind(1, "mean", {...caps, isPhrase: true}), "mean");
  let s = answer(R.create(items(1), day, "round"), "failed");
  s = R.next(R.answerRetry(s, true, "mean"));
  s = R.next(R.answerRetry(s, false, "chunks"));
  s = R.create(items(1), day, "round", R.snapshot(s).rc);
  const p = s.active[w];
  assert.equal(p.contextUsed, true);
  assert.equal(p.step, 1);
  assert.equal(p.tries, 2);
  const kind = R.pickRetryKind(p.step, p.lastKind, {...caps, contextUsed: R.usedContext(p)});
  assert.equal(kind, "reverse");
  s = R.next(R.answerRetry(s, true, kind));
  assert.equal(s.retry[w].passed, true);
  assert.equal(s.retry[w].tries, 3);
  assert.equal(s.first[w].result, "failed");
});
test("跨端回炉合并保留已经做过词块，与本地完成步数一起恢复", () => {
  const w = "word0";
  let s = answer(R.create(items(1), day, "round"), "failed");
  s = R.next(R.answerRetry(s, true, "mean"));
  s = R.next(R.answerRetry(s, false, "listen"));
  s.current.chunkDraft = {en: "This is a test.", order: [0], selected: [0]};
  s = R.restoreDaily(s, {[w]: {first: s.first[w], retryWanted: true, retryProgress: {step: 1, tries: 2, lastKind: "listen", contextUsed: true}}});
  assert.equal(s.active[w].tries, 2);
  assert.equal(R.usedContext(s.active[w]), true);
  assert.equal(s.current.chunkDraft, undefined);
});
test("小窗未满时回炉词隔三题重排，后面仍有首答词也会及时发出", () => {
  let s = answer(R.create(items(15), day, "round"), "failed");
  for (let i = 1; i <= 4; i++) {
    assert.equal(s.current.w, "word" + i); assert.equal(s.current.retry, false);
    s = answer(s, "independent");
  }
  assert.equal(s.current.w, "word0"); assert.equal(s.current.retry, true);
  s = R.next(R.answerRetry(s, true, "mean"));
  for (let i = 5; i <= 7; i++) {
    assert.equal(s.current.w, "word" + i); assert.equal(s.current.retry, false);
    s = answer(s, "independent");
  }
  assert.equal(s.current.w, "word0"); assert.equal(s.current.retry, true);
  s = R.next(R.answerRetry(s, true, "reverse"));
  assert.equal(s.current.w, "word8"); assert.equal(s.retry.word0.passed, true);
});
test("单词连错三次移出小窗，第三次走完两步则仍算过关", () => {
  for (const outcomes of [[false, false, false], [false, true, true]]) {
    let s = answer(R.create(items(1), day, "task"), "failed");
    const first = s.first;
    assert.deepEqual(s.current.hints, []); assert.equal(s.current.revealed, false);
    for (const ok of outcomes) {
      const {step, lastKind} = s.active.word0;
      s = R.answerRetry(s, ok, R.pickRetryKind(step, lastKind));
      assert.deepEqual(R.answerRetry(s, !ok, "mean"), s);
      s = R.next(s);
    }
    const passed = outcomes.at(-1);
    assert.deepEqual(s.first, first);
    assert.deepEqual(s.retry.word0, {result: passed ? "independent" : "failed", passed,
      stubborn: !passed, tries: R.MAX_RETRY_TRIES, step: passed ? R.RETRY_STEPS : 0, lastKind: passed ? "listen" : "mean"});
    assert.deepEqual(R.summary(s).stubborn, passed ? [] : ["word0"]);
    assert.ok(R.summary(s).finished); assert.equal(s.current, null);
  }
});
test("混合首答统计按真实记录计算，费劲不回炉，提示后的词也回炉", () => {
  let s = R.create(items(40), day, "daily");
  const results = [...Array(12).fill("independent"), ...Array(8).fill("effort"),
    ...Array(5).fill("hinted"), ...Array(15).fill("failed")];
  let first = 0;
  while (s.current) s = answer(s, s.current.retry ? "failed" : results[first++]);
  const result = R.summary(s);
  assert.equal(result.completed, 40); assert.equal(result.independent + result.effort, 20);
  assert.equal(result.hinted, 5); assert.equal(result.failed, 15);
  assert.equal(result.strengthen.length, 20); assert.equal(result.retries, 20);
  assert.equal(result.stubborn.length, 20);
});
test("卡片生命周期改变或删除，断点不能继承旧结果；旧选择成绩保留原义", () => {
  let s = answer(R.create(items(2), day, "a"), "independent");
  const changed = items(2); changed[0].card.life = "reborn";
  s = R.create(changed, day, "b", s);
  assert.equal(s.first.word0, undefined); assert.ok(s.queue.some(q => q.w === "word0"));
  s = R.create(items(2), day, "legacy", {rated: {word0: "g"}, done: ["word0"]});
  assert.equal(R.summary(s).legacy, 1); assert.equal(R.summary(s).independent, 0);
});
test("旧版未完成失败词继续回炉，旧成绩和回炉成功保留原义", () => {
  let s = R.create(items(1), day, "legacy", {rated: {word0: "f"}, done: []});
  assert.equal(s.current.retry, true); assert.equal(s.added, 1);
  s = answer(s, "independent");
  assert.equal(s.active.word0.step, 1); assert.equal(s.active.word0.lastKind, "recall");
  s = answer(s, "independent");
  assert.equal(R.summary(s).legacy, 1); assert.equal(R.summary(s).independent, 0);
  assert.equal(R.summary(s).retrySuccess, 1); assert.ok(R.summary(s).finished);
});
test("晚间独立完成、跳过、追加词，不从白天答题日期推断", () => {
  const a = items(2); a.forEach(x => x.card.t = day);
  assert.equal(R.nightStats(a, {}).done, 0);
  const record = {items: {life0: {first: "failed"}, life1: {first: "hinted"}}, finished: true};
  assert.ok(R.nightStats(a, record).finished);
  assert.ok(!R.nightStats(a, {...record, skipped: true}).finished);
  assert.equal(R.nightStats(items(3), record).pending, 1);
  const v2 = {v: 2, seen: ["word1"], items: {word0: {first: "failed"}}, finished: true};
  assert.deepEqual(R.nightStats(a, v2), {total: 2, done: 2, pending: 0, finished: true, skipped: false});
});
test("到期独立进站；费劲间隔保守；提示降为认识且不进站；失败次日", () => {
  const c = fresh();
  const g = S.rateRecall(c, "independent", day, {id: "g", key: "word"});
  assert.equal(g.s, 1); assert.equal(g.d, "2026-10-31");
  assert.equal(S.rateRecall(c, "effort", day, {id: "e"}).d, "2026-10-30");
  const h = S.rateRecall({...c, s: 4, recall: {...c.recall, level: 4}}, "hinted", day, {id: "h"});
  assert.equal(h.s, 4); assert.equal(h.d, "2026-10-30"); assert.equal(S.level(h), 2);
  const f = S.rateRecall(c, "failed", day, {id: "f"});
  assert.equal(f.s, 0); assert.equal(f.d, "2026-10-29"); assert.equal(S.level(f), 1);
});
test("历史等级不因缺新证据清零，独立成功不降级；各专项错误不改变词义", () => {
  const old = {...S.newCard("2026-10-20"), s: 3, h: "gg", n: 2, v: 2};
  let c = S.upgradeCard(old, "srs:word", 123);
  assert.equal(S.level(c), 3); assert.deepEqual(S.upgradeCard(c), c);
  c = S.rateRecall(c, "independent", day, {id: "one"}); assert.equal(S.level(c), 3);
  for (const ability of ["listen", "spell", "context", "recognition"]) {
    const n = S.rateSkill(c, ability, "f", day, {id: ability});
    for (const key of ["a", "s", "d", "l", "r", "n", "h", "v", "recall"]) assert.deepEqual(n[key], c[key]);
    assert.equal(n.skills[ability].f, 1); assert.equal(S.rateSkill(n, ability, "f", day, {id: ability}), n);
  }
});
test("升级不再依赖拼写/例句；跨天累计才能到牢记，同日提前成功不升级", () => {
  let c = fresh(); const levels = [];
  for (let i = 0; i < 5; i++) {
    const d = c.d; c = S.rateRecall(c, "independent", d, {id: "day" + i, key: "test"});
    levels.push(S.level(c));
    const again = S.rateRecall(c, "independent", d, {id: "again" + i});
    assert.equal(again.s, c.s); assert.equal(again.d, c.d); assert.equal(again.recall.days, c.recall.days);
  }
  assert.deepEqual(levels, [2, 2, 3, 4, 5]); assert.equal(c.q, undefined);
});
test("提前提示不延后已排日期；提前遗忘仍次日；重复作答幂等", () => {
  let c = {...fresh(), d: "2026-11-04"};
  const g = S.rateRecall(c, "independent", day, {id: "early"});
  assert.equal(g.d, c.d); assert.equal(S.level(g), S.level(c));
  const h = S.rateRecall(c, "hinted", day, {id: "hint"}); assert.equal(h.d, "2026-10-30");
  assert.equal(h.v, S.reviews(c)); assert.equal(h.h, c.h); // 提前提示不增加正式复习次数
  const close = S.rateRecall({...c, d: "2026-10-29"}, "hinted", day); assert.equal(close.d, "2026-10-29");
  const f = S.rateRecall(c, "failed", day, {id: "fail"});
  assert.equal(S.rateRecall(f, "failed", day, {id: "fail"}), f); assert.equal(f.l, 1);
  assert.equal(S.rateRecall(f, "independent", day, {id: "fail"}), f);
  assert.equal(f.recall.results.fail.result, "failed");
  const sameDay = S.rateRecall(f, "independent", day, {id: "after"});
  assert.equal(S.level(sameDay), 1); assert.equal(sameDay.d, "2026-10-29");
});

test("最早旧卡缺站数、次数、历史时，首次回忆可正常排期", () => {
  const c = S.rateRecall({d: day}, "independent", day, {id: "missing", key: "word"});
  assert.equal(c.s, 1); assert.equal(c.n, 1); assert.equal(c.d, "2026-10-31"); assert.equal(S.level(c), 2);
});
test("备份恢复当日有效断点，忽略跨日、已删/重建卡，不恢复已完成的新学群", () => {
  const now = new Date(2026, 9, 28, 12).getTime(), c = fresh(), doc = {"srs:word0": [c, 1]};
  const rc = R.create([{word: "word0", card: c}], day, "task");
  const progress = {d: day, w: ["word0"], done: [], rated: {}, rc};
  const file = {...doc, "drill:due": [progress, 2]};
  const out = Object.fromEntries(B.plan({}, file, ["study"], "merge", now));
  assert.equal(out["drill:due"][0].rc.id, "task");
  assert.equal(Object.fromEntries(B.plan({"srs:word0": [0, 4]}, file, ["study"], "merge", now))["drill:due"][0], 0);
  assert.equal(B.plan({}, {"drill:due": [{...progress, d: "2026-10-27"}, 2]}, ["study"], "merge", now).length, 0);
  assert.equal(R.validProgress({d: day, g: "u01-l01:g1"}, {"learn:u01-l01:g1": [day, 1]}, day), 0);
  const roundTrip = B.parse(B.text(out, now, "isolated")); assert.deepEqual(roundTrip.d, out);
});

test("显式关闭回炉；null、undefined 和旧正数配额均不截断", () => {
  for (const [options, retries] of [[{retryLimit: 0}, 0], [{retryEnabled: false}, 0],
    [{retryLimit: null}, 6], [{}, 6], [{retryLimit: 1}, 6]]) {
    let s = Object.assign(R.create(items(6), day, "daily"), options);
    let n = 0;
    while (s.current) { assert.ok(++n <= 18); s = answer(s, s.current.retry ? "independent" : "failed"); }
    assert.equal(R.summary(s).failed, 6);
    assert.equal(R.summary(s).retries, retries);
  }
});

test("v2 旧断点保留正在作答的补测和已完成旧成绩，并补回被旧配额漏掉的词", () => {
  const a = items(4), v2 = {v: 2, d: day, id: "old", w: a.map(x => x.word),
    refs: Object.fromEntries(a.map(x => [x.word, x.card.life])),
    queue: [{w: "word1", retry: true}, {w: "word3", retry: false}],
    current: {w: "word1", retry: true, hints: ["video"], revealed: true, layer: 1},
    first: {word0: {result: "failed"}, word1: {result: "hinted"}, word2: {result: "failed"}},
    retry: {word0: {result: "failed", hints: []}}, retryLimit: 1};
  const s = R.create(a, day, "new", v2);
  assert.deepEqual(s.current, v2.current); assert.equal(s.id, "old");
  assert.deepEqual(s.retry, v2.retry);
  assert.deepEqual(Object.keys(s.active), ["word1", "word2"]);
  assert.deepEqual(s.pending, ["word3"]);
});

test("同步回炉进度超过一窗时分窗保留，断点恢复后终态与旧补测均不复活", () => {
  const a = items(9), first = {result: "failed", hints: []};
  const retryProgress = {step: 1, tries: 2, lastKind: "listen", at: 20};
  const passed = {result: "independent", passed: true, stubborn: false, tries: 2, step: 2, lastKind: "reverse", at: 25};
  const stubborn = {result: "failed", passed: false, stubborn: true, tries: 3, step: 1, lastKind: "mean", at: 24};
  const legacy = {result: "hinted", at: 10};
  const records = Object.fromEntries(a.map(({word}) => [word, {first, retryWanted: true, retryProgress}]));
  records.word0.retry = passed; records.word1.retry = stubborn; records.word2.retry = legacy;
  let s = R.restoreDaily(R.create(a, day, "daily"), records);
  assert.equal(R.summary(s).activeCount, 5);
  assert.deepEqual(Object.keys(s.waiting), ["word8"]);
  assert.deepEqual(s.retry, {word0: passed, word1: stubborn, word2: legacy});
  assert.deepEqual(s.active.word3, {step: 1, tries: 2, lastKind: "listen", gap: 3});
  s = R.create(a, day, "new", R.snapshot(s).rc);
  assert.deepEqual(s.stubborn, ["word1"]); assert.deepEqual(Object.keys(s.waiting), ["word8"]);
  const stale = Object.fromEntries(a.map(({word}) => [word, {first, retryWanted: true,
    retryProgress: {step: 0, tries: 1, lastKind: "mean", at: 99}}]));
  while (s.current) {
    s = R.restoreDaily(s, stale);
    const w = s.current.w;
    assert.equal(s.active[w].tries, 2);
    s = R.next(R.answerRetry(s, true, "reverse"));
  }
  assert.deepEqual(s.retry.word0, passed); assert.deepEqual(s.retry.word1, stubborn);
  assert.deepEqual(s.retry.word2, legacy); assert.equal(s.retry.word8.passed, true);
  assert.equal(R.summary(s).completed, 9);
});

test("权威首答无需回炉时移除旧断点的待回炉词", () => {
  const s = answer(R.create(items(2), day, "daily"), "failed");
  const restored = R.restoreDaily(s, {word0: {first: {result: "independent"}, retryWanted: false}});
  assert.ok(!restored.queue.some(q => q.w === "word0"));
  assert.equal(restored.current.w, "word1");
});

test("恢复旧配额后保留第六个困难词和回炉进度，同时遵守禁用与历史终态", () => {
  const a = items(9);
  const refs = Object.fromEntries(a.map(x => [x.word, x.card.life]));
  const plannedFailure = {result: "failed", planned: true};
  const records = Object.fromEntries(a.map(({word}, i) => [word, {first: plannedFailure, retryWanted: i < 5}]));
  records.word5.first = {...plannedFailure, result: "hinted"};
  records.word6.retry = {result: "independent", at: 20};
  delete records.word7.retryWanted;
  delete records.word8.retryWanted;
  records.word8.retryProgress = {step: 1, tries: 1, lastKind: "mean", at: 20};
  const old = {v: 2, d: day, id: "old", w: a.map(x => x.word), refs, retryLimit: 5,
    first: Object.fromEntries(a.map(({word}) => [word, records[word].first])),
    current: null, queue: a.slice(0, 5).map(({word: w}) => ({w, retry: true})), retry: {}};
  const migrated = R.create(a, day, "new", old);
  const restored = R.restoreDaily(migrated, records);
  assert.equal(R.summary(restored).activeCount, 5);
  assert.deepEqual(Object.keys(restored.waiting), ["word5", "word8"]);
  assert.equal(restored.waiting.word8.step, 1);
  assert.deepEqual(restored.retry.word6, records.word6.retry);
  assert.ok(!restored.queue.some(q => q.w === "word7"));
  const disabled = R.restoreDaily({...migrated, retryEnabled: false}, records);
  assert.deepEqual(disabled.active, {});
  assert.deepEqual(disabled.waiting, {});
  assert.equal(disabled.current, null);
  assert.deepEqual(disabled.retry.word6, records.word6.retry);
});
