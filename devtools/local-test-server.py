"""仅供本机验收：独立端口、独立演示记录，并阻止云同步连接。"""
import json
import sys
from html import escape
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, parse_qs

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / 'site'
FALLBACK_QUERY = 'fixture=chunks-fallback'
MODES = {
    'book-flow': ('书本新词全流程（复习 1 词 → 成长阶段 5 词 → 抽查 → 加学或睡前回顾）', '#/'),
    'book-large': ('大词群分段（24 词，前后各 12 词，刷新可续读）', '#/u07-l03/read9-1'),
    'book-jump': ('翻书跳学（先读到 idle，再从另一群开学，保留两个位置）', '#/u07-l03/g9'),
    'onboarding': ('新用户首次引导（功能介绍与学习安排）', '#/'),
    'picker': ('自由抽查（题型、顺序与范围）', '#/drill'),
    'examples': ('补充例句与真题（定位到 remedy）', '#/u08-l01/w/remedy'),
    'home': ('今日首页（目录与详情跳转）', '#/'),
    'due': ('今日学习（遮义、评分与自动新词）', '#/drill/due'),
    'wrap': ('环形续推：U7–U10 学完绕回 U1', '#/'),
    'legacy': ('旧数据无缝兼容（无校准无模式切换）', '#/'),
    'target-gap': ('首轮目标日：漏学顺延与 1.25× 上限', '#/'),
    'backlog': ('大量积压：保底 1 段新词', '#/'),
    'overnight': ('昨日新学优先（30 分钟，首轮 15 个新词，另有 85 个逾期老词）', '#/'),
    'quota': ('高压配额（昨日 60 词，基础计划 35 新 + 15 重学）', '#/'),
    'quota-return': ('名额回流（昨日 60 词，基础计划 45 新 + 5 重学）', '#/'),
    'full-done': ('全书首轮学完（仅保留到期复习）', '#/'),
    'complete': ('今日已完成（仍有未学词 → 继续学新词）', '#/'),
    'strengthen': ('首答已完成（回顾入口与待巩固词）', '#/'),
    'strengthen-done': ('旧巩固记录兼容（今日词表）', '#/list/recap'),
    'recall-window': ('回炉小窗（15 词，前 5 词先消化）', '#/drill/due'),
    'retry-light': ('默认回炉（两步四选一）', '#/drill/due'),
    'retry-chunks': ('进阶回炉（签证词块 · 两种语序）', '#/drill/due'),
    'learn-chunks': ('新词闯关（签证词块）', '#/drill/learn'),
    'chunks-fallback': ('进阶回炉（无测试句时降级）', '#/drill/due'),
    'feedback-fold': ('长词卡反馈（答对折叠，答错展开）', '#/drill/all?practice=recognition'),
    'recap-home': ('今日回顾入口与词表（12 词，含顽固词和新词）', '#/'),
    'recap-quick': ('抽空快刷（分批轮换 12 词）', '#/drill/recap-quick'),
    'recap-night': ('睡前回顾（重点、全部、连播磨耳朵）', '#/drill/recap-night'),
    'light-day': ('复习量少：20 分钟自动排足新词', '#/'),
    'settings': ('设置页（原顺序精简 + 明日实时预览）', '#/settings'),
    'relearn': ('遗忘词重新学习', '#/'),
    'empty': ('全书学完且暂无到期词', '#/'),
    'today': ('旧晚间路由（兼容）', '#/drill/today'),
    'more': ('再复习一轮（基础计划只剩 1 词，加练 12 词分两轮）', '#/'),
    'learn': ('继续学新词（按小轮逐词）', '#/drill/learn'),
    'meaning': ('词义回忆', '#/drill/all?practice=meaning'),
    'practice-mobile': ('练习按钮与「遇见」例句', '#/drill/vocab?practice=meaning'),
    'recognition': ('看词选义（四选一）', '#/drill/all?practice=recognition'),
    'reverse': ('看义选词', '#/drill/all?practice=reverse'),
    'listen': ('听音选义', '#/drill/all?practice=listen'),
    'spell': ('拼写', '#/drill/all?practice=spell'),
    'context': ('语境填空', '#/drill/all?practice=context'),
    'browse': ('浏览词卡', '#/list/all'),
    'memo': ('我的笔记：有现成笔记', '#/notes'),
    'memo-confuse': ('我的笔记：混淆后写记法', '#/drill/all?practice=recognition'),
    'memo-back': ('我的笔记：卡片背面显示', '#/drill/all?practice=meaning'),
}

# 优先复用已有情景。只为旧记录或旧路由保留的检查收进归档，原直链继续可用。
GROUPS = {
    'reading': ('书本新词', ['book-flow', 'book-large', 'book-jump']),
    'daily': ('日常学习', ['home', 'due', 'picker', 'feedback-fold', 'recap-quick', 'recap-night']),
    'round': ('回炉与闯关', ['recall-window', 'retry-light', 'retry-chunks', 'chunks-fallback', 'learn', 'learn-chunks']),
    'practice': ('专项练习', ['practice-mobile', 'meaning', 'recognition', 'reverse', 'listen', 'spell', 'context']),
    'plan': ('学习计划', ['overnight', 'quota', 'quota-return', 'more', 'light-day', 'target-gap', 'backlog', 'relearn', 'wrap', 'full-done', 'empty']),
    'result': ('完成与回顾', ['complete', 'strengthen', 'recap-home']),
    'library': ('课文与笔记', ['browse', 'examples', 'memo', 'memo-confuse', 'memo-back']),
    'setup': ('设置与兼容', ['onboarding', 'settings']),
}
ARCHIVED = ['legacy', 'today', 'strengthen-done']


def test_page():
    keys = [key for _, modes in GROUPS.values() for key in modes]
    if sorted(keys + ARCHIVED) != sorted(MODES):
        raise ValueError('每个测试情景必须且只能归入一个分区或归档')

    def row(key):
        title, _, hint = MODES[key][0].partition('（')
        hint = hint.removesuffix('）')
        return (f'<a href="/start?mode={key}"><b>{escape(title)}</b>'
                f'<span>{escape(hint)}</span></a>')

    nav, sections = [], []
    for group, (label, modes) in GROUPS.items():
        nav.append(f'<button data-group="{group}">{label}<small>{len(modes)}</small></button>')
        rows = ''.join(row(key) for key in modes)
        if group == 'setup' and ARCHIVED:
            rows += (f'<details><summary>已归档 · 旧版兼容（{len(ARCHIVED)}）</summary>'
                     f'{"".join(row(key) for key in ARCHIVED)}</details>')
        sections.append(f'<section data-panel="{group}"><h2>{label}</h2>{rows}</section>')
    template = Path(__file__).with_name('test.html').read_text(encoding='utf-8')
    return template.replace('<!-- groups -->', ''.join(nav)).replace('<!-- scenarios -->', ''.join(sections))


def entries(many=False, mode=''):
    found = []
    limits = {'recall-window': 15, 'recap-home': 12, 'recap-quick': 12, 'recap-night': 12}
    if mode in ('overnight', 'quota', 'quota-return', 'more'):
        spec = [('u07-l01', []), ('u08-l01', []), ('u08-l02', []), ('u07-l02', [])]
        many = True
        limits[mode] = {'overnight': 120, 'quota': 100, 'quota-return': 65, 'more': 62}[mode]
    elif mode in limits:
        spec = [('u07-l01', [])]
        many = True
    elif mode == 'book-large':
        spec = [('u07-l03', [])]
        many = True
    elif mode in ('book-flow', 'book-jump'):
        spec = [('u01-l04', ['stuff', 'infant', 'adolescent', 'idle', 'youngster', 'elder'])]
    elif mode in ('retry-light', 'retry-chunks', 'learn-chunks'):
        spec = [('u07-l01', ['visa'])]
    elif mode == 'chunks-fallback':
        spec = [('u08-l01', ['dose'])]
    elif mode == 'feedback-fold':
        spec = [('u07-l01', ['specific'])]
    elif mode in ('memo-confuse', 'memo-back'):
        spec = [('u08-l01', ['dental', 'dentist'])]
    elif mode == 'memo':
        spec = [('u08-l01', ['dental', 'dentist']), ('u02-l02', ['adapt', 'adopt']), ('u07-l01', ['specific'])]
    elif mode in ('home', 'due'):
        spec = [('u07-l01', ['specific']), ('u08-l01', ['dose'])]
    elif mode == 'backlog':
        spec = [('u07-l01', []), ('u08-l01', [])]
    else:
        spec = [('u07-l01', ['specific']), ('u08-l01', ['dose']), ('u08-l02', ['coherent', 'integrate'])]
    for lid, words in spec:
        lesson = json.loads((SITE / 'data' / 'lessons' / (lid + '.json')).read_text(encoding='utf-8'))
        for group in lesson['groups']:
            for entry in group['entries']:
                if entry['word'] in words or many:
                    found.append({'lid': lid, 'group': group['no'], 'word': entry['word'], 'no': entry['no'], 'freq': entry['freq']})
    return list({x['word']: x for x in found}.values())[:limits.get(mode, 60 if mode == 'complete' else 120)]

class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(SITE), **kwargs)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Security-Policy', "connect-src 'self' http://127.0.0.1:8766 http://localhost:8766 https://cdn.jsdelivr.net")
        super().end_headers()

    def body(self, body, content_type):
        content = body.encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def html(self, body):
        self.body(body, 'text/html; charset=utf-8')

    def do_GET(self):
        url = urlparse(self.path)
        if url.path == '/data/book.json' and urlparse(self.headers.get('Referer', '')).query == FALLBACK_QUERY:
            # 全书已有题库。为降级情景单独提供排除一课的索引。
            book = json.loads((SITE / 'data' / 'book.json').read_text(encoding='utf-8'))
            book['contextLessons'] = [lid for lid in book['contextLessons'] if lid != 'u08-l01']
            self.body(json.dumps(book, ensure_ascii=False), 'application/json; charset=utf-8')
            return
        if url.path == '/sync.js':
            source = (SITE / 'sync.js').read_text(encoding='utf-8')
            original = 'const P = "lx:sync:", FILE ='
            if original not in source:
                self.send_error(500, 'Test storage namespace could not be isolated')
                return
            content = source.replace(original, 'const P = "lx:local-test:sync:", FILE =', 1).encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'text/javascript; charset=utf-8')
            self.send_header('Content-Length', str(len(content)))
            self.end_headers()
            self.wfile.write(content)
            return
        if url.path == '/test':
            self.html(test_page())
            return
        if url.path == '/start':
            mode = parse_qs(url.query).get('mode', [''])[0]
            if mode not in MODES:
                self.send_error(404)
                return
            seed = '[]'
            if mode not in ('onboarding', 'practice-mobile', 'wrap', 'light-day'):
                seed = json.dumps(entries(mode in ('backlog', 'complete'), mode), ensure_ascii=False).replace('<', '\\u003c')
            need_book = mode in ('wrap', 'full-done', 'complete', 'strengthen', 'strengthen-done', 'settings', 'empty', 'target-gap', 'learn-chunks')
            book_json = (SITE / 'data' / 'book.json').read_text(encoding='utf-8').replace('<', '\\u003c') if need_book else 'null'
            route = MODES[mode][1]
            destination = json.dumps(f'/?{FALLBACK_QUERY}{route}' if mode == 'chunks-fallback' else '/' + route)
            self.html('''<!doctype html><meta charset="utf-8"><title>准备测试数据</title><p>正在准备演示数据…</p><script src="/srs.js"></script><script>
            const items = ''' + seed + ''', mode = ''' + json.dumps(mode) + ''', book = ''' + book_json + ''', day = SRS.today(), previous = SRS.add(day,-1), now = Date.now(), doc = {};
            const markRestKnown = (keep) => {
              if (!book) return;
              for (const [w, ref] of Object.entries(book.search)) if (!ref[2] && !keep.has(w)) doc['known:' + w] = [1, now - 10];
            };
            for (const x of items) {
              if (mode.startsWith('book-') && x.word !== 'stuff') continue;
              const card = {...SRS.freshCard(previous, 'local-test-' + x.word), k:x.lid, g:x.group, o:x.no, f:x.freq, p:previous};
              if (['backlog','complete'].includes(mode)) {
                Object.assign(card,{a:SRS.add(day,-20),s:2,n:3,v:3,h:'ggg',r:'g',d:SRS.add(day,-5)});
              }
              if (mode === 'legacy') {
                const future = x.word === 'coherent' || x.word === 'integrate';
                Object.assign(card,{a:SRS.add(day,-30),s:3,n:4,v:4,h:'gggg',r:'g',d:future ? SRS.add(day,12) : SRS.add(day,-5)});
                Object.assign(card,SRS.upgradeCard({...card,recall:null},'srs:'+x.word,now - 1000));
              }
              if (mode === 'empty') card.d = SRS.add(day,7);
              if (mode === 'relearn') Object.assign(card,SRS.rateRecall(card,'failed',previous,{id:'demo-fail-'+x.word}));
              doc['srs:'+x.word] = [card, now]; doc[`learn:${x.lid}:g${x.group}`] = [previous, now];
            }
            const active=()=>Object.entries(doc).filter(([k])=>k.startsWith('srs:')).map(([k,[card]],order)=>({word:k.slice(4),card,order}));
            if (['overnight','quota','quota-return','more'].includes(mode)) {
              const fresh = mode === 'overnight' ? 15 : mode === 'more' ? 47 : 60;
              const weak = mode === 'overnight' ? 12 : mode === 'more' ? 15 : 20;
              doc['set:dailyMinutes'] = [30, now];
              doc['set:minNew'] = [0, now];
              doc['set:roundSize'] = [mode === 'overnight' ? 15 : 10, now];
              doc['log:'+previous] = [{revTime:{n:10,sec:360}}, now];
              // 新词放在书序末尾，确保验收能看出调度优先级。按真实用时 36 秒/词得到 50 个复习名额。
              for (const [i, {word,card}] of active().entries()) {
                const age = items.length - fresh - i;
                if (age <= 0) continue;
                const short = age <= weak + 8, s = short ? i%2+1 : 5;
                Object.assign(card, {a:SRS.add(day,-80),p:SRS.add(day,-80),s,n:s,v:s,r:'g',h:'g'.repeat(s),
                  recall:{...card.recall,level:short?2:5},d:short?day:SRS.add(day,-2)});
                if (age <= weak) Object.assign(card,SRS.rateRecall(card,'failed',previous,{id:'weak-'+word}));
              }
            }
            if (mode === 'book-large') {
              const plan = SRS.makeDailyPlan([],day,{minutes:20, id:'demo-large', created:now});
              plan.newItems = items.filter(x => x.group === 9).map(({word,lid,no},i) => ({word,lid,no,...SRS.bookSection(lid,9,i,24)}));
              doc['plan:'+day] = [{...plan, bookMode:true, startedAt:now, learnStages:1, roundSize:10}, now];
            }
            if (mode === 'book-flow' || mode === 'book-jump') {
              const section = 'u01-l04-g17-1';
              if (mode === 'book-jump') doc['srs:stuff'][0].d = SRS.add(day, 2);
              const plan = SRS.makeDailyPlan(active(),day,{minutes:20, id:'demo-book', created:now, minNew:5});
              plan.newItems = items.filter(x => x.group === 17).map(({word,lid,no}) => ({word,lid,no,section}));
              doc['plan:'+day] = [{...plan, bookMode:true, startedAt:now, learnStages:1, roundSize:10}, now];
              if (mode === 'book-jump') doc['book:'+section] = [{v:1, d:day, words:plan.newItems.map(x=>x.word), point:'idle', at:now, seconds:30, missed:{}, reset:0}, now];
            }
            if (['learn', 'learn-chunks'].includes(mode)) doc['set:newStudy'] = ['cards', now];
            if (mode === 'recall-window') {
              doc['set:minNew'] = [0, now];
              doc['set:roundSize'] = [15, now];
            }
            if (['retry-light', 'retry-chunks', 'chunks-fallback', 'learn-chunks', 'feedback-fold'].includes(mode)) {
              doc['set:contextChunks'] = [['retry-chunks', 'chunks-fallback', 'learn-chunks'].includes(mode), now];
              doc['set:autoNext'] = [false, now];
              doc['set:minNew'] = [0, now];
              if (mode === 'learn-chunks') {
                markRestKnown(new Set(items.map(x => x.word)));
                for (const x of items) {
                  delete doc['srs:'+x.word];
                  delete doc[`learn:${x.lid}:g${x.group}`];
                }
                doc['set:learnStages'] = [1, now];
              }
              if (mode === 'feedback-fold') {
                doc['memo:specific'] = [{w:'specific', t:
                  '看到 specific questions 时先想“具体的问题”，这时关注的是问题说得够不够明确。\\n\\n' +
                  '看到 a specific date 时多半是“某个特定日期”，指从一组可能的日期里指定了一个。\\n\\n' +
                  '看到 the specifics 时可以想“具体细节”。问人是否记得某件事，可以先问事情的大概，再问时间、地点与人物这些细节。\\n\\n' +
                  '试着自己造两个句子，一个表示“具体”，另一个表示“特定”。回头看词卡，核对这两个词义分别在哪个场景中最自然。',
                  ln:['special'], k:'u07-l01', src:'back', at:day, u:now}, now];
              }
            }
            if (mode === 'recap-home') {
              const reviews = active().filter((_, i) => i < 3 || i > 6);
              const plan = SRS.makeDailyPlan(reviews, day, {minutes:20, minNew:0, id:'demo-recap', created:now});
              doc['plan:'+day] = [{...plan, startedAt:now}, now];
            }
            if (['recap-home', 'recap-quick', 'recap-night'].includes(mode)) {
              for (const [i, {word, card}] of active().entries()) {
                if (i >= 3 && i <= 6) {
                  Object.assign(card, {p: day, d: SRS.add(day, 1)});
                  continue;
                }
                const result = i < 2 ? 'failed' : 'independent';
                const first = {result, at: now};
                doc['srs:'+word] = [SRS.rateRecall(card, result, day, {id: SRS.dailyAttempt(day, card.life), at: now}), now];
                const retry = i === 0 ? {retry:{result:'failed', stubborn:true, passed:false, tries:3, step:0, lastKind:'reverse', at:now}} : {};
                doc[SRS.taskKey(day,card.life)] = [{d:day, word, life:card.life, first, ...retry}, now];
              }
            }
            if (mode === 'due') {
              doc['set:dailyMinutes'] = [15, now];
              doc['set:minNew'] = [3, now];
              doc['set:roundSize'] = [10, now];
              doc['set:learnStages'] = [1, now];
            }
            if (mode === 'wrap' && book) {
              for (const u of book.parts[0].units) if (u.no >= 7) {
                const d = SRS.add(day, -(12 - u.no));
                for (const l of u.lessons) for (const g of l.groups) doc[`learn:${l.id}:g${g.no}`] = [d, now - 100];
              }
              for (const [w, ref] of Object.entries(book.search)) if (!ref[2] && +ref[0].slice(1, 3) >= 7) {
                const uNo = +ref[0].slice(1, 3), d = SRS.add(day, -(12 - uNo));
                doc['srs:' + w] = [{...SRS.freshCard(d, 'wrap-' + w), d: SRS.add(day, 10), k: ref[0], g: 1, o: ref[1], f: 2, p: d}, now - 100];
              }
              doc['set:dailyMinutes'] = [20, now];
              doc['set:minNew'] = [5, now];
            }
            if (mode === 'legacy') {
              doc['migration:state'] = [SRS.migrationState(active(), day), now - 500];
              doc['set:learningMode'] = ['quick', now - 500];
              doc['set:dailyCap'] = [40, now - 500];
              doc['quick:course'] = [{v: 1, id: 'demo-quick', started: SRS.add(day, -5), created: now - 500}, now - 500];
            }
            if (mode === 'target-gap') {
              const targetDate = SRS.add(day, 30), baseDate = SRS.add(day, -30);
              doc['set:dailyMinutes'] = [60, now];
              doc['set:minNew'] = [5, now];
              doc['set:targetDate'] = [targetDate, now];
              doc['plan:goal'] = [{target: targetDate, started: baseDate, initialRemaining: 2323}, now - 500];
            }
            if (mode === 'backlog') {
              doc['set:dailyMinutes'] = [20, now];
              doc['set:minNew'] = [5, now];
            }
            if (['full-done', 'empty'].includes(mode)) {
              markRestKnown(new Set(items.map(x => x.word)));
            }
            if (mode === 'light-day') {
              doc['set:dailyMinutes'] = [20, now];
              doc['set:minNew'] = [5, now];
              doc['set:roundSize'] = [10, now];
            }
            if (['complete','more','strengthen','strengthen-done','settings'].includes(mode)) {
              const timing = mode === 'more' ? {minutes:30,recentReviewSec:36} : {minutes:mode==='strengthen'?10:20};
              const plan=SRS.makeDailyPlan(active(),day,{...timing,minNew:0,id:'demo-'+mode,created:now});
              plan.startedAt = now;
              if (mode === 'more') {
                plan.roundSize = 10;
                doc['log:'+day] = [{g:49,m:0,f:0,dv:49,mv:49,recall:{independent:49},tasks:{due:{independent:49}}},now];
              }
              doc['plan:'+day]=[plan,now];
              if (mode !== 'settings') {
                for(const [i,ref] of plan.items.entries()) {
                  if (mode === 'more' && i === plan.items.length - 1) break;
                  const c=doc['srs:'+ref.word][0], id=SRS.dailyAttempt(day,c.life);
                  const result=['strengthen','strengthen-done'].includes(mode)&&i>0?'failed':'independent';
                  doc['srs:'+ref.word]=[SRS.rateRecall(c,result,day,{id}),now];
                  doc[SRS.taskKey(day,c.life)]=[{d:day,word:ref.word,life:c.life,first:{result,at:now,planned:true}},now];
                  if (mode === 'strengthen-done' && result === 'failed') {
                    doc['drill:strengthen-result:' + encodeURIComponent(c.life)] = [{d:day,life:c.life,word:ref.word,result:'independent'}, now + 10];
                  }
                }
              }
            }
            if (mode === 'memo') {
              doc['memo:dental'] = [{w:'dental', t:'dent=牙；-al 形容词“……的”，-ist 人 → dentist 牙医', ln:['dentist'], k:'u08-l01', src:'confuse', at:day, u:now}, now];
              doc['memo:dentist'] = [{w:'dentist', t:'dent（牙）+ -ist（从事某职业的人）= 牙医', ln:[], k:'u08-l01', src:'back', at:day, u:now - 1000}, now - 1000];
              doc['memo:adapt'] = [{w:'adapt', t:'中间是 a（adjust 调整）→ 适应；adopt 中间是 o（option 选择）→ 采纳、收养', ln:['adopt'], k:'u02-l02', src:'confuse', at:previous, u:now - 2000}, now - 2000];
              doc['memo:specific'] = [{w:'specific', t:'谐音“死背死背的”→ 特别具体的、明确的', ln:[], k:'u07-l01', src:'back', at:previous, u:now - 3000}, now - 3000];
            }
            if (mode === 'memo-confuse') {
              doc['set:drillOrder'] = ['alpha', now];
              if (doc['srs:dental']) doc['srs:dental'][0].cf = ['dentist'];
              if (doc['srs:dentist']) doc['srs:dentist'][0].cf = ['dental'];
            }
            if (mode === 'memo-back') {
              doc['set:drillOrder'] = ['alpha', now];
              doc['memo:dental'] = [{w:'dental', t:'dent=牙；-al 形容词“……的”，区别于 dentist（牙医）', ln:['dentist'], k:'u08-l01', src:'confuse', at:day, u:now}, now];
            }
            if (mode === 'practice-mobile') {
              for (const [word, form, source, entry, bookRef, no] of [
                ['operate', 'operating', 'u07-l04', 'swell', 'u06-l03', 75],
                ['essential', 'essential', 'u07-l02', 'rhythm', 'u02-l02', 11],
              ]) {
                const card = SRS.freshCard(previous, 'local-test-' + word);
                doc['vocab:'+word] = [{...card, w:word, x:form, k:source, e:entry, bk:[bookRef,no,false], at:previous}, now];
              }
              doc['set:drillOrder'] = ['alpha', now];
            }
            if (mode !== 'onboarding') {
              for (const [k,v] of Object.entries({autoSay:false,autoEx:false,voice:'ava'})) doc['set:'+k]=[v,now];
            }
            if (mode === 'recap-quick' || mode === 'reverse') doc['set:autoSay'] = [true, now];
            if (localStorage.getItem('lx:local-test:sync:cfg')) {
              document.body.textContent = '测试专用存储中存在云同步配置，已停止初始化。';
              throw new Error('测试地址存在已有数据');
            }
            localStorage.setItem('lx:local-test:sync:doc', JSON.stringify(doc));
            location.replace(''' + destination + ''');</script>''')
            return
        super().do_GET()

if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 18775
    ThreadingHTTPServer(('127.0.0.1', port), Handler).serve_forever()
