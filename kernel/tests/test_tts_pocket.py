"""FRIDAY Voice Live (``tts_pocket``) and its stream, with small stand-ins for the graphs: no weights, no download.

The stand-in follows the text two tokens a step, so the loop, the word times, the stop, the lead-in, the order of the
voices and the making of the owner's own voices are tested as they run. One check with the real tokenizer runs only on
a PC that has it."""

from __future__ import annotations

import base64
import json
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

KERNEL = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(KERNEL))

import friday_runtime  # noqa: E402
import friday_voice  # noqa: E402
import tts_kokoro  # noqa: E402
import tts_pocket  # noqa: E402
import voice_runtime  # noqa: E402

VOICE_FRAMES = 5


class Tokenizer:
    """One token per word (a real one cuts words up; ``▁`` still opens each)."""

    asked: list[str] = []

    def __init__(self, model_file: str = "") -> None:
        self.words: list[str] = []

    def encode(self, text: str, out_type=int) -> list[int]:
        words = text.split()
        if text.startswith(", "):
            Tokenizer.asked.append(text)
        self.words = words
        return list(range(len(words)))

    def id_to_piece(self, token: int) -> str:
        return "▁" + self.words[token]


class World:
    """What the stand-in graphs do, set by a test."""

    def __init__(self) -> None:
        self.tap = True
        self.silent_frames = 2  # the breath in front of a piece
        self.fail_after = 0  # the decoder raises after this many frames
        self.level = 0.1
        self.frames = 0
        self.open_error = ""


class Session:
    def __init__(self, name: str, world: World, tapped: bool) -> None:
        self.name, self.world, self.tapped = name, world, tapped

    def get_outputs(self):
        names = {
            "flow_lm_main_int8": ["hidden", "eos", "out_state_1", "out_step", "out_size"],
            "mimi_decoder_int8": ["audio", "out_count"],
        }.get(self.name, ["out"])
        return [SimpleNamespace(name=n) for n in names + (["tap"] if self.tapped else [])]

    def run(self, _outputs, feeds):
        world = self.world
        if self.name == "text_conditioner_int8":
            return [np.zeros((1, feeds["token_ids"].shape[1], 1024), np.float32)]
        if self.name == "flow_lm_flow_int8":
            return [np.zeros((1, 32), np.float32)]
        if self.name == "mimi_encoder_int8":
            return [np.zeros((1, VOICE_FRAMES, 1024), np.float32)]
        if self.name == "mimi_decoder_int8":
            count = int(feeds["count"][0])
            world.frames += 1
            if world.fail_after and world.frames > world.fail_after:
                raise RuntimeError("the graph broke")
            loud = world.level if count % 1000 >= world.silent_frames else 0.0
            t = np.arange(tts_pocket.FRAME) / tts_pocket.RATE
            pcm = (loud * np.sin(2 * np.pi * 300 * t)).astype(np.float32)
            return [pcm[None, None], np.array([count + 1], np.int64)]
        # the language graph
        heard, step, size = (int(feeds[k][0]) for k in ("state_1", "step", "size"))
        text, sound = feeds["text_embeddings"].shape[1], feeds["sequence"].shape[1]
        if text:
            heard, step, size = heard + text, 0, text if heard else 0
        else:
            step += 1
        follow = min(size - 1, step // 2) if size else 0
        ended = 5.0 if size and follow >= size - 1 else -20.0
        out = [
            np.zeros((1, 1024), np.float32),
            np.array([[ended if sound else -20.0]], np.float32),
            np.array([heard], np.int64),
            np.array([step], np.int64),
            np.array([size], np.int64),
        ]
        if self.tapped:
            row = np.zeros((1, 16, 1, 400), np.float32)
            row[0, 9:11, 0, heard - size + follow] = 1.0
            out.append(row)
        return out


@pytest.fixture
def world(tmp_path, monkeypatch):
    state = World()
    folder = tmp_path / "models" / tts_pocket.MODEL_DIR
    folder.mkdir(parents=True)
    for name in tts_pocket.FILES:
        (folder / name).write_bytes(b"x")
    np.save(folder / "bos_before_voice.npy", np.zeros((1, 1, 1024), np.float32))
    whole = lambda name: {"input_name": name, "shape": [1], "dtype": "int64", "fill": "zeros"}  # noqa: E731
    bundle = {
        "eos_threshold": -4.0,
        "flow_lm_state_manifest": [whole("state_1"), whole("step"), whole("size")],
        "mimi_state_manifest": [whole("count")],
    }
    (folder / "bundle.json").write_text(json.dumps(bundle), encoding="utf-8")

    def open_session(path, _role, *, extra_outputs=(), **_kwargs):
        if state.open_error or (extra_outputs and not state.tap):
            raise friday_runtime.FridayRuntimeError(state.open_error or "no such node")
        return Session(Path(path).stem, state, bool(extra_outputs))

    monkeypatch.setenv("FRIDAY_ROOT", str(tmp_path))
    monkeypatch.setattr(friday_runtime, "open_session", open_session)
    monkeypatch.setitem(sys.modules, "sentencepiece", SimpleNamespace(SentencePieceProcessor=Tokenizer))
    monkeypatch.setattr(tts_pocket, "_missing_package", lambda: "")
    monkeypatch.setattr(tts_kokoro, "status", lambda probe=False: {"state": "missing-data", "voices": []})
    monkeypatch.setattr(voice_runtime, "_clock", lambda: state_clock[0])
    state_clock = [1000.0]
    state.clock = state_clock  # type: ignore[attr-defined]
    Tokenizer.asked = []
    voice_runtime.reset_speech_state()
    voice_runtime.reset_cancelled()
    yield state
    voice_runtime.reset_speech_state()


def _stream(text: str, **extra) -> tuple[dict, list[dict]]:
    lines: list[dict] = []
    reply = voice_runtime.speak_stream_payload({"text": text, **extra}, lines.append)
    return reply, lines


def _samples(lines: list[dict]) -> np.ndarray:
    return np.frombuffer(b"".join(base64.b64decode(line["pcm16"]) for line in lines), "<i2")


LINE = "Haan ji, aapka kaam poora ho gaya hai, ab kya karna hai?"


# ---- the engine -----------------------------------------------------------------------------------------------------


def test_a_piece_starts_with_a_comma_and_ends_with_a_mark(world):
    engine = tts_pocket.open_engine()
    state = tts_pocket.voice_state(engine, "friday")
    list(engine.speak(["लो"], state))
    assert Tokenizer.asked == [", लो."]


def test_the_silent_breath_is_cut_and_the_first_word_starts_at_zero(world):
    engine = tts_pocket.open_engine()
    state = tts_pocket.voice_state(engine, "friday")
    frames = list(engine.speak("एक दो तीन चार".split(), state))
    assert np.max(np.abs(frames[0].pcm)) > 0.05  # the two silent frames are gone
    assert frames[0].words[0] == (0, 0.0)
    marks = [mark for frame in frames for mark in frame.words]
    assert [k for k, _ in marks] == [0, 1, 2, 3]
    starts = [at for _, at in marks]
    assert starts == sorted(starts) and starts[-1] < sum(len(f.pcm) for f in frames) / 24


def test_never_more_than_eight_silent_frames_are_cut(world):
    world.silent_frames = 1000
    engine = tts_pocket.open_engine()
    words = [f"w{k}" for k in range(12)]
    frames = list(engine.speak(words, tts_pocket.voice_state(engine, "friday")))
    assert world.frames - len(frames) == 8


def test_a_stop_ends_within_one_frame(world):
    engine = tts_pocket.open_engine()
    state = tts_pocket.voice_state(engine, "friday")
    stopped = [False]
    got = 0
    for _frame in engine.speak(LINE.split(), state, stop=lambda: stopped[0]):
        got += 1
        if got == 3:
            made = world.frames
            stopped[0] = True
    assert got == 3 and world.frames == made


def test_a_long_text_is_cut_at_a_sentence_end_then_at_a_comma(world):
    engine = tts_pocket.open_engine()
    words = [f"w{k}" for k in range(60)]
    words[20] = "w20."
    words[40] = "w40,"
    assert [(at, len(part)) for at, part in engine.pieces(words)] == [(0, 21), (21, 39)]
    words[20] = "w20"
    assert [at for at, _ in engine.pieces(words)] == [0, 41]
    plain = [f"w{k}" for k in range(100)]
    assert max(len(part) for _, part in engine.pieces(plain)) <= 45
    assert sum((part for _, part in engine.pieces(plain)), []) == plain


def test_a_graph_without_the_text_pointer_still_speaks(world):
    world.tap = False
    reply, lines = _stream(LINE)
    assert reply["ok"] and reply["measuredTimes"] is False
    told = [row["i"] for line in lines for row in line["words"]]
    assert told == list(range(len(LINE.split()))) and len(reply["wordTimes"]) == len(told)


def test_broken_files_are_tried_once_and_again_only_when_they_change(world, tmp_path):
    world.open_error = "INVALID_PROTOBUF"
    with pytest.raises(tts_pocket.PocketError) as first:
        tts_pocket.open_engine()
    assert first.value.code == "files" and "repair it in Models" in str(first.value)
    world.open_error = ""
    with pytest.raises(tts_pocket.PocketError):
        tts_pocket.open_engine()
    assert voice_runtime._live_state()[0] == "broken"  # noqa: SLF001
    (tmp_path / "models" / tts_pocket.MODEL_DIR / "flow_lm_main_int8.onnx").write_bytes(b"repaired")
    assert tts_pocket.open_engine().word_times


def test_the_files_are_found_where_the_download_puts_them(world, tmp_path):
    top = tmp_path / "models" / tts_pocket.MODEL_DIR
    inner = top / tts_pocket.SOURCE_DIR
    inner.mkdir()
    for name in tts_pocket.FILES:
        (top / name).rename(inner / name)
    assert tts_pocket.model_dir() == inner and tts_pocket.missing_files() == []
    (inner / "bundle.json").unlink()
    assert tts_pocket.model_dir() is None and tts_pocket.missing_files() == ["bundle.json"]


def test_the_self_test_makes_the_voice_say_one_word(world, tmp_path):
    import voice_pin_selftest

    folder = tmp_path / "models" / tts_pocket.MODEL_DIR
    spec = {"kind": "speaks", "minSeconds": 0.3}
    said = voice_pin_selftest.run(folder, spec)
    assert said["ok"] and "measured by the voice" in said["detail"]
    world.fail_after = 1
    assert voice_pin_selftest.run(folder, spec)["reason"] == "cannot-speak"
    (folder / "tokenizer.model").unlink()
    gone = voice_pin_selftest.run(folder, spec)
    assert gone["reason"] == "files-missing" and "tokenizer.model" in gone["detail"]


# ---- words the tokenizer can read -----------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("said", "read"),
    [
        ("राम — श्याम", "राम, श्याम"),
        ("a@b + c = d", "a at b plus c equals d"),
        ("X ray and XBOX", "एक्स ray and xbox"),
        ("२५ रुपये", "दो पाँच रुपये"),
        ("PLEASE STOP now", "please stop now"),
        ("*bold* {x} | ~y^", "bold x y"),
        ("Aapki PDF aur U S B, main AI hoon", "Aapki पी डी एफ aur यू एस बी, main ए आई hoon"),
        ("I am A plus, plan B", "I am A plus, plan B"),
    ],
)
def test_signs_the_tokenizer_does_not_know_are_read_or_dropped(said, read):
    assert tts_pocket.clean(said) == read


# Every single character tokenizer.model of the voice has a piece for, read from the published file.
KNOWN = set("!\"#$%&'(),-./0123456789:;<>?[]_`ABCDEFGHIJKLMNOPQRSTUVWYZabcdefghijklmnopqrstuvwxyz।॥ॐ॒॑॔॰") | {
    chr(c)
    for c in range(0x901, 0x973)
    if c not in {0x904, 0x90C, 0x93D, 0x94E, 0x94F, 0x953, 0x956, 0x957, 0x961, 0x962, 0x963, 0x971}
    and not 0x966 <= c <= 0x96F
}


def test_nothing_the_tokenizer_does_not_know_is_left_after_the_cleaning():
    hard = "*+=@X\\^{|}~—₹°०१२३ क़ ऑ ॅ ₹1,250 “हाँ” [a] <b> #tag GPU café €5 नमोऽस्तु 你好 ॡ\u200d • ñ"
    read = tts_pocket.clean(hard)
    assert set(read) - {" "} <= KNOWN, set(read) - KNOWN
    assert "हाँ" in read and "cafe" in read and "euro" in read and "क़" in read and "1,250" in read


# ---- the stream -----------------------------------------------------------------------------------------------------


def test_the_stream_gives_every_shown_word_a_start_in_order(world):
    reply, lines = _stream(LINE, utt="u1", seq=4)
    assert reply["ok"] and reply["engine"] == "friday-live" and reply["own"] and reply["voiceId"] == "friday"
    assert [line["n"] for line in lines] == list(range(len(lines))) == list(range(reply["frames"]))
    assert all(line["stream"] and line["utt"] == "u1" and line["seq"] == 4 for line in lines)
    assert lines[0]["sampleRate"] == 24000 and "sampleRate" not in lines[1]
    told = [(row["i"], row["startMs"]) for line in lines for row in line["words"]]
    assert [i for i, _ in told] == list(range(len(LINE.split()))) and told[0] == (0, 0.0)
    assert [at for _, at in told] == sorted(at for _, at in told)
    assert [row["word"] for row in reply["wordTimes"]] == LINE.split()  # the words as they are shown, in Roman
    assert [row["startMs"] for row in reply["wordTimes"]] == [at for _, at in told]
    assert reply["durMs"] == round(len(_samples(lines)) / 24) and "pcm16" not in reply


def test_the_first_frames_go_out_alone_and_later_ones_in_pairs(world):
    _reply, lines = _stream(LINE)
    sizes = [len(base64.b64decode(line["pcm16"])) // 2 for line in lines]
    assert all(size <= tts_pocket.FRAME for size in sizes[:4]) and sizes[5] == 2 * tts_pocket.FRAME


def test_a_number_that_is_read_as_many_words_is_one_shown_word(world):
    reply, _ = _stream("Aapka bill ₹1,250 ka hai, kal tak bhar do.")
    assert [row["word"] for row in reply["wordTimes"]] == "Aapka bill ₹1,250 ka hai, kal tak bhar do.".split()
    spans = {row["word"]: row["endMs"] - row["startMs"] for row in reply["wordTimes"]}
    assert spans["₹1,250"] > 3 * spans["bill"]


def test_a_cancelled_utterance_stops_the_stream_within_one_line(world):
    lines: list[dict] = []

    def take(line):
        lines.append(line)
        if len(lines) == 3:
            voice_runtime.cancel_utterance("u9")

    reply = voice_runtime.speak_stream_payload({"text": LINE, "utt": "u9"}, take)
    assert reply == {"ok": False, "reason": "cancelled", "utt": "u9"} and len(lines) == 3
    assert voice_runtime.speak_stream_payload({"text": LINE, "utt": "u9"}, take)["reason"] == "cancelled"
    assert len(lines) == 3


def test_speed_and_pitch_and_the_owners_trim_reach_the_sound(world):
    plain, _ = _stream(LINE)
    fast, _ = _stream(LINE, speed=1.5)
    assert fast["durMs"] == pytest.approx(plain["durMs"] / 1.5, rel=0.06)
    near, lines = _stream(LINE, speed=1.03)
    assert near["durMs"] == plain["durMs"]  # a hair off 1 leaves the voice untouched
    world.level = 0.01
    normal = np.abs(_samples(_stream(LINE)[1]).astype(float)).mean()
    louder = np.abs(_samples(_stream(LINE, gainDb=6)[1]).astype(float)).mean()
    assert 1.7 < louder / normal < 2.2
    assert _stream(LINE, pitchSt=1.0)[0]["durMs"] == pytest.approx(plain["durMs"], abs=60)
    assert lines


def test_a_delivery_tag_picks_the_mood_clip_and_a_pause_is_silence(world, monkeypatch):
    asked: list[str] = []
    real = tts_pocket.voice_state
    monkeypatch.setattr(tts_pocket, "voice_state", lambda e, clip: (asked.append(clip), real(e, clip))[1])
    reply, _ = _stream("[excited] Arre wah! [calm] Ab aaram karo. [pause:300] Theek hai?", trusted=True)
    assert asked[:2] == ["friday-cheerful", "friday-calm"] and reply["pausedMs"] >= 300
    assert [row["word"] for row in reply["wordTimes"]] == "Arre wah! Ab aaram karo. Theek hai?".split()
    asked.clear()
    _stream("[excited] Arre wah!", trusted=False)
    _stream("[calm] Theek hai.", trusted=True, style="sister-c")  # a sister voice has no other clips
    assert asked == ["friday", "sister-c"]


def test_silence_at_the_end_is_left_out_and_a_pause_asked_for_is_kept(world):
    world.silent_frames = 0
    base, _ = _stream(LINE)
    paused, lines = _stream(LINE, pauseMs=400)
    assert paused["durMs"] - base["durMs"] == 400 and paused["pausedMs"] == 400
    assert not _samples(lines)[-int(0.39 * 24000) :].any()


# ---- the order of the voices ----------------------------------------------------------------------------------------


class Friday:
    """FRIDAY Voice (Supertonic) at 44.1 kHz."""

    sample_rate = 44100
    _indexer = None

    def __init__(self) -> None:
        self.read: list[str] = []

    def warm_up(self):
        return None

    def style(self, name):
        shape = np.ones((1, 50, 256), np.float32), np.ones((1, 8, 16), np.float32)
        return friday_voice.Style(*shape)

    def synth(self, text, _lang, _style, steps=5, speed=1.0, seed=None):
        self.read.append(text)
        t = np.arange(int(44100 * 0.05 * max(1, len(text.split())))) / 44100
        return (0.3 * np.sin(2 * np.pi * 220 * t)).astype(np.float32)


@pytest.fixture
def second(world, tmp_path, monkeypatch):
    engine = Friday()
    monkeypatch.setattr(voice_runtime, "supertonic_dir", lambda: tmp_path)
    monkeypatch.setattr(friday_voice, "open_voice", lambda directory, threads=None: engine)
    return engine


def test_a_preset_style_is_spoken_by_friday_voice_and_the_sisters_by_the_live_one(second):
    assert _stream(LINE, style="F1")[0]["engine"] == "friday-voice"
    for style in ("", "friday", "friday-bright", "friday-calm", "sister-a", "sister-g"):
        assert _stream(LINE, style=style)[0]["engine"] == "friday-live"
    assert voice_runtime.speak_pcm_payload({"text": LINE})["engine"] == "friday-live"


def test_without_the_live_files_friday_voice_streams_the_same_contract(second, tmp_path):
    (tmp_path / "models" / tts_pocket.MODEL_DIR / "tokenizer.model").unlink()
    reply, lines = _stream(LINE, utt="u1")
    assert reply["ok"] and reply["engine"] == "friday-voice" and reply["sampleRate"] == 44100
    assert lines[0]["sampleRate"] == 44100 and len(lines) == reply["frames"] > 1
    told = [(row["i"], row["startMs"]) for line in lines for row in line["words"]]
    assert [i for i, _ in told] == list(range(len(LINE.split()))) and told == sorted(told)
    assert [row["word"] for row in reply["wordTimes"]] == LINE.split()


def test_a_live_voice_that_breaks_off_is_finished_by_the_next_voice_from_the_word_it_was_at(world, second):
    world.fail_after = 10
    reply, lines = _stream(LINE, utt="u1")
    assert reply["ok"] and reply["engine"] == "friday-voice" and reply["fallback"] == "live-failed"
    assert reply["sampleRate"] == 24000 and [line["n"] for line in lines] == list(range(len(lines)))
    told = [row["i"] for line in lines for row in line["words"]]
    assert sorted(set(told)) == list(range(len(LINE.split())))
    starts = [row["startMs"] for line in lines for row in line["words"]]
    assert starts == sorted(starts)
    world.fail_after = 0
    assert _stream(LINE, utt="u1")[0]["engine"] == "friday-voice"  # this reply keeps the voice it moved to
    assert _stream(LINE, utt="u2")[0]["engine"] == "friday-live"  # the next one starts in her own voice


def test_three_failures_rest_the_live_voice_and_it_comes_back(world, second):
    world.fail_after = 1
    for k in range(3):
        assert _stream(LINE, utt=f"u{k}")[0]["engine"] == "friday-voice"
    world.fail_after = 0
    assert voice_runtime._live_state()[0] == "stopped"  # noqa: SLF001
    assert _stream(LINE)[0]["engine"] == "friday-voice"
    world.clock[0] += voice_runtime.ENGINE_COOL_SECONDS + 1
    assert _stream(LINE)[0]["engine"] == "friday-live"


def test_a_pc_too_slow_for_the_live_voice_moves_to_friday_voice_and_tries_again_later(world, second):
    for _ in range(9):
        voice_runtime._live_spoke(2.0, 0.6)  # noqa: SLF001 - one short word says nothing about the PC
    assert voice_runtime._live_state()[0] == "ready"  # noqa: SLF001
    for _ in range(3):
        voice_runtime._live_spoke(5.0, 2.0)  # noqa: SLF001
    state, reason = voice_runtime._live_state()  # noqa: SLF001
    assert state == "too-slow" and "tried again" in reason
    assert _stream(LINE)[0]["engine"] == "friday-voice"
    world.clock[0] += voice_runtime.ENGINE_RECOOL_SECONDS + 1
    assert _stream(LINE)[0]["engine"] == "friday-live"
    assert voice_runtime._live_state()[0] == "ready"  # noqa: SLF001


def test_a_slow_live_voice_goes_on_when_no_other_voice_of_hers_is_here(world, monkeypatch):
    monkeypatch.setattr(voice_runtime, "supertonic_dir", lambda: None)
    for _ in range(5):
        voice_runtime._live_spoke(5.0, 2.0)  # noqa: SLF001
    assert voice_runtime._live_state()[0] == "ready"  # noqa: SLF001


def test_with_no_voice_at_all_the_stream_says_so(world, tmp_path):
    (tmp_path / "models" / tts_pocket.MODEL_DIR / "tokenizer.model").unlink()
    reply, lines = _stream(LINE)
    assert reply["ok"] is False and lines == [] and reply["tried"][0]["engine"] == "friday-live"
    assert _stream("  ")[0] == {"ok": False, "reason": "empty-text"}


def test_the_status_the_check_line_and_the_warm_up_name_the_live_voice(world, tmp_path):
    warmed = voice_runtime.warm_up_payload({"style": ""})
    assert warmed["ok"] and warmed["engine"] == "friday-live" and warmed["wordTimes"] is True
    assert set(tts_pocket._states) == {"friday", "friday-calm", "friday-cheerful"}  # noqa: SLF001
    tts = voice_runtime.tts_status(live=True)
    assert tts["ready"] and tts["engine"] == "friday-live" and tts["engineState"] == "ready"
    assert tts["liveVoice"] == {"state": "ready", "reason": "", "fallback": "none"}
    assert voice_runtime._live_voice_line() == "PASS friday-live-voice pinned weights present"  # noqa: SLF001
    (tmp_path / "models" / tts_pocket.MODEL_DIR / "mimi_encoder_int8.onnx").unlink()
    assert "no new voice can be made" in voice_runtime._live_voice_line()  # noqa: SLF001
    (tmp_path / "models" / tts_pocket.MODEL_DIR / "tokenizer.model").unlink()
    assert voice_runtime._live_voice_line().startswith("OPTIONAL friday-live-voice")  # noqa: SLF001


def test_a_stream_op_sends_its_lines_with_the_id_of_the_request(world, monkeypatch, capsys):
    import io

    monkeypatch.setattr(
        sys, "stdin", io.StringIO(json.dumps({"id": 7, "op": "speak-stream", "text": "Haan ji"}) + "\n")
    )
    assert voice_runtime.serve() == 0
    rows = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert all(row["id"] == 7 for row in rows) and rows[0]["stream"] is True
    assert rows[-1]["ok"] is True and "stream" not in rows[-1]


# ---- the shipped voices ---------------------------------------------------------------------------------------------


def test_every_shipped_voice_is_whole_and_belongs_to_one_encoder():
    import hashlib

    rows = tts_pocket.SHIPPED
    assert set(rows) == {
        "friday", "friday-calm", "friday-cheerful", *(f"sister-{x}" for x in "acdefg"),
    }  # fmt: skip
    assert len({row["encoderSha256"] for row in rows.values()}) == 1
    for name, row in rows.items():
        data = (tts_pocket.VOICES_DIR / f"{name}.npy").read_bytes()
        assert hashlib.sha256(data).hexdigest() == row["sha256"], name
        assert abs(row["gainDb"]) <= 18 and row["label"]
    wav = (tts_pocket.VOICES_DIR / "friday.wav").read_bytes()
    assert hashlib.sha256(wav).hexdigest() == rows["friday"]["wavSha256"]


def test_a_damaged_voice_file_is_made_again_from_its_recording(world, tmp_path, monkeypatch):
    folder = tmp_path / "shipped"
    folder.mkdir()
    (folder / "friday.npy").write_bytes(b"broken")
    (folder / "friday.wav").write_bytes((tts_pocket.VOICES_DIR / "friday.wav").read_bytes())
    monkeypatch.setattr(tts_pocket, "VOICES_DIR", folder)
    engine = tts_pocket.open_engine()
    assert tts_pocket._load_embedding(engine, "friday").shape == (1, VOICE_FRAMES, 1024)  # noqa: SLF001
    assert tts_pocket._load_embedding(engine, "sister-a").shape == (1, VOICE_FRAMES, 1024)  # noqa: SLF001


# ---- the owner's own voices -----------------------------------------------------------------------------------------


def _recording(seconds: float = 9.0, rate: int = 24000, level: float = 0.3, noise: float = 0.0005) -> np.ndarray:
    """Something that is spoken: a voiced tone in bursts of 0.8 s with 0.25 s of quiet between them."""
    t = np.arange(int(seconds * rate)) / rate
    tone = sum(np.sin(2 * np.pi * 180 * k * t) / k for k in range(1, 5))
    on = (t % 1.05) < 0.8
    return (level * 0.6 * tone * on + noise * np.random.default_rng(1).standard_normal(t.size)).astype(np.float32)


def _saved(tmp_path: Path, samples: np.ndarray, rate: int = 24000) -> Path:
    path = tmp_path / "upload.wav"
    tts_pocket._write_wav(path, np.clip(samples, -1, 1), rate)  # noqa: SLF001
    return path


AGREED = {"kind": "own-voice", "given": True, "givenAt": "2026-01-01T00:00:00Z"}


def test_a_good_recording_becomes_a_voice_that_speaks(world, second, tmp_path):
    made = voice_runtime.voice_make_payload(
        {"in": str(_saved(tmp_path, _recording())), "voice": "meri-awaaz", "label": "Meri awaaz", "consent": AGREED}
    )
    assert made["ok"], made
    folder = tmp_path / "voices" / "library" / "meri-awaaz"
    assert sorted(p.name for p in folder.iterdir()) == ["voice.json", "voice.npy", "voice.wav"]
    record = json.loads((folder / "voice.json").read_text(encoding="utf-8"))
    assert record["label"] == "Meri awaaz" and record["consent"] == AGREED and record["wavSha256"]
    assert record["origin"] == "own"  # "Delete voice data" finds the voices made from his own voice by this
    reply, _ = _stream(LINE, style="own:meri-awaaz")
    assert reply["engine"] == "friday-live" and reply["voiceId"] == "own:meri-awaaz"
    again = voice_runtime.voice_make_payload(
        {"in": str(tmp_path / "upload.wav"), "voice": "meri-awaaz", "label": "x", "consent": AGREED}
    )
    assert again["code"] == "exists"  # nothing is ever replaced
    # A voice that is not there any more: her own voice speaks, never the system voice.
    gone, _ = _stream(LINE, style="own:gone")
    assert (gone["engine"], gone["voiceId"]) == ("friday-live", "friday")
    assert _stream(LINE, style="friday-bright")[0]["voiceId"] == "friday-bright"


@pytest.mark.parametrize(
    ("samples", "code"),
    [
        (_recording(3.0), "short"),
        (np.zeros(24000 * 9, np.float32), "silent"),
        (np.concatenate([_recording(2.0), np.zeros(24000 * 8, np.float32)]), "silent"),
        (np.clip(_recording(level=4.0), -0.99, 0.99), "clipped"),
        (_recording(noise=0.12), "noisy"),
    ],
)
def test_a_recording_that_cannot_make_a_voice_is_refused_with_the_reason(world, tmp_path, samples, code):
    path = _saved(tmp_path, samples)
    checked = voice_runtime.voice_check_payload({"in": str(path)})
    assert checked["ok"] is False and checked["code"] == code and checked["reason"].endswith(".")
    made = voice_runtime.voice_make_payload({"in": str(path), "voice": "v", "label": "v", "consent": AGREED})
    assert made["code"] == code and not (tmp_path / "voices").exists()


def test_nothing_is_made_without_the_consent_or_from_a_bad_file(world, tmp_path):
    path = _saved(tmp_path, _recording())
    for consent in ({}, {"kind": "own-voice"}, {"kind": "famous", "given": True}, None):
        made = voice_runtime.voice_make_payload({"in": str(path), "voice": "v", "label": "v", "consent": consent})
        assert made["code"] == "consent-required"
    junk = tmp_path / "junk.mp3"
    junk.write_bytes(b"not sound")
    assert voice_runtime.voice_check_payload({"in": str(junk)})["code"] == "unreadable"
    assert voice_runtime.voice_check_payload({"in": "relative.wav"})["code"] == "unreadable"
    assert voice_runtime.voice_check_payload({})["code"] == "bad-request"
    bad = voice_runtime.voice_make_payload({"in": str(path), "voice": "../x", "label": "v", "consent": AGREED})
    assert bad["code"] == "bad-request" and not (tmp_path / "voices").exists()


def test_a_voice_made_from_words_keeps_the_words_and_is_never_called_his(world, tmp_path):
    path = _saved(tmp_path, _recording())
    ask = {"in": str(path), "voice": "nayi-1", "label": "Nayi", "made": {"description": "a soft voice", "seed": 41}}
    made = voice_runtime.voice_make_payload(
        {**ask, "consent": {"kind": "made", "given": True, "givenAt": "2026-01-01T00:00:00Z"}}
    )
    assert made["ok"], made
    record = made["voice"]
    assert record["origin"] == "made" and record["made"] == {"description": "a soft voice", "seed": 41}
    uploaded = voice_runtime.voice_make_payload(
        {**ask, "voice": "u-1", "consent": {"kind": "permission", "given": True}}
    )
    assert uploaded["voice"]["origin"] == "uploaded" and "made" not in uploaded["voice"]


def test_the_best_part_of_a_long_recording_is_used(world):
    quiet = np.zeros(24000 * 10, np.float32)
    found = tts_pocket.check_recording(np.concatenate([quiet, _recording(30.0), quiet]), 24000)
    assert found["ok"] and found["from"] >= 9.5 and found["to"] <= 40.5
    assert 6 <= found["to"] - found["from"] <= tts_pocket.BEST_SECONDS + 1


def test_resampling_keeps_a_tone_and_its_length():
    t = np.arange(44100) / 44100
    out = tts_pocket.resample(np.sin(2 * np.pi * 1000 * t), 44100, 24000)
    assert len(out) == 24000
    want = np.sin(2 * np.pi * 1000 * np.arange(24000) / 24000)
    assert np.max(np.abs(out[500:-500] - want[500:-500])) < 0.01
