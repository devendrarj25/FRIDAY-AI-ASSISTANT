"""Roman Hindi to Devanagari, one word at a time, from the pinned Lekhani data files (numpy only, no torch).

The data are the four files of ``udgamlabs/Lekhani`` (Apache-2.0) that setup places in
``<FRIDAY root>/models/lekhani-hi`` (``model.json.gz``, ``model.q4.gz``, ``words.bin.gz``, ``rerank.json``; pins in
``electron/voice-pins.cjs``). They are data:
the 4-bit weights of a tiny encoder-decoder, a list of common Hindi words and the re-rank settings. The upstream
JavaScript runner is not used; this file reads the published file format and runs the same small network in numpy: a
beam search proposes spellings, the common-word list moves a real word up when the network is unsure. It never
downloads, and without the files ``ready()`` is false and the caller passes text through.

A word is read alone, so ``main`` and ``mein`` both come out as the same Devanagari word; the caller's language
identification decides which Latin words reach here at all.
"""

from __future__ import annotations

import gzip
import json
import math
import os
import re
import unicodedata
from pathlib import Path
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:  # numpy loads inside the functions that compute, so importing this module stays light
    import numpy as np

MODEL_DIR = "lekhani-hi"
FILES = ("model.json.gz", "model.q4.gz", "words.bin.gz", "rerank.json")
FORMAT = "udgam-translit-q4-v1"
MAX_LETTERS = 61  # the network reads at most this many letters of a word
MAX_STEPS = 40
CACHE_WORDS = 2000
_PAD, _EOS, _UNK = 1, 2, 3
_VIRAMA = "्"
_EDGE_JOINERS = re.compile("[‌‍]")
_LATIN = re.compile(r"[A-Za-z]+")


class LekhaniDataError(Exception):
    """A data file is missing, cut short or not in the published format."""


def model_dir() -> Path | None:
    """The folder with all four data files, or None. This does not read them."""
    root = os.environ.get("FRIDAY_ROOT", "").strip()
    folder = (Path(root) if root else Path.home() / ".friday") / "models" / MODEL_DIR
    try:
        return folder if all((folder / name).is_file() for name in FILES) else None
    except OSError:
        return None


def _bytes_of(path: Path) -> bytes:
    raw = path.read_bytes()
    return gzip.decompress(raw) if raw[:2] == b"\x1f\x8b" else raw


def _erf(x: np.ndarray) -> np.ndarray:
    """erf with an error under 1.2e-7 (the Chebyshev fit of Numerical Recipes), so GELU needs no extra package."""
    import numpy as np

    z = np.abs(x)
    t = 1.0 / (1.0 + 0.5 * z)
    horner = np.zeros_like(t)
    for coefficient in (
        0.17087277,
        -0.82215223,
        1.48851587,
        -1.13520398,
        0.27886807,
        -0.18628806,
        0.09678418,
        0.37409196,
        1.00002368,
        -1.26551223,
    ):
        horner = coefficient + t * horner
    poly = horner
    r = t * np.exp(-z * z + poly)
    return np.where(x >= 0, 1.0 - r, r - 1.0)


def _gelu(x: np.ndarray) -> np.ndarray:
    return 0.5 * x * (1.0 + _erf(x * math.sqrt(0.5)))


def _layer_norm(x: np.ndarray, weight: np.ndarray, bias: np.ndarray) -> np.ndarray:
    import numpy as np

    mean = x.mean(axis=-1, keepdims=True)
    var = ((x - mean) ** 2).mean(axis=-1, keepdims=True)
    return (x - mean) / np.sqrt(var + 1e-5) * weight + bias


def _load_weights(manifest: dict, raw: bytes) -> dict[str, np.ndarray]:
    import numpy as np

    group = int(manifest["group"])
    weights: dict[str, np.ndarray] = {}
    for tensor in manifest["tensors"]:
        shape = tuple(int(n) for n in tensor["shape"])
        count = int(np.prod(shape))
        offset = int(tensor["offset"])
        if tensor["kind"] == "q4":
            rows, cols = shape
            packed = np.frombuffer(raw, dtype=np.uint8, count=count // 2, offset=offset)
            nibbles = np.empty(count, dtype=np.int16)
            nibbles[0::2], nibbles[1::2] = packed & 15, packed >> 4
            scales = np.frombuffer(raw, dtype="<f2", count=rows * (cols // group), offset=offset + count // 2)
            scales = np.repeat(scales.reshape(rows, cols // group).astype(np.float32), group, axis=1)
            weights[tensor["name"]] = (nibbles.reshape(rows, cols) - 8).astype(np.float32) * scales
        else:
            weights[tensor["name"]] = (
                np.frombuffer(raw, dtype="<f2", count=count, offset=offset).astype(np.float32).reshape(shape)
            )
    return weights


class _WordList:
    """The common-word list: each word in Devanagari (one byte per letter) with its probability band."""

    def __init__(self, raw: bytes, layout: str, base: int | None) -> None:
        import numpy as np

        self.base = base
        bands = int.from_bytes(raw[0:4], "little")
        if layout == "v2":
            counts, pos = [int.from_bytes(raw[4:8], "little")], 8
        else:
            counts = [int.from_bytes(raw[4 + 4 * i : 8 + 4 * i], "little") for i in range(bands)]
            pos = 4 + 4 * bands
        self.centres = np.frombuffer(raw, dtype="<f4", count=bands, offset=pos).astype(np.float64)
        pos += 4 * bands
        self.words: dict[bytes, int] = {}
        order: list[bytes] = []
        for index, count in enumerate(counts):
            previous = b""
            for _ in range(count):
                prefix = raw[pos]
                end = raw.index(0, pos + 1)
                word = previous[:prefix] + raw[pos + 1 : end]
                pos = end + 1
                previous = word
                if layout == "v2":
                    order.append(word)
                else:
                    self.words.setdefault(word, index)
        if layout == "v2":
            band = raw[pos : pos + len(order)]
            if len(band) != len(order):
                raise LekhaniDataError("word list is cut short")
            for word, which in zip(order, band, strict=True):
                self.words.setdefault(word, which)
        if not self.words:
            raise LekhaniDataError("word list is empty")
        self.floor = float(self.centres[sorted(set(self.words.values()))].min()) if bands else 0.0

    def logp(self, text: str) -> float | None:
        base = self.base
        key = bytearray()
        for char in text:
            value = ord(char) - (0x900 if base is None else base) + 0x80
            if (base is None and not 0x900 <= ord(char) <= 0x97F) or (base is not None and not 1 <= value <= 255):
                return None
            key.append(value)
        band = self.words.get(bytes(key))
        return None if band is None else float(self.centres[band])


class Transliterator:
    """The Lekhani network and word list read from a folder. ``word`` is the best Devanagari spelling of one word."""

    def __init__(self, manifest: dict, weights_raw: bytes, words_raw: bytes | None, rerank: dict) -> None:
        import numpy as np

        if manifest.get("format") != FORMAT:
            raise LekhaniDataError(f"unknown model format {manifest.get('format')!r}")
        self.cfg = manifest["config"]
        self.src = {ch: i for i, ch in enumerate(manifest["src"])}
        self.tgt: list[str] = list(manifest["tgt"])
        self.w = _load_weights(manifest, weights_raw)
        self.rerank = rerank
        base = rerank.get("base")
        self.words = (
            _WordList(words_raw, str(rerank.get("layout", "v1")), base if isinstance(base, int) else None)
            if words_raw
            else None
        )
        d = int(self.cfg["d"])
        half = d // 2
        step = math.log(10000) / (half - 1)
        pos = np.zeros((64, d), dtype=np.float32)
        angles = np.arange(64)[:, None] * np.exp(-np.arange(half) * step)[None, :]
        pos[:, :half], pos[:, half:] = np.sin(angles), np.cos(angles)
        pos[1] = 0.0
        self.pos = pos
        self.cache: dict[str, list[str]] = {}

    @classmethod
    def load(cls, folder: Path) -> Transliterator:
        try:
            manifest = json.loads(_bytes_of(folder / "model.json.gz"))
            rerank = json.loads(_bytes_of(folder / "rerank.json"))
            return cls(manifest, _bytes_of(folder / "model.q4.gz"), _bytes_of(folder / "words.bin.gz"), rerank)
        except LekhaniDataError:
            raise
        except (OSError, ValueError, KeyError, IndexError, TypeError) as exc:
            raise LekhaniDataError(f"cannot read {folder}: {type(exc).__name__}") from exc

    # -- the network ---------------------------------------------------------------------------------------------

    def _attend(self, q: np.ndarray, k: np.ndarray, v: np.ndarray, causal: bool) -> np.ndarray:
        import numpy as np

        heads = int(self.cfg["h"])
        n_q, d = q.shape
        hd = d // heads
        qh, kh, vh = (a.reshape(a.shape[0], heads, hd).transpose(1, 0, 2) for a in (q, k, v))
        scores = qh @ kh.transpose(0, 2, 1) / math.sqrt(hd)
        if causal:
            scores = np.where(np.tril(np.ones((n_q, k.shape[0]), dtype=bool))[None], scores, -np.inf)
        scores = np.exp(scores - scores.max(axis=-1, keepdims=True))
        scores /= scores.sum(axis=-1, keepdims=True)
        return (scores @ vh).transpose(1, 0, 2).reshape(n_q, d)

    def _lin(self, name: str, x: np.ndarray) -> np.ndarray:
        bias = self.w.get(name + ".bias")
        out = x @ self.w[name + ".weight"].T
        return out + bias if bias is not None else out

    def _ffn(self, prefix: str, x: np.ndarray) -> np.ndarray:
        n = _layer_norm(x, self.w[prefix + "ln3.weight"], self.w[prefix + "ln3.bias"])
        return x + self._lin(prefix + "fc2", _gelu(self._lin(prefix + "fc1", n)))

    def _norm(self, name: str, x: np.ndarray) -> np.ndarray:
        return _layer_norm(x, self.w[name + ".weight"], self.w[name + ".bias"])

    def _encode(self, tokens: list[int]) -> list[tuple[np.ndarray, np.ndarray]]:
        d = int(self.cfg["d"])
        x = self.w["se.weight"][tokens] * math.sqrt(d) + self.pos[2 : 2 + len(tokens)]
        for layer in range(int(self.cfg["le"])):
            p = f"enc.{layer}."
            qkv = self._lin(p + "qkv", self._norm(p + "ln1", x))
            x = x + self._lin(p + "o", self._attend(qkv[:, :d], qkv[:, d : 2 * d], qkv[:, 2 * d :], False))
            x = self._ffn(p, x)
        memory = self._norm("eln", x)
        cross = []
        for layer in range(int(self.cfg["ld"])):
            kv = self._lin(f"dec.{layer}.kv2", memory)
            cross.append((kv[:, :d], kv[:, d:]))
        return cross

    def _next_logprobs(self, prefix: list[int], cross: list[tuple[np.ndarray, np.ndarray]]) -> np.ndarray:
        """Log-probabilities of the token after ``prefix`` (the whole prefix is read again: a word is short)."""
        import numpy as np

        d = int(self.cfg["d"])
        x = self.w["te.weight"][prefix] * math.sqrt(d) + self.pos[2 : 2 + len(prefix)]
        for layer in range(int(self.cfg["ld"])):
            p = f"dec.{layer}."
            qkv = self._lin(p + "qkv", self._norm(p + "ln1", x))
            x = x + self._lin(p + "o", self._attend(qkv[:, :d], qkv[:, d : 2 * d], qkv[:, 2 * d :], True))
            q2 = self._lin(p + "q2", self._norm(p + "ln2", x))
            x = x + self._lin(p + "o2", self._attend(q2, cross[layer][0], cross[layer][1], False))
            x = self._ffn(p, x)
        logits = (self._norm("dln", x)[-1:] @ self.w["te.weight"].T)[0].astype(np.float64)
        top = logits.max()
        return logits - (top + math.log(np.exp(logits - top).sum()))

    def _nbest(self, word: str, beam: int) -> list[tuple[str, float]]:
        """Beam search with the reference rules; the finished spellings as (text, score per length), best first."""
        import numpy as np

        tokens = [self.src.get(ch, _UNK) for ch in word[:MAX_LETTERS]] + [_EOS]
        cross = self._encode(tokens)
        vocab = len(self.tgt)
        hyps: list[tuple[list[int], float]] = [([_EOS], 0.0)]
        finished: list[tuple[list[int], float]] = []
        for step in range(MAX_STEPS):
            length = len(hyps[0][0])
            rows = np.full((len(hyps), vocab), -np.inf)
            for r, (seq, score) in enumerate(hyps):
                lp = self._next_logprobs(seq, cross)
                lp[[_PAD, 0, _UNK]] = -np.inf
                if step == 0:
                    lp[_EOS] = -np.inf
                rows[r] = score + lp
            flat = rows.ravel()
            order = np.argsort(-flat, kind="stable")[: 2 * beam]
            chosen: list[tuple[int, int, float]] = []
            for j, index in enumerate(order):
                score = float(flat[index])
                if score == -np.inf:
                    continue
                r, token = divmod(int(index), vocab)
                if token == _EOS:
                    if j < beam and len(finished) < beam:
                        finished.append((hyps[r][0][1:], score / length))
                elif len(chosen) < beam:
                    chosen.append((r, token, score))
            if len(finished) >= beam or not chosen:
                break
            hyps = [(hyps[r][0] + [token], score) for r, token, score in chosen]
        finished.sort(key=lambda item: -item[1])
        out = []
        for seq, score in finished:
            text = "".join(self.tgt[t] for t in seq if t > 3)
            out.append((_EDGE_JOINERS.sub("", unicodedata.normalize("NFC", text)), score))
        return out

    def _rank(self, word: str, fix: bool = True) -> list[tuple[str, float, bool]]:
        lam = float(self.rerank.get("lam", 0))
        off = float(self.rerank.get("off", 0))
        beam = int(self.rerank.get("beam", 4))
        ranked = []
        for text, score in self._nbest(word, beam):
            lp = self.words.logp(text) if self.words else None
            final = score
            if self.words and lam:
                final = score + lam * (self.words.floor - off if lp is None else lp)
            ranked.append((text, final, lp is not None))
        if not ranked:
            return []
        best = ranked[0]
        for item in ranked:
            if item[1] > best[1]:
                best = item
        if fix and best[0].endswith(_VIRAMA):
            # A Hindi word almost never ends in a bare virama: the spelling was cut short (acha -> अच्).
            pool = [c for c in ranked if not c[0].endswith(_VIRAMA)]
            for variant in _variants(word):
                pool.extend(c for c in self._rank(variant, False) if c[2] and not c[0].endswith(_VIRAMA))
            for item in pool:
                if best[0].endswith(_VIRAMA) or item[1] > best[1]:
                    best = item
        return [best, *sorted((c for c in ranked if c[0] != best[0]), key=lambda c: -c[1])]

    # -- the public reading --------------------------------------------------------------------------------------

    def candidates(self, word: str) -> list[str]:
        """The spellings the network considered for one Latin word, best first."""
        key = word.strip().lower()
        if not key or not _LATIN.fullmatch(key):
            return []
        if key not in self.cache:
            if len(self.cache) >= CACHE_WORDS:
                self.cache.pop(next(iter(self.cache)))
            self.cache[key] = [c[0] for c in self._rank(key)]
        return self.cache[key]

    def word(self, word: str) -> str:
        """The best Devanagari spelling of one Latin word; the word itself when it is not plain Latin letters."""
        found = self.candidates(word)
        return found[0] if found else word


def _variants(word: str) -> list[str]:
    """Spellings to try when the network cuts a word short: a doubled consonant, a final a, a lengthened final a."""
    out: list[str] = []
    match = re.match(r"^(.*[aeiou])([bcdfgjklmnpqrstvwxyz])(h?)([aeiou]+)$", word)
    if match:
        out.append(match[1] + match[2] + match[2] + match[3] + match[4])
    if re.search(r"[bcdfghjklmnpqrstvwxyz]$", word):
        out.append(word + "a")
    if re.search(r"[^a]a$", word):
        out.append(word + "a")
    return [v for v in dict.fromkeys(out) if v != word]


_loaded: dict[str, Any] = {"dir": "", "obj": None, "failed": ""}


def get() -> Transliterator | None:
    """The shared transliterator, or None when the files are absent or unreadable (reported by ``status``)."""
    folder = model_dir()
    if folder is None:
        _loaded.update(dir="", obj=None, failed="")
        return None
    if _loaded["dir"] == str(folder):
        return _loaded["obj"]
    try:
        obj: Transliterator | None = Transliterator.load(folder)
        failed = ""
    except LekhaniDataError as exc:
        obj, failed = None, str(exc)
    except ImportError:
        obj, failed = None, "numpy is not installed"
    _loaded.update(dir=str(folder), obj=obj, failed=failed)
    return obj


def ready() -> bool:
    return get() is not None


def status() -> dict:
    """``{"state": "ready" | "missing-data" | "unreadable", ...}``: what the front-end reports. Never raises."""
    folder = model_dir()
    if folder is None:
        return {"state": "missing-data", "pin": MODEL_DIR, "files": list(FILES)}
    if get() is None:
        return {"state": "unreadable", "pin": MODEL_DIR, "reason": _loaded["failed"] or "unreadable"}
    return {"state": "ready", "pin": MODEL_DIR}
