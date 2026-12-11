"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), vm = require("node:vm");
const fs = require("node:fs");
const Q = require("../site/context.js"), SRS = require("../site/srs.js");
const library = require("../site/data/context/u07-l01.json");
const sentences = Q.available(library, "visa");

test("高亮完整目标词形，缺失句库或无资格的卡返回空", () => {
  assert.deepEqual(Q.splitSentence("Her VISAS are ready.", "visas"), ["Her ", "VISAS", " are ready."]);
  assert.equal(Q.splitSentence("They met an adviser.", "vise"), null);
  assert.equal(Q.splitSentence("The visa's date is here.", "visa"), null);
  assert.deepEqual(Q.available(null, "visa"), []);
  assert.deepEqual(Q.available(library, "visa", false), []);
  assert.deepEqual(Q.available(library, "toString"), []);
});

test("标准与等义语序均通过，漏块、干扰块与其他语序均不通过", () => {
  const quiz = Q.create(sentences, "");
  assert.notDeepEqual(quiz.draft.order.filter(i => i < 4), [0, 1, 2, 3]);
  for (const id of [0, 1, 2, 3]) Q.toggle(quiz, id);
  assert.equal(Q.grade(quiz).ok, true);
  Q.toggle(quiz, 3);
  assert.equal(Q.grade(quiz).ok, false);
  Q.toggle(quiz, 4);
  assert.deepEqual(Q.grade(quiz), {ok: false, distractors: [quiz.row.distractors[0]]});
  quiz.draft.selected = [3, 1, 2, 0];
  assert.equal(Q.grade(quiz).ok, false);
  quiz.draft.selected = [1, 0, 2, 3];
  assert.equal(Q.grade(quiz).ok, true);
  assert.deepEqual(Q.grade(quiz, true), {ok: false, distractors: []});
});

test("同词提交后按库中顺序换句，刷新恢复原句、候选顺序及作答", () => {
  const first = Q.create(sentences, "");
  Q.toggle(first, 2);
  const second = Q.create(sentences, first.row.en);
  assert.notEqual(second.row.en, first.row.en);
  assert.deepEqual(Q.create(sentences, second.row.en, first.draft).draft, first.draft);
  assert.equal(Q.create(sentences, sentences.at(-1).en).row.en, first.row.en);
  assert.deepEqual(Q.create(sentences, "", {...first.draft, selected: [2, 2]}).draft.selected, []);
  assert.equal(Q.create([], ""), null);
});

test("新词词块占最后一关，旧配置照常且缺句时可四选一", () => {
  const enabled = {enabled: true, hasContext: true, listen: true, spell: true};
  for (const stages of [1, 2, 3]) assert.equal(Q.learnKind(stages - 1, stages, enabled), "chunks");
  assert.equal(Q.learnKind(0, 3, enabled), "mean");
  assert.equal(Q.learnKind(1, 3, enabled), "listen");
  assert.equal(Q.learnKind(1, 3, {...enabled, listen: false}), "reverse");
  assert.equal(Q.learnKind(2, 3, {...enabled, hasContext: false}), "reverse");
  assert.equal(Q.learnKind(2, 3, {...enabled, enabled: false}), "spell");
  assert.equal(Q.learnKind(1, 2, {...enabled, phrase: true}), "mean");
});

test("较新的回炉进度沿用，合并另一端曾提交过词块的事实", () => {
  const day = "2026-12-10", key = SRS.taskKey(day, "life");
  const a = [{retryProgress: {step: 1, tries: 2, lastKind: "chunks", at: 40}}, 40];
  const b = [{retryProgress: {step: 1, tries: 2, lastKind: "reverse", at: 50}}, 50];
  const expected = {...b[0].retryProgress, contextUsed: true};
  assert.deepEqual(SRS.mergeStudyRecord(key, a, b)[0].retryProgress, expected);
  assert.deepEqual(SRS.mergeStudyRecord(key, b, a)[0].retryProgress, expected);
});

test("普通例句朗读优先使用清单，缺失时用浏览器语音，无语音时静默", () => {
  const app = fs.readFileSync(require.resolve("../site/app.js"), "utf8");
  const en = sentences[0].en, played = [], spoken = [];
  const env = vm.createContext({
    synth: {speak: u => spoken.push(u.text)}, SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
    sysVoice: null, player: {}, rate: () => 1, $$: () => [], stopAll() {}, pickVoice: rec => rec?.ava,
    playFile: f => played.push(f), en,
  });
  vm.runInContext(app.slice(app.indexOf("function speakTTS("), app.indexOf("/* ---------- 目录抽屉")) + `
    readSent({}, en, null, 1, {s: {[en]: {ava: {f: "demo", m: []}}}});
    readSent({}, en, null, 1, {s: {}});
    synth = undefined;
    readSent({}, en, null, 1, {s: {}});
  `, env);
  assert.deepEqual(played, ["demo"]);
  assert.deepEqual(spoken, [en]);
});
