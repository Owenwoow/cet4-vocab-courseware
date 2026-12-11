"""第 3 步：校验 Lesson JSON。不花 token，专门拦截抽取错误。

用法：python pipeline/validate.py [u07-l01 ...]   不给参数则校验全部
退出码：有 ERROR 时为 1。WARN 需要人看一眼，不阻断。
"""
import json
import re
import sys

from config import CONTEXT, DATA, LESSONS, ROOT
from gloss_words import example_gloss_errors, lemma_candidates

VIDEO_SOURCES = ROOT / "pipeline" / "video_sources.json"

POS = {"n.", "v.", "adj.", "adv.", "prep.", "conj.", "pron.", "num.", "art.",
       "int.", "aux.", "modal v.", "phr.", "n. & v.", "v. & n.", "adj. & adv.", "adv. & adj."}
TIP_TYPES = {"联想", "构词", "谐音", "对照"}
EX_TYPES = {"真", "例"}
REL = {"扩", "近义", "相关", "形近", "反义", "同根", "音近", "加s", None}
# IPA 允许的字符；OCR 常把 ˈ 认成 '，把 ː 认成 :
IPA_OK = re.compile(r"^/[a-zA-Zɑɒæʌəɜɪʊɔeiuːˈˌθðʃʒŋɡ()\s.-]+/$")


class Report:
    def __init__(self, lid):
        self.lid, self.errors, self.warns = lid, [], []

    def err(self, where, msg):
        self.errors.append(f"{where}: {msg}")

    def warn(self, where, msg):
        self.warns.append(f"{where}: {msg}")


def check_ipa(r, where, ipa):
    if not ipa:
        r.err(where, "缺少音标")
    elif "uːə" in ipa:
        r.warn(where, f"音标 {ipa} 里的 uːə 多半应为 ʊə（如 /ɪnˈʃʊə(r)/）")
    elif not IPA_OK.match(ipa):
        bad = "".join(sorted({c for c in ipa.strip("/") if not IPA_OK.match(f"/{c}/")}))
        r.warn(where, f"音标含可疑字符 {bad!r}：{ipa}")


def check_senses(r, where, senses):
    if not senses:
        r.err(where, "缺少释义")
    for s in senses:
        if s.get("pos") not in POS:
            r.warn(where, f"未登记的词性 {s.get('pos')!r}")
        m = s.get("mean", "")
        if not m:
            r.err(where, "释义为空")
        if m.count("[[") != m.count("]]"):
            r.err(where, f"下划线标记 [[ ]] 不成对：{m}")


def phrase_in(sentence, phrase):
    return re.search(r"(?<![A-Za-z])" + re.escape(phrase) + r"(?![A-Za-z])", sentence, re.I)


def map_words(node, out):
    out.append((node["w"], node.get("rel")))
    for c in node.get("children", []):
        map_words(c, out)
    return out


def unsure_marks(node, path=""):
    """抽取模型对认不清的字标了 ⟨?⟩，全部列出给人看"""
    if isinstance(node, str):
        return [f"{path} = {node}"] if "⟨?⟩" in node else []
    items = node.items() if isinstance(node, dict) else enumerate(node) if isinstance(node, list) else []
    return [m for k, v in items for m in unsure_marks(v, f"{path}.{k}" if path else str(k))]


def validate(path):
    d = json.loads(path.read_text(encoding="utf-8"))
    r = Report(d.get("id", path.stem))
    for m in unsure_marks(d):
        r.warn("认不清", m)
    us = d.get("unit_summary")
    if us is not None and set(us) != {"groups", "words", "ext", "zhen", "li"}:
        r.err("单元小结", f"字段应为 groups/words/ext/zhen/li，实际 {sorted(us)}")
    expect_no = 1
    seen = set()
    for g in d["groups"]:
        gw = f"词群{g['no']}"
        if not g.get("title"):
            r.err(gw, "缺少标题")
        in_group = set()
        for e in g["entries"]:
            w = f"{gw} #{e.get('no')} {e.get('word')}"
            if e.get("no") != expect_no:
                r.err(w, f"序号不连续，期望 {expect_no}（漏抽或重抽？）")
                expect_no = e.get("no", expect_no)
            expect_no += 1
            if e["word"] in seen:
                r.err(w, "重复词条")
            seen.add(e["word"])
            in_group.add(e["word"])
            if e.get("freq") not in (1, 2, 3):
                r.err(w, f"考频应为 1~3，实际 {e.get('freq')}")
            if not e.get("prons"):
                r.err(w, "缺少 prons")
            for p in e.get("prons", []):
                check_ipa(r, w, p.get("ipa"))
                check_senses(r, w, p.get("senses"))
            tip = e.get("tip")
            if tip and tip.get("type") not in TIP_TYPES:
                r.warn(w, f"未登记的记忆法类型 {tip.get('type')!r}")
            ex = e.get("ex")
            if ex:
                if ex.get("type") not in EX_TYPES:
                    r.err(w, f"例句类型应为 真/例，实际 {ex.get('type')!r}")
                if ex.get("type") == "真" and not ex.get("year"):
                    r.err(w, "真题例句缺少年份")
                if not ex.get("en") or not ex.get("zh"):
                    r.err(w, "例句或译文为空")
                if re.search("[‘’“”]", ex.get("en", "")):
                    r.err(w, "英文例句里有弯引号，撇号/引号要用直的 ' \"（否则网页点读会把 wasn’t 拆成两个词）")
                for k in ex.get("key", []):
                    if not phrase_in(ex["en"], k):
                        r.err(w, f"重点词 {k!r} 不在例句中")
                if not ex.get("key"):
                    r.warn(w, "例句没有标重点词")
            else:
                r.warn(w, "没有例句（确认书上确实没有，或在下一页）")
            for x in e.get("ext", []):
                xw = f"{w} → 扩展 {x.get('word')}"
                in_group.add(x["word"])
                check_ipa(r, xw, x.get("ipa"))
                check_senses(r, xw, x.get("senses"))
        # 思维导图与词条互相核对
        nodes = map_words(g["map"], [])[1:]
        for word, rel in nodes:
            # 书上也有「pet相关」「去et」这类临时标签，短标签都放行，只拦明显抄错的长串
            if rel not in REL and len(rel) > 6:
                r.warn(gw, f"导图关系 {rel!r} 过长，确认是否抄错")
        names = {n for n, _ in nodes}
        root = g["map"]["w"]
        for e in g["entries"]:
            if e["word"] not in names and e["word"] not in root:   # 根节点可能就是词条，如「device 相关」
                r.warn(gw, f"词条 {e['word']} 不在导图里")
        for n in names - in_group:
            r.warn(gw, f"导图词 {n} 在本词群找不到词条/扩展词")
    check_roots(r, d)
    check_notes(r, d)
    check_examples(r, d)
    check_context(r, d)
    check_video(r, d)
    return r, len(seen)


WORD_CH = re.compile(r"[A-Za-z']")
EXAMPLE_IRREGULAR = {"overcame": "overcome", "undertook": "undertake", "overheard": "overhear"}


def is_example_target(word, key):
    if key == word:
        return True
    if not re.fullmatch(r"[a-z']+", key):
        return False
    if word in lemma_candidates(key) or EXAMPLE_IRREGULAR.get(key) == word:
        return True
    return re.sub(r"([b-df-hj-np-tv-z])\1(?:ed|ing)$", r"\1", key) == word


def check_examples(r, data):
    path = DATA / "examples" / f"{data['id']}.json"
    if not path.exists():
        return
    try:
        supplemental = json.loads(path.read_text(encoding="utf-8"))
        entries = supplemental["entries"]
        if not isinstance(entries, dict):
            raise ValueError("entries 应为对象")
    except (ValueError, KeyError, TypeError) as exc:
        r.err("补充例句", f"读取失败：{exc}")
        return
    errors_before = len(r.errors)
    by_no = {str(e["no"]): e for g in data["groups"] for e in g["entries"]}
    for no, examples in entries.items():
        entry = by_no.get(no)
        if entry is None:
            r.err("补充例句", f"没有词条 #{no}")
            continue
        where = f"补充例句 #{no} {entry['word']}"
        if not isinstance(examples, list) or not 1 <= len(examples) <= 3:
            r.err(where, "每个词条应有 1–3 条补充用法")
            continue
        seen = {(entry.get("ex") or {}).get("en", "").strip().casefold()}
        for item in examples:
            if not isinstance(item, dict):
                r.err(where, "用法应为对象")
                continue
            en, zh, keys = item.get("en"), item.get("zh"), item.get("key")
            if not isinstance(en, str) or en != en.strip() or not re.search(r"[A-Za-z]", en) or re.search(r"[‘’“”\r\n]", en):
                r.err(where, f"英文缺失或格式错误：{en!r}")
                continue
            if en.casefold() in seen:
                r.err(where, f"例句重复：{en}")
            seen.add(en.casefold())
            if not isinstance(zh, str) or not zh.strip():
                r.err(where, f"缺译文：{en}")
            if not isinstance(keys, list) or not keys or any(
                not isinstance(k, str) or not k.strip() or not phrase_in(en, k) for k in keys
            ):
                r.err(where, f"重点词空缺或不在例句里：{en}")
            elif any(not is_example_target(entry["word"].lower(), k.lower()) for k in keys):
                r.err(where, f"只能高亮目标词或其词形：{en}")
    if len(r.errors) == errors_before:
        gloss = DATA / "gloss" / path.name
        definitions = json.loads(gloss.read_text(encoding="utf-8")) if gloss.exists() else {}
        for error in example_gloss_errors(data, entries, definitions):
            r.err("补充例句", error)


CONTEXT_FIELDS = {"en", "form", "zh", "pos", "sense", "chunks", "target", "distractors"}
CONTEXT_IRREGULAR = {"bases": "basis", "bent": "bend", "bound": "bind", "formulae": "formula",
                     "undid": "undo", "undone": "undo"}
CONTEXT_FORM = re.compile(r"[A-Za-z]+(?:['-][A-Za-z]+)*(?: [A-Za-z]+(?:['-][A-Za-z]+)*)*")
HAN = re.compile(r"[\u3400-\u9fff]")


def is_context_form(word, form):
    """词组可变化一个组成词，其余组成词保留原样。"""
    base = re.split(r"[ -]", word.casefold())
    actual = re.split(r"[ -]", form.casefold())
    if len(base) != len(actual) or re.findall(r"[ -]", word) != re.findall(r"[ -]", form):
        return False
    changes = [(a, b) for a, b in zip(base, actual) if a != b]
    if len(changes) != 1:
        return not changes
    a, b = changes[0]
    return is_example_target(a, b) or CONTEXT_IRREGULAR.get(b) == a


def read_unique_keys(pairs):
    data = {}
    for key, value in pairs:
        if key in data:
            raise ValueError(f"字段重复 {key!r}")
        data[key] = value
    return data


def sentence_identity(text):
    return tuple(re.findall(r"[a-z0-9']+", text.casefold().replace("’", "'")))


def chinese_text(value):
    return (isinstance(value, str) and value == value.strip()
            and not re.search(r"[\r\n]", value) and bool(HAN.search(value)))


def visible_chunk(text):
    return re.sub(r"[\s，。！？、；：,.!?;:]+", "", text)


def check_context_chunks(r, where, item):
    chunks = item["chunks"]
    if not isinstance(chunks, list) or not 4 <= len(chunks) <= 6 or not all(map(chinese_text, chunks)):
        r.err(where, "chunks 应为 4–6 个非空中文词块")
        return
    shown = {visible_chunk(chunk) for chunk in chunks}
    if len(shown) != len(chunks):
        r.err(where, "正确词块有重复")
    if (any(re.search(r"[。！？]", chunk) for chunk in chunks) or not isinstance(item["zh"], str)
            or item["zh"][:-1] != "".join(chunks) or item["zh"][-1:] not in ("。", "！", "？")):
        r.err(where, "zh 必须由 chunks 按原顺序拼接，再加一个中文句末标点")
    if type(item["target"]) is not int or not 0 <= item["target"] < len(chunks):
        r.err(where, "target 应是正确词块的有效下标（从 0 开始）")

    distractors = item["distractors"]
    if not isinstance(distractors, list) or not 1 <= len(distractors) <= 2:
        r.err(where, "distractors 应为 1–2 个干扰块")
    else:
        for distractor in distractors:
            if (not isinstance(distractor, dict) or set(distractor) != {"text", "hint"}
                    or not all(map(chinese_text, distractor.values()))):
                r.err(where, "干扰块须有非空的中文 text 和 hint")
                continue
            text = visible_chunk(distractor["text"])
            if text in shown:
                r.err(where, f"干扰块与其它词块重复：{distractor['text']}")
            shown.add(text)

    alternatives = item.get("alternatives", [])
    if not isinstance(alternatives, list):
        r.err(where, "alternatives 应为排列数组")
        return
    standard = tuple(range(len(chunks)))
    seen = {standard}
    for order in alternatives:
        if (not isinstance(order, list) or not all(type(i) is int for i in order)
                or tuple(sorted(order)) != standard):
            r.err(where, f"替代顺序必须包含每个正确词块的下标各一次：{order!r}")
        elif tuple(order) in seen:
            r.err(where, f"替代顺序重复或与默认顺序相同：{order!r}")
        else:
            seen.add(tuple(order))


def check_context(r, data):
    path = CONTEXT / f"{data['id']}.json"
    if not path.exists():
        return
    try:
        context = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=read_unique_keys)
        if not isinstance(context, dict):
            raise ValueError("顶层应为以词条原文为键的对象")
    except (ValueError, OSError) as exc:
        r.err("词块练习", f"读取失败：{exc}")
        return

    entries = {e["word"]: e for g in data["groups"] for e in g["entries"]}
    for word in sorted(entries.keys() - context.keys()):
        r.err("词块练习", f"缺少词条 {word}")
    for word in sorted(context.keys() - entries.keys()):
        r.err("词块练习", f"本课没有词条 {word}")

    seen = {sentence_identity(e["ex"]["en"]) for e in entries.values() if (e.get("ex") or {}).get("en")}
    examples_path = DATA / "examples" / path.name
    if examples_path.exists():
        try:
            existing = json.loads(examples_path.read_text(encoding="utf-8"))["entries"]
            seen.update(sentence_identity(example["en"]) for items in existing.values() for example in items)
        except (AttributeError, KeyError, OSError, TypeError, ValueError):
            r.err("词块练习", "无法读取展示用补充例句以核对重复")

    for word, entry in entries.items():
        if word not in context:
            continue
        where = f"词块练习 {word}"
        items = context[word]
        if not isinstance(items, list) or not 2 <= len(items) <= 3:
            r.err(where, "每词应有 2–3 条独立例句")
            continue
        senses = [(s["pos"], s["mean"].replace("[[", "").replace("]]", ""))
                  for p in entry["prons"] for s in p["senses"]]
        for index, item in enumerate(items, 1):
            label = f"{where} 第 {index} 句"
            if not isinstance(item, dict) or not CONTEXT_FIELDS <= item.keys() <= CONTEXT_FIELDS | {"alternatives"}:
                r.err(label, "字段不符合词块练习格式")
                continue
            en, form, pos, sense = (item[k] for k in ("en", "form", "pos", "sense"))
            if not isinstance(en, str) or en != en.strip() or not re.search(r"[A-Za-z]", en) or re.search(r"[‘’“”\r\n]", en):
                r.err(label, "英文例句缺失或格式错误")
            else:
                identity = sentence_identity(en)
                if identity in seen:
                    r.err(label, f"例句与展示例句或本课其他测试句重复：{en}")
                seen.add(identity)
                if (not isinstance(form, str) or not CONTEXT_FORM.fullmatch(form) or not is_context_form(word, form)
                        or not re.search(r"(?<![A-Za-z0-9'])" + re.escape(form) + r"(?![A-Za-z0-9'])", en, re.I)):
                    r.err(label, f"form 必须是出现在英文单词边界上的目标词或其词形：{form!r}")
            if not chinese_text(sense) or not any(pos == p and sense in mean for p, means in senses for mean in means.split("；")):
                r.err(label, f"pos 和 sense 必须对应词卡上的同一词性及释义：{pos!r} {sense!r}")
            check_context_chunks(r, label, item)


def find_at_boundary(s, t, start=0):
    """t 在 s 里从 start 起第一次出现、两端落在单词边界上的位置；找不到返回 -1。
    与网页 sentenceHTML 的定位规则一致（单词 = 字母和撇号）"""
    i = s.find(t, start)
    while i >= 0:
        before = s[i - 1] if i > 0 else ""
        after = s[i + len(t)] if i + len(t) < len(s) else ""
        if not (before and WORD_CH.match(before)) and not (after and WORD_CH.match(after)):
            return i
        i = s.find(t, i + 1)
    return -1


def locate_phrases(s, ph):
    """按定位规则给每条 ph 找位置：单段取第一次出现；同一 b 的后续段从上一段结尾之后找。
    返回 [(起, 止) 或 None]"""
    last_end, out = {}, []
    for p in ph:
        t, b = p.get("t", ""), p.get("b", "")
        i = find_at_boundary(s, t, last_end.get(b, 0)) if t else -1
        if i < 0:
            out.append(None)
            continue
        out.append((i, i + len(t)))
        last_end[b] = i + len(t)
    return out


def check_notes(r, data):
    """例句词组与语法解析（site/data/notes/，书外补充）"""
    f = DATA / "notes" / f"{data['id']}.json"
    if not f.exists():
        return
    sents = {e["ex"]["en"] for g in data["groups"] for e in g["entries"] if e.get("ex")}
    notes = json.loads(f.read_text(encoding="utf-8")).get("sents")
    if not isinstance(notes, dict):
        r.err("词组解析", "缺少 sents 对象")
        return
    for s, n in notes.items():
        where = f"词组解析「{s[:40]}{'…' if len(s) > 40 else ''}」"
        if s not in sents:
            r.err(where, "本课没有这句例句（键要和 ex.en 逐字相同）")
            continue
        ph = n.get("ph", [])
        if not isinstance(ph, list):
            r.err(where, "ph 应为数组")
            ph = []
        for p in ph:
            for k in ("t", "b", "m"):
                if not str(p.get(k, "")).strip():
                    r.err(where, f"词组 {p.get('t')!r} 的 {k} 为空")
        spans = locate_phrases(s, ph)
        taken = []   # (起, 止, b)
        for p, sp in zip(ph, spans):
            t = p.get("t", "")
            if t and not (WORD_CH.match(t[0]) and WORD_CH.match(t[-1])):
                r.err(where, f"词组片段 {t!r} 首尾应是单词，不要带空格或标点")
            if sp is None:
                r.err(where, f"词组片段 {t!r} 不在句中，或没落在单词边界上")
                continue
            for a, z, b in taken:
                if sp[0] < z and a < sp[1] and b != p.get("b"):
                    r.err(where, f"词组 {p.get('b')!r} 的片段 {p.get('t')!r} 和词组 {b!r} 重叠")
            taken.append((*sp, p.get("b")))
        an = n.get("an")
        if an is None:
            continue
        if "talk" in an:
            check_talk(r, where, s, an)
            continue
        r.err(where, "解析必须是 talk 格式（对话带练），见 pipeline/prompts/notes.md")


TALK_KEYS = {"talk", "order", "sum", "cmp"}


def check_talk(r, where, s, an):
    """对话带练式解析：talk 1~6 块（t 是英文片段，按顺序出现在原句里，可省；s 是带练文字），
    order 排顺序（选填），sum 合起来的译文，cmp 和书译的对照"""
    extra = set(an) - TALK_KEYS
    if extra:
        r.err(where, f"解析里有多余的字段 {sorted(extra)}（只能有 talk/order/sum/cmp）")
    talk = an.get("talk")
    if not isinstance(talk, list) or not 1 <= len(talk) <= 6:
        r.err(where, f"talk 应为 1~6 块，实际 {len(talk) if isinstance(talk, list) else talk!r}")
        talk = talk if isinstance(talk, list) else []
    pos = 0
    for i, b in enumerate(talk, 1):
        if not isinstance(b, dict) or not str(b.get("s", "")).strip():
            r.err(where, f"第 {i} 块的带练文字 s 为空")
            continue
        t = b.get("t", "")
        if t:
            j = s.find(t, pos)
            if j < 0:
                r.err(where, f"第 {i} 块的英文片段 {t[:30]!r} 不在原句里，或顺序不对（要按句中先后）")
            else:
                pos = j + len(t)
    for k in ("order", "sum", "cmp"):
        if k in an and not str(an[k]).strip():
            r.err(where, f"{k} 写了但是空的（不需要就删掉这个字段）")


def check_roots(r, data):
    """词根法补充（site/data/roots/，书外）：只给书上用联想/谐音法的词条补。"""
    f = DATA / "roots" / f"{data['id']}.json"
    if not f.exists():
        return
    tips = {e["word"]: (e.get("tip") or {}).get("type") for g in data["groups"] for e in g["entries"]}
    for word, text in json.loads(f.read_text(encoding="utf-8")).get("words", {}).items():
        where = f"词根补充 {word}"
        if word not in tips:
            r.err(where, "本课没有这个词条")
        elif tips[word] not in ("联想", "谐音"):
            r.err(where, f"书上已是「{tips[word]}」法，不需要补词根")
        if not isinstance(text, str) or "→" not in text:
            r.err(where, f"格式应为「词根（含义）+ … → 词义」：{text!r}")


_video_table = None


def video_table():
    """pipeline/video_sources.json：{视频id: 视频}（只读一次）"""
    global _video_table
    if _video_table is None:
        _video_table = {v["id"]: v for v in json.loads(VIDEO_SOURCES.read_text(encoding="utf-8"))}
    return _video_table


def check_video(r, data):
    """讲解视频时间点（site/data/video/，video_align.py 生成）：
    词条号都在本课；视频 id 在视频表里；分 P 在该视频用到的范围内；秒数在 0 ~ 该分 P 时长；
    同一视频内 (分P, 秒) 按词条顺序不减"""
    f = DATA / "video" / f"{data['id']}.json"
    if not f.exists():
        return
    d = json.loads(f.read_text(encoding="utf-8"))
    table = video_table()
    if d.get("lesson") != data["id"]:
        r.err("视频", f"lesson 应为 {data['id']}，实际 {d.get('lesson')!r}")
    ids = []
    for s in d.get("sources", []):
        v = table.get(s.get("id"))
        if not v:
            r.err("视频", f"sources 里的 {s.get('id')!r} 不在视频表 video_sources.json 里")
            continue
        if s.get("bv") != v["bv"]:
            r.err("视频", f"{s['id']} 的 bv 应为 {v['bv']}，实际 {s.get('bv')!r}")
        if not isinstance(s.get("alive"), bool):
            r.err("视频", f"{s['id']} 的 alive 应为 true/false")
        ids.append(s["id"])
    nos = [e["no"] for g in data["groups"] for e in g["entries"]]
    entries = d.get("entries", {})
    for no in entries:
        if not no.isdigit() or int(no) not in nos:
            r.err("视频", f"词条号 {no!r} 不在本课")
    last = {}
    for no in nos:
        e = entries.get(str(no))
        if not e:
            r.warn("视频", f"#{no} 没有任何视频")
            continue
        for vid, val in e.items():
            where = f"视频 #{no} {vid}"
            if vid not in ids:
                r.err(where, "不在本课的 sources 里")
                continue
            v = table[vid]
            ok = (isinstance(val, list) and len(val) in (2, 3) and all(type(x) is int for x in val)
                  and (len(val) == 2 or val[2] == 1))
            if not ok:
                r.err(where, f"应为 [分P, 秒] 或 [分P, 秒, 1]，实际 {val!r}")
                continue
            p, sec = val[:2]
            if not v["pages"][0] <= p <= v["pages"][1]:
                r.err(where, f"分 P {p} 不在该视频用到的范围 P{v['pages'][0]}–P{v['pages'][1]}")
                continue
            dur = v.get("durations", {}).get(str(p))
            if dur is None:
                r.err(where, f"视频表里没有 P{p} 的时长（跑一次 video_align.py 会补上）")
                continue
            if not 0 <= sec <= dur:
                r.err(where, f"秒数 {sec} 超出 0 ~ {dur}")
                continue
            if (p, sec) < last.get(vid, (0, 0)):
                r.err(where, f"(P{p}, {sec}s) 早于前一个词条的 (P{last[vid][0]}, {last[vid][1]}s)，应按词条顺序不减")
            last[vid] = (p, sec)


def main(ids):
    files = [LESSONS / f"{i}.json" for i in ids] if ids else sorted(LESSONS.glob("*.json"))
    failed = False
    if not ids:
        unknown = {f.name for f in CONTEXT.glob("*.json")} - {f.name for f in files}
        for name in sorted(unknown):
            print(f"[FAIL] 词块练习 {name}：没有对应的课")
        failed |= bool(unknown)
    for f in files:
        r, n = validate(f)
        status = "FAIL" if r.errors else "OK"
        print(f"[{status}] {r.lid}：{n} 个词条，{len(r.errors)} 错误，{len(r.warns)} 提醒")
        for m in r.errors:
            print("  ERROR", m)
        for m in r.warns:
            print("  WARN ", m)
        failed |= bool(r.errors)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main(sys.argv[1:])
