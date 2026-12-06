"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "../site/app.js"), "utf8");
const settings = source.slice(source.indexOf("const DEFAULTS ="), source.indexOf("function setS("));

test("新用户默认学习量与已保存设置兼容", () => {
  const load = entries => vm.runInNewContext(settings + "\nloadSettings(); S", {Sync: {entries: () => entries}});
  const fresh = load([]);
  assert.deepEqual([fresh.dailyMinutes, fresh.minNew, fresh.roundSize, fresh.learnStages], [20, 5, 10, 1]);
  assert.deepEqual([fresh.examDate, fresh.targetDate], ["", ""]);
  const saved = load([["dailyMinutes", 60], ["minNew", 0], ["roundSize", 0], ["learnStages", 2], ["examDate", "2027-06-12"], ["targetDate", "2027-05-15"], ["dailyCap", 120], ["learningMode", "quick"]]);
  assert.deepEqual([saved.dailyMinutes, saved.minNew, saved.roundSize, saved.learnStages], [60, 0, 0, 2]);
  assert.deepEqual([saved.examDate, saved.targetDate], ["2027-06-12", "2027-05-15"]);
});
