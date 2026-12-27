"""The ONNX runner's own server (kernel/onnx_server.py): the key, the kind of the model, and the shapes of its answers.
The model is a tiny stand-in, so nothing is loaded; the real run is electron/onnx-runner.cjs with a real folder."""

from __future__ import annotations

import http.client
import json
import sys
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import onnx_server  # noqa: E402

KEY = "k" * 32


class Stand:
    def embed(self, texts):
        return [[float(len(text)), 0.0] for text in texts]

    def rank(self, query, documents):
        return [float(query in text) for text in documents]

    def answer(self, messages, limit, temperature):
        yield 7
        yield from ["ha", "an", " ji"][:limit]


@pytest.fixture
def serve():
    servers = []

    def start(kind, loaded=None):
        handler = type(
            "H", (onnx_server.Handler,), {"key": KEY, "kind": kind, "name": "own", "loaded": loaded or Stand()}
        )
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        servers.append(server)
        threading.Thread(target=server.serve_forever, daemon=True).start()

        def ask(path, body=None, key=KEY):
            link = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=10)
            raw = None if body is None else json.dumps(body)
            link.request("GET" if body is None else "POST", path, raw, {"Authorization": f"Bearer {key}"})
            answer = link.getresponse()
            return answer.status, answer.read().decode()

        return ask

    yield start
    for server in servers:
        server.shutdown()


def test_only_the_key_of_this_launch_opens_it(serve):
    ask = serve("embedding")
    assert ask("/health", key="")[0] == 200
    for path, body in (("/v1/models", None), ("/v1/embeddings", {"input": "x"})):
        assert ask(path, body, key="")[0] == 401
        assert ask(path, body, key="wrong")[0] == 401
        assert ask(path, body)[0] == 200


def test_a_model_answers_only_what_it_is_for(serve):
    ask = serve("embedding")
    assert ask("/v1/chat/completions", {"messages": []})[0] == 404
    assert ask("/v1/embeddings", [1])[0] == 404
    status, text = ask("/v1/embeddings", {"input": ["a", "abc"]})
    assert status == 200
    assert [row["embedding"][0] for row in json.loads(text)["data"]] == [1.0, 3.0]
    status, text = serve("rerank")("/v1/rerank", {"query": "tea", "documents": ["car", "tea cup"]})
    assert [row["relevance_score"] for row in json.loads(text)["results"]] == [0.0, 1.0]


def test_a_chat_streams_words_then_the_counts(serve):
    ask = serve("chat")
    status, text = ask("/v1/chat/completions", {"messages": [], "stream": True})
    frames = [line[6:] for line in text.split("\n\n") if line]
    assert status == 200 and frames[-1] == "[DONE]"
    rows = [json.loads(frame) for frame in frames[:-1]]
    assert "".join(row["choices"][0]["delta"]["content"] for row in rows[:-1]) == "haan ji"
    assert rows[-1]["usage"] == {"prompt_tokens": 7, "completion_tokens": 3, "total_tokens": 10}
    _status, text = ask("/v1/chat/completions", {"messages": [], "max_tokens": 1})
    assert json.loads(text)["choices"][0]["message"]["content"] == "ha"


def test_a_failure_is_a_reason_and_a_too_long_request_is_said_like_the_other_runners(serve):
    class Full(Stand):
        def answer(self, *_):
            raise ValueError("the request (9000 tokens) is larger than the max context size (4096 tokens)")
            yield 0

        def embed(self, _texts):
            raise RuntimeError("broken graph")

    status, text = serve("chat", Full())("/v1/chat/completions", {"messages": []})
    assert status == 400
    import router

    assert router.overflow_counts(text) == (9000, 4096)
    status, text = serve("embedding", Full())("/v1/embeddings", {"input": "x"})
    assert status == 500 and "broken graph" in text


def test_the_graph_and_the_pooling_are_read_from_the_folder(tmp_path):
    with pytest.raises(RuntimeError, match="no model.onnx"):
        onnx_server.graph_of(tmp_path)
    (tmp_path / "onnx").mkdir()
    (tmp_path / "onnx" / "model_quantized.onnx").write_bytes(b"x")
    assert onnx_server.graph_of(tmp_path).name == "model_quantized.onnx"
    (tmp_path / "onnx" / "model.onnx").write_bytes(b"x")
    assert onnx_server.graph_of(tmp_path).name == "model.onnx"
    assert onnx_server.pooling_of(tmp_path) == "mean"
    (tmp_path / "1_Pooling").mkdir()
    (tmp_path / "1_Pooling" / "config.json").write_text('{"pooling_mode_cls_token": true}')
    assert onnx_server.pooling_of(tmp_path) == "cls"


def test_it_does_not_start_without_a_key_or_a_folder(tmp_path, monkeypatch, capsys):
    monkeypatch.delenv("FRIDAY_ONNX_KEY", raising=False)
    args = ["--model", str(tmp_path), "--kind", "embedding", "--port", "1"]
    assert onnx_server.main(args) == 2
    monkeypatch.setenv("FRIDAY_ONNX_KEY", KEY)
    assert onnx_server.main(args) == 3
    assert "tokenizer.json" in capsys.readouterr().err
