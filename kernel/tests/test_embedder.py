import asyncio
import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import embedder  # noqa: E402


class _Fake(BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        vectors = []
        for text in body["input"]:
            vectors.append([1.0, 0.0] if "apple" in text else [0.0, 1.0])
        data = json.dumps({"embeddings": vectors}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


def _serve():
    server = HTTPServer(("127.0.0.1", 0), _Fake)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_address[1]}"


def test_texts_closer_to_the_query_score_higher():
    embedder.reset()
    server, base = _serve()
    try:
        out = asyncio.run(embedder.rank("apple pie", ["banana bread", "apple tart"], "fake", base=base))
    finally:
        server.shutdown()
    assert out["ok"] and out["scores"][1] > out["scores"][0]


def test_a_missing_model_fails_soft_and_is_not_retried_at_once():
    embedder.reset()
    out = asyncio.run(embedder.rank("q", ["a"], "none", base="http://127.0.0.1:9"))
    assert out["ok"] is False and "did not answer" in out["reason"]
    again = asyncio.run(embedder.rank("q", ["a"], "none", base="http://127.0.0.1:9"))
    assert "a moment ago" in again["reason"]
    embedder.reset()


def test_only_a_model_on_this_pc_is_asked():
    embedder.reset()
    out = asyncio.run(embedder.rank("q", ["a"], "m", base="http://example.com"))
    assert out["ok"] is False and "this PC" in out["reason"]


class _Judge(BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        prompt = body["messages"][0]["content"]
        reply = "9" if "tart" in prompt.split("Passage:")[1] else "Score: 2 out of 10"
        data = json.dumps({"message": {"content": reply}}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


def test_a_chat_model_can_judge_relevance_as_a_number():
    embedder.reset()
    server = HTTPServer(("127.0.0.1", 0), _Judge)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    try:
        out = asyncio.run(embedder.judge("apple pie", ["banana bread", "apple tart"], "tiny", base=base))
    finally:
        server.shutdown()
    assert out["ok"] and out["scores"] == [0.2, 0.9]


def test_judging_needs_a_model_and_a_local_address():
    embedder.reset()
    assert asyncio.run(embedder.judge("q", ["a"], ""))["ok"] is False
    assert "this PC" in asyncio.run(embedder.judge("q", ["a"], "m", base="http://example.com"))["reason"]


# ---- the opt-in tuned embedder (kernel/finetune_embed.py output) ----------------------------------------------------


def _accepted(root, name="em-1", base="bge-m3", status="accepted", modules=True):
    folder = root / "models" / "embedders" / name
    folder.mkdir(parents=True)
    (folder / "embedder.json").write_text(
        json.dumps({"id": name, "status": status, "base": base, "finishedAt": 1}), encoding="utf-8"
    )
    if modules:
        (folder / "modules.json").write_text("[]", encoding="utf-8")
    return folder


def _store_setting(root, value):
    import sqlite3

    (root / "database").mkdir(exist_ok=True)
    con = sqlite3.connect(root / "database" / "friday.sqlite3")
    con.execute("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)")
    con.execute("INSERT OR REPLACE INTO settings VALUES (?, ?)", (embedder.TUNED_SETTING, json.dumps(value)))
    con.commit()
    con.close()


def test_tuned_embedder_is_off_unless_the_owner_turns_it_on(tmp_path, monkeypatch):
    monkeypatch.setenv("FRIDAY_ROOT", str(tmp_path))
    assert embedder.tuned_enabled() is False
    _store_setting(tmp_path, False)
    assert embedder.tuned_enabled() is False
    _store_setting(tmp_path, True)
    assert embedder.tuned_enabled() is True


def test_only_an_accepted_embedder_of_the_same_base_is_found(tmp_path):
    _accepted(tmp_path, "em-rejected", status="rejected")
    _accepted(tmp_path, "em-other", base="some-other-model")
    _accepted(tmp_path, "em-nomodel", modules=False)
    assert embedder.find_tuned("bge-m3", tmp_path) is None
    _accepted(tmp_path, "em-good", base="BAAI/bge-m3")
    found = embedder.find_tuned("bge-m3:latest", tmp_path)
    assert found is not None and found[0] == "em-good"


def test_rank_uses_a_tuned_embedder_only_when_enabled_and_matching(tmp_path, monkeypatch):
    embedder.reset()
    monkeypatch.setenv("FRIDAY_ROOT", str(tmp_path))
    folder = _accepted(tmp_path, "em-good", base="bge-m3")
    seen = {}

    def fake_scores(path, batch):
        seen["path"] = path
        return [0.9 for _ in batch[1:]]

    monkeypatch.setattr(embedder, "_tuned_scores", fake_scores)
    server, base = _serve()
    try:
        off = asyncio.run(embedder.rank("apple pie", ["apple tart", "banana"], "bge-m3", base=base))
        assert off["ok"] and "tuned" not in off and "path" not in seen
        _store_setting(tmp_path, True)
        on = asyncio.run(embedder.rank("apple pie", ["apple tart", "banana"], "bge-m3", base=base))
        assert on["ok"] and on["tuned"] == "em-good" and on["scores"] == [0.9, 0.9]
        assert seen["path"] == folder
        other = asyncio.run(embedder.rank("apple pie", ["apple tart", "banana"], "another-model", base=base))
        assert other["ok"] and "tuned" not in other
    finally:
        server.shutdown()
        embedder.reset()


def test_a_tuned_embedder_that_cannot_load_leaves_the_ollama_path(tmp_path, monkeypatch):
    embedder.reset()
    monkeypatch.setenv("FRIDAY_ROOT", str(tmp_path))
    _accepted(tmp_path, "em-good", base="fake")
    _store_setting(tmp_path, True)
    server, base = _serve()
    try:
        # sentence-transformers is not installed in the kernel runtime: the real loader raises ImportError
        out = asyncio.run(embedder.rank("apple pie", ["banana bread", "apple tart"], "fake", base=base))
    finally:
        server.shutdown()
        embedder.reset()
    assert out["ok"] and "tuned" not in out and out["scores"][1] > out["scores"][0]


def _rows(n=8):
    return [{"query": f"q{i}", "positive": f"p{i}"} for i in range(n)]


def _encoder(good: bool):
    def encode(texts):
        out = []
        for text in texts:
            index = int(text[1:])
            vec = [0.0] * 8
            vec[index if good else 0] = 1.0
            out.append(vec)
        return out

    return encode


def test_qwen3_embedding_is_a_registered_candidate_and_bge_m3_stays_default():
    assert embedder.DEFAULT_MODEL == "bge-m3"
    assert embedder.is_candidate("qwen3-embedding:0.6b")
    assert embedder.is_candidate("Qwen3-Embedding:0.6b:latest")
    assert not embedder.is_candidate("bge-m3")


def test_candidate_never_switches_by_itself_even_when_it_passes_the_gate():
    verdict = embedder.evaluate_candidate(_encoder(True), _encoder(True), _rows(), k=3)
    assert verdict["ok"] and verdict["eligible"]
    assert verdict["switch"] is False and verdict["needs_reembed"] is True
    assert verdict["default"] == "bge-m3"


def test_candidate_that_loses_recall_is_not_eligible():
    verdict = embedder.evaluate_candidate(_encoder(True), _encoder(False), _rows(), k=3)
    assert not verdict["ok"] and not verdict["eligible"]
    assert "dropped" in verdict["reason"]
    assert verdict["switch"] is False


def test_harrier_is_a_registered_candidate_behind_the_same_gate():
    assert embedder.is_candidate("harrier-oss-v1-0.6b")
    assert embedder.is_candidate("Harrier-OSS-v1-0.6b:latest")
    assert embedder.DEFAULT_MODEL == "bge-m3"
    assert not embedder.is_candidate("harrier-oss-v1-270m")
    verdict = embedder.evaluate_candidate(_encoder(True), _encoder(True), _rows(), k=3)
    assert verdict["switch"] is False and verdict["needs_reembed"] is True


def _lease_hook(state, calls):
    async def hook(owner, wait_s):
        calls.append(("ask", owner, wait_s))
        return state, lambda: calls.append(("release",))

    return hook


def test_rank_takes_the_governor_lease_and_releases_it(monkeypatch):
    server = HTTPServer(("127.0.0.1", 0), _Fake)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    calls: list = []
    monkeypatch.setattr(embedder, "lease_hook", _lease_hook("granted", calls))
    embedder.reset()
    out = asyncio.run(embedder.rank("apple", ["apple pie", "car"], base=f"http://127.0.0.1:{server.server_port}"))
    server.shutdown()
    assert out["ok"] is True
    assert calls == [("ask", "embeddings", embedder.LEASE_WAIT_S), ("release",)]


def test_a_refused_lease_keeps_the_original_order_and_does_not_mark_a_failure(monkeypatch):
    calls: list = []
    monkeypatch.setattr(embedder, "lease_hook", _lease_hook("refused", calls))
    embedder.reset()
    out = asyncio.run(embedder.rank("apple", ["a"], base="http://127.0.0.1:9"))
    assert out["ok"] is False and "busy" in out["reason"]
    assert embedder._failed_until == 0.0


def test_a_hook_that_never_answers_is_bounded(monkeypatch):
    async def stuck(owner, wait_s):
        await asyncio.sleep(60)

    monkeypatch.setattr(embedder, "lease_hook", stuck)
    monkeypatch.setattr(embedder, "LEASE_WAIT_S", 0.05)
    embedder.reset()
    out = asyncio.run(embedder.rank("apple", ["a"], base="http://127.0.0.1:9"))
    assert out["ok"] is False and "busy" in out["reason"]


def test_no_hook_or_no_desktop_goes_on_as_before(monkeypatch):
    monkeypatch.setattr(embedder, "lease_hook", None)
    assert asyncio.run(embedder._take_lease())[0] == "none"


def test_embed_request_carries_a_short_keep_alive_and_the_lease_is_released(monkeypatch):
    embedder.reset()
    seen: dict = {}
    released: list[bool] = []

    class _Echo(_Fake):
        def do_POST(self):
            seen.update(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
            data = json.dumps({"embeddings": [[1.0, 0.0], [0.0, 1.0]]}).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    server = HTTPServer(("127.0.0.1", 0), _Echo)
    threading.Thread(target=server.serve_forever, daemon=True).start()

    async def hook(_owner, _wait):
        return "granted", lambda: released.append(True)

    monkeypatch.delenv("FRIDAY_OLLAMA_KEEP_ALIVE", raising=False)
    monkeypatch.setattr(embedder, "lease_hook", hook)
    try:
        out = asyncio.run(embedder.rank("q", ["a"], "fake", base=f"http://127.0.0.1:{server.server_address[1]}"))
    finally:
        server.shutdown()
    assert out["ok"] and seen["keep_alive"] == "2m"
    assert released == [True]


def test_tuned_models_are_released_after_their_idle_time(monkeypatch):
    embedder.reset()
    now = [100.0]
    monkeypatch.setattr(embedder, "_clock", lambda: now[0])
    monkeypatch.setattr(__import__("capability_ttl"), "_PATH", Path("/nonexistent/ttl.json"), raising=False)
    embedder._loaded["a"] = object()
    embedder._used_at["a"] = 100.0
    embedder._loaded["b"] = object()
    embedder._used_at["b"] = 210.0
    now[0] = 230.0  # a idle 130 s, b idle 20 s
    assert embedder.sweep_loaded() == ["a"]
    assert list(embedder._loaded) == ["b"]
    now[0] = 400.0
    assert embedder.sweep_loaded() == ["b"]
    assert embedder._loaded == {} and embedder._used_at == {}
    embedder.reset()


def test_a_tuned_model_load_asks_the_governor_and_a_resident_one_does_not(monkeypatch, tmp_path):
    embedder.reset()
    asked: list[str] = []
    released: list[bool] = []
    state = {"grant": "refused"}

    async def hook(owner, _wait):
        asked.append(owner)
        return state["grant"], lambda: released.append(True)

    monkeypatch.setattr(embedder, "lease_hook", hook)
    monkeypatch.setattr(embedder, "tuned_enabled", lambda: True)
    monkeypatch.setattr(embedder, "find_tuned", lambda _wanted, root=None: ("t1", tmp_path))
    monkeypatch.setattr(embedder, "_tuned_scores", lambda _folder, batch: [0.5] * (len(batch) - 1))

    busy = asyncio.run(embedder.rank("q", ["a"], "fake"))
    assert busy["ok"] is False and "busy loading" in busy["reason"] and asked == ["embeddings"]

    state["grant"] = "granted"
    done = asyncio.run(embedder.rank("q", ["a"], "fake"))
    assert done["ok"] and done["tuned"] == "t1" and released == [True]

    embedder._loaded[str(tmp_path)] = object()
    asked.clear()
    again = asyncio.run(embedder.rank("q", ["a"], "fake"))
    assert again["ok"] and asked == []
    embedder.reset()


class _Echo(BaseHTTPRequestHandler):
    seen: list[list[str]] = []

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        _Echo.seen.append(body["input"])
        data = json.dumps({"embeddings": [[1.0, 0.0] for _ in body["input"]]}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


def test_a_model_trained_with_its_own_words_gets_them_and_bge_m3_gets_plain_text():
    embedder.reset()
    _Echo.seen = []
    server = HTTPServer(("127.0.0.1", 0), _Echo)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    try:
        for model in ("embeddinggemma-2:270m-q8_0-text", "qwen3-embedding:4b", "bge-m3"):
            assert asyncio.run(embedder.rank("bill kab", ["bijli ka bill"], model, base=base))["ok"]
    finally:
        server.shutdown()
        embedder.reset()
    gemma, qwen, plain = _Echo.seen
    assert gemma == ["task: search result | query: bill kab", "title: none | text: bijli ka bill"]
    # Qwen wants the instruction on the question alone.
    assert qwen[0].startswith("Instruct: ") and qwen[0].endswith("\nQuery: bill kab")
    assert qwen[1] == "bijli ka bill"
    assert plain == ["bill kab", "bijli ka bill"]


def test_the_two_offers_are_candidates_and_not_the_default():
    assert embedder.is_candidate("embeddinggemma-2:270m-q8_0-text")
    assert embedder.is_candidate("qwen3-embedding:4b")
    # The plain tag is the 1.3 GB build with eyes and ears, not the text model that was measured.
    assert not embedder.is_candidate("embeddinggemma-2")
    assert embedder.DEFAULT_MODEL == "bge-m3"
