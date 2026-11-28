"""The optional embedding model must never stop the kernel. The hosted Windows readiness RESTART launch lost its kernel
(exit 1) while Chroma was fetching onnx.tar.gz again after the first launch was killed mid-download. Memory now repairs
a cut or half-extracted model before Chroma looks at it, downloads to a temporary name and renames, and answers from
the local hashed index when Chroma cannot open at all."""

from __future__ import annotations

import asyncio
import importlib
import io
import sys
import tarfile
import types
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

_memory: Any = importlib.import_module("memory")

FILES = ("config.json", "model.onnx", "special_tokens_map.json", "tokenizer_config.json", "tokenizer.json", "vocab.txt")


class _Panic(BaseException):  # noqa: N818 - what a native Chroma panic looks like: not an Exception
    pass


def _fake_onnx_class(monkeypatch, default: Path, download=None):
    class ONNXMiniLM_L6_V2:  # noqa: N801 - the library's own name
        MODEL_NAME = "all-MiniLM-L6-v2"
        ARCHIVE_FILENAME = "onnx.tar.gz"
        EXTRACTED_FOLDER_NAME = "onnx"
        DOWNLOAD_PATH = default

        def _download(self, url, fname, chunk_size=1024):
            if download is not None:
                download(fname)

        def _download_model_if_not_exists(self):  # the real class has this extraction step too
            return None

    module: Any = types.ModuleType("chromadb.utils.embedding_functions.onnx_mini_lm_l6_v2")
    module.ONNXMiniLM_L6_V2 = ONNXMiniLM_L6_V2
    for name in ("chromadb.utils", "chromadb.utils.embedding_functions"):
        monkeypatch.setitem(sys.modules, name, types.ModuleType(name))
    monkeypatch.setitem(sys.modules, module.__name__, module)
    return ONNXMiniLM_L6_V2


def _good_tar(path: Path) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for name in FILES:
            data = (name * 400).encode()
            info = tarfile.TarInfo(f"onnx/{name}")
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
    raw = buf.getvalue()
    path.write_bytes(raw)
    return raw


def _fake_chromadb(monkeypatch, client_cls):
    module: Any = types.ModuleType("chromadb")
    module.PersistentClient = client_cls
    monkeypatch.setitem(sys.modules, "chromadb", module)


class _Collection:
    def query(self, **_kw):
        return {"documents": [[]], "metadatas": [[]], "distances": [[]], "ids": [[]]}


class _GoodClient:
    def __init__(self, path):
        self.path = path

    def get_or_create_collection(self, name):
        return _Collection()


def test_a_panicking_chroma_falls_back_to_the_local_index(monkeypatch, tmp_path):
    class Panics:
        def __init__(self, path):
            raise _Panic("native store panicked")

    _fake_chromadb(monkeypatch, Panics)
    store = _memory.VectorMemory(tmp_path / "mem")
    asyncio.run(store.open())  # must not raise
    assert store.collection is None
    assert store.backend == "numpy"


def test_a_chroma_that_cannot_be_imported_falls_back(monkeypatch, tmp_path):
    monkeypatch.setitem(sys.modules, "chromadb", None)
    store = _memory.VectorMemory(tmp_path / "mem")
    asyncio.run(store.open())
    assert store.backend == "numpy"


def test_a_collection_that_raises_falls_back(monkeypatch, tmp_path):
    class Bad:
        def __init__(self, path):
            pass

        def get_or_create_collection(self, name):
            raise OSError("onnx.tar.gz is locked")

    _fake_chromadb(monkeypatch, Bad)
    store = _memory.VectorMemory(tmp_path / "mem")
    asyncio.run(store.open())
    assert store.backend == "numpy"


def test_a_truncated_archive_is_removed_before_chroma_looks_at_it(monkeypatch, tmp_path):
    base = tmp_path / "cache" / "onnx_models" / "all-MiniLM-L6-v2"
    base.mkdir(parents=True)
    raw = _good_tar(base / "onnx.tar.gz")
    (base / "onnx.tar.gz").write_bytes(raw[: len(raw) // 2])  # the first launch was killed mid-download
    (base / "onnx.tar.gz.part").write_bytes(b"x")
    _fake_onnx_class(monkeypatch, base)
    _fake_chromadb(monkeypatch, _GoodClient)
    monkeypatch.setenv("CHROMA_CACHE_DIR", str(tmp_path / "cache"))
    store = _memory.VectorMemory(tmp_path / "mem")
    asyncio.run(store.open())
    assert not (base / "onnx.tar.gz").exists()
    assert not (base / "onnx.tar.gz.part").exists()
    assert store.collection is not None


def test_a_valid_archive_is_kept(monkeypatch, tmp_path):
    base = tmp_path / "cache" / "onnx_models" / "all-MiniLM-L6-v2"
    base.mkdir(parents=True)
    _good_tar(base / "onnx.tar.gz")
    _fake_onnx_class(monkeypatch, base)
    _fake_chromadb(monkeypatch, _GoodClient)
    monkeypatch.setenv("CHROMA_CACHE_DIR", str(tmp_path / "cache"))
    asyncio.run(_memory.VectorMemory(tmp_path / "mem").open())
    assert (base / "onnx.tar.gz").exists()


def test_a_half_extracted_model_is_cleared_so_chroma_extracts_it_again(monkeypatch, tmp_path):
    base = tmp_path / "cache" / "onnx_models" / "all-MiniLM-L6-v2"
    (base / "onnx").mkdir(parents=True)
    _good_tar(base / "onnx.tar.gz")
    (base / "onnx" / "config.json").write_text("{}")
    (base / "onnx" / "model.onnx").write_bytes(b"")  # killed while writing the model
    _fake_onnx_class(monkeypatch, base)
    _fake_chromadb(monkeypatch, _GoodClient)
    monkeypatch.setenv("CHROMA_CACHE_DIR", str(tmp_path / "cache"))
    asyncio.run(_memory.VectorMemory(tmp_path / "mem").open())
    assert not (base / "onnx").exists()
    assert (base / "onnx.tar.gz").exists()


def test_a_complete_model_is_left_untouched(monkeypatch, tmp_path):
    base = tmp_path / "cache" / "onnx_models" / "all-MiniLM-L6-v2"
    (base / "onnx").mkdir(parents=True)
    for name in FILES:
        (base / "onnx" / name).write_bytes(b"data")
    _fake_onnx_class(monkeypatch, base)
    _fake_chromadb(monkeypatch, _GoodClient)
    monkeypatch.setenv("CHROMA_CACHE_DIR", str(tmp_path / "cache"))
    asyncio.run(_memory.VectorMemory(tmp_path / "mem").open())
    assert sorted(p.name for p in (base / "onnx").iterdir()) == sorted(FILES)


def test_a_cut_download_never_leaves_a_file_under_the_final_name(monkeypatch, tmp_path):
    base = tmp_path / "cache" / "onnx_models" / "all-MiniLM-L6-v2"
    base.mkdir(parents=True)

    def cut(fname):
        Path(fname).write_bytes(b"partial")
        raise ConnectionError("connection reset")

    cls = _fake_onnx_class(monkeypatch, base, download=cut)
    monkeypatch.setenv("CHROMA_CACHE_DIR", str(tmp_path / "cache"))
    _memory._point_chroma_model_cache()
    target = base / "onnx.tar.gz"
    try:
        cls()._download("https://example.invalid/onnx.tar.gz", str(target))
    except ConnectionError:
        pass
    else:
        raise AssertionError("the failure must still reach the caller")
    assert not target.exists()
    assert not (base / "onnx.tar.gz.part").exists()


def test_a_finished_download_is_renamed_into_place_once(monkeypatch, tmp_path):
    base = tmp_path / "cache" / "onnx_models" / "all-MiniLM-L6-v2"
    base.mkdir(parents=True)
    seen: list[str] = []

    def ok(fname):
        seen.append(Path(fname).name)
        Path(fname).write_bytes(b"whole")

    cls = _fake_onnx_class(monkeypatch, base, download=ok)
    monkeypatch.setenv("CHROMA_CACHE_DIR", str(tmp_path / "cache"))
    _memory._point_chroma_model_cache()
    _memory._point_chroma_model_cache()  # idempotent: not wrapped twice
    target = base / "onnx.tar.gz"
    cls()._download(url="https://example.invalid/onnx.tar.gz", fname=str(target))
    assert seen == ["onnx.tar.gz.part"]
    assert target.read_bytes() == b"whole"
    assert not (base / "onnx.tar.gz.part").exists()


def test_a_stuck_repair_does_not_hold_boot(monkeypatch, tmp_path):
    import time

    _fake_chromadb(monkeypatch, _GoodClient)
    monkeypatch.setattr(_memory, "_repair_chroma_model_cache", lambda: time.sleep(1.5))
    monkeypatch.setattr(_memory, "_CACHE_REPAIR_TIMEOUT", 0.2)
    store = _memory.VectorMemory(tmp_path / "mem")
    started = time.monotonic()
    asyncio.run(store.open())
    assert time.monotonic() - started < 1.2
    assert store.collection is not None


def _hold_download(monkeypatch, base: Path):
    """Start a wrapped download that stays inside Chroma's call until released; returns (release, finished thread)."""
    import threading

    inside = threading.Event()
    release = threading.Event()

    def slow(fname):
        Path(fname).write_bytes(b"fresh-part")
        inside.set()
        release.wait(5)

    cls = _fake_onnx_class(monkeypatch, base, download=slow)
    monkeypatch.setenv("CHROMA_CACHE_DIR", str(base.parents[1]))
    _memory._point_chroma_model_cache()
    worker = threading.Thread(target=lambda: cls()._download("https://example.invalid/x", str(base / "onnx.tar.gz")))
    worker.start()
    assert inside.wait(5)
    return release, worker


def test_a_repair_that_starts_during_a_download_deletes_nothing(monkeypatch, tmp_path):
    base = tmp_path / "cache" / "onnx_models" / "all-MiniLM-L6-v2"
    (base / "onnx").mkdir(parents=True)
    (base / "onnx" / "config.json").write_text("{}")  # being extracted right now: incomplete, but not stale
    release, worker = _hold_download(monkeypatch, base)
    try:
        _memory._repair_chroma_model_cache()  # must skip, not wait and not delete
        assert (base / "onnx.tar.gz.part").read_bytes() == b"fresh-part"
        assert (base / "onnx" / "config.json").exists()
    finally:
        release.set()
        worker.join(5)
    assert (base / "onnx.tar.gz").read_bytes() == b"fresh-part"


def test_a_repair_works_again_once_the_download_has_finished(monkeypatch, tmp_path):
    base = tmp_path / "cache" / "onnx_models" / "all-MiniLM-L6-v2"
    (base / "onnx").mkdir(parents=True)
    (base / "onnx" / "config.json").write_text("{}")
    release, worker = _hold_download(monkeypatch, base)
    release.set()
    worker.join(5)
    (base / "stray.part").write_bytes(b"x")
    _memory._repair_chroma_model_cache()
    assert not (base / "stray.part").exists()
    assert not (base / "onnx").exists()


def test_the_extraction_step_is_guarded_by_the_same_lock(monkeypatch, tmp_path):
    import threading

    base = tmp_path / "cache" / "onnx_models" / "all-MiniLM-L6-v2"
    (base / "onnx").mkdir(parents=True)
    (base / "onnx" / "config.json").write_text("{}")
    inside = threading.Event()
    release = threading.Event()
    cls = _fake_onnx_class(monkeypatch, base)

    def extract(self):
        inside.set()
        release.wait(5)

    cls._download_model_if_not_exists = extract
    monkeypatch.setenv("CHROMA_CACHE_DIR", str(tmp_path / "cache"))
    _memory._point_chroma_model_cache()
    _memory._point_chroma_model_cache()  # idempotent
    worker = threading.Thread(target=lambda: cls()._download_model_if_not_exists())
    worker.start()
    assert inside.wait(5)
    try:
        _memory._repair_chroma_model_cache()
        assert (base / "onnx" / "config.json").exists()
    finally:
        release.set()
        worker.join(5)
    _memory._repair_chroma_model_cache()
    assert not (base / "onnx").exists()


def test_a_download_that_fails_releases_the_lock(monkeypatch, tmp_path):
    base = tmp_path / "cache" / "onnx_models" / "all-MiniLM-L6-v2"
    base.mkdir(parents=True)

    def cut(fname):
        raise ConnectionError("reset")

    cls = _fake_onnx_class(monkeypatch, base, download=cut)
    monkeypatch.setenv("CHROMA_CACHE_DIR", str(tmp_path / "cache"))
    _memory._point_chroma_model_cache()
    try:
        cls()._download("https://example.invalid/x", str(base / "onnx.tar.gz"))
    except ConnectionError:
        pass
    (base / "stray.part").write_bytes(b"x")
    _memory._repair_chroma_model_cache()
    assert not (base / "stray.part").exists()
