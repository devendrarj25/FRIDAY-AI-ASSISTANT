"""The Lekhani reader: the published 4-bit file format, the word list, and honest absence.

No downloaded files: a tiny synthetic model in the same format is built here (random weights, so only shape,
determinism and format are asserted). The real data files are checked only when ``FRIDAY_TEST_LEKHANI_ROOT`` names a
root
that holds ``models/lekhani-hi``; without it that one test has an empty parameter set and pytest reports it as such.
"""

from __future__ import annotations

import gzip
import json
import os
import struct
import sys
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "kernel"))

import lekhani_translit as lek  # noqa: E402

GROUP = 4
D, HEADS, FF = 8, 2, 16
TGT = ["<s>", "<pad>", "</s>", "<unk>", "क", "ा", "ख", "्"]
SRC = ["<s>", "<pad>", "</s>", "<unk>", *"abcdefghijklmnopqrstuvwxyz"]
REAL_ROOT = [os.environ["FRIDAY_TEST_LEKHANI_ROOT"]] if os.environ.get("FRIDAY_TEST_LEKHANI_ROOT") else []


def _specs() -> list[tuple[str, tuple[int, ...], str]]:
    def ln(name: str) -> list[tuple[str, tuple[int, ...]]]:
        return [(name + ".weight", (D,)), (name + ".bias", (D,))]

    def lin(name: str, out: int, inner: int) -> list[tuple[str, tuple[int, ...]]]:
        return [(name + ".weight", (out, inner)), (name + ".bias", (out,))]

    def kinds(prefix: str, rows: list[tuple[str, tuple[int, ...]]]) -> list[tuple[str, tuple[int, ...], str]]:
        return [(prefix + n, s, "q4" if n.endswith(".weight") and len(s) == 2 else "f16") for n, s in rows]

    ffn = ln("ln3") + lin("fc1", FF, D) + lin("fc2", D, FF)
    out = [("se.weight", (len(SRC), D), "q4"), ("te.weight", (len(TGT), D), "q4")]
    out += kinds("enc.0.", ln("ln1") + lin("qkv", 3 * D, D) + lin("o", D, D) + ffn)
    out += kinds("", ln("eln"))
    dec = ln("ln1") + lin("qkv", 3 * D, D) + lin("o", D, D) + ln("ln2") + lin("q2", D, D) + lin("o2", D, D)
    out += kinds("dec.0.", dec + lin("kv2", 2 * D, D) + ffn)
    out += kinds("", ln("dln"))
    return out


def _pack(values: dict[str, np.ndarray]) -> tuple[list[dict], bytes]:
    tensors, blob = [], bytearray()
    for name, shape, kind in _specs():
        offset = len(blob)
        if kind == "q4":
            nibbles = values[name].astype(np.uint8).ravel()
            blob += bytes((nibbles[0::2] | (nibbles[1::2] << 4)).tolist())
            blob += values[name + ".scale"].astype("<f2").tobytes()
        else:
            blob += values[name].astype("<f2").tobytes()
        row = {"name": name, "shape": list(shape), "kind": kind, "offset": offset, "nbytes": len(blob) - offset}
        tensors.append(row)
    return tensors, bytes(blob)


def _values(seed: int = 0) -> dict[str, np.ndarray]:
    rng = np.random.default_rng(seed)
    out: dict[str, np.ndarray] = {}
    for name, shape, kind in _specs():
        if kind == "q4":
            out[name] = rng.integers(0, 16, size=shape)
            out[name + ".scale"] = rng.uniform(0.05, 0.3, size=(shape[0], shape[1] // GROUP))
        else:
            out[name] = rng.normal(0, 0.1, size=shape).astype("<f2")
    return out


def _words() -> bytes:
    body = bytes([0, 0x95, 0, 1, 0xBE, 0, 0, 0x96, 0])  # क | का | ख, front-coded and zero-ended
    return struct.pack("<II", 2, 3) + struct.pack("<ff", -3.0, -9.0) + body + bytes([0, 1, 1])


def _stage(root: Path, *, fmt: str = lek.FORMAT) -> Path:
    tensors, blob = _pack(_values())
    manifest = {
        "format": fmt,
        "group": GROUP,
        "config": {"d": D, "h": HEADS, "f": FF, "le": 1, "ld": 1},
        "src": SRC,
        "tgt": TGT,
        "tensors": tensors,
    }
    rerank = {"lam": 0.1, "off": 5.0, "layout": "v2", "N": 3, "bands": 2, "beam": 4}
    folder = root / "models" / lek.MODEL_DIR
    folder.mkdir(parents=True)
    (folder / "model.json.gz").write_bytes(gzip.compress(json.dumps(manifest).encode()))
    (folder / "model.q4.gz").write_bytes(gzip.compress(blob))
    (folder / "words.bin.gz").write_bytes(gzip.compress(_words()))
    (folder / "rerank.json").write_text(json.dumps(rerank), encoding="utf-8")
    return folder


@pytest.fixture(autouse=True)
def _fresh(monkeypatch, tmp_path):
    monkeypatch.setenv("FRIDAY_ROOT", str(tmp_path / "root"))
    lek._loaded.update(dir="", obj=None, failed="")
    yield
    lek._loaded.update(dir="", obj=None, failed="")


def test_absent_files_report_missing_data():
    assert lek.model_dir() is None and lek.get() is None and lek.ready() is False
    assert lek.status() == {"state": "missing-data", "pin": "lekhani-hi", "files": list(lek.FILES)}


def test_a_partial_folder_is_missing_data(tmp_path):
    folder = _stage(tmp_path / "root")
    (folder / "words.bin.gz").unlink()
    assert lek.model_dir() is None and lek.status()["state"] == "missing-data"


def test_unknown_format_is_unreadable_not_a_crash(tmp_path):
    _stage(tmp_path / "root", fmt="something-else")
    assert lek.get() is None
    found = lek.status()
    assert found["state"] == "unreadable" and "format" in found["reason"]


def test_a_cut_short_weight_file_is_unreadable(tmp_path):
    folder = _stage(tmp_path / "root")
    (folder / "model.q4.gz").write_bytes(gzip.compress(b"\x00" * 10))
    assert lek.get() is None and lek.status()["state"] == "unreadable"


def test_q4_tensors_dequantise_to_nibble_minus_eight_times_the_group_scale():
    nibbles = np.array([[0, 8, 15, 1, 9, 9, 9, 9]], dtype=np.uint8)
    scales = np.array([[0.5, 2.0]], dtype="<f2")
    raw = bytes((nibbles.ravel()[0::2] | (nibbles.ravel()[1::2] << 4)).tolist()) + scales.tobytes()
    manifest = {"group": 4, "tensors": [{"name": "w", "shape": [1, 8], "kind": "q4", "offset": 0}]}
    got = lek._load_weights(manifest, raw)["w"]
    assert got.tolist() == [[-4.0, 0.0, 3.5, -3.5, 2.0, 2.0, 2.0, 2.0]]


def test_word_list_v2_lookup_hits_misses_and_foreign_letters():
    words = lek._WordList(_words(), "v2", None)
    assert words.logp("क") == -3.0 and words.logp("का") == -9.0 and words.logp("ख") == -9.0
    assert words.logp("कख") is None and words.logp("abc") is None and words.floor == -9.0


def test_the_synthetic_network_runs_and_is_deterministic(tmp_path):
    folder = _stage(tmp_path / "root")
    first = lek.get()
    assert first is not None and lek.status() == {"state": "ready", "pin": "lekhani-hi"}
    spelled = first.candidates("kaise")
    assert spelled and len(spelled) <= 4 and all(isinstance(c, str) for c in spelled)
    assert first.candidates("kaise") == spelled  # cached
    assert lek.Transliterator.load(folder).candidates("kaise") == spelled  # a second load gives the same


def test_only_plain_latin_words_are_read(tmp_path):
    _stage(tmp_path / "root")
    reader = lek.get()
    assert reader is not None
    for raw in ("123", "नमस्ते", "", "  ", "a-b"):
        assert reader.word(raw) == raw


def test_the_spelling_variants_of_a_cut_short_word():
    assert lek._variants("acha") == ["accha", "achaa"]
    assert lek._variants("kal") == ["kala"]


@pytest.mark.parametrize("root", REAL_ROOT)
def test_real_files_spell_everyday_hindi(monkeypatch, root):
    monkeypatch.setenv("FRIDAY_ROOT", root)
    reader = lek.get()
    assert reader is not None
    spelled = {w: reader.word(w) for w in ("kaise", "ho", "namaskar", "shukriya", "bahut", "aap", "theek")}
    assert spelled == {
        "kaise": "कैसे",
        "ho": "हो",
        "namaskar": "नमस्कार",
        "shukriya": "शुक्रिया",
        "bahut": "बहुत",
        "aap": "आप",
        "theek": "ठीक",
    }
