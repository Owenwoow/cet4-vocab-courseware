"use strict";
const test = require('node:test'), assert = require('node:assert/strict');
const S = require('../site/srs.js'), R = require('../site/recall.js'), B = require('../site/backup.js');
const day = '2026-11-02';
function item(i, kind = 'legacy') {
  let c = kind === 'legacy' ? S.upgradeCard({...S.newCard('2026-10-01'), s: 3, n: 4, h: 'gggg', d: day}, 'srs:w'+i, i) : S.freshCard('2026-11-01', 'life'+i);
  if (kind === 'relearn') c = S.rateRecall(c, 'failed', '2026-11-01', {id:'y'+i});
  return {word:'w'+i, card:c, order:i};
}
test('总预算按时长约束所有到期队列；输入不变、词单可复现且不重复', () => {
  const items = Array.from({length:300}, (_,i)=>item(i, i%3===0?'legacy':i%3===1?'relearn':'new'));
  items.push(items[0]); const before = JSON.stringify(items);
  const p = S.makeDailyPlan(items, day);
  assert.ok(p.items.length <= 60 && p.items.length > 0); assert.equal(new Set(p.items.map(x=>x.word)).size, p.items.length);
  assert.equal(S.makeDailyPlan(Array.from({length:80},(_,i)=>item(i,"new")),day).items.length, 60);
  assert.equal(p.budget.retryLimit, null);
  assert.deepEqual(S.dailyBudget([], day), {minutes: 20, seconds: 20, newSeconds: p.budget.newSeconds, retryLimit: null, limit: 60});
  assert.equal(S.dailyBudget(items, day, {recentReviewSec: 30}).limit, 40);
  assert.deepEqual(new Set(p.items.map(x=>x.kind)), new Set(['new','relearn']));
  assert.ok(p.items.length * p.budget.seconds <= 20*60);
  assert.deepEqual(S.makeDailyPlan(items,day),p); assert.equal(JSON.stringify(items),before);
  const weak = items.map(x=>({...x,card:{...x.card,recall:{...x.card.recall,history:[{day:'2026-11-01',result:'failed'}]}}}));
  assert.ok(S.makeDailyPlan(weak,day).budget.limit < 50);
  assert.equal(S.makeDailyPlan(items,day,{cap:12}).items.length,12);
  assert.equal(S.makeDailyPlan(items,day,{cap:12,credited:12}).items.length,0);
});
test('取消主动旧词校准：未到期旧卡不提前拉进今日计划，到期后自然进入复习且不改原字段或时间', () => {
  const old = item(1), original = {...old.card,d:'2026-12-01'}; old.card=original;
  const doc = {'srs:w1':[original,123], 'srs:gone':[0,124]};
  assert.deepEqual(S.upgradeDoc(doc),doc);
  const p = S.makeDailyPlan([old,...Array.from({length:60},(_,i)=>item(i+2,'new'))],day,{cap:10});
  assert.equal(p.items.length,10); assert.ok(!p.items.some(x=>x.word==='w1'));
  assert.ok(!p.items.some(x=>x.kind==='calibrate'));
  assert.equal(old.card.d,'2026-12-01'); assert.equal(old.card.recall.days,0);
  const duePlan = S.makeDailyPlan([old], '2026-12-01');
  assert.equal(duePlan.items.length, 1); assert.equal(duePlan.items[0].kind, 'review');
  const graded = S.rateRecall(old.card,'independent','2026-12-01',{id:'due-first',key:'w1',exam:''});
  assert.ok(graded.d > '2026-12-01'); assert.equal(graded.s, original.s + 1);
  assert.equal(S.level(graded), S.level(original));
});
test('迁移按校准覆盖、近七日独立表现和负担建议退出；新词无必做条件', () => {
  const items = Array.from({length:10},(_,i)=>item(i));
  const state = S.migrationState(items,day);
  assert.equal(state.mode,'active'); assert.equal(S.migrationStatus(items,day,state).ready,false);
  const graded = items.map((x,i)=>({...x,card:i===9?x.card:S.rateRecall(x.card,'independent',day,{id:'r'+i})}));
  const st = S.migrationStatus(graded,day,state);
  assert.equal(st.calibrated,9); assert.equal(st.ready,true);
  assert.equal(S.migrationStatus(graded,day,{...state,mode:'normal'}).active,false);
  assert.equal(S.migrationState([item(1,'new')],day).mode,'normal');
  assert.equal(S.migrationState(items,S.add(day,60),state),state);
});
test('固定计划完成后积压不会再变成未完成；补测计负担，删除/重建不继承成绩', () => {
  const items=[item(1),item(2)], p=S.makeDailyPlan(items,day), records={};
  for(const x of items) records[x.card.life]={first:{result:'failed'},retryWanted:true};
  let s=S.dailyStatus(p,items,records); assert.equal(s.completed,2); assert.equal(s.finished,false);
  for(const x of items) records[x.card.life].retry={result:'independent'};
  s=S.dailyStatus(p,[...items,...Array.from({length:80},(_,i)=>item(i+3))],records);
  assert.equal(s.finished,true); assert.equal(s.total,2); assert.equal(s.workload,4);
  const rebuilt={...items[0],card:S.freshCard(day,'replacement')};
  assert.equal(S.dailyStatus(p,[rebuilt],{}).finished,true);
  assert.equal(S.makeDailyPlan([rebuilt],day).items.length,0);
});
test('十五个当日失败词全部保留待回炉，进行中仍待回炉，终态单独统计顽固词', () => {
  const items = Array.from({length: 15}, (_, i) => item(i, 'new'));
  const plan = S.makeDailyPlan(items, day);
  const records = Object.fromEntries(items.map(({word, card: {life}}) => [life, {
    d: day, life, word, first: {result: 'failed', at: 1}, retryWanted: true
  }]));
  const [a, b, c] = items.map(x => x.card.life);
  records[a].retryProgress = {step: 1, tries: 2, lastKind: 'mean', at: 2};
  let status = S.dailyStatus({...plan, budget: {...plan.budget, retryLimit: 5}}, items, records);
  assert.equal(status.pendingRetries, 15); assert.equal(status.reviewTodo, 15);
  assert.equal(status.retries, 0); assert.equal(status.stubbornCount, 0);
  records[a].retry = {result: 'failed', stubborn: true, passed: false, tries: 3, step: 1, lastKind: 'reverse', at: 4};
  delete records[a].retryProgress;
  records[b].retry = {result: 'independent', at: 4}; // 旧版终态仍算完成。
  records[c].first.result = 'effort';
  status = S.dailyStatus(plan, items, records);
  assert.equal(status.pendingRetries, 12); assert.equal(status.stubbornCount, 1);
  assert.equal(status.rows.find(row => row.life === a).record.retry.lastKind, 'reverse');
  assert.equal(status.retries, 2);
});
test('旧每日配额留下的困难词恢复回炉，省略标志的历史记录和终态保持原义', () => {
  const items = Array.from({length: 10}, (_, i) => item(i, 'new'));
  const plan = S.makeDailyPlan(items, day);
  const records = Object.fromEntries(items.map(({word, card: {life}}, i) => [life, {
    d: day, life, word, first: {result: i === 5 ? 'hinted' : 'failed', at: 1, planned: true}, retryWanted: i < 5
  }]));
  const old = records[items[5].card.life], complete = records[items[6].card.life], omitted = records[items[7].card.life];
  const unplanned = records[items[8].card.life], inProgress = records[items[9].card.life];
  complete.retry = {result: 'independent', at: 4};
  delete omitted.retryWanted;
  unplanned.first.planned = false;
  delete inProgress.retryWanted;
  inProgress.first.planned = false;
  inProgress.retryProgress = {step: 0, tries: 1, lastKind: 'mean', at: 4};
  const status = S.dailyStatus(plan, items, records);
  assert.deepEqual(status.rows.filter(row => row.pendingRetry).map(row => row.word).sort(),
    ['w0', 'w1', 'w2', 'w3', 'w4', 'w5', 'w9']);
  assert.ok(!Object.hasOwn(status.rows.find(row => row.word === 'w7').record, 'retryWanted'));
  const merge = (record, snapshot = {...record}) => {
    const key = S.taskKey(day, record.life), a = [record, 4], b = [snapshot, 8];
    const merged = S.mergeStudyRecord(key, a, b);
    assert.deepEqual(merged, S.mergeStudyRecord(key, b, a));
    return merged[0];
  };
  assert.equal(merge(old).retryWanted, true);
  assert.equal(merge(inProgress).retryWanted, true);
  assert.equal(merge(complete).retry.result, 'independent');
  assert.ok(!Object.hasOwn(merge(omitted), 'retryWanted'));
  assert.equal(merge(unplanned).retryWanted, false);
});
test('计划与完成合并可交换、幂等，晚到旧快照不能清除首次或补测；墓碑不复活', () => {
  const items=[item(1)], p=S.makeDailyPlan(items,day,{id:'A',created:1}), q=S.makeDailyPlan(items,day,{id:'B',created:2});
  assert.deepEqual(S.mergeStudyRecord('plan:'+day,[p,1],[q,20]),[p,1]);
  assert.deepEqual(S.mergeStudyRecord('plan:'+day,[q,20],[p,1]),[p,1]);
  const a=[{life:'life',first:{result:'failed',at:1},retryWanted:true},1];
  const b=[{life:'life',first:{result:'failed',at:1},retry:{result:'independent',at:2},retryWanted:true},2];
  const merged=S.mergeStudyRecord('task:x',a,b);
  assert.deepEqual(merged,S.mergeStudyRecord('task:x',b,a));
  assert.deepEqual(merged,S.mergeStudyRecord('task:x',merged,a));
  assert.deepEqual(S.mergeStudyRecord('task:x',merged,[0,3]),[0,3]);
});
test('分词任务合并保留最早首答与终态，进行中依次比较 tries、step、at', () => {
  const key = S.taskKey(day, 'life'), merge = (a, b) => S.mergeStudyRecord(key, a, b);
  const base = {d: day, life: 'life', word: 'word', retryWanted: true};
  const first = {result: 'failed', at: 2}, laterFirst = {result: 'independent', at: 4};
  const progress = {tries: 2, step: 1, lastKind: 'listen', at: 12};
  const current = [{...base, first, retryProgress: progress}, 12];
  for (const worse of [{tries: 1, step: 1, at: 30}, {tries: 2, step: 0, at: 30}, {tries: 2, step: 1, at: 11}]) {
    const other = [{...base, first: laterFirst, retryProgress: {...worse, lastKind: 'mean'}}, 40];
    const merged = merge(current, other);
    assert.deepEqual(merged, merge(other, current));
    assert.deepEqual(merged, merge(merged, merged));
    assert.deepEqual(merged[0].first, first); assert.deepEqual(merged[0].retryProgress, progress);
  }
  const pass = {result: 'independent', passed: true, stubborn: false, tries: 2, step: 2, lastKind: 'reverse', at: 16};
  const stubborn = {result: 'failed', passed: false, stubborn: true, tries: 3, step: 1, lastKind: 'cloze', at: 15};
  const terminal = retry => [{...base, first: laterFirst, retry}, 20];
  const merged = merge(current, merge(terminal(pass), terminal(stubborn)));
  assert.deepEqual(merged, merge(merge(terminal(stubborn), current), terminal(pass)));
  assert.deepEqual(merged[0].retry, stubborn); assert.deepEqual(merged[0].first, first);
  assert.ok(!Object.hasOwn(merged[0], 'retryProgress'));
  assert.deepEqual(merge(merged, [{...base, first, retryProgress: progress}, 20]), merged);
  const restored = [{...base, first: laterFirst, reset: 24}, 24];
  assert.deepEqual(merge(restored, [{...merged[0]}, 30]), restored);
  assert.deepEqual(merge([{...merged[0]}, 30], restored), restored);
});

test('回顾合并汇合两端进度，保留新版完成时间和旧晚间结果，覆盖批次优先', () => {
  const evening = 'evening:' + day, recap = 'recap:' + day;
  const legacy = {d: day, finished: false, skipped: true, items: {life3: {word: 'three', first: 'failed'}}};
  const newer = {v: 2, d: day, finished: true, finishedAt: 17, scope: 'weak', weak: ['zero'], seen: ['one', 'zero'],
    items: {life0: {word: 'zero', retry: 'independent'}, life1: {word: 'one'}}};
  const incomplete = {v: 2, d: day, finished: false, scope: 'weak', weak: ['two'], seen: ['two', 'one'],
    items: {life2: {word: 'two'}}};
  const [completed, pending, old] = [[newer, 17], [incomplete, 21], [legacy, 23]];
  const merge = (key, a, b) => {
    const result = S.mergeStudyRecord(key, a, b);
    assert.deepEqual(result, S.mergeStudyRecord(key, b, a));
    assert.deepEqual(result, S.mergeStudyRecord(key, result, result));
    assert.deepEqual(a, S.mergeStudyRecord(key, a, a));
    return result;
  };
  const night = merge(evening, merge(evening, completed, pending), old);
  assert.deepEqual(night, merge(evening, merge(evening, old, completed), pending));
  assert.deepEqual(night[0], {...newer, skipped: false, weak: ['two', 'zero'], seen: ['one', 'two', 'zero'],
    items: {life0: {word: 'zero', retry: 'independent'}, life1: {word: 'one'}, life2: {word: 'two'},
      life3: {word: 'three', first: 'failed'}}});
  const quick = merge(recap, [{d: day, seen: ['two', 'one'], batches: 3, updatedAt: 10}, 26],
    [{d: day, seen: ['three', 'two'], batches: 2, updatedAt: 12}, 20]);
  assert.deepEqual(quick, [{d: day, seen: ['one', 'three', 'two'], batches: 3, updatedAt: 12}, 26]);
  for (const [key, result] of [[evening, night], [recap, quick]]) {
    const reset = [{d: day, seen: [], reset: 30}, 30];
    assert.deepEqual(merge(key, [result[0], 60], reset), reset);
  }
});
test('睡前回顾按逐词作答时间判胜，旧的还不熟不覆盖已通过的词', () => {
  const key = 'evening:' + day;
  const pass = {word: 'cleared', weak: false, at: 30};
  const weak = {word: 'again', weak: true, at: 40};
  const equalA = {word: 'equal', weak: true, at: 20};
  const equalB = {word: 'equal', weak: false, at: 20};
  const a = [{v: 2, d: day, weak: ['historical'], items: {cleared: pass, equal: equalA,
    again: {word: 'again', weak: false, at: 15}}}, 50];
  const b = [{v: 2, d: day, weak: ['cleared'], items: {cleared: {word: 'cleared', weak: true, at: 10},
    equal: equalB, again: weak}}, 60];
  const merged = S.mergeStudyRecord(key, a, b);
  assert.deepEqual(merged, S.mergeStudyRecord(key, b, a));
  assert.deepEqual(merged, S.mergeStudyRecord(key, merged, merged));
  assert.deepEqual(merged[0].items, {cleared: pass, again: weak, equal: equalA});
  assert.deepEqual(merged[0].weak, ['again', 'equal', 'historical']);
});

test('同步回顾时过滤脏词单和非法 items 容器', () => {
  const a = [{v: 2, d: day, seen: ['red', 12, {}, null], weak: ['red', false], items: {red: {weak: true, at: 1}}}, 10];
  const b = [{v: 2, d: day, seen: 123, weak: 'bad', items: ['invalid']}, 20];
  for (const key of ['evening:' + day, 'recap:' + day]) {
    const actual = S.mergeStudyRecord(key, a, b);
    assert.deepEqual(actual, S.mergeStudyRecord(key, b, a));
    assert.deepEqual(actual[0].seen, ['red']);
    if (key.startsWith('evening:')) {
      assert.deepEqual(actual[0].weak, ['red']);
      assert.deepEqual(actual[0].items, a[0].items);
    }
  }
});
test('备份对新状态分类并保持同步合并规则；跨日只忽略断点，历史任务和晚间保留', () => {
  const p=S.makeDailyPlan([item(1)],day,{id:'A',created:1});
  const q={...p,id:'B',created:2}, t=S.taskKey(day,'life');
  const local={['plan:'+day]:[p,1], [t]:[{life:'life',first:{result:'failed',at:1},retry:{result:'independent',at:2},retryWanted:true},2]};
  const remote={['plan:'+day]:[q,20], [t]:[{life:'life',first:{result:'failed',at:1}},30], 'migration:state':[S.migrationState([item(1)],day),1], 'evening:2026-11-01':[{finished:true},1], 'drill:due':[{d:'2026-11-01',w:['w1']},1]};
  assert.equal(B.catOf('plan:'+day),'study'); assert.equal(B.catOf(t),'study'); assert.equal(B.catOf('migration:state'),'study');
  const out=Object.fromEntries(B.plan(local,remote,['study'],'merge',new Date(2026,10,2,12).getTime()));
  assert.equal(out['plan:'+day],undefined); assert.ok(out[t][0].retry);
  assert.ok(out['evening:2026-11-01']); assert.ok(out['migration:state']); assert.equal(out['drill:due'],undefined);
  const restored=B.parse(B.text({...local,...out},Date.now(),'test')); assert.deepEqual(restored.d,{...local,...out});
});
test('恢复当日分词结果不重放主任务，旧快照不能复活已完成补测，提示状态保留', () => {
  const items=[item(1),item(2)], s=R.create(items,day,'plan');
  s.current.hints=['video']; s.current.revealed=true;
  let n=R.restoreDaily(s,{}); assert.deepEqual(n.current,s.current);
  n=R.restoreDaily(s,{w1:{first:{result:'failed'},retryWanted:true}});
  assert.equal(n.current.w,'w2'); assert.ok(n.queue.some(q=>q.w==='w1'&&q.retry));
  n=R.restoreDaily(n,{w1:{first:{result:'failed'},retryWanted:true,retry:{result:'independent'}}});
  assert.ok(!n.queue.some(q=>q.w==='w1')); assert.equal(n.first.w1.result,'failed');
});
test('历史迁移状态函数仍可兼容调用，但日常排期只排到期词、不生成校准队列', () => {
  const empty=S.migrationState([],day), restored=S.migrationState([item(1)],day,empty);
  assert.equal(restored.mode,'active');assert.equal(restored.cohort.length,1);
  assert.equal(S.makeDailyPlan([item(2)],day).items[0].kind,'review');
  const futureOld = item(3); futureOld.card.d = S.add(day, 10);
  assert.equal(S.makeDailyPlan([futureOld], day).items.length, 0);
});
test('显式覆盖备份能替换固定计划和完成记录，旧云端不能反盖恢复批次', () => {
  const p=S.makeDailyPlan([item(1)],day,{created:1,id:'old'}), q=S.makeDailyPlan([item(2)],day,{created:2,id:'restore'});
  const local={['plan:'+day]:[p,1], 'task:test':[{life:'life',first:{result:'failed',at:1}},1]};
  const file={['plan:'+day]:[q,2], 'task:test':[{life:'life',first:{result:'independent',at:2}},2]};
  const out=Object.fromEntries(B.plan(local,file,['study'],'overwrite',100));
  assert.equal(out['plan:'+day][0].id,'restore');assert.equal(out['plan:'+day][0].reset,100);
  assert.deepEqual(S.mergeStudyRecord('plan:'+day,out['plan:'+day],local['plan:'+day]),out['plan:'+day]);
  assert.equal(S.mergeStudyRecord('task:test',out['task:test'],local['task:test'])[0].first.result,'independent');
});
test('离线设备另一份计划的已完成主任务抵扣总预算，并保留待补测，不在同步后加量', () => {
  const items=[item(1),item(2),item(3),item(4)], plan=S.makeDailyPlan(items.slice(0,2),day,{cap:2});
  const records=Object.fromEntries(items.slice(2).map(x=>[x.card.life,{d:day,life:x.card.life,word:x.word,first:{result:'independent',planned:true,at:1}}]));
  let status=S.dailyStatus(plan,items,records);
  assert.equal(status.total,2);assert.equal(status.completed,2);assert.equal(status.finished,true);assert.equal(status.todo,0);assert.equal(status.workload,2);
  records[items[2].card.life].first.result='failed';records[items[2].card.life].retryWanted=true;
  status=S.dailyStatus(plan,items,records);assert.equal(status.completed,2);assert.equal(status.finished,false);assert.equal(status.todo,1);
  assert.equal(status.rows.filter(x=>x.pendingRetry)[0].word,'w3');
});
test('另一计划抵扣过的词仍可加练，加练失败不重开基础任务，首答和回炉各记一次', () => {
  const a=item(1), b=item(2), cards=[a,b], p=S.makeDailyPlan([a],day);
  const rec=(x,first)=>({word:x.word,life:x.card.life,d:day,first});
  const records={[b.card.life]:rec(b,{result:'independent',planned:true,task:'due'})};
  const status=()=>S.dailyStatus(p,cards,records,{includeRemaining:true});
  assert.equal(status().finished,true);
  assert.deepEqual(status().remainingDue.map(x=>x.word),[a.word]);
  const extra=records[a.card.life]={...rec(a,{result:'failed',planned:false,task:'more'}),retryWanted:true};
  assert.deepEqual(status().remainingDue,[]);
  assert.equal(status().finished,true);
  assert.equal(status().reviewCompleted,1);
  assert.equal(status().pendingRetries,0);
  assert.equal(status().extraRows[0].pendingRetry,true);
  assert.equal(status().workload,2);
  extra.retry={result:'independent',passed:true};
  assert.equal(status().workload,3);
  assert.equal(status().retries,0);
  assert.equal(status().extraRows[0].pendingRetry,false);
});

test('旧设备同步同一计划不会抹掉固定的每轮数量；plan:goal 按最新同步覆盖', () => {
  const old = S.makeDailyPlan([item(1)], day, {id:'same', created:1});
  const upgraded = {...old, roundSize:20};
  for (const [a,b] of [[[old,2],[upgraded,1]], [[upgraded,1],[old,2]]]) {
    assert.equal(S.mergeStudyRecord('plan:'+day,a,b)[0].roundSize,20);
  }
  const g1 = [{target:'2027-04-30', started:day, initialRemaining:1800}, 10];
  const g2 = [{target:'2027-05-15', started:day, initialRemaining:1800}, 20];
  assert.deepEqual(S.mergeStudyRecord('plan:goal', g1, g2), g2);
  assert.deepEqual(S.mergeStudyRecord('plan:goal', g2, g1), g2);
});
test('环形续推：U7–U8 学完先推 U9–U10，到 U10 末尾自动绕回 U1–U6；遗忘旧词不拉回锚点', () => {
  const book = [];
  for (let u = 1; u <= 10; u++) for (let n = 1; n <= 4; n++) {
    const lid = `u${String(u).padStart(2,'0')}-l01`;
    book.push({word: `u${u}w${n}`, lid, no: n, order: u * 1e6 + 1e4 + n});
  }
  const mk = (u, n, p, pAt = 0, extra = {}) => ({
    word: `u${u}w${n}`,
    card: {...S.freshCard('2026-10-01', `life-${u}-${n}`), k: `u${String(u).padStart(2,'0')}-l01`, g: 1, o: n, p, pAt, ...extra},
  });
  const cards = [
    ...[1,2,3,4].map(n => mk(7, n, '2026-10-20', 0, n === 1 ? {a: '2026-11-02', l: 1} : {})),
    ...[1,2,3,4].map(n => mk(8, n, '2026-10-25')),
  ];
  const seq1 = S.circularNewWords(book, cards, {known: ['u1w1']}).map(x => x.word);
  assert.equal(seq1[0], 'u9w1');
  assert.equal(seq1[7], 'u10w4');
  assert.equal(seq1[8], 'u1w2');
  assert.ok(seq1.includes('u6w4'));
  assert.equal(seq1.length, 40 - 8 - 1);
  const cards2 = [...cards, ...[1,2,3,4].map(n => mk(9, n, '2026-11-01')), ...[1,2,3,4].map(n => mk(10, n, '2026-11-02'))];
  const seq2 = S.circularNewWords(book, cards2, {known: ['u1w1']}).map(x => x.word);
  assert.equal(seq2[0], 'u1w2');
  assert.equal(seq2.at(-1), 'u6w4');
  const cards3 = [...cards2, mk(1, 2, '2026-11-03', 100), mk(1, 3, '2026-11-03', 200)];
  assert.equal(S.circularNewWords(book, cards3, {known: ['u1w1']})[0].word, 'u1w4');
});
test('统一排期自动配新词：保底新词、minNew=0 先清复习、目标日 1.25× 补排顺延、全书学完停配新词', () => {
  const book = Array.from({length: 200}, (_, i) => ({word: 'b' + i, lid: 'u01-l01', no: i + 1, order: i}));
  const heavyReviews = Array.from({length: 120}, (_, i) => item(i, 'new'));
  const withFloor = S.makeDailyPlan(heavyReviews, day, {minutes: 20, minNew: 5, book, allCards: []});
  assert.equal(withFloor.newItems.length, 5);
  assert.ok(withFloor.items.length * withFloor.budget.seconds + withFloor.newItems.length * withFloor.budget.newSeconds <= 20 * 60);
  const zeroFloor = S.makeDailyPlan(heavyReviews, day, {minutes: 20, minNew: 0, book, allCards: []});
  assert.equal(zeroFloor.newItems.length, 0);
  assert.equal(zeroFloor.items.length, 60);
  const target = S.add(day, 19);
  const goal = {target, started: S.add(day, -15), initialRemaining: 200};
  const catchup = S.makeDailyPlan([], day, {minutes: 60, minNew: 5, targetDate: target, goal, book, allCards: []});
  assert.equal(catchup.newItems.length, 8);
  assert.ok(catchup.finish > target);
  const allLearned = book.map((x, i) => ({word: x.word, card: {...S.freshCard('2026-10-01', 'l'+i), d: S.add(day, 5)}}));
  const donePlan = S.makeDailyPlan([], day, {minutes: 20, minNew: 5, book, allCards: allLearned});
  assert.equal(donePlan.newItems.length, 0);
  assert.equal(donePlan.remaining, 0);
  assert.equal(donePlan.finish, day);
});
test('dailyStatus 同时统计复习与自动新词完成，validProgress 保留当日新词断点并过滤已建卡', () => {
  const book = [{word:'n1',lid:'u01-l01',no:1,order:1},{word:'n2',lid:'u01-l01',no:2,order:2}];
  const rev = [item(1,'new')];
  const p = S.makeDailyPlan(rev, day, {minutes: 20, minNew: 5, book, allCards: rev});
  assert.equal(p.items.length, 1); assert.equal(p.newItems.length, 2);
  let st = S.dailyStatus(p, rev, {}, {srsWords: new Set(['w1'])});
  assert.equal(st.total, 3); assert.equal(st.completed, 0); assert.equal(st.finished, false);
  const rec = {[rev[0].card.life]: {first: {result: 'independent', at: 1}}};
  st = S.dailyStatus(p, rev, rec, {srsWords: new Set(['w1', 'n1'])});
  assert.equal(st.reviewCompleted, 1); assert.equal(st.newCompleted, 1); assert.equal(st.newTodo, 1); assert.equal(st.finished, false);
  st = S.dailyStatus(p, rev, rec, {srsWords: new Set(['w1', 'n1', 'n2'])});
  assert.equal(st.completed, 3); assert.equal(st.finished, true);
  const doc = {['plan:'+day]: [p, 1], 'srs:n1': [S.freshCard(day, 'ln1'), 2]};
  const vp = R.validProgress({d: day, dailyNew: p.id, w: ['n1', 'n2'], done: ['n1'], st: {}}, doc, day);
  assert.deepEqual(vp.w, ['n2']);
  assert.equal(R.validProgress({d: S.add(day, -1), dailyNew: p.id, w: ['n2']}, doc, day), 0);
  const extraVp = R.validProgress({d: day, extraNew: 1, w: ['n1', 'n2'], done: [], st: {}}, doc, day);
  assert.deepEqual(extraVp.w, ['n2']);
  assert.equal(R.validProgress({d: S.add(day, -1), extraNew: 1, w: ['n2']}, doc, day), 0);
});
test('未设目标日时放开 50% 隐形限制，复习少时自动排足新词并按 30 词单日封顶防雪崩', () => {
  const book = Array.from({length: 100}, (_, i) => ({word: 'n' + i, lid: 'u01-l01', no: i + 1, order: i}));
  const p15 = S.makeDailyPlan([], day, {minutes: 15, minNew: 5, book, allCards: []});
  const p20 = S.makeDailyPlan([], day, {minutes: 20, minNew: 5, book, allCards: []});
  const p30 = S.makeDailyPlan([], day, {minutes: 30, minNew: 5, book, allCards: []});
  const p60 = S.makeDailyPlan([], day, {minutes: 60, minNew: 5, book, allCards: []});
  assert.equal(p15.newItems.length, 20);
  assert.equal(p20.newItems.length, 26);
  assert.equal(p30.newItems.length, 30);
  assert.equal(p60.newItems.length, 30);
});
