"""FRIDAY Voice Live: her own voice, spoken while it is being made.

The multilingual Pocket TTS (a fine-tune of Kyutai's Pocket TTS by Thanushttk, CC-BY-4.0) as the published int8 ONNX
export, run by FRIDAY's own loop on onnxruntime, numpy and sentencepiece, which are here already: no torch. The model
makes 80 ms of sound a step, so the first word is heard long before the sentence is finished, a stop takes effect
within one step, and Hindi with English words in it is read in one breath (Hindi in Devanagari, English in Latin).

A voice is a short recording turned into an embedding. FRIDAY's own voice, her calm and her cheerful one and six
sister voices ship as such files in ``kernel/voices`` (data, not weights; made from written descriptions, no real
person). The owner's voices are made here from his recording (``make_voice``) and live in his ``voices/library`` folder.

Two things the model does not do by itself:

* A very short first word is swallowed, because it starts in the first frame. Every piece therefore starts with a
  comma: the model breathes, then speaks, and the silence of that breath is cut away again.
* It does not say where it is in the text. Two attention heads of the language graph follow the word being spoken;
  their values are read as an extra output (``friday_runtime.open_session``), and give each word its start time while
  the sound streams. A graph without that value still speaks; the times are then estimated by the caller.

Nothing here downloads. Every failure is a ``PocketError`` or a not-ready status, never a wrong sound.
"""

from __future__ import annotations

import json
import math
import re
import threading
import time
import unicodedata
from collections import OrderedDict
from collections.abc import Callable, Iterator, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import friday_runtime
import paths
import voice_budget

MODEL_DIR = "friday-live-voice"
SOURCE_DIR = "indic-thanushttk"  # the folder of the published repository, kept as it was downloaded
ENGINE = "friday-live"
NAME = "FRIDAY Voice Live"
RATE = 24000
FRAME = 1920  # samples of one step: 80 ms
FRAME_MS = 80.0
GRAPHS = ("flow_lm_main_int8", "text_conditioner_int8", "flow_lm_flow_int8", "mimi_decoder_int8")
ENCODER = "mimi_encoder_int8"
FILES = (*(f"{name}.onnx" for name in (*GRAPHS, ENCODER)), "tokenizer.model", "bundle.json", "bos_before_voice.npy")
#: What the voice needs to speak; the encoder is needed only to make a new voice.
SPEAK_FILES = tuple(name for name in FILES if not name.startswith(ENCODER))

_TAP = "/transformer/layers.3/self_attn/Softmax_output_0"  # layer 3, whose heads 9 and 10 follow the text
_HEADS = slice(9, 11)
_LEAD = ", "
_LEAD_FRAMES = 8  # at most this many silent frames are cut at the start of a piece
_SOUND = 0.006  # a sample above this is sound
_GUARD = 480  # 20 ms kept before the first sound
_FADE = 120
_JUMP = 8  # the text pointer moves at most this many tokens a step
_PIECE_TOKENS = 45
_NOISE = 0.3
_STATES_KEPT = 4

VOICES_DIR = Path(__file__).with_name("voices")
OWN_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,47}$")
OWN_PREFIX = "own:"
SAMPLE_LINE: str = "हाँ, बिल्कुल! मैंने file ढूँढ ली है, वो Downloads folder में थी।"


class PocketError(RuntimeError):
    """The live voice cannot do this now. ``code`` is a short word for the reply, the text is one plain line."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


@dataclass
class Frame:
    """Sound as it is made. ``words`` are the spoken words that begin in it: (index, start in ms on this stream)."""

    pcm: Any
    words: list[tuple[int, float]] = field(default_factory=list)


# ---- the files ------------------------------------------------------------------------------------------------------


def _folders() -> list[Path]:
    top = paths.place("models", MODEL_DIR)
    return [top / SOURCE_DIR, top]


def model_dir() -> Path | None:
    """The folder that holds every file the voice needs to speak, or None."""
    for folder in _folders():
        try:
            if all((folder / name).stat().st_size > 0 for name in SPEAK_FILES):
                return folder
        except OSError:
            continue
    return None


def missing_files() -> list[str]:
    folder = model_dir() or _folders()[0]
    return [name for name in FILES if not (folder / name).is_file()]


def _missing_package() -> str:
    import importlib.util

    for name in ("numpy", "onnxruntime", "sentencepiece"):
        if importlib.util.find_spec(name) is None:
            return name
    return ""


def ready() -> bool:
    """Whether the voice can be opened: its files are here and the three packages are installed. Opens nothing."""
    return model_dir() is not None and not _missing_package()


# ---- words this tokenizer can read ----------------------------------------------------------------------------------

_HINDI_DIGIT_WORDS = "शून्य एक दो तीन चार पाँच छह सात आठ नौ".split()
_SIGNS = str.maketrans(
    {
        "—": ", ", "–": ", ", "―": ", ", "…": "...", "@": " at ", "+": " plus ", "=": " equals ", "₹": " ", "°": " ",
        "*": " ", "\\": " ", "^": " ", "{": " ", "}": " ", "|": " ", "~": " ", "_": " ", "#": " ", "<": " ", ">": " ",
        "॥": "।", "€": " euro ", "£": " pound ", "•": " ",
        "“": '"', "”": '"', "’": "'", "‘": "'", "[": " ", "]": " ",
        "\u200b": "", "\u200c": "", "\u200d": "",
    }
)  # fmt: skip
_ACCENTS = frozenset(range(0x300, 0x370))  # an accented Latin letter is read as the letter
_CAPITALS = re.compile(r"(?<![A-Za-z])[A-Z]{2,}(?![A-Za-z])")
_VOWEL = re.compile(r"[AEIOUY]")
_SPELLED = re.compile(r"(?<![A-Za-z'])[A-Z](?: [A-Z])+(?![A-Za-z'])")  # "P D F", as the pronunciation map writes it
# The names of the letters. The model slurs a run of Latin capitals and says these clearly, also in an English line
# (read back by a speech model, 2026-12-26: "PDF" was "paper's", "पी डी एफ" was PDF).
_LETTERS = dict(
    zip(
        "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
        "ए बी सी डी ई एफ जी एच आई जे के एल एम एन ओ पी क्यू आर एस टी यू वी डब्ल्यू एक्स वाई ज़ेड".split(),
        strict=True,
    )
)
_END = ".?!…।"
# What is left after ``clean``: the Latin letters, digits and marks of the tokenizer and its Devanagari (read from
# tokenizer.model, 2026-12-26; ॐ and the common letters are in it, the rare vowels and the avagraha are not).
_UNKNOWN = re.compile(
    r"[^ -~\u0901-\u0903\u0905-\u090b\u090d-\u093c\u093e-\u094d\u0950-\u0952\u0954\u0955\u0958-\u0960\u0964\u0965"
    r"\u0970\u0972]|[*+=@X\\^{|}~]"
)


def clean(text: str) -> str:
    """The text with nothing in it the tokenizer does not know (an unknown sign would be skipped or read as noise).

    Short capital words are spelled out (``PDF`` is पी डी एफ) unless they are ordinary words written loud."""
    import voice_text_frontend

    common = voice_text_frontend._ENGLISH_COMMON  # noqa: SLF001 - one list of common words

    def spell(match: re.Match[str]) -> str:
        word = match.group(0)
        if word.lower() in common or len(word) > 5 or (len(word) > 3 and _VOWEL.search(word)):
            return word.lower()
        return " ".join(word)

    text = _CAPITALS.sub(spell, text.translate(_SIGNS))
    text = _SPELLED.sub(lambda m: " ".join(_LETTERS[letter] for letter in m.group(0).split()), text)
    text = "".join(f" {_HINDI_DIGIT_WORDS[ord(ch) - 0x966]} " if "०" <= ch <= "९" else ch for ch in text)
    text = re.sub(r"(?<![A-Za-z])X(?![A-Za-z])", "एक्स", text).replace("X", "x")
    text = "".join(ch for ch in unicodedata.normalize("NFKD", text) if ord(ch) not in _ACCENTS)
    text = _UNKNOWN.sub(" ", unicodedata.normalize("NFC", text))
    text = re.sub(r"\s+([,.;:!?।])", r"\1", text)
    return re.sub(r"\s+", " ", text).strip()


# ---- the engine -----------------------------------------------------------------------------------------------------


def _no_spin(options: Any, _ort: Any, _providers: list[str]) -> None:
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")


class Pocket:
    """The four graphs and the loop that turns words into frames. One per process; one stream at a time."""

    def __init__(self, folder: Path) -> None:
        import numpy as np
        import sentencepiece

        self.folder = folder
        self.sample_rate = RATE
        self._threads = max(1, min(2, voice_budget.steady("tts")))
        try:
            self._bundle = json.loads((folder / "bundle.json").read_text(encoding="utf-8"))
            self._pieces = sentencepiece.SentencePieceProcessor(model_file=str(folder / "tokenizer.model"))
            opening = np.load(folder / "bos_before_voice.npy", allow_pickle=False)
            self._bos = opening.reshape(1, 1, -1).astype(np.float32)
            self._eos = float(self._bundle["eos_threshold"])
            self._lm_shape = self._bundle["flow_lm_state_manifest"]
            self._dec_shape = self._bundle["mimi_state_manifest"]
        except Exception as exc:  # noqa: BLE001 - any unreadable file is one named failure
            raise PocketError("files", f"a file of {NAME} cannot be read: {type(exc).__name__}") from exc
        self.word_times = True
        try:
            self._lm = self._open(GRAPHS[0], self._threads, (_TAP,))
        except friday_runtime.FridayRuntimeError:
            self.word_times = False  # another export: it speaks, its word times are estimated
            self._lm = self._open(GRAPHS[0], self._threads)
        self._text = self._open(GRAPHS[1], 1)
        self._flow = self._open(GRAPHS[2], 1)
        self._dec = self._open(GRAPHS[3], self._threads)
        self._lm_names = [out.name for out in self._lm.get_outputs()]
        self._dec_names = [out.name for out in self._dec.get_outputs()]
        self._no_text = np.zeros((1, 0, 1024), np.float32)
        self._no_sound = np.zeros((1, 0, 32), np.float32)
        self._from = np.zeros((1, 1), np.float32)
        self._to = np.ones((1, 1), np.float32)

    def _open(self, name: str, intra: int, extra: tuple[str, ...] = ()) -> Any:
        return friday_runtime.open_session(
            self.folder / f"{name}.onnx", "tts", intra=intra, configure=_no_spin, extra_outputs=extra
        )

    @staticmethod
    def _fresh(shape: list[dict[str, Any]]) -> dict[str, Any]:
        import numpy as np

        kinds = {"float32": np.float32, "int64": np.int64, "bool": np.bool_}
        return {
            row["input_name"]: (np.ones if row["fill"] == "ones" else np.zeros)(row["shape"], kinds[row["dtype"]])
            for row in shape
        }

    def _step(
        self, state: dict[str, Any], sound: Any = None, text: Any = None
    ) -> tuple[Any, float, dict[str, Any], Any]:
        out = self._lm.run(
            None,
            {
                "sequence": self._no_sound if sound is None else sound,
                "text_embeddings": self._no_text if text is None else text,
                **state,
            },
        )
        follow = None
        names = self._lm_names
        if self.word_times:
            follow = out[-1][0, _HEADS, -1].mean(0)
            out, names = out[:-1], names[:-1]
        # An output named "out_<state>" is the next value of the input "<state>".
        return out[0], float(out[1][0, 0]), {k[4:]: v for k, v in zip(names[2:], out[2:], strict=True)}, follow

    # -- voices --
    def embed(self, samples: Any, sample_rate: int) -> Any:
        """The voice of a recording (6 to 20 s of one person speaking) as an embedding: about 220 KB of float16."""
        import numpy as np

        audio = resample(samples, sample_rate, RATE)[: RATE * 20].astype(np.float32)
        hop = 480
        count = len(audio) // hop
        if count < 10:
            raise PocketError("short", "the recording is too short")
        level = 10 * np.log10((audio[: count * hop].reshape(count, hop) ** 2).mean(1) + 1e-12)
        last = (int(np.nonzero(level > level.max() - 35)[0][-1]) + 1) * hop
        audio = audio[:last].copy()
        audio[-hop:] *= np.linspace(1, 0, hop, dtype=np.float32)
        audio = np.concatenate([audio, np.zeros(FRAME, np.float32)])
        audio = np.pad(audio, (0, -len(audio) % FRAME))
        encoder = self._open(ENCODER, 2)  # opened for one voice, then dropped (20 MB of weights)
        return encoder.run(None, {"audio": audio[None, None].astype(np.float32)})[0].astype(np.float16)

    def voice(self, embedding: Any) -> dict[str, Any]:
        """The model's memory after it heard the voice; every sentence starts from a copy of it."""
        import numpy as np

        heard = np.concatenate([self._bos, np.asarray(embedding, np.float32)], 1)
        return self._step(self._fresh(self._lm_shape), text=heard)[2]

    # -- speaking --
    def pieces(self, words: list[str], limit: int = _PIECE_TOKENS) -> list[tuple[int, list[str]]]:
        """The words in pieces the model reads in one go, as (index of the first word, words): cut at a sentence end,
        else at a comma, else between two words, and never over ``limit`` tokens."""
        sizes = [len(self._pieces.encode(word, out_type=int)) for word in words]
        out: list[tuple[int, list[str]]] = []
        held: list[str] = []
        start = used = 0
        for index, word in enumerate(words):
            if held and used + sizes[index] > limit:
                cut = len(held)
                for marks in (_END, ",;:"):
                    found = next((k for k in range(len(held) - 1, -1, -1) if held[k][-1] in marks), None)
                    if found is not None:
                        cut = found + 1
                        break
                out.append((start, held[:cut]))
                start += cut
                held = held[cut:]
                used = sum(sizes[start:index])
            held.append(word)
            used += sizes[index]
        if held:
            out.append((start, held))
        return out

    def _tokens(self, words: list[str]) -> tuple[list[int], list[int]]:
        """The token ids of a piece and the word each token belongs to (-1 is the comma in front)."""
        text = _LEAD + " ".join(words)
        if text[-1] not in _END:
            text = text.rstrip(",;:- ") + "."
        ids = self._pieces.encode(text, out_type=int)
        owner: list[int] = []
        word = -2
        for token in ids:
            if self._pieces.id_to_piece(token).startswith("▁"):
                word += 1
            owner.append(max(-1, min(len(words) - 1, word)))
        return ids, owner

    def speak(
        self,
        words: list[str],
        voice: dict[str, Any],
        *,
        stop: Callable[[], bool] = lambda: False,
        seed: int = 0,
        decoder: dict[str, Any] | None = None,
    ) -> Iterator[Frame]:
        """The words as 80 ms frames (24 kHz float32) while they are made. Returns early when ``stop`` says so.

        ``decoder`` is the sound decoder's memory of the utterance: pass the same dict for its next clause and the two
        join without a click. Word times count from the first sample given out."""
        import numpy as np

        rng = np.random.default_rng(seed)
        memory = decoder if decoder is not None else {}
        if not memory:
            memory.update(self._fresh(self._dec_shape))
        given = 0  # samples handed out
        heard = int(voice["state_1"][0])  # how much of the memory is the voice; the text follows it
        for first, part in self.pieces(words):
            ids, owner = self._tokens(part)
            embedded = self._text.run(None, {"token_ids": np.array([ids], np.int64)})[0]
            if stop():
                return
            _, _, state, _ = self._step(dict(voice), text=embedded)
            sound = np.full((1, 1, 32), np.nan, np.float32)  # "nothing said yet"
            ended: int | None = None
            pointer = 0
            said = -1
            opening = True
            waiting: list[int] = []
            for step in range(math.ceil((len(ids) / 3 + 2) * 12.5)):
                if stop():
                    return
                hidden, end, state, follow = self._step(state, sound=sound)
                near_end = follow is None or pointer >= len(ids) - 4
                if ended is None and step >= 6 and end > self._eos and near_end:
                    ended = step
                if ended is not None and step >= ended + (5 if len(part) <= 4 else 3):
                    break
                noise = (rng.standard_normal((1, 32)) * _NOISE**0.5).astype(np.float32)
                moved = self._flow.run(None, {"c": hidden, "s": self._from, "t": self._to, "x": noise})[0]
                sound = (noise + moved)[:, None]
                out = self._dec.run(None, {"latent": sound, **memory})
                memory.update({k[4:]: v for k, v in zip(self._dec_names[1:], out[1:], strict=True)})
                pcm = out[0][0, 0]
                started: list[int] = []
                if follow is not None:
                    seen = int(follow[heard : heard + len(ids)].argmax())
                    if pointer < seen <= pointer + _JUMP:
                        pointer = seen
                    while said < owner[pointer]:
                        said += 1
                        started.append(first + said)
                if opening:  # the breath the comma made is cut up to the first sound
                    loud = np.flatnonzero(np.abs(pcm) > _SOUND)
                    waiting += started
                    if not loud.size and step < _LEAD_FRAMES:
                        continue
                    if loud.size:
                        pcm = pcm[max(0, int(loud[0]) - _GUARD) :]
                    pcm = pcm.copy()
                    fade = min(_FADE, len(pcm))
                    pcm[:fade] *= np.linspace(0, 1, fade, dtype=np.float32)
                    opening = False
                    if follow is not None and said < 0:
                        said = 0
                        waiting = [first]
                    started = waiting
                yield Frame(pcm, [(index, given / RATE * 1000) for index in started])
                given += len(pcm)


def resample(samples: Any, rate: int, to: int) -> Any:
    """Mono samples at another rate (a band-limited resample over the whole clip)."""
    import numpy as np

    audio = np.asarray(samples, np.float64).reshape(-1)
    if rate == to or audio.size == 0:
        return audio.astype(np.float32)
    count = max(1, round(audio.size * to / rate))
    spectrum = np.fft.rfft(np.pad(audio, (0, rate // 10)))
    padded = audio.size + rate // 10
    longer = max(1, round(padded * to / rate))
    kept = np.zeros(longer // 2 + 1, np.complex128)
    shared = min(kept.size, spectrum.size)
    kept[:shared] = spectrum[:shared]
    return (np.fft.irfft(kept, longer) * (longer / padded))[:count].astype(np.float32)


# ---- the one engine of this process ---------------------------------------------------------------------------------

_lock = threading.Lock()
_engine: Pocket | None = None
_opened_for = ""
_failed: tuple[str, str] = ("", "")  # (what the files looked like, why they did not open)
_states: OrderedDict[str, dict[str, Any]] = OrderedDict()


def _stamp(folder: Path) -> str:
    parts = []
    for name in SPEAK_FILES:
        try:
            info = (folder / name).stat()
            parts.append(f"{info.st_size}:{info.st_mtime_ns}")
        except OSError:
            parts.append("-")
    return f"{folder}|" + "|".join(parts)


def open_engine() -> Pocket:
    """The engine, opened once. Files that did not open are not tried again until one of them changes."""
    global _engine, _opened_for, _failed
    folder = model_dir()
    if folder is None:
        raise PocketError("missing-data", f"{NAME} is not downloaded")
    package = _missing_package()
    if package:
        raise PocketError("missing-package", f"the {package} package is not installed")
    with _lock:
        if _engine is not None and _opened_for == str(folder):
            return _engine
        stamp = _stamp(folder)
        if _failed[0] == stamp:
            raise PocketError("files", _failed[1])
        try:
            made = Pocket(folder)
        except (PocketError, friday_runtime.FridayRuntimeError) as exc:
            _failed = (stamp, f"{NAME} did not open; repair it in Models. {str(exc)[:160]}")
            raise PocketError("files", _failed[1]) from exc
        _states.clear()
        _engine, _opened_for, _failed = made, str(folder), ("", "")
        return made


def engine_open() -> bool:
    return _engine is not None


def failure() -> str:
    """Why the files here did not open, or ""."""
    folder = model_dir()
    return _failed[1] if folder is not None and _failed[0] == _stamp(folder) else ""


def forget() -> None:
    """Drop the engine and every voice held in memory (tests, and a model that was replaced)."""
    global _engine, _opened_for, _failed
    with _lock:
        _engine, _opened_for, _failed = None, "", ("", "")
        _states.clear()


# ---- the voices -----------------------------------------------------------------------------------------------------


def _shipped() -> dict[str, dict[str, Any]]:
    try:
        rows = json.loads((VOICES_DIR / "voices.json").read_text(encoding="utf-8"))["voices"]
        return {str(row["id"]): row for row in rows if isinstance(row, dict)}
    except (OSError, ValueError, KeyError, TypeError):
        return {}


SHIPPED = _shipped()
DEFAULT_VOICE = "friday"
#: The styles of the settings page and the clip that carries each mood.
STYLE_CLIP = {"friday": "friday", "friday-bright": "friday-cheerful", "friday-calm": "friday-calm"}
#: A delivery tag and the clip that says it, for FRIDAY's own voice.
TAG_CLIP = {"excited": "friday-cheerful", "calm": "friday-calm", "soft": "friday-calm"}


def own_dir(voice_id: str) -> Path:
    return paths.place("voices", "library", voice_id)


def own_record(voice_id: str) -> dict[str, Any] | None:
    """The record of one of the owner's voices, or None when it is not there or not whole."""
    if not OWN_ID.match(voice_id):
        return None
    folder = own_dir(voice_id)
    try:
        record = json.loads((folder / "voice.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(record, dict) or not isinstance(record.get("consent"), dict):
        return None
    return record if (folder / "voice.npy").is_file() or (folder / "voice.wav").is_file() else None


def clip_for(style: object) -> str:
    """The voice this engine speaks a style with, or "" when the style is not one of its own (``F1``, ``M2``)."""
    name = style.strip().lower() if isinstance(style, str) else ""
    if not name:
        return DEFAULT_VOICE
    if name.startswith(OWN_PREFIX):  # one that was deleted: her own voice, never another engine's
        return name if own_record(name[len(OWN_PREFIX) :]) is not None else DEFAULT_VOICE
    if name in STYLE_CLIP:
        return STYLE_CLIP[name]
    return name if name in SHIPPED else ""


def voice_row(clip: str) -> dict[str, Any]:
    """What is known of a voice: its loudness gain, and for a mood clip the pitch offset it already carries."""
    if clip.startswith(OWN_PREFIX):
        return own_record(clip[len(OWN_PREFIX) :]) or {}
    return SHIPPED.get(clip, {})


def _same_encoder(engine: Pocket, row: Mapping[str, Any]) -> bool:
    """An embedding belongs to the encoder that made it. Without the encoder here nothing can be remade anyway."""
    want = str(row.get("encoderSha256") or "")
    file = engine.folder / f"{ENCODER}.onnx"
    return not want or not file.is_file() or friday_runtime.verify(file, want)


def _load_embedding(engine: Pocket, clip: str) -> Any:
    import numpy as np

    row = voice_row(clip)
    folder = own_dir(clip[len(OWN_PREFIX) :]) if clip.startswith(OWN_PREFIX) else VOICES_DIR
    stem = "voice" if clip.startswith(OWN_PREFIX) else clip
    if _same_encoder(engine, row):
        try:
            found = np.load(folder / f"{stem}.npy", allow_pickle=False)
            if found.ndim == 3 and found.shape[0] == 1 and found.shape[2] == 1024 and np.isfinite(found).all():
                return found
        except (OSError, ValueError):
            pass
    # The file is damaged, or the encoder was replaced: the recording beside it makes the voice again.
    wav = folder / f"{stem}.wav"
    if not wav.is_file():
        if clip == DEFAULT_VOICE or clip.startswith(OWN_PREFIX):
            raise PocketError("voice", f"the voice file of {clip} cannot be read")
        return _load_embedding(engine, DEFAULT_VOICE)  # a mood or a sister without its recording: her own voice
    samples, rate = read_audio(wav)
    made = engine.embed(samples, rate)
    if clip.startswith(OWN_PREFIX):
        try:
            np.save(folder / "voice.npy", made)
            record = {**row, "encoderSha256": encoder_sha(engine)}
            _write_json(folder / "voice.json", record)
        except OSError:
            pass  # it is made again next time
    return made


def voice_state(engine: Pocket, clip: str) -> dict[str, Any]:
    """The voice ready to speak; the last few are kept (about 5 MB each)."""
    with _lock:
        held = _states.get(clip)
        if held is not None:
            _states.move_to_end(clip)
            return held
    made = engine.voice(_load_embedding(engine, clip))
    with _lock:
        _states[clip] = made
        while len(_states) > _STATES_KEPT:
            _states.popitem(last=False)
    return made


# ---- the owner's own voices -----------------------------------------------------------------------------------------

MAX_UPLOAD_SECONDS = 600.0
USE_SECONDS = (6.0, 20.0)  # what the voice is made from
BEST_SECONDS = 15.0
MIN_SPEECH_SECONDS = 4.0
MAX_CLIPPED = 0.002
MIN_SNR_DB = 12.0
#: Why a voice may be used: it is his own, he has the person's permission, or no person has it (made from words here).
CONSENTS = {"own-voice": "own", "permission": "uploaded", "made": "made"}

_REFUSALS = {
    "unreadable": "This file could not be read as sound. Use a WAV, MP3, M4A, OGG or FLAC file.",
    "too-long": "The recording is too long. Use up to 10 minutes.",
    "short": "The recording is too short. Speak for at least 6 seconds.",
    "silent": "There is hardly any speech in it. Speak for at least 4 seconds.",
    "clipped": "The recording is too loud and distorted. Move back from the microphone and record again.",
    "noisy": "There is too much noise behind the voice. Record in a quiet room.",
    "two-voices": "More than one person seems to speak. Use a recording of one voice.",
}


def read_audio(path: Path) -> tuple[Any, int]:
    """A sound file as (mono float32, rate). WAV and FLAC are read natively, the rest through the shared decoder."""
    import numpy as np

    try:
        import soundfile

        info = soundfile.info(str(path))
        if info.frames / max(1, info.samplerate) > MAX_UPLOAD_SECONDS:
            raise PocketError("too-long", _REFUSALS["too-long"])
        data, rate = soundfile.read(str(path), dtype="float32", always_2d=True)
        return data.mean(1), int(rate)
    except PocketError:
        raise
    except Exception:  # noqa: BLE001, S110 - not a file libsndfile knows: the decoder is asked
        pass
    try:
        import audio_decode

        made = audio_decode.decode_audio(str(path), RATE * 2, max_seconds=MAX_UPLOAD_SECONDS)
        return np.asarray(made, np.float32).reshape(-1), RATE * 2
    except Exception as exc:  # noqa: BLE001 - one plain answer for every unreadable file
        code = "too-long" if "longer than" in str(exc) else "unreadable"
        raise PocketError(code, _REFUSALS[code]) from exc


def _levels(audio: Any, rate: int) -> Any:
    import numpy as np

    hop = max(1, rate // 50)
    count = len(audio) // hop
    return 10 * np.log10((audio[: count * hop].reshape(count, hop) ** 2).mean(1) + 1e-12)


def _same_person(audio: Any, rate: int) -> float | None:
    """How alike the first and second half sound (0 to 1) when the speaker model is here, else None."""
    import numpy as np

    try:
        import voice_enroll

        model = voice_enroll.load_voice_model()
        if model is None:
            return None
        small = resample(audio, rate, voice_enroll.RATE)
        half = len(small) // 2
        a, b = model.embed(small[:half]), model.embed(small[half:])
        return None if a is None or b is None else float(np.dot(a, b))
    except Exception:  # noqa: BLE001 - an extra check: without it the others decide
        return None


def check_recording(samples: Any, rate: int) -> dict[str, Any]:
    """Whether a voice can be made from this recording, why not, and the part that is used.

    ``{"ok", "code", "reason", "seconds", "speechSeconds", "noiseDb", "clipped", "from", "to"}``."""
    import numpy as np

    audio = np.nan_to_num(np.asarray(samples, np.float32).reshape(-1))
    seconds = len(audio) / rate if rate > 0 else 0.0
    facts: dict[str, Any] = {"seconds": round(seconds, 1), "speechSeconds": 0.0, "noiseDb": None, "clipped": False}

    def refuse(code: str) -> dict[str, Any]:
        return {"ok": False, "code": code, "reason": _REFUSALS[code], **facts}

    if seconds < USE_SECONDS[0] - 0.5:
        return refuse("short")
    level = _levels(audio, rate)
    top = float(np.percentile(level, 95))
    if top < -50:
        return refuse("silent")
    floor = float(np.percentile(level, 10))
    if top - floor < MIN_SNR_DB:  # a person pauses for breath; what never gets quiet is noise under the voice
        facts["noiseDb"] = round(top - floor, 1)
        return refuse("noisy")
    # Speech is what stands out of the quiet parts of this recording and is not far below its own loud parts.
    speech = level > max(top - 28, min(floor + 9, top - 10))
    facts["speechSeconds"] = round(float(speech.sum()) * 0.02, 1)
    if facts["speechSeconds"] < MIN_SPEECH_SECONDS:
        return refuse("silent")
    # The window with the most speech, at most BEST_SECONDS long, that starts and ends in quiet.
    size = min(len(level), int(BEST_SECONDS * 50))
    total = np.concatenate([[0], np.cumsum(speech)])
    start = int(np.argmax(total[size:] - total[:-size])) if len(level) > size else 0
    voiced = np.flatnonzero(speech[start : start + size])
    first, last = start + int(voiced[0]), start + int(voiced[-1]) + 1
    first, last = max(0, first - 5), min(len(level), last + 10)
    hop = max(1, rate // 50)
    facts["from"], facts["to"] = round(first * 0.02, 2), round(last * 0.02, 2)
    part = audio[first * hop : last * hop]
    if float(speech[first:last].sum()) * 0.02 < MIN_SPEECH_SECONDS or len(part) < rate * MIN_SPEECH_SECONDS:
        return refuse("silent")
    peak = float(np.max(np.abs(part)))
    share = float((np.abs(part) >= 0.985 * max(peak, 1e-9)).mean()) if peak > 0.9 else 0.0
    facts["clipped"] = share > MAX_CLIPPED
    if facts["clipped"]:
        return refuse("clipped")
    inside, talk = level[first:last], speech[first:last]
    if (~talk).sum() >= 10:
        facts["noiseDb"] = round(float(np.mean(inside[talk]) - np.percentile(inside[~talk], 30)), 1)
        if facts["noiseDb"] < MIN_SNR_DB:
            return refuse("noisy")
    alike = _same_person(part, rate)
    if alike is not None and alike < 0.25:
        return refuse("two-voices")
    return {"ok": True, "code": "", "reason": "", **facts}


def encoder_sha(engine: Pocket) -> str:
    return friday_runtime._hash_file(engine.folder / f"{ENCODER}.onnx")  # noqa: SLF001 - the door's own hash


def _write_json(path: Path, value: Mapping[str, Any]) -> None:
    import os

    spare = path.with_suffix(".json.tmp")
    spare.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(spare, path)


def _write_wav(path: Path, samples: Any, rate: int) -> None:
    import wave

    import numpy as np

    pcm = np.clip(np.round(np.asarray(samples) * 32767), -32768, 32767).astype("<i2")
    with wave.open(str(path), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes(pcm.tobytes())


def measure_gain(engine: Pocket, state: dict[str, Any]) -> float:
    """The gain in dB that brings this voice to FRIDAY's own loudness, from one spoken line. Raises when it is mute."""
    import numpy as np
    import voice_fx

    made = [frame.pcm for frame in engine.speak(SAMPLE_LINE.split(), state, seed=1)]
    line = np.concatenate(made) if made else np.zeros(0, np.float32)
    level = voice_fx.measure_loudness(voice_fx.FxChain(RATE, voice_fx.FINISH_SPEC).process(line), RATE)
    if len(line) < RATE or level is None or level < voice_fx.FINISH_SILENCE_LUFS:
        raise PocketError("voice", "The new voice did not speak. Try another recording.")
    return round(min(18.0, max(-18.0, voice_fx.FINISH_TARGET_LUFS - level)), 1)


def make_voice(
    source: Path, voice_id: str, label: str, consent: Mapping[str, Any], made: Mapping[str, Any] | None = None
) -> dict[str, Any]:
    """Make one of the owner's voices from his recording and keep it in ``voices/library/<id>/``.

    The folder appears only when everything worked: ``voice.wav`` (the part that was used), ``voice.npy`` (the voice),
    ``voice.json`` (its label, the consent he gave, the hashes). ``consent["kind"]`` says it is his own voice or that he
    has the person's permission; without it nothing is made. An id that exists is never replaced."""
    import hashlib
    import os
    import shutil

    # ``made`` holds the words and the seed of a voice that was made from a description (electron/voice-designer.cjs).
    if not OWN_ID.match(voice_id):
        raise PocketError("bad-request", "This voice name cannot be used.")
    if consent.get("kind") not in CONSENTS or consent.get("given") is not True:
        text = "Confirm that this is your own voice or that you have permission to use it."
        raise PocketError("consent-required", text)
    folder = own_dir(voice_id)
    if folder.exists():
        raise PocketError("exists", "A voice with this name is already there.")
    engine = open_engine()
    if not (engine.folder / f"{ENCODER}.onnx").is_file():
        raise PocketError("missing-data", f"{NAME} is not complete; repair it in Models.")
    samples, rate = read_audio(source)
    checked = check_recording(samples, rate)
    if not checked["ok"]:
        raise PocketError(checked["code"], checked["reason"])
    part = resample(samples[int(checked["from"] * rate) : int(checked["to"] * rate)], rate, RATE)
    import numpy as np
    import voice_fx

    level = voice_fx.measure_loudness(part, RATE)
    lift = 10 ** ((-20.0 - level) / 20) if level is not None else 1.0
    part = part * min(lift, 0.95 / max(1e-6, float(np.max(np.abs(part)))))
    embedding = engine.embed(part, RATE)
    gain = measure_gain(engine, engine.voice(embedding))
    spare = folder.with_name(f".{voice_id}.tmp")
    shutil.rmtree(spare, ignore_errors=True)
    try:
        spare.mkdir(parents=True)
        _write_wav(spare / "voice.wav", part, RATE)
        np.save(spare / "voice.npy", embedding)
        record = {
            "id": voice_id,
            "label": label.strip()[:60] or voice_id,
            "engine": MODEL_DIR,
            "origin": CONSENTS[consent["kind"]],
            "gainDb": gain,
            "seconds": round(len(part) / RATE, 1),
            "encoderSha256": encoder_sha(engine),
            "wavSha256": hashlib.sha256((spare / "voice.wav").read_bytes()).hexdigest(),
            "consent": {
                "kind": consent["kind"],
                "given": True,
                "givenAt": str(consent.get("givenAt") or "")[:40],
            },
            "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        }
        if consent["kind"] == "made" and made:
            record["made"] = {
                "description": str(made.get("description") or "")[:600],
                "seed": int(made.get("seed") or 0),
            }
        _write_json(spare / "voice.json", record)
        os.replace(spare, folder)
    except OSError as exc:
        shutil.rmtree(spare, ignore_errors=True)
        raise PocketError("cannot-write", "The voice could not be saved. Is the disk full?") from exc
    return record
