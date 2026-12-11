"""第 5 步：用 edge-tts（微软神经网络语音）为一课生成音频。不花 LLM token。

用法：python pipeline/build_audio.py u07-l01 [--voices ava,ryan | --context-only]
产物：
  audio-store/files/<hash>.mp3     按「语音+文本」哈希命名，全书去重，已存在就跳过
  audio-store/files/<hash>.json    例句的逐词时间点（用于朗读高亮）
  site/data/audio/<lesson>.json    本课清单：文本 → 文件，base 记着音频站地址
生成后用 python pipeline/publish_audio.py 推送到音频仓库。
慢速播放由浏览器 playbackRate 实现，不单独生成慢速音频。
"""
import argparse
import asyncio
import hashlib
import json
import os
import re

from check_audio import context_sentences, sentence_marks_ok, sentence_words, supplemental_audio, supplemental_examples
from config import AUDIO, AUDIO_BASE, AUDIO_STORE, DATA, LESSONS

VOICES = {"ava": "en-US-AvaNeural", "andrew": "en-US-AndrewNeural",
          "sonia": "en-GB-SoniaNeural", "ryan": "en-GB-RyanNeural"}
ZH_VOICE = "zh-CN-XiaoxiaoNeural"
POS_ZH = {"n.": "名词", "v.": "动词", "adj.": "形容词", "adv.": "副词", "prep.": "介词",
          "conj.": "连词", "pron.": "代词", "phr.": "短语", "n. & v.": "名词和动词"}
FILES = AUDIO_STORE / "files"
NOTES = DATA / "notes"
# 并发数：本机 8 没问题；GitHub 服务器 IP 容易被限流，CI 里设 AUDIO_CONCURRENCY=3
SEM = asyncio.Semaphore(int(os.environ.get("AUDIO_CONCURRENCY", 8)))
RETRIES = 6
REQUEST_TIMEOUT = 60   # 秒；一句话正常几秒内完成


def phrase_spoken(b):
    """词组原形 → 朗读文本（与网页 sent.js 的 spoken 一致）：括号里可省的去掉，a/b 二选一读前一个，
    … 和 sth. 读 something，sb. 读 somebody，adj. 读 adjective"""
    t = re.sub(r"\([^)]*\)", " ", b)
    t = re.sub(r"(\S+?)/\S+", r"\1", t)
    t = t.replace("…", " something ")
    t = re.sub(r"\badj\.", "adjective", t).replace("+", " ")
    t = re.sub(r"\bsth\.", "something", t)
    t = re.sub(r"\bsb\.'s\b|\bsb's\b", "somebody's", t)
    t = re.sub(r"\bsb\.", "somebody", t)
    return re.sub(r"\s+", " ", t).strip()


def senses_zh(senses):
    """把 [{pos:'n.', mean:'[[边缘]]；利润'}] 转成适合朗读的中文"""
    parts = [POS_ZH.get(s["pos"], "") + "，" + s["mean"].replace("[[", "").replace("]]", "") for s in senses]
    return "。".join(parts)


def read_marks(mk):
    """读字幕标记缓存。早期在 Windows 本机生成的文件是系统默认编码（GBK）写的，云端按 UTF-8 读会炸：
    读不了就按 GBK 解，并改写成 UTF-8"""
    raw = mk.read_bytes()
    try:
        return json.loads(raw.decode("utf-8"))
    except UnicodeDecodeError:
        marks = json.loads(raw.decode("gbk"))
        mk.write_text(json.dumps(marks, ensure_ascii=False), encoding="utf-8")
        return marks


async def synth(text, voice, marks_wanted):
    key = hashlib.sha1(f"{voice}|{text}".encode()).hexdigest()[:16]
    mp3, mk = FILES / f"{key}.mp3", FILES / f"{key}.json"
    if mp3.is_file() and mp3.stat().st_size > 0:
        if not marks_wanted:
            return key, None, False
        if mk.is_file() and sentence_marks_ok(marks := read_marks(mk)):
            return key, marks, False
    import edge_tts

    async with SEM:
        for attempt in range(RETRIES):
            try:
                async def fetch():
                    com = edge_tts.Communicate(text, voice, boundary="WordBoundary")
                    audio, marks = b"", []
                    async for ch in com.stream():
                        if ch["type"] == "audio":
                            audio += ch["data"]
                        elif ch["type"] == "WordBoundary":
                            marks.append([round(ch["offset"] / 1e7, 3), ch["text"]])
                    return audio, marks
                # 连接挂死时 stream() 不会自己超时，会一直占着并发名额；限时后按失败重试
                audio, marks = await asyncio.wait_for(fetch(), REQUEST_TIMEOUT)
                if not audio or (marks_wanted and not sentence_marks_ok(marks)):
                    raise ValueError("音频或时间点为空")
                break
            except Exception as err:
                if attempt == RETRIES - 1:
                    # 放弃这一条：网页会退回浏览器语音，下次运行再补
                    print(f"  放弃：{voice} {text[:40]!r}（{type(err).__name__}）")
                    return None, None, False
                await asyncio.sleep(min(2 ** attempt * 2, 30))   # 2, 4, 8, 16, 30 秒
    mp3.write_bytes(audio)
    if marks_wanted:
        mk.write_text(json.dumps(marks, ensure_ascii=False), encoding="utf-8")
    return key, marks, True


def context_audio_jobs(manifest, sentences):
    """现有清单已包含对应音色、时间点和文件时，跳过该语音。"""
    for en in dict.fromkeys(sentences):
        for voice in manifest["voices"]:
            record = manifest["s"].get(en, {}).get(voice, {})
            key = record.get("f")
            if (not isinstance(key, str) or not re.fullmatch(r"[a-f0-9]{16}", key)
                    or not sentence_marks_ok(record.get("m"))):
                yield en, voice
                continue
            mp3 = FILES / f"{key}.mp3"
            if not mp3.is_file() or mp3.stat().st_size == 0:
                yield en, voice


def preserve_context_audio(manifest, previous, sentences):
    if manifest["base"] != previous.get("base"):
        return
    for en in sentences:
        for voice, record in previous["s"].get(en, {}).items():
            if voice in manifest["voices"]:
                manifest["s"].setdefault(en, {}).setdefault(voice, record)


async def append_context_audio(lid):
    sentences = context_sentences(lid)
    if not sentences:
        raise SystemExit(f"{lid}：没有词块练习例句，请检查课程 id")
    path = AUDIO / f"{lid}.json"
    if not path.is_file():
        raise SystemExit(f"{lid}：没有原有音频清单，请先运行普通音频任务")
    manifest = json.loads(path.read_text(encoding="utf-8"))
    if manifest["base"] != AUDIO_BASE:
        raise SystemExit(f"{lid}：原有清单使用了其他音频站，无法追加到当前音频站")
    FILES.mkdir(parents=True, exist_ok=True)
    jobs = list(context_audio_jobs(manifest, sentences))
    if not jobs:
        print(f"{lid}：词块练习 {len(sentences)} 句，音频已齐全")
        return

    records = await asyncio.gather(*(synth(en, VOICES[voice], True) for en, voice in jobs))
    missing = []
    for (en, voice), (key, marks, _) in zip(jobs, records):
        if key and sentence_marks_ok(marks):
            manifest["s"].setdefault(en, {})[voice] = {"f": key, "m": marks}
        else:
            missing.append(f"{en} [{voice}]")
    if missing:
        raise SystemExit(f"{lid}：词块例句音频生成不完整\n" + "\n".join(missing))
    temporary = path.with_suffix(".json.tmp")
    temporary.write_text(json.dumps(manifest, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    temporary.replace(path)
    print(f"{lid}：词块练习 {len(sentences)} 句，新增 {len(jobs)} 条音色记录")


async def main(lid, voice_keys):
    d = json.loads((LESSONS / f"{lid}.json").read_text(encoding="utf-8"))
    FILES.mkdir(parents=True, exist_ok=True)
    AUDIO.mkdir(parents=True, exist_ok=True)
    words, sentences, zh, meaning = [], [], [], {}

    def add_example(example):
        sentences.append(example["en"])
        zh.append(example["zh"])
        words.extend(sentence_words(example["en"]))

    for g in d["groups"]:
        for e in g["entries"]:
            words.append(e["word"])
            meaning[e["word"]] = senses_zh([s for p in e["prons"] for s in p["senses"]])
            if e.get("ex"):
                add_example(e["ex"])
            for x in e.get("ext", []):
                words.append(x["word"])
                meaning.setdefault(x["word"], senses_zh(x["senses"]))
    examples = list(supplemental_examples(lid))
    for example in examples:
        add_example(example)
    zh += meaning.values()
    words, sentences, zh = (list(dict.fromkeys(v)) for v in (words, sentences, zh))
    # 例句里标出的词组（data/notes，书外补充）：按原形读，点词组时播放
    nf = NOTES / f"{lid}.json"
    notes = json.loads(nf.read_text(encoding="utf-8")).get("sents", {}) if nf.exists() else {}
    phrases = list(dict.fromkeys(p["b"] for n in notes.values() for p in n.get("ph", []) if p.get("b")))

    # z：中文文本 → 文件；m：单词 → 其释义朗读文本（磨耳朵用）；p：词组原形 → 文件
    manifest = {"base": AUDIO_BASE, "voices": voice_keys, "w": {}, "s": {}, "z": {}, "m": meaning, "p": {}}
    made = failed = 0

    async def do_word(w, vk):
        nonlocal made, failed
        key, _, new = await synth(w, VOICES[vk], False)
        if key:
            manifest["w"].setdefault(w, {})[vk] = key
        failed += not key
        made += new

    async def do_sent(s, vk):
        nonlocal made, failed
        key, marks, new = await synth(s, VOICES[vk], True)
        if key:
            manifest["s"].setdefault(s, {})[vk] = {"f": key, "m": marks}
        failed += not key
        made += new

    async def do_phrase(b, vk):
        nonlocal made, failed
        key, _, new = await synth(phrase_spoken(b), VOICES[vk], False)
        if key:
            manifest["p"].setdefault(b, {})[vk] = key
        failed += not key
        made += new

    async def do_zh(t):
        nonlocal made, failed
        key, _, new = await synth(t, ZH_VOICE, False)
        if key:
            manifest["z"][t] = key
        failed += not key
        made += new

    jobs = [do_zh(t) for t in zh]
    for vk in voice_keys:
        # 同一音色下如果词和短句文本相同，先生成带时间点的音频，词条随后复用。
        jobs += [do_sent(s, vk) for s in sentences]
    await asyncio.gather(*jobs)
    jobs = []
    for vk in voice_keys:
        jobs += [do_word(w, vk) for w in words] + [do_phrase(b, vk) for b in phrases]
    await asyncio.gather(*jobs)

    _, missing = supplemental_audio(manifest, examples, voice_keys)
    if missing:
        raise SystemExit(f"{lid}：补充例句音频生成不完整\n" + "\n".join(missing))

    out = AUDIO / f"{lid}.json"
    if (sentences_context := context_sentences(lid)) and out.is_file():
        previous = json.loads(out.read_text(encoding="utf-8"))
        preserve_context_audio(manifest, previous, sentences_context)
    out.write_text(json.dumps(manifest, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    size = sum(f.stat().st_size for f in FILES.glob("*.mp3"))
    print(f"{lid}：{len(words)} 词 × {len(voice_keys)} 声，{len(sentences)} 句，词组 {len(phrases)} 个，中文 {len(zh)} 条；"
          f"新生成 {made} 个文件，失败 {failed} 个；音频库共 {size // 1024} KB")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("lesson")
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--voices", default="ava,andrew,sonia,ryan")
    mode.add_argument("--context-only", action="store_true")
    a = ap.parse_args()
    asyncio.run(append_context_audio(a.lesson) if a.context_only else main(a.lesson, a.voices.split(",")))
