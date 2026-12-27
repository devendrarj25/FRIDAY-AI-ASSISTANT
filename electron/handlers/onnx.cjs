"use strict";
const { defineLocalProvider } = require("../provider-module.cjs");

module.exports = defineLocalProvider({
  id: "onnx",
  protocol: "openai-compatible",
  endpointKinds: ["chat"],
  discovery: "documented",
  provenance: {
    sourceUrl: "https://github.com/microsoft/onnxruntime-genai",
    method: "official-docs",
    fetchedAt: "2026-12-27",
    confidence: "documented",
  },
  replacementMap: {},
});
