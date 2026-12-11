"""部署前检查：每课都有音频清单，且清单里的音频已经在音频站上线。

用法：python pipeline/check_audio.py [--all] [--published-tree 文件 | --published-file-list 文件]
补充例句所需文件逐一核对；提供已部署的 Git 文件树时，用文件树核对并逐课抽查线上地址。
缺清单或文件 404 → 退出码 1，阻止部署（多半是忘了跑 publish_audio.py）。
"""
import argparse
import json
import random
import re
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from config import AUDIO, AUDIO_BASE, CONTEXT, DATA, LESSONS

VOICE_KEYS = ("ava", "andrew", "sonia", "ryan")


def supplemental_examples(lid):
    path = DATA / "examples" / f"{lid}.json"
    if path.exists():
        for examples in json.loads(path.read_text(encoding="utf-8"))["entries"].values():
            yield from examples


def context_sentences(lid):
    path = CONTEXT / f"{lid}.json"
    if not path.is_file():
        return []
    data = json.loads(path.read_text(encoding="utf-8"))
    return list(dict.fromkeys(example["en"] for examples in data.values() for example in examples))


def sentence_marks_ok(marks):
    return isinstance(marks, list) and bool(marks) and all(
        isinstance(mark, list) and len(mark) == 2
        and type(mark[0]) in (int, float) and mark[0] >= 0
        and isinstance(mark[1], str) and mark[1].strip()
        for mark in marks
    )


def sentence_words(sentence):
    return [word.lower() for word in re.findall(r"[A-Za-z']+", sentence)]


def supplemental_audio(manifest, examples, voices=VOICE_KEYS):
    """返回补充例句所需的文件哈希，以及清单中缺失的项目。"""
    keys, missing = set(), set()

    def add(key, label):
        if isinstance(key, str) and re.fullmatch(r"[a-f0-9]{16}", key):
            keys.add(key)
        else:
            missing.add(label)

    for example in examples:
        en, zh = example["en"], example["zh"]
        add(manifest["z"].get(zh), f"译文 {zh}")
        for voice in voices:
            sentence = manifest["s"].get(en, {}).get(voice, {})
            add(sentence.get("f"), f"例句 {en} [{voice}]")
            if not sentence_marks_ok(sentence.get("m")):
                missing.add(f"时间点 {en} [{voice}]")
            for word in sentence_words(en):
                add(manifest["w"].get(word, {}).get(voice), f"单词 {word} [{voice}]")
    return keys, sorted(missing)


def keys_of(m):
    w = [k for v in m["w"].values() for k in v.values()]
    s = [x["f"] for v in m["s"].values() for x in v.values()]
    z = list(m["z"].values())
    return w, s, z


def online(url):
    try:
        req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": "check-audio"})
        with urllib.request.urlopen(req, timeout=15) as response:
            return response.status == 200
    except urllib.error.URLError:
        return False


def main(check_all, published_tree=None, *, published_file_list=None):
    published = None
    if published_file_list is not None:
        published = set(published_file_list.read_text(encoding="utf-8-sig").splitlines())
    elif published_tree is not None:
        tree = json.loads(published_tree.read_text(encoding="utf-8"))
        if tree["truncated"]:
            raise SystemExit("已发布音频文件树不完整")
        published = {item["path"] for item in tree["tree"] if item["type"] == "blob" and item.get("size", 0) > 0}
    bad = 0
    checked = {}
    for f in sorted(LESSONS.glob("*.json")):
        lid = f.stem
        mf = AUDIO / f"{lid}.json"
        if not mf.exists():
            print(f"[FAIL] {lid}：没有音频清单，先跑 build_audio.py 和 publish_audio.py")
            bad += 1
            continue
        m = json.loads(mf.read_text(encoding="utf-8"))
        if not m.get("base"):
            print(f"[FAIL] {lid}：清单里没有音频站地址 base，重跑 build_audio.py")
            bad += 1
            continue
        w, s, z = keys_of(m)
        examples = list(supplemental_examples(lid))
        required, gaps = supplemental_audio(m, examples)
        context_keys = {record["f"] for en in context_sentences(lid) for record in m["s"].get(en, {}).values()}
        required.update(context_keys)
        for gap in gaps:
            print(f"[FAIL] {lid}：音频清单缺少{gap}")
        bad += bool(gaps)
        rnd = random.Random(lid)
        sample = w + s + z if check_all else rnd.sample(w, min(2, len(w))) + rnd.sample(s, min(2, len(s))) + rnd.sample(z, min(1, len(z)))
        offline_missing = []
        if published is not None and m["base"] == AUDIO_BASE:
            offline_missing = [key for key in required if f"{key}.mp3" not in published]
            if examples and not gaps:
                sample.append(m["s"][examples[0]["en"]][VOICE_KEYS[0]]["f"])
            if context_keys:
                sample.append(min(context_keys))
        else:
            sample.extend(sorted(required))
        sample = list(dict.fromkeys(sample))
        urls = {key: f"{m['base']}files/{key}.mp3" for key in sample}
        pending = [url for url in urls.values() if url not in checked]
        if pending:
            with ThreadPoolExecutor(16) as pool:
                checked.update(zip(pending, pool.map(online, pending)))
                retry = [url for url in pending if not checked[url]]
                for delay in (1, 3):
                    if not retry:
                        break
                    time.sleep(delay)
                    checked.update(zip(retry, pool.map(online, retry)))
                    retry = [url for url in retry if not checked[url]]
        missing = sorted(set(offline_missing + [key for key, url in urls.items() if not checked[url]]))
        status = "FAIL" if missing else "OK"
        print(f"[{status}] {lid}：查了 {len(sample)} 个，缺 {len(missing)} 个（{m['base']}）", flush=True)
        for k in missing[:5]:
            print(f"   缺 {k}.mp3")
        bad += bool(missing)
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--all", action="store_true")
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--published-tree", type=Path)
    source.add_argument("--published-file-list", type=Path)
    args = parser.parse_args()
    main(args.all, args.published_tree, published_file_list=args.published_file_list)
