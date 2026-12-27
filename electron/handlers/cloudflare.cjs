"use strict";
const { defineCloudProvider } = require("../provider-module.cjs");

module.exports = defineCloudProvider({
  id: "cloudflare",
  protocol: "openai-compatible",
  endpointKinds: ["chat", "image"],
  discovery: "existing-catalogue",
  provenance: {
    sourceUrl: "https://developers.cloudflare.com/workers-ai/get-started/rest-api/",
    method: "existing-catalogue",
    fetchedAt: null,
    confidence: "unknown",
  },
  replacementMap: {},
});
