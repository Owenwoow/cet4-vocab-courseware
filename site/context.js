/* 极简测试句、词块草稿与判分。块编号不随候选池打乱而改变。 */
"use strict";
const ContextQuiz = (() => {
  function splitSentence(en, form) {
    if (typeof en !== "string" || typeof form !== "string" || !form) return null;
    const pattern = form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const hit = en.match(new RegExp("(?<![A-Za-z'])" + pattern + "(?![A-Za-z'])", "i"));
    return hit ? [en.slice(0, hit.index), hit[0], en.slice(hit.index + hit[0].length)] : null;
  }

  function available(library, word, eligible = true) {
    const rows = eligible && library && Object.hasOwn(library, word) ? library[word] : null;
    return Array.isArray(rows) ? rows.filter(row => Array.isArray(row?.chunks) && row.chunks.length >= 4 && row.chunks.length <= 6
      && typeof row.zh === "string" && Number.isInteger(row.target) && typeof row.chunks[row.target] === "string"
      && Array.isArray(row.distractors) && row.distractors.length >= 1 && row.distractors.length <= 2
      && splitSentence(row.en, row.form)) : [];
  }

  const ids = n => Array.from({length: n}, (_, i) => i);
  const sameOrder = (a, b) => a.length === b.length && a.every((id, i) => id === b[i]);
  const validIds = (list, count) => Array.isArray(list) && new Set(list).size === list.length
    && list.every(i => Number.isInteger(i) && i >= 0 && i < count);

  function create(rows, last, saved, random = Math.random) {
    if (!rows.length) return null;
    const restored = rows.find(row => row.en === saved?.en);
    const row = restored || rows[(rows.findIndex(row => row.en === last) + 1) % rows.length];
    const choices = [...row.chunks, ...row.distractors.map(d => d.text)], count = choices.length;
    const restoreOrder = restored && validIds(saved.order, count) && saved.order.length === count;
    const order = restoreOrder ? saved.order.slice() : ids(count);
    if (!restoreOrder) {
      for (let i = count - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      if (sameOrder(order.filter(i => i < row.chunks.length), ids(row.chunks.length))) order.reverse();
    }
    const selected = restored && validIds(saved.selected, count) ? saved.selected.slice() : [];
    return {row, choices, draft: {en: row.en, order, selected}};
  }

  function toggle(quiz, id) {
    if (!Number.isInteger(id) || id < 0 || id >= quiz.choices.length) return false;
    const selected = quiz.draft.selected, index = selected.indexOf(id);
    if (index === -1) selected.push(id);
    else selected.splice(index, 1);
    return true;
  }

  function grade({row, draft}, unknown = false) {
    const selected = unknown ? [] : draft.selected;
    return {ok: [ids(row.chunks.length), ...(row.alternatives || [])].some(order => sameOrder(selected, order)),
      distractors: selected.filter(i => i >= row.chunks.length).map(i => row.distractors[i - row.chunks.length])};
  }

  function learnKind(stage, stages, {enabled, hasContext, phrase, listen, spell, hasCloze}) {
    if (phrase) return "mean";
    if (enabled && stage === stages - 1) {
      if (hasContext) return "chunks";
      if (stage >= 2) return "reverse";
    }
    if (stage === 0) return "mean";
    if (stage === 1) return listen ? "listen" : "reverse";
    if (spell) return "spell";
    return !listen && hasCloze ? "cloze" : "reverse";
  }

  return {available, splitSentence, create, toggle, grade, learnKind};
})();
if (typeof module === "object" && module.exports) module.exports = ContextQuiz;
