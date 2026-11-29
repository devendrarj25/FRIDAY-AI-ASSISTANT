"""The file names and sizes of the FRIDAY Ear Swift model folder: standard library only.

``stt.py`` answers its ``status`` op from these constants, so the status path never imports ``shruti_ear`` (and with it
numpy and the ONNX runtime). ``shruti_ear`` re-exports every name, so ``shruti_ear.REQUIRED`` and the rest stay valid.
"""

from __future__ import annotations

MODEL_DIR = "shruti-ear"
FRONTEND, ENCODER, DECODER, VOCAB = "frontend.onnx", "encoder.onnx", "decoder.onnx", "shruti.json"
REQUIRED = (FRONTEND, ENCODER, DECODER, VOCAB)
# The smallest real files (the 4-bit encoder is 10.6 MB, the decoder 20.5 MB); far smaller is a partial download.
MIN_BYTES = {ENCODER: 5_000_000, DECODER: 10_000_000}
