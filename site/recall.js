/* 主动回忆任务状态（纯函数）。管理首次表现、轮内回炉与晚间任务，不计算排期。
   卡片规则在 srs.js；所有持久化由 study.js 通过 Sync 批量提交。 */
"use strict";
const Recall = (() => {
  const {taskNeedsRetry} = typeof SRS !== "undefined" ? SRS : require("./srs.js");
  const WINDOW_LIMIT = 5, MAX_RETRY_TRIES = 3, RETRY_STEPS = 2, RETRY_GAP = 3;
  const copy = s => JSON.parse(JSON.stringify(s));
  const independent = r => r === "independent" || r === "effort";
  const weak = result => result === "failed" || result === "hinted";
  const enabled = s => s.retryEnabled !== false && s.retryLimit !== 0;
  const usedContext = p => !!(p?.contextUsed || p?.lastKind === "chunks");
  const retryProgress = ({step = 0, tries = 0, lastKind = null, gap = 0, contextUsed} = {}) => ({
    step, tries, lastKind, gap, ...(contextUsed || lastKind === "chunks" ? {contextUsed: true} : {}),
  });

  function pickRetryKind(step, lastKind, caps = {}) {
    const {hasMean = true, isPhrase = false, allowListen = true, hasContext = false, contextUsed = false, seed = 0} = caps;
    if (!hasMean) return "recall";
    if (isPhrase) return "mean";
    if (hasContext && !contextUsed && lastKind !== "chunks") {
      if (step > 0) return "chunks";
      if (allowListen && lastKind !== "listen") return "listen";
      return "mean";
    }
    if (step === 0 && lastKind !== "mean") return "mean";
    const pool = allowListen ? ["reverse", "listen"] : ["reverse"];
    const choices = pool.filter(kind => kind !== lastKind);
    return choices[Math.abs(Math.trunc(seed || 0)) % choices.length] || "mean";
  }

  const retryAhead = (remote, local) => remote && (!local || remote.tries > local.tries || remote.tries === local.tries
    && (remote.step > local.step || remote.step === local.step && remote.lastKind !== local.lastKind));

  function create(items, day, id, old) {
    const refs = Object.fromEntries(items.map(x => [x.word, x.card?.life || ""]));
    const s = {v: 2, d: day, id, w: [...new Set(items.map(x => x.word))], refs,
      pending: [], active: {}, waiting: {}, stubborn: [], first: {}, retry: {}, added: 0, queue: [], current: null,
      windowLimit: WINDOW_LIMIT, maxTries: MAX_RETRY_TRIES, stepsRequired: RETRY_STEPS, retryEnabled: true};
    if (old?.v === 2 && old.d === day) {
      const prev = copy(old), valid = w => Object.hasOwn(refs, w) && refs[w] === prev.refs?.[w];
      const filter = map => Object.fromEntries(Object.entries(map || {}).filter(([w]) => valid(w)));
      const newWords = s.w.filter(w => !prev.w.includes(w) || !valid(w));
      s.w = [...prev.w.filter(valid), ...newWords];
      s.id = prev.id;
      s.retryEnabled = prev.retryEnabled !== false;
      if (prev.retryLimit !== undefined) s.retryLimit = prev.retryLimit;
      if (prev.prevWord && valid(prev.prevWord)) s.prevWord = prev.prevWord;
      s.first = filter(prev.first);
      s.retry = filter(prev.retry);
      s.current = prev.current && valid(prev.current.w) ? prev.current : null;
      if (prev.pending) {
        s.pending = prev.pending.filter(valid);
        s.active = filter(prev.active);
        s.waiting = filter(prev.waiting);
      } else {
        s.pending = prev.queue.filter(q => !q.retry && valid(q.w) && q.w !== s.current?.w).map(q => q.w);
        const queued = prev.queue.filter(q => q.retry && valid(q.w)).map(q => q.w);
        if (s.current?.retry) queued.unshift(s.current.w);
        // 旧断点可能漏掉超出全天配额的困难词；已完成的旧版补测仍保留。
        for (const w of new Set([...queued, ...s.w.filter(w => weak(s.first[w]?.result))])) addRetry(s, w);
      }
      s.pending.push(...newWords);
      return begin(s);
    }
    for (const w of s.w) {
      const r = old?.rated && Object.hasOwn(old.rated, w) ? old.rated[w] : null;
      if (r) s.first = {...s.first, [w]: {result: "legacy", grade: r, hints: []}};
      if (!old?.done?.includes(w)) {
        if (r) addRetry(s, w);
        else s.pending.push(w);
      }
    }
    return begin(s);
  }

  // 同步补回的待回炉词可能超过一窗，先保留进度，等空位再进入 active。
  function addRetry(s, w, progress = retryProgress()) {
    if (enabled(s) && !Object.hasOwn(s.retry, w)) s.waiting = {...s.waiting, [w]: progress};
  }
  function fillWindow(s) {
    // 同步期间仍展示的首答题可能答错，预留它入窗的位置。
    const reserve = s.current && !s.current.retry && !s.current.answered ? 1 : 0;
    const slots = Math.max(0, s.windowLimit - reserve - Object.keys(s.active).length);
    for (const w of Object.keys(s.waiting).slice(0, slots)) {
      s.active = {...s.active, [w]: s.waiting[w]};
      delete s.waiting[w];
    }
  }
  function retryOrder(s) {
    return Object.keys(s.active).sort((a, b) => Number(a === s.prevWord) - Number(b === s.prevWord) || s.active[a].gap - s.active[b].gap);
  }
  // 旧调用方仍读取 queue 和 added；发题由 pending、active 和 current 决定。
  function updateQueue(s) {
    const current = s.current && {w: s.current.w, retry: s.current.retry};
    const first = s.pending.map(w => ({w, retry: false}));
    const retries = [...retryOrder(s), ...Object.keys(s.waiting)].map(w => ({w, retry: true}));
    const upcoming = Object.keys(s.active).length >= s.windowLimit ? [...retries, ...first] : [...first, ...retries];
    s.queue = [...(current ? [current] : []), ...upcoming.filter(q => q.w !== current?.w || q.retry !== current?.retry)];
    s.added = Object.keys(s.active).length + Object.keys(s.waiting).length + Object.keys(s.retry).length;
  }

  function begin(s) {
    const head = s.queue[0];
    if (!s.current && head && !head.retry && !s.pending.includes(head.w)) s.pending.unshift(head.w);
    s.pending = s.pending.filter(w => !Object.hasOwn(s.first, w) && !Object.hasOwn(s.retry, w));
    if (!enabled(s)) { s.active = {}; s.waiting = {}; }
    if (s.current && !s.current.answered && (s.current.retry
      ? !enabled(s) || !Object.hasOwn(s.active, s.current.w) && !Object.hasOwn(s.waiting, s.current.w)
      : Object.hasOwn(s.first, s.current.w) || Object.hasOwn(s.retry, s.current.w))) s.current = null;
    fillWindow(s);
    if (!s.current) {
      const retries = retryOrder(s), ready = retries.length && s.active[retries[0]].gap === 0;
      const openedSlot = Object.hasOwn(s.retry, s.prevWord);
      const nextFirst = s.pending.length && retries.length < s.windowLimit && (!ready || openedSlot);
      const w = nextFirst ? s.pending.shift() : retries[0];
      if (w !== undefined) s.current = {w, retry: !nextFirst, hints: [], layer: 0, revealed: false};
    }
    s.stubborn = s.w.filter(w => s.retry[w]?.stubborn === true);
    updateQueue(s);
    return s;
  }
  function hint(state, kind) {
    const s = copy(state), q = s.current;
    if (!q || q.answered) return s;
    if (!q.hints.includes(kind)) q.hints.push(kind);
    return s;
  }
  function answer(state, result) {
    const q = state.current;
    if (!q || q.answered || !q.revealed) return copy(state);
    if (q.hints.length && independent(result)) result = "hinted";
    if (q.choiceWrong) result = "failed";
    if (q.retry) return answerRetry(state, independent(result), "recall");
    const s = copy(state);
    s.first = {...s.first, [q.w]: {result, hints: q.hints.slice()}};
    s.current.answered = result;
    advanceGaps(s, q.w);
    // 首答失败先让其他首答填满一窗，后续回炉再按三题间隔轮转。
    if (weak(result)) addRetry(s, q.w, retryProgress({gap: s.windowLimit - 1}));
    return begin(s);
  }

  function advanceGaps(s, w) {
    for (const list of [s.active, s.waiting]) {
      for (const [word, progress] of Object.entries(list)) if (word !== w && progress.gap > 0) progress.gap--;
    }
  }
  function answerRetry(state, ok, kind) {
    const s = copy(state), q = s.current;
    if (!q?.retry || q.answered || !enabled(s) || !Object.hasOwn(s.active, q.w)) return s;
    const p = s.active[q.w];
    p.tries++;
    if (ok) p.step++;
    p.lastKind = kind;
    if (kind === "chunks") p.contextUsed = true;
    delete q.chunkDraft;
    q.answered = ok ? "independent" : "failed";
    advanceGaps(s, q.w);
    const passed = p.step >= s.stepsRequired, stubborn = !passed && p.tries >= s.maxTries;
    if (passed || stubborn) {
      const {tries, step, lastKind} = p;
      s.retry = {...s.retry, [q.w]: {result: passed ? "independent" : "failed", passed, stubborn, tries, step, lastKind}};
      delete s.active[q.w];
    } else p.gap = RETRY_GAP;
    return begin(s);
  }
  function next(state) {
    const s = copy(state);
    if (s.current?.answered) {
      const {w, retry, answered} = s.current;
      if (retry && answered === "chopped") {
        s.retry = {...s.retry, [w]: {result: "chopped"}};
        delete s.active[w];
      }
      s.prevWord = w;
      s.current = null;
    }
    return begin(s);
  }
  function summary(s) {
    const counts = {independent: 0, effort: 0, hinted: 0, failed: 0, legacy: 0, chopped: 0};
    for (const r of Object.values(s.first)) counts[r.result]++;
    const difficult = s.w.filter(w => ["hinted", "failed"].includes(s.first[w]?.result) || s.first[w]?.result === "legacy" && s.first[w].grade !== "g");
    return {...counts, total: s.w.length, completed: Object.keys(s.first).length, retries: Object.keys(s.retry).length,
      retrySuccess: Object.values(s.retry).filter(r => independent(r.result)).length,
      retryHinted: Object.values(s.retry).filter(r => r.result === "hinted").length,
      retryFailed: Object.values(s.retry).filter(r => r.result === "failed").length,
      // 同日补测只提供练习，不抵消首次困难表现；仍需后续跨日验证。
      strengthen: difficult, finished: !s.queue.length, activeCount: Object.keys(s.active).length,
      stubborn: s.stubborn.slice(), pendingFirst: s.pending.length,
      mastered: s.w.filter(w => independent(s.first[w]?.result) || s.retry[w]?.passed === true).length,
      windowLimit: s.windowLimit};
  }
  function nightStats(items, record) {
    const seen = new Set(record?.v === 2 ? record.seen || [] : []);
    const done = items.filter(x => record?.items?.[x.card?.life]
      || (record?.v === 2 && (record.items?.[x.word] || seen.has(x.word) || seen.has(x.card?.life))));
    return {total: items.length, done: done.length, pending: items.length - done.length,
      finished: !!items.length && done.length === items.length && !!record?.finished && !record?.skipped,
      skipped: !!record?.skipped};
  }
  /* 当日分词完成记录比断点更可靠：补回同步/导入后的成绩，不重放正式评分。
     保留尚未作答的当前题（含提示和揭晓），已完成的补测不能被旧断点复活。 */
  function restoreDaily(state, records) {
    const s = copy(state);
    for (const w of s.w) {
      const r = records[w];
      if (!r) continue;
      const wantsRetry = taskNeedsRetry(r);
      if (r.first) {
        s.first = {...s.first, [w]: {result: r.first.result, hints: r.first.hints || []}};
        if (s.current?.w === w && !s.current.retry) s.current = null;
      }
      if (r.retry) s.retry = {...s.retry, [w]: {...r.retry}};
      if (Object.hasOwn(s.retry, w) || r.first && !wantsRetry) {
        delete s.active[w];
        delete s.waiting[w];
        if (s.current?.w === w && s.current.retry) s.current = null;
        continue;
      }
      if (!wantsRetry) continue;
      const list = Object.hasOwn(s.active, w) ? s.active : s.waiting;
      const local = Object.hasOwn(list, w) ? list[w] : null, remote = r.retryProgress;
      if (retryAhead(remote, local)) {
        const progress = retryProgress({...remote, contextUsed: usedContext(remote) || usedContext(local), gap: local?.gap ?? RETRY_GAP});
        if (local) list[w] = progress;
        else addRetry(s, w, progress);
        if (s.current?.w === w && s.current.retry) s.current = null;
      } else if (local && usedContext(remote) && !usedContext(local)) {
        local.contextUsed = true;
        if (s.current?.w === w) delete s.current.chunkDraft;
      } else if (!local) addRetry(s, w, retryProgress({gap: RETRY_GAP}));
    }
    return s.current?.answered ? next(s) : begin(s);
  }
  function snapshot(s, mk) {
    return {d: s.d, w: s.w.slice(), done: Object.keys(s.first), rated: {}, rc: copy(s), ...(mk ? {mk: {...mk}} : {})};
  }
  /* 导入/同步后的断点，只恢复当日且卡片生命周期仍匹配的词。新学按词群检查。 */
  function validProgress(v, doc, day) {
    if (!v || v.d !== day) return 0;
    if (v.quick) {
      const plan = doc["quick:plan:" + day]?.[0];
      return plan?.id === v.quick ? {...v, seen: (v.seen || []).filter(w => plan.items.some(x => x.word === w))} : 0;
    }
    if (v.dailyNew) {
      const plan = doc["plan:" + day]?.[0];
      if (!plan || plan.id !== v.dailyNew) return 0;
      const pending = (v.w || []).filter(w => !doc["known:" + w]?.[0] && !doc["srs:" + w]?.[0] && (plan.newItems || []).some(x => x.word === w));
      return pending.length ? {...v, w: pending, done: (v.done || []).filter(w => pending.includes(w))} : 0;
    }
    if (v.extraNew) {
      const pending = (v.w || []).filter(w => !doc["known:" + w]?.[0] && !doc["srs:" + w]?.[0]);
      return pending.length ? {...v, w: pending, done: (v.done || []).filter(w => pending.includes(w))} : 0;
    }
    if (v.g) {
      const gs = [].concat(v.g).filter(g => !doc["learn:" + g]?.[0]);
      return gs.length ? {...v, g: Array.isArray(v.g) ? gs : gs[0]} : 0;
    }
    const valid = w => {
      if (doc["known:" + w]?.[0]) return false;
      const c = doc["srs:" + w]?.[0] || doc["vocab:" + w]?.[0];
      return !!c && (!v.rc?.refs?.[w] || c.life === v.rc.refs[w]);
    };
    const words = v.w || v.rc?.w;
    if (!words) return Array.isArray(v.seen) ? {...v, seen: v.seen.filter(valid)} : v;
    const w = words.filter(valid);
    if (!w.length) return 0;
    const result = {...v, w, done: (v.done || []).filter(valid), rated: Object.fromEntries(Object.entries(v.rated || {}).filter(([w]) => valid(w)))};
    if (v.rc) result.rc = create(w.map(word => ({word, card: doc["srs:" + word]?.[0] || doc["vocab:" + word]?.[0]})), day, v.rc.id, v.rc);
    if (Array.isArray(v.seen)) result.seen = v.seen.filter(valid);
    if (v.mk) result.mk = Object.fromEntries(Object.entries(v.mk).filter(([word]) => valid(word)));
    return result;
  }
  return {create, begin, hint, answer, next, summary, nightStats, restoreDaily, snapshot, validProgress, independent,
    pickRetryKind, answerRetry, retryAhead, usedContext, WINDOW_LIMIT, MAX_RETRY_TRIES, RETRY_STEPS};
})();
if (typeof module === "object" && module.exports) module.exports = Recall;
