"""仅供本机验收：独立端口、独立演示记录，并阻止云同步连接。"""
import json
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, parse_qs

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / 'site'
MODES = {
    'onboarding': ('新用户首次引导', '#/'),
    'due': ('今日学习', '#/drill/due'),
    'today': ('旧晚间路由（兼容）', '#/drill/today'),
    'more': ('额外到期复习', '#/drill/more'),
    'learn': ('学习新词', '#/drill/learn'),
    'meaning': ('词义回忆', '#/drill/all?practice=meaning'),
    'practice-mobile': ('练习按钮与「遇见」例句', '#/drill/vocab?practice=meaning'),
    'recognition': ('看词选义（四选一）', '#/drill/all?practice=recognition'),
    'reverse': ('看义选词', '#/drill/all?practice=reverse'),
    'listen': ('听音选义', '#/drill/all?practice=listen'),
    'spell': ('拼写', '#/drill/all?practice=spell'),
    'context': ('语境填空', '#/drill/all?practice=context'),
    'browse': ('浏览词卡', '#/list/all'),
    'home': ('测试首页', '#/'),
    'budget': ('学习时长与推荐量', '#/'),
    'migration': ('首次旧词校准', '#/'),
    'backlog': ('大量积压（分批推荐）', '#/'),
    'complete': ('今日已完成（仍有积压）', '#/'),
    'strengthen': ('首答已完成（待巩固）', '#/'),
    'relearn': ('遗忘词重新学习', '#/'),
    'normal': ('日常学习（新词自选）', '#/'),
    'empty': ('没有到期词', '#/'),
    'exit': ('建议退出校准', '#/'),
    'quick': ('快速过书：首次开始', '#/'),
    'quick-transition': ('快速过书：旧词过渡与切换', '#/'),
    'quick-gap': ('快速过书：连续漏学自动补排', '#/'),
    'quick-finish': ('快速过书：全书过完后维护', '#/'),
    'memo': ('我的笔记：有现成笔记', '#/notes'),
    'memo-confuse': ('我的笔记：混淆后写记法', '#/drill/all?practice=recognition'),
    'memo-back': ('我的笔记：卡片背面显示', '#/drill/all?practice=meaning'),
}

def entries(many=False, mode=''):
    found = []
    if mode in ('memo-confuse', 'memo-back'):
        spec = [('u08-l01', ['dental', 'dentist'])]
    elif mode == 'memo':
        spec = [('u08-l01', ['dental', 'dentist']), ('u02-l02', ['adapt', 'adopt']), ('u07-l01', ['specific'])]
    else:
        spec = [('u07-l01', ['specific']), ('u08-l01', ['dose']), ('u08-l02', ['coherent', 'integrate'])]
    for lid, words in spec:
        lesson = json.loads((SITE / 'data' / 'lessons' / (lid + '.json')).read_text(encoding='utf-8'))
        for group in lesson['groups']:
            for entry in group['entries']:
                if entry['word'] in words or many:
                    found.append({'lid': lid, 'group': group['no'], 'word': entry['word'], 'no': entry['no'], 'freq': entry['freq']})
    return list({x['word']: x for x in found}.values())[:120]

class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(SITE), **kwargs)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Security-Policy', "connect-src 'self' http://127.0.0.1:8766 http://localhost:8766 https://cdn.jsdelivr.net")
        super().end_headers()

    def html(self, body):
        content = body.encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def do_GET(self):
        url = urlparse(self.path)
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
            links = ''.join(f'<a href="/start?mode={k}">{v[0]}</a>' for k, v in MODES.items())
            links += '<a href="/#/u08-l01/w/remedy">补充例句与真题</a>'
            self.html('''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>本地验收入口</title><style>body{font:16px system-ui;background:#15171b;color:#eee;margin:0;padding:24px}main{max-width:760px;margin:auto}p{color:#b9c0cc;line-height:1.7}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px}a{display:block;padding:16px;background:#282b32;border:1px solid #474d5b;border-radius:9px;color:#fff;text-decoration:none;text-align:center}a:hover{border-color:#f0a044}</style><main><h1>本地验收入口</h1><p>选择模式后进入演示课件。每次选择都会重新准备所选情景的演示词，方便反复检查。测试成绩只存当前浏览器的独立本地地址，不能连接云同步。返回此页可切换模式。</p><div class="grid">''' + links + '''</div></main></html>''')
            return
        if url.path == '/start':
            mode = parse_qs(url.query).get('mode', [''])[0]
            if mode not in MODES:
                self.send_error(404)
                return
            seed = '[]'
            if mode not in ('quick', 'onboarding', 'practice-mobile'):
                seed = json.dumps(entries(mode in ('budget', 'backlog', 'complete'), mode), ensure_ascii=False).replace('<', '\\u003c')
            destination = json.dumps(MODES[mode][1])
            self.html('''<!doctype html><meta charset="utf-8"><title>准备测试数据</title><p>正在准备演示数据…</p><script src="/srs.js"></script><script>
            const items = ''' + seed + ''', mode = ''' + json.dumps(mode) + ''', day = SRS.today(), previous = SRS.add(day,-1), now = Date.now(), doc = {};
            for (const x of items) {
              const card = {...SRS.freshCard(previous, 'local-test-' + x.word), k:x.lid, g:x.group, o:x.no, f:x.freq};
              if (['migration','backlog','complete','exit','quick-transition'].includes(mode)) {
                Object.assign(card,{a:SRS.add(day,-30),s:3,n:4,v:4,h:'gggg',r:'g',d:SRS.add(day,-10)});
                Object.assign(card,SRS.upgradeCard({...card,recall:null},'srs:'+x.word,now));
              }
              if (mode === 'empty') card.d=SRS.add(day,7);
              if (mode === 'relearn') Object.assign(card,SRS.rateRecall(card,'failed',previous,{id:'demo-fail-'+x.word}));
              if (mode === 'more') Object.assign(card, {a:SRS.add(day,-10),s:2,n:2,v:2,t:previous,r:'g',h:'gg',d:day});
              doc['srs:'+x.word] = [card, now]; doc[`learn:${x.lid}:g${x.group}`] = [day, now];
            }
            const active=()=>Object.entries(doc).filter(([k])=>k.startsWith('srs:')).map(([k,[card]],order)=>({word:k.slice(4),card,order}));
            doc['migration:state']=[SRS.migrationState(active(),day),now];
            if (mode.startsWith('quick')) {
              doc['set:learningMode']=['quick',now];
              doc['set:quickDays']=[45,now]; doc['set:quickMinutes']=[30,now];
              const started=mode==='quick-gap'?SRS.add(day,-40):mode==='quick-finish'?SRS.add(day,-45):day;
              doc['quick:course']=[{v:1,id:'demo-quick',started,created:now-1},now];
              if(mode==='quick-finish') {
                const book=JSON.parse(''' + json.dumps((SITE / 'data' / 'book.json').read_text(encoding='utf-8')).replace('<', '\u003c') + ''');
                for(const [word,ref] of Object.entries(book.search)) if(!ref[2]) {
                  const d=SRS.add(day,-4), event={d,word,result:'g',kind:'new',at:now-1,seconds:22};
                  doc[SRS.quickCheckKey(d,word)]=[event,now-1];
                }
              }
            }
            if (mode === 'exit') {
              for(const x of active()) doc['srs:'+x.word]=[SRS.rateRecall(x.card,'independent',day,{id:'exit-'+x.word}),now];
              doc['evening:'+previous]=[{finished:true,skipped:false,items:{historical:{word:'old',first:'independent'}}},now-1];
            }
            if (['complete','strengthen'].includes(mode)) {
              const plan=SRS.makeDailyPlan(active(),day,{cap:mode==='strengthen'?4:50,id:'demo-'+mode,created:now});
              doc['plan:'+day]=[plan,now];
              for(const [i,ref] of plan.items.entries()) {
                const c=doc['srs:'+ref.word][0], id=SRS.dailyAttempt(day,c.life);
                const result=mode==='strengthen'&&i>0?'failed':'independent';
                doc['srs:'+ref.word]=[SRS.rateRecall(c,result,day,{id}),now];
                doc[SRS.taskKey(day,c.life)]=[{d:day,word:ref.word,life:c.life,first:{result,at:now}},now];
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
              for (const [word, form, source, entry, book, no] of [
                ['operate', 'operating', 'u07-l04', 'swell', 'u06-l03', 75],
                ['essential', 'essential', 'u07-l02', 'rhythm', 'u02-l02', 11],
              ]) {
                const card = SRS.freshCard(previous, 'local-test-' + word);
                doc['vocab:'+word] = [{...card, w:word, x:form, k:source, e:entry, bk:[book,no,false], at:previous}, now];
              }
              doc['set:drillOrder'] = ['alpha', now];
            }
            if (mode !== 'onboarding') {
              for (const [k,v] of Object.entries({autoSay:false,autoEx:false,voice:'ava'})) doc['set:'+k]=[v,now];
            }
            if (localStorage.getItem('lx:local-test:sync:cfg')) {
              document.body.textContent = '测试专用存储中存在云同步配置，已停止初始化。';
              throw new Error('测试地址存在已有数据');
            }
            localStorage.setItem('lx:local-test:sync:doc', JSON.stringify(doc));
            location.replace('/' + ''' + destination + ''');</script>''')
            return
        super().do_GET()

if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 18775
    ThreadingHTTPServer(('127.0.0.1', port), Handler).serve_forever()
