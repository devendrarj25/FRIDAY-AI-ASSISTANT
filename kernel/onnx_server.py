"""FRIDAY's ONNX runner: one model folder in the ONNX format behind a small OpenAI-shaped server on this PC.

It is for models llama.cpp and Ollama cannot open. A memory (embedding) or reranking folder needs only ONNX Runtime and
tokenizers, which the kernel's environment holds; a chat folder is one made for ONNX Runtime GenAI
(``genai_config.json``) and needs that optional package (the "ONNX runner" of the Install Manager). The desktop
(electron/onnx-runner.cjs) starts one process a model, on the loopback address only, with a key made for that launch in
``FRIDAY_ONNX_KEY``, and ends it when nothing asks any more.

``python onnx_server.py --model <folder> --kind embedding|rerank|chat --port <port> [--threads n]``
"""

from __future__ import annotations

import argparse
import contextlib
import hmac
import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import friday_runtime
import parent_watch

MAX_BODY = 16 * 1024 * 1024
MAX_TOKENS = 512  # a passage of 1500 characters; longer text is cut, as the search expects
REPLY_TOKENS = 1024
PADS = ("[PAD]", "<pad>", "<|endoftext|>")
#: The graph files a published folder may hold, the best known name first.
GRAPHS = ("model.onnx", "model_optimized.onnx", "model_quantized.onnx", "model_int8.onnx", "model_fp16.onnx")


def graph_of(folder: Path) -> Path:
    """The graph of an embedding or reranking folder: a usual name at the top or under ``onnx/``, else the only one."""
    for place in (folder, folder / "onnx"):
        for name in GRAPHS:
            if (place / name).is_file():
                return place / name
    found = sorted(folder.rglob("*.onnx"))
    if len(found) == 1:
        return found[0]
    raise RuntimeError("no model.onnx was found in the folder" if not found else "the folder holds several models")


def read_json(file: Path) -> dict:
    try:
        value = json.loads(file.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def pooling_of(folder: Path) -> str:
    """How the words of a text become one vector, by the folder's own record; the mean when it says nothing."""
    record = read_json(folder / "1_Pooling" / "config.json")
    if record.get("pooling_mode_cls_token"):
        return "cls"
    return "last" if record.get("pooling_mode_lasttoken") else "mean"


class Encoder:
    """An embedding or reranking graph with its tokenizer."""

    def __init__(self, folder: Path, threads: int) -> None:
        from tokenizers import Tokenizer

        table = folder / "tokenizer.json"
        if not table.is_file():
            raise RuntimeError("the folder has no tokenizer.json")
        # Through the one door, on the processor: the graphics card belongs to the chat model and the ear. The thread
        # count is this server's own; the role only names a light helper that never spins idle threads.
        self.session = friday_runtime.open_session(graph_of(folder), "punct", intra=threads)
        self.inputs = {item.name for item in self.session.get_inputs()}
        self.outputs = [item.name for item in self.session.get_outputs()]
        self.pooling = pooling_of(folder)
        room = read_json(folder / "config.json").get("max_position_embeddings")
        limit = min(MAX_TOKENS, room - 2) if isinstance(room, int) and room > 8 else MAX_TOKENS
        self.tokenizer = Tokenizer.from_file(str(table))
        self.tokenizer.enable_truncation(max_length=limit)
        pad = self.tokenizer.padding or {}
        known = (word for word in PADS if self.tokenizer.token_to_id(word) is not None)
        pad_token = pad.get("pad_token") or next(known, PADS[0])
        self.tokenizer.enable_padding(pad_id=self.tokenizer.token_to_id(pad_token) or 0, pad_token=pad_token)

    def run(self, texts: list) -> tuple[Any, Any]:
        import numpy as np

        rows = self.tokenizer.encode_batch(texts)
        mask = np.array([row.attention_mask for row in rows], dtype=np.int64)
        feed = {
            "input_ids": np.array([row.ids for row in rows], dtype=np.int64),
            "attention_mask": mask,
            "token_type_ids": np.array([row.type_ids for row in rows], dtype=np.int64),
        }
        if "position_ids" in self.inputs:
            feed["position_ids"] = np.maximum(np.cumsum(mask, axis=1) - 1, 0)
        return self.session.run(None, {name: value for name, value in feed.items() if name in self.inputs}), mask

    def embed(self, texts: list[str]) -> list[list[float]]:
        import numpy as np

        out, mask = self.run(texts)
        whole = self.outputs.index("sentence_embedding") if "sentence_embedding" in self.outputs else 0
        found = np.asarray(out[whole], dtype=np.float32)
        if found.ndim == 3:
            if self.pooling == "cls":
                found = found[:, 0]
            elif self.pooling == "last":
                found = found[np.arange(len(found)), mask.shape[1] - 1 - np.argmax(mask[:, ::-1], axis=1)]
            else:
                weight = mask[:, :, None].astype(np.float32)
                found = (found * weight).sum(axis=1) / np.maximum(weight.sum(axis=1), 1e-9)
        found = found / np.maximum(np.linalg.norm(found, axis=1, keepdims=True), 1e-9)
        return [[float(x) for x in row] for row in found]

    def rank(self, query: str, documents: list[str]) -> list[float]:
        import numpy as np

        out, _mask = self.run([(query, text) for text in documents])
        scores = np.asarray(out[0], dtype=np.float32).reshape(len(documents), -1)
        # One label: its score. Two (no, yes): how much more it says yes.
        return [float(row[0]) if len(row) == 1 else float(row[-1] - row[0]) for row in scores]


class Chat:
    """A chat model made for ONNX Runtime GenAI."""

    def __init__(self, folder: Path) -> None:
        if not (folder / "genai_config.json").is_file():
            raise RuntimeError("a chat model in the ONNX format needs its genai_config.json")
        try:
            import onnxruntime_genai as genai
        except ImportError as exc:
            raise RuntimeError("the ONNX runner package (onnxruntime-genai) is not installed") from exc
        self.genai = genai
        self.model = genai.Model(str(folder))
        self.tokenizer = genai.Tokenizer(self.model)
        about = read_json(folder / "genai_config.json").get("model")
        room = about.get("context_length") if isinstance(about, dict) else None
        self.window = min(room, 8192) if isinstance(room, int) and room > 0 else 4096

    def answer(self, messages: list[dict], limit: int, temperature: float | None):
        """The words of the answer as they come; the first item is the number of prompt tokens."""
        turns = [{"role": str(m.get("role")), "content": text_of(m.get("content"))} for m in messages]
        prompt = self.tokenizer.apply_chat_template(messages=json.dumps(turns), add_generation_prompt=True)
        tokens = self.tokenizer.encode(prompt)
        if len(tokens) + 8 > self.window:
            sizes = f"({len(tokens)} tokens) is larger than the max context size ({self.window} tokens)"
            raise ValueError(f"the request {sizes}")
        params = self.genai.GeneratorParams(self.model)
        warm = temperature is not None and temperature > 0
        params.set_search_options(
            max_length=min(self.window, len(tokens) + limit),
            do_sample=warm,
            **({"temperature": float(temperature or 1.0), "top_p": 0.95} if warm else {}),
        )
        yield len(tokens)
        stream = self.tokenizer.create_stream()
        generator = self.genai.Generator(self.model, params)
        generator.append_tokens(tokens)
        while not generator.is_done():
            generator.generate_next_token()
            word = stream.decode(generator.get_next_tokens()[0])
            if word:
                yield word


def text_of(content: Any) -> str:
    if isinstance(content, list):
        return "\n".join(str(part.get("text") or "") for part in content if isinstance(part, dict))
    return str(content or "")


ROUTES = {"/v1/embeddings": "embedding", "/v1/rerank": "rerank", "/v1/chat/completions": "chat"}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    key = ""
    kind = ""
    name = ""
    loaded: Any = None
    #: One request at a time: the model is one, and two answers would only slow each other.
    turn = threading.Lock()

    def log_message(self, *_args: Any) -> None:
        """Requests are not logged: they are the owner's own words."""

    def say(self, status: int, body: dict) -> None:
        raw = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def refuse(self, status: int, why: str) -> None:
        self.say(status, {"error": {"message": why}})

    def allowed(self) -> bool:
        given = str(self.headers.get("Authorization") or "")
        if hmac.compare_digest(given.encode(), f"Bearer {self.key}".encode()):
            return True
        self.refuse(401, "this server answers only FRIDAY")
        return False

    def do_GET(self) -> None:
        if self.path == "/health":
            self.say(200, {"status": "ok"})
        elif self.path == "/v1/models":
            if self.allowed():
                self.say(200, {"object": "list", "data": [{"id": self.name, "object": "model"}]})
        else:
            self.refuse(404, "not found")

    def do_POST(self) -> None:
        if not self.allowed():
            return
        size = int(self.headers.get("Content-Length") or 0)
        if not 0 < size <= MAX_BODY:
            self.refuse(400, "the request is empty or too large")
            return
        try:
            body = json.loads(self.rfile.read(size))
            route = ROUTES.get(self.path)
            if route is None or route != self.kind or not isinstance(body, dict):
                self.refuse(404, f"this model is a {self.kind} model")
                return
            with self.turn:
                getattr(self, route)(body)
        except (BrokenPipeError, ConnectionResetError):
            self.close_connection = True  # the owner stopped the answer
        except ValueError as exc:
            self.refuse(400, str(exc))
        except Exception as exc:  # noqa: BLE001 — the reason goes to the desktop, which moves on
            self.refuse(500, f"{type(exc).__name__}: {exc}")

    def embedding(self, body: dict) -> None:
        given = body.get("input")
        texts = [str(text) for text in (given if isinstance(given, list) else [given])]
        rows = self.loaded.embed(texts)
        self.say(200, {"data": [{"index": n, "embedding": row} for n, row in enumerate(rows)], "model": self.name})

    def rerank(self, body: dict) -> None:
        documents = [str(text) for text in body.get("documents") or []]
        scores = self.loaded.rank(str(body.get("query") or ""), documents) if documents else []
        self.say(200, {"results": [{"index": n, "relevance_score": score} for n, score in enumerate(scores)]})

    def chat(self, body: dict) -> None:
        asked = body.get("max_tokens")
        limit = asked if isinstance(asked, int) and not isinstance(asked, bool) and asked > 0 else REPLY_TOKENS
        heat = body.get("temperature")
        words = self.loaded.answer(
            list(body.get("messages") or []), limit, heat if isinstance(heat, int | float) else None
        )
        prompt_tokens = next(words)
        if not body.get("stream"):
            said = list(words)
            choice = {"index": 0, "message": {"role": "assistant", "content": "".join(said)}, "finish_reason": "stop"}
            self.say(200, {"choices": [choice], "usage": usage(prompt_tokens, len(said))})
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        count = 0
        for word in words:
            count += 1
            self.frame({"choices": [{"index": 0, "delta": {"content": word}}]})
        self.frame({"choices": [], "usage": usage(prompt_tokens, count)})
        self.wfile.write(b"data: [DONE]\n\n")

    def frame(self, value: dict) -> None:
        self.wfile.write(f"data: {json.dumps({'model': self.name, **value})}\n\n".encode())
        self.wfile.flush()


def usage(prompt: int, completion: int) -> dict:
    return {"prompt_tokens": prompt, "completion_tokens": completion, "total_tokens": prompt + completion}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True)
    parser.add_argument("--kind", choices=("embedding", "rerank", "chat"), required=True)
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--threads", type=int, default=2)
    args = parser.parse_args(argv)
    key = os.environ.pop("FRIDAY_ONNX_KEY", "")
    folder = Path(args.model)
    if len(key) < 16 or not folder.is_dir():
        print("the ONNX runner is started by FRIDAY with a key and a model folder", file=sys.stderr)
        return 2
    try:
        Handler.loaded = Chat(folder) if args.kind == "chat" else Encoder(folder, max(1, args.threads))
    except Exception as exc:  # noqa: BLE001 — one plain line for the desktop
        print(f"{type(exc).__name__}: {exc}", file=sys.stderr)
        return 3
    Handler.key, Handler.kind, Handler.name = key, args.kind, folder.name
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    server.daemon_threads = True
    # A server whose app is gone would keep its model in memory for nobody.
    parent_watch.start()
    with contextlib.suppress(KeyboardInterrupt):
        server.serve_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
