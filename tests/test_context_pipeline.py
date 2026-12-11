import json
import io
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "pipeline"))

from build_audio import append_context_audio, context_audio_jobs, preserve_context_audio
from check_audio import context_sentences, main as check_published_audio
from config import AUDIO_BASE
from validate import Report, check_context, is_context_form


LID = "u99-l01"
SENTENCE = "She bent the wire in the yard."
RECORD = {"f": "a" * 16, "m": [[0.04, "She"], [0.4, "bent"]]}


def example(**changes):
    return {"en": SENTENCE, "form": "bent", "zh": "她在院子里把铁丝折弯了。",
            "pos": "v.", "sense": "折弯", "chunks": ["她", "在院子里", "把铁丝", "折弯了"],
            "target": 3, "distractors": [{"text": "拉直了", "hint": "bent 表示让铁丝出现弯曲。"}], **changes}


class ContextValidationTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.data = Path(directory.name)
        self.context = self.data / "context"
        self.context.mkdir()
        self.lesson = {"id": LID, "groups": [{"entries": [{
            "word": "bend", "ex": {"en": "The road bends to the left."},
            "prons": [{"senses": [{"pos": "v.", "mean": "[[使弯曲]]；[[折弯]]"},
                                 {"pos": "n.", "mean": "[[弯道]]"}]}],
        }]}]}

    def validate(self, item=None):
        if item is not None:
            data = {"bend": [item, example(en="I bent the clip with my fingers.")]}
            (self.context / f"{LID}.json").write_text(json.dumps(data), encoding="utf-8")
        report = Report(LID)
        with patch("validate.CONTEXT", self.context), patch("validate.DATA", self.data):
            check_context(report, self.lesson)
        return report.errors

    def test_missing_file_and_valid_complete_file(self):
        self.assertEqual(self.validate(), [])
        self.assertEqual(self.validate(example(alternatives=[[1, 0, 2, 3]])), [])

    def test_requires_expected_word_keys(self):
        (self.context / f"{LID}.json").write_text('{"bent": []}', encoding="utf-8")
        errors = self.validate()
        self.assertTrue(any("缺少词条 bend" in error for error in errors))
        self.assertTrue(any("本课没有词条 bent" in error for error in errors))

    def test_rejects_bad_fields_and_original_sentences(self):
        bad_cases = [
            (example(en="The road bends to the left!", form="bends"), "重复"),
            (example(en="The metal is unbent."), "英文单词边界"),
            (example(form="folded"), "英文单词边界"),
            (example(pos="n."), "词性及释义"),
            (example(zh=[]), "句末标点"),
            (example(target=True), "有效下标"),
            (example(distractors=[{"text": "折弯了，", "hint": "这就是正确词块。"}]), "其它词块重复"),
            (example(alternatives=[[0, 1, 1, 3]]), "各一次"),
            (example(alternatives=[[0, 1, 2, 3]]), "默认顺序相同"),
        ]
        for item, message in bad_cases:
            with self.subTest(message=message):
                self.assertTrue(any(message in error for error in self.validate(item)))

    def test_excludes_display_supplements(self):
        examples = self.data / "examples"
        examples.mkdir()
        (examples / f"{LID}.json").write_text(
            json.dumps({"entries": {"1": [{"en": SENTENCE}]}}), encoding="utf-8")
        self.assertTrue(any("展示例句" in error for error in self.validate(example())))

    def test_phrase_form_changes_keep_other_words(self):
        self.assertTrue(is_context_form("look up", "Looked up"))
        self.assertFalse(is_context_form("look up", "looked into"))
        self.assertFalse(is_context_form("look up", "look-up"))


class ContextAudioTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.audio = Path(directory.name)
        self.files = self.audio / "files"
        self.files.mkdir()
        self.manifest = {"base": AUDIO_BASE, "voices": ["ava", "ryan"],
                         "w": {"bend": {"ava": "z"}},
                         "s": {"An existing sentence.": {"ava": RECORD}, SENTENCE: {"ava": RECORD}},
                         "z": {"现有译文": "z"}, "p": {}, "m": {"bend": "折弯"}}
        (self.files / f"{RECORD['f']}.mp3").write_bytes(b"test fixture")
        self.path = self.audio / f"{LID}.json"
        self.path.write_text(json.dumps(self.manifest), encoding="utf-8")

    def test_load_sentences_and_skip_ready_voice(self):
        folder = self.audio / "context"
        folder.mkdir()
        (folder / f"{LID}.json").write_text(json.dumps({"bend": [example(), example()]}), encoding="utf-8")
        with patch("check_audio.CONTEXT", folder), patch("build_audio.FILES", self.files):
            self.assertEqual(context_sentences("missing"), [])
            sentences = context_sentences(LID)
            self.assertEqual(sentences, [SENTENCE])
            self.assertEqual(list(context_audio_jobs(self.manifest, sentences)), [(SENTENCE, "ryan")])

    async def test_only_appends_missing_sentence_voice(self):
        generated = "b" * 16
        synth = AsyncMock(return_value=(generated, RECORD["m"], True))
        with patch("build_audio.AUDIO", self.audio), patch("build_audio.FILES", self.files), \
             patch("build_audio.context_sentences", return_value=[SENTENCE]), patch("build_audio.synth", synth), \
             redirect_stdout(io.StringIO()):
            await append_context_audio(LID)
        synth.assert_awaited_once_with(SENTENCE, "en-GB-RyanNeural", True)
        self.manifest["s"][SENTENCE]["ryan"] = {"f": generated, "m": RECORD["m"]}
        self.assertEqual(json.loads(self.path.read_text(encoding="utf-8")), self.manifest)

    async def test_failure_keeps_original_manifest(self):
        synth = AsyncMock(return_value=("b" * 16, [], True))
        before = self.path.read_bytes()
        with patch("build_audio.AUDIO", self.audio), patch("build_audio.FILES", self.files), \
             patch("build_audio.context_sentences", return_value=[SENTENCE]), patch("build_audio.synth", synth), \
             self.assertRaisesRegex(SystemExit, "生成不完整"):
            await append_context_audio(LID)
        self.assertEqual(self.path.read_bytes(), before)

    def test_full_build_preserves_existing_context_records(self):
        manifest = {"base": AUDIO_BASE, "voices": ["ava"], "s": {}}
        preserve_context_audio(manifest, self.manifest, [SENTENCE])
        self.assertEqual(manifest["s"], {SENTENCE: {"ava": RECORD}})

    def test_deploy_allows_optional_audio_until_its_manifest_entry_exists(self):
        lessons = self.audio / "lessons"
        lessons.mkdir()
        (lessons / self.path.name).touch()
        published = self.audio / "published.json"
        published.write_text('{"truncated": false, "tree": []}', encoding="utf-8")
        with patch("check_audio.LESSONS", lessons), patch("check_audio.AUDIO", self.audio), \
             patch("check_audio.supplemental_examples", return_value=[]), patch("check_audio.online", return_value=True), \
             redirect_stdout(io.StringIO()):
            for sentences, expected_code in [(["A new optional sentence."], 0), ([SENTENCE], 1)]:
                with self.subTest(expected_code=expected_code), \
                     patch("check_audio.context_sentences", return_value=sentences), self.assertRaises(SystemExit) as result:
                    check_published_audio(False, published)
                self.assertEqual(result.exception.code, expected_code)
