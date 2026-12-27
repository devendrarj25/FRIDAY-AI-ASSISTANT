/**
 * FRIDAY master AI models & providers catalog.
 *
 * Every local entry points at the vendor's own distribution (Ollama library,
 * Hugging Face repo, GitHub release) — FRIDAY never pulls from mirrors. Cloud
 * entries carry the provider's official API base and use your own key.
 *
 * This module is pure data + pure helpers; all runtime state lives in
 * models-engine.ts.
 */

import {
  MODEL_JOBS,
  NEURAL_VOICE_MODEL,
  STT_SIZE_MODEL,
  type ModelJobEffect,
  type ModelJobGroup,
  type ModelJobId,
} from "./model-jobs";
import { replacedCatalogId } from "./cloud-models";

export type ProviderKind = "local" | "cloud";

export type ProviderId =
  // local
  | "ollama"
  | "lmstudio"
  | "llamacpp"
  | "vllm"
  | "transformers"
  | "onnx"
  | "gpt4all"
  | "koboldcpp"
  | "jan"
  | "localai"
  | "mlx"
  | "openwebui"
  | "anythingllm"
  // cloud
  | "openai"
  | "anthropic"
  | "gemini"
  | "deepseek"
  | "mistral"
  | "groq"
  | "openrouter"
  | "together"
  | "cohere"
  | "perplexity"
  | "xai"
  | "nvidia"
  | "fireworks"
  | "deepinfra"
  | "cerebras"
  | "sambanova"
  | "cloudflare"
  | "moonshot"
  | "zhipu"
  | "huggingface"
  | "nebius"
  | "azure-openai"
  | "bedrock"
  | "vertex"
  | "openai-compatible"
  | "custom";

export type Provider = {
  id: ProviderId;
  name: string;
  kind: ProviderKind;
  transport: "openai" | "native" | "runtime" | "integration";
  endpoint: string;
  docs: string;
  auth: "none" | "api-key" | "cloud-iam";
  detect: string;
  notes: string;
};

export type ModelCategory =
  | "Chat"
  | "Reasoning"
  | "Coding"
  | "Vision"
  | "Multimodal"
  | "Image"
  | "Speech to Text"
  | "Text to Speech"
  | "Embedding"
  | "Reranking";

export type ModelFormat =
  "GGUF" | "Safetensors" | "ONNX" | "PyTorch" | "TensorFlow" | "MLX" | "API";

export type Capability = "stream" | "tools" | "vision" | "audio" | "json";

export type ModelSpec = {
  id: string;
  name: string;
  provider: ProviderId;
  category: ModelCategory;
  kind: ProviderKind;
  params: string;
  quant: string;
  format: ModelFormat;
  sizeGb: number;
  ctxK: number;
  /** Minimum VRAM for a comfortable GPU load; 0 = CPU friendly / hosted. */
  vramGb: number;
  ramGb: number;
  license: string;
  source: string;
  url: string;
  version: string;
  caps: Capability[];
  /** Pre-seeded local installs so the preview has a realistic starting state. */
  installed?: string | null;
  /**
   * The id this model is really addressed by on its provider's API
   * (`meta/llama-3.3-70b-instruct`, `Qwen/Qwen3-Coder-480B-A35B-Instruct`, …).
   * Cloud entries need it because the catalog id is a short human handle.
   */
  apiId?: string;
  /** A model on this PC that the catalogue does not list: the tag its engine serves it by, and how it came here. */
  engineTag?: string;
  origin?: "imported" | "found";
};

/* ---------------------------------------------------------------- providers */

const P = (
  id: ProviderId,
  name: string,
  kind: ProviderKind,
  transport: Provider["transport"],
  endpoint: string,
  docs: string,
  auth: Provider["auth"],
  detect: string,
  notes: string,
): Provider => ({ id, name, kind, transport, endpoint, docs, auth, detect, notes });

export const providers: Provider[] = [
  P(
    "ollama",
    "Ollama",
    "local",
    "native",
    "http://127.0.0.1:11434",
    "https://ollama.com/library",
    "none",
    "GET /api/tags",
    "Pulls GGUF models straight from the Ollama library.",
  ),
  P(
    "lmstudio",
    "LM Studio",
    "local",
    "openai",
    "http://127.0.0.1:1234/v1",
    "https://lmstudio.ai/docs",
    "none",
    "GET /v1/models",
    "Local server mode exposes an OpenAI-compatible API.",
  ),
  P(
    "llamacpp",
    "llama.cpp",
    "local",
    "openai",
    "http://127.0.0.1:8080/v1",
    "https://github.com/ggml-org/llama.cpp",
    "none",
    "GET /health",
    "llama-server with GGUF weights; best CPU/GPU split control.",
  ),
  P(
    "vllm",
    "vLLM",
    "local",
    "openai",
    "http://127.0.0.1:8000/v1",
    "https://docs.vllm.ai",
    "none",
    "GET /v1/models",
    "High-throughput batched serving; needs Linux or WSL 2 + CUDA.",
  ),
  P(
    "transformers",
    "Hugging Face runner",
    "local",
    "openai",
    "http://127.0.0.1:8083/v1",
    "https://huggingface.co/docs/transformers/serve-cli/serving",
    "none",
    "GET /v1/models",
    "Runs Safetensors and PyTorch models with `transformers serve`, installed into the FRIDAY folder from the Install Manager.",
  ),
  P(
    "onnx",
    "ONNX runner",
    "local",
    "openai",
    "http://127.0.0.1:8084/v1",
    "https://onnxruntime.ai/docs/genai/",
    "none",
    "GET /v1/models",
    "Runs own models in the ONNX format, started by FRIDAY when one is used.",
  ),
  P(
    "gpt4all",
    "GPT4All",
    "local",
    "openai",
    "http://127.0.0.1:4891/v1",
    "https://docs.gpt4all.io",
    "none",
    "GET /v1/models",
    "Desktop app with a local API server toggle.",
  ),
  P(
    "koboldcpp",
    "KoboldCpp",
    "local",
    "openai",
    "http://127.0.0.1:5001/v1",
    "https://github.com/LostRuins/koboldcpp/wiki",
    "none",
    "GET /v1/models",
    "Single-file GGUF runner with an OpenAI-compatible API on port 5001.",
  ),
  P(
    "jan",
    "Jan AI",
    "local",
    "openai",
    "http://127.0.0.1:1337/v1",
    "https://jan.ai/docs",
    "none",
    "GET /v1/models",
    "Desktop Local API Server (127.0.0.1:1337) is started from Jan → Settings. CLI `jan serve` requires a model id.",
  ),
  P(
    "localai",
    "LocalAI",
    "local",
    "openai",
    "http://127.0.0.1:8081/v1",
    "https://localai.io",
    "none",
    "GET /v1/models",
    "OpenAI-compatible server. FRIDAY binds `local-ai run --address 127.0.0.1:8081` so it does not steal llama.cpp's 8080.",
  ),
  P(
    "mlx",
    "MLX-LM",
    "local",
    "openai",
    "http://127.0.0.1:8082/v1",
    "https://pypi.org/project/mlx-lm/",
    "none",
    "GET /v1/models",
    "macOS / Apple silicon only (`mlx_lm.server`). Never started or listed as live on Windows.",
  ),
  P(
    "openwebui",
    "Open WebUI",
    "local",
    "integration",
    "http://127.0.0.1:3000/api",
    "https://docs.openwebui.com",
    "api-key",
    "GET /api/config",
    "Integration: reuse its model list and chat history.",
  ),
  P(
    "anythingllm",
    "AnythingLLM",
    "local",
    "integration",
    "http://127.0.0.1:3001/api/v1",
    "https://docs.anythingllm.com",
    "api-key",
    "GET /api/v1/auth",
    "Integration: workspaces and RAG collections.",
  ),

  P(
    "openai",
    "OpenAI",
    "cloud",
    "openai",
    "https://api.openai.com/v1",
    "https://platform.openai.com/docs",
    "api-key",
    "GET /v1/models",
    "GPT family, vision, audio, embeddings.",
  ),
  P(
    "anthropic",
    "Anthropic Claude",
    "cloud",
    "native",
    "https://api.anthropic.com/v1",
    "https://docs.anthropic.com",
    "api-key",
    "POST /v1/messages",
    "Claude family with tool use and vision.",
  ),
  P(
    "gemini",
    "Google Gemini",
    "cloud",
    "openai",
    // Google's OpenAI-compatible surface — the one FRIDAY actually streams
    // chat from. The native /v1beta surface speaks generateContent, not
    // chat/completions, so registering it here made real chat build a URL
    // that does not exist while the key check still said "connected".
    "https://generativelanguage.googleapis.com/v1beta/openai",
    "https://ai.google.dev/docs",
    "api-key",
    "GET /v1beta/openai/models",
    "Gemini multimodal family.",
  ),
  P(
    "deepseek",
    "DeepSeek",
    "cloud",
    "openai",
    "https://api.deepseek.com/v1",
    "https://api-docs.deepseek.com",
    "api-key",
    "GET /models",
    "DeepSeek Chat and R1 reasoning.",
  ),
  P(
    "mistral",
    "Mistral AI",
    "cloud",
    "openai",
    "https://api.mistral.ai/v1",
    "https://docs.mistral.ai",
    "api-key",
    "GET /models",
    "Mistral Large, Codestral, Mixtral.",
  ),
  P(
    "groq",
    "Groq",
    "cloud",
    "openai",
    "https://api.groq.com/openai/v1",
    "https://console.groq.com/docs",
    "api-key",
    "GET /models",
    "LPU inference — very high tokens/sec.",
  ),
  P(
    "openrouter",
    "OpenRouter",
    "cloud",
    "openai",
    "https://openrouter.ai/api/v1",
    "https://openrouter.ai/docs",
    "api-key",
    "GET /models",
    "One key, hundreds of upstream models.",
  ),
  P(
    "together",
    "Together AI",
    "cloud",
    "openai",
    "https://api.together.xyz/v1",
    "https://docs.together.ai",
    "api-key",
    "GET /models",
    "Hosted open-weight models.",
  ),
  P(
    "cohere",
    "Cohere",
    "cloud",
    "native",
    "https://api.cohere.com/v2",
    "https://docs.cohere.com",
    "api-key",
    "GET /v1/models",
    "Command R, Embed and Rerank.",
  ),
  P(
    "perplexity",
    "Perplexity",
    "cloud",
    "openai",
    "https://api.perplexity.ai",
    "https://docs.perplexity.ai",
    "api-key",
    "POST /chat/completions",
    "Search-grounded answers with citations.",
  ),
  P(
    "xai",
    "xAI (Grok)",
    "cloud",
    "openai",
    "https://api.x.ai/v1",
    "https://docs.x.ai",
    "api-key",
    "GET /models",
    "Grok family, OpenAI-compatible.",
  ),
  P(
    "nvidia",
    "NVIDIA NIM",
    "cloud",
    "openai",
    "https://integrate.api.nvidia.com/v1",
    "https://build.nvidia.com",
    "api-key",
    "GET /models",
    "NVIDIA build.nvidia.com catalog (Nemotron, NIM microservices), OpenAI-compatible.",
  ),
  P(
    "azure-openai",
    "Azure OpenAI",
    "cloud",
    "openai",
    "https://{resource}.openai.azure.com/openai",
    "https://learn.microsoft.com/azure/ai-services/openai",
    "api-key",
    "GET /deployments",
    "Deployment-name routing, regional endpoints.",
  ),
  P(
    "bedrock",
    "AWS Bedrock",
    "cloud",
    "native",
    "https://bedrock-runtime.{region}.amazonaws.com",
    "https://docs.aws.amazon.com/bedrock",
    "cloud-iam",
    "ListFoundationModels",
    "SigV4 auth via AWS credentials.",
  ),
  P(
    "vertex",
    "Google Vertex AI",
    "cloud",
    "native",
    "https://{region}-aiplatform.googleapis.com/v1",
    "https://cloud.google.com/vertex-ai/docs",
    "cloud-iam",
    "publishers.models.list",
    "Service-account auth, enterprise quotas.",
  ),
  P(
    "openai-compatible",
    "OpenAI Compatible API",
    "cloud",
    "openai",
    "https://your-endpoint/v1",
    "https://platform.openai.com/docs/api-reference",
    "api-key",
    "GET /models",
    "Any vendor speaking the OpenAI schema.",
  ),
  P(
    "fireworks",
    "Fireworks AI",
    "cloud",
    "openai",
    "https://api.fireworks.ai/inference/v1",
    "https://docs.fireworks.ai",
    "api-key",
    "GET /models",
    "Fast hosted open-weight serving.",
  ),
  P(
    "deepinfra",
    "DeepInfra",
    "cloud",
    "openai",
    "https://api.deepinfra.com/v1/openai",
    "https://deepinfra.com/docs",
    "api-key",
    "GET /models",
    "Low-cost hosted open models.",
  ),
  P(
    "cerebras",
    "Cerebras",
    "cloud",
    "openai",
    "https://api.cerebras.ai/v1",
    "https://inference-docs.cerebras.ai",
    "api-key",
    "GET /models",
    "Wafer-scale inference, very high tokens/sec.",
  ),
  P(
    "sambanova",
    "SambaNova Cloud",
    "cloud",
    "openai",
    "https://api.sambanova.ai/v1",
    "https://docs.sambanova.ai",
    "api-key",
    "GET /models",
    "RDU-accelerated open-weight serving.",
  ),
  P(
    "cloudflare",
    "Cloudflare Workers AI",
    "cloud",
    "openai",
    "https://api.cloudflare.com/client/v4/accounts",
    "https://developers.cloudflare.com/workers-ai/get-started/rest-api/",
    "api-key",
    "GET /ai/models/search",
    "Paste the account id and the token as one key: account id, a colon, then the token.",
  ),
  P(
    "moonshot",
    "Moonshot (Kimi)",
    "cloud",
    "openai",
    "https://api.moonshot.ai/v1",
    "https://platform.moonshot.ai/docs",
    "api-key",
    "GET /models",
    "Kimi long-context models.",
  ),
  P(
    "zhipu",
    "Z.ai (GLM)",
    "cloud",
    "openai",
    "https://api.z.ai/api/paas/v4",
    "https://docs.z.ai",
    "api-key",
    "GET /models",
    "GLM chat, coding and reasoning models.",
  ),
  P(
    "huggingface",
    "Hugging Face Inference",
    "cloud",
    "openai",
    "https://router.huggingface.co/v1",
    "https://huggingface.co/docs/inference-providers",
    "api-key",
    "GET /models",
    "Router across serverless inference providers.",
  ),

  P(
    "nebius",
    "Nebius Token Factory",
    "cloud",
    "openai",
    "https://api.tokenfactory.nebius.com/v1",
    "https://docs.tokenfactory.nebius.com",
    "api-key",
    "GET /models",
    "Open-weight models served on Nebius GPUs.",
  ),
  P(
    "custom",
    "Custom Server",
    "cloud",
    "openai",
    "http://127.0.0.1:9000/v1",
    "",
    "api-key",
    "GET /models",
    "Your own gateway or proxy.",
  ),
];

export const providerById = new Map(providers.map((p) => [p.id, p] as const));

/* ------------------------------------------------------------------ models */

const M = (
  id: string,
  name: string,
  provider: ProviderId,
  category: ModelCategory,
  params: string,
  sizeGb: number,
  ctxK: number,
  vramGb: number,
  license: string,
  url: string,
  version: string,
  caps: Capability[],
  extra: Partial<ModelSpec> = {},
): ModelSpec => {
  const kind = providerById.get(provider)?.kind ?? "local";
  return {
    id,
    name,
    provider,
    category,
    kind,
    params,
    quant: extra.quant ?? (kind === "local" ? "Q4_K_M" : "—"),
    format: extra.format ?? (kind === "local" ? "GGUF" : "API"),
    sizeGb,
    ctxK,
    vramGb,
    ramGb: extra.ramGb ?? Math.max(4, Math.round(sizeGb * 1.5)),
    license,
    source: providerById.get(provider)?.name ?? provider,
    url,
    version,
    caps,
    installed: extra.installed ?? null,
    ...extra,
  };
};

const HF = (repo: string) => `https://huggingface.co/${repo}`;
const OL = (slug: string) => `https://ollama.com/library/${slug}`;

export const modelCatalog: ModelSpec[] = [
  /* ------------------------------------------------------------ local chat */
  M(
    "llama3.1-8b",
    "Llama 3.1 8B Instruct",
    "ollama",
    "Chat",
    "8B",
    4.9,
    128,
    8,
    "Llama 3.1 Community",
    OL("llama3.1"),
    "3.1",
    ["stream", "tools", "json"],
    { installed: "3.1" },
  ),
  M(
    "qwen2.5-1.5b",
    "Qwen2.5 1.5B Instruct",
    "ollama",
    "Chat",
    "1.5B",
    1.0,
    32,
    2,
    "Apache-2.0",
    OL("qwen2.5"),
    "2.5",
    ["stream"],
  ),
  M(
    "llama3.2-3b",
    "Llama 3.2 3B Instruct",
    "ollama",
    "Chat",
    "3B",
    2.0,
    128,
    4,
    "Llama 3.2 Community",
    OL("llama3.2"),
    "3.2",
    ["stream", "tools"],
    { quant: "Q8_0", installed: "3.2" },
  ),
  M(
    "llama3-70b",
    "Llama 3 70B Instruct",
    "ollama",
    "Chat",
    "70B",
    39.6,
    8,
    48,
    "Llama 3 Community",
    OL("llama3"),
    "3.0",
    ["stream", "tools"],
  ),
  M(
    "llama2-13b",
    "Llama 2 13B Chat",
    "ollama",
    "Chat",
    "13B",
    7.4,
    4,
    12,
    "Llama 2 Community",
    OL("llama2"),
    "2.0",
    ["stream"],
  ),
  M(
    "llama4-scout",
    "Llama 4 Scout",
    "ollama",
    "Multimodal",
    "109B MoE",
    67.0,
    256,
    64,
    "Llama 4 Community",
    OL("llama4"),
    "4.0",
    ["stream", "tools", "vision"],
  ),
  M(
    "qwen2.5-32b",
    "Qwen2.5 32B Instruct",
    "llamacpp",
    "Chat",
    "32B",
    19.9,
    32,
    24,
    "Apache-2.0",
    HF("Qwen/Qwen2.5-32B-Instruct-GGUF"),
    "2.5",
    ["stream", "tools", "json"],
    { installed: "2.5" },
  ),
  M(
    "qwen2.5-7b",
    "Qwen2.5 7B Instruct",
    "ollama",
    "Chat",
    "7B",
    4.7,
    128,
    8,
    "Apache-2.0",
    OL("qwen2.5"),
    "2.5",
    ["stream", "tools"],
  ),
  M(
    "qwen3.8-27b",
    "Qwen3.8 27B",
    "ollama",
    "Chat",
    "27B",
    18,
    256,
    20,
    "Apache-2.0",
    OL("qwen3.8"),
    "3.8",
    ["stream", "tools", "vision"],
  ),
  M(
    "gemma2-9b",
    "Gemma 2 9B",
    "ollama",
    "Chat",
    "9B",
    5.4,
    8,
    10,
    "Gemma Terms",
    OL("gemma2"),
    "2.0",
    ["stream"],
  ),
  M("phi4-14b", "Phi-4 14B", "ollama", "Chat", "14B", 9.1, 16, 12, "MIT", OL("phi4"), "4.0", [
    "stream",
    "json",
  ]),
  M(
    "mixtral-8x7b",
    "Mixtral 8x7B Instruct",
    "ollama",
    "Chat",
    "47B MoE",
    26.0,
    32,
    32,
    "Apache-2.0",
    OL("mixtral"),
    "0.1",
    ["stream", "tools"],
  ),
  M(
    "falcon-11b",
    "Falcon 2 11B",
    "transformers",
    "Chat",
    "11B",
    22.0,
    8,
    24,
    "Falcon TII",
    HF("tiiuae/falcon-11B"),
    "2.0",
    ["stream"],
    { format: "Safetensors", quant: "FP16" },
  ),
  M(
    "yi-34b",
    "Yi 1.5 34B Chat",
    "ollama",
    "Chat",
    "34B",
    20.7,
    32,
    24,
    "Apache-2.0",
    OL("yi"),
    "1.5",
    ["stream"],
  ),
  M(
    "glm4-9b",
    "GLM-4 9B Chat",
    "transformers",
    "Chat",
    "9B",
    18.0,
    128,
    20,
    "GLM License",
    HF("zai-org/glm-4-9b-chat-hf"),
    "4.0",
    ["stream", "tools"],
    { format: "Safetensors", quant: "FP16" },
  ),
  M(
    "tinyllama-1.1b",
    "TinyLlama 1.1B Chat",
    "llamacpp",
    "Chat",
    "1.1B",
    0.7,
    2,
    2,
    "Apache-2.0",
    HF("TheBloke/TinyLlama-1.1B-Chat-v1.0-GGUF"),
    "1.0",
    ["stream"],
    { quant: "Q5_K_M" },
  ),
  M(
    "openchat-7b",
    "OpenChat 3.5 7B",
    "ollama",
    "Chat",
    "7B",
    4.1,
    8,
    8,
    "Apache-2.0",
    OL("openchat"),
    "3.5",
    ["stream"],
  ),
  M(
    "neuralchat-7b",
    "Neural Chat 7B",
    "ollama",
    "Chat",
    "7B",
    4.1,
    32,
    8,
    "Apache-2.0",
    OL("neural-chat"),
    "3.3",
    ["stream"],
  ),
  M(
    "nous-hermes2",
    "Nous Hermes 2 Mixtral",
    "ollama",
    "Chat",
    "47B MoE",
    26.0,
    32,
    32,
    "Apache-2.0",
    OL("nous-hermes2-mixtral"),
    "2.0",
    ["stream", "tools"],
  ),
  M(
    "gpt4all-falcon",
    "GPT4All Falcon",
    "gpt4all",
    "Chat",
    "7B",
    4.2,
    2,
    8,
    "Apache-2.0",
    "https://gpt4all.io/models",
    "1.0",
    ["stream"],
  ),
  M(
    "jan-nano",
    "Jan Nano 4B",
    "jan",
    "Chat",
    "4B",
    2.5,
    128,
    6,
    "Apache-2.0",
    HF("Menlo/Jan-nano-gguf"),
    "1.0",
    ["stream", "tools"],
  ),
  M(
    "localai-mistral",
    "Mistral 7B (LocalAI)",
    "localai",
    "Chat",
    "7B",
    4.1,
    32,
    8,
    "Apache-2.0",
    "https://localai.io/gallery",
    "0.3",
    ["stream"],
  ),
  M(
    "deepseek-r1-32b",
    "DeepSeek R1 Distill 32B",
    "ollama",
    "Reasoning",
    "32B",
    19.9,
    128,
    24,
    "MIT",
    OL("deepseek-r1"),
    "1.0",
    ["stream", "json"],
    { installed: "1.0" },
  ),
  M(
    "qwq-32b",
    "QwQ 32B Reasoning",
    "ollama",
    "Reasoning",
    "32B",
    19.9,
    32,
    24,
    "Apache-2.0",
    OL("qwq"),
    "1.0",
    ["stream"],
  ),
  M(
    "vllm-qwen-72b",
    "Qwen2.5 72B (vLLM)",
    "vllm",
    "Chat",
    "72B",
    145.0,
    128,
    80,
    "Apache-2.0",
    HF("Qwen/Qwen2.5-72B-Instruct"),
    "2.5",
    ["stream", "tools"],
    { format: "Safetensors", quant: "FP16" },
  ),

  /* ---------------------------------------------------------- local coding */
  M(
    "deepseek-coder-v2",
    "DeepSeek Coder V2 16B",
    "ollama",
    "Coding",
    "16B",
    8.9,
    128,
    12,
    "DeepSeek License",
    OL("deepseek-coder-v2"),
    "2.0",
    ["stream", "tools"],
    { quant: "Q5_K_M", installed: "2.0" },
  ),
  M(
    "codellama-13b",
    "Code Llama 13B Instruct",
    "ollama",
    "Coding",
    "13B",
    7.4,
    16,
    12,
    "Llama 2 Community",
    OL("codellama"),
    "1.0",
    ["stream"],
  ),
  M(
    "qwen2.5-coder-14b",
    "Qwen2.5 Coder 14B",
    "ollama",
    "Coding",
    "14B",
    9.0,
    128,
    12,
    "Apache-2.0",
    OL("qwen2.5-coder"),
    "2.5",
    ["stream", "tools"],
  ),
  M(
    "starcoder2-15b",
    "StarCoder2 15B",
    "ollama",
    "Coding",
    "15B",
    9.1,
    16,
    12,
    "BigCode OpenRAIL-M",
    OL("starcoder2"),
    "2.0",
    ["stream"],
  ),
  M(
    "starcoder-7b",
    "StarCoder 7B",
    "transformers",
    "Coding",
    "7B",
    14.0,
    8,
    16,
    "BigCode OpenRAIL-M",
    HF("bigcode/starcoder"),
    "1.0",
    ["stream"],
    { format: "Safetensors", quant: "FP16" },
  ),
  M(
    "codestral-22b",
    "Codestral 22B",
    "ollama",
    "Coding",
    "22B",
    12.6,
    32,
    16,
    "Mistral Non-Production",
    OL("codestral"),
    "1.0",
    ["stream"],
  ),
  M(
    "granite-code-8b",
    "Granite Code 8B",
    "ollama",
    "Coding",
    "8B",
    4.6,
    128,
    8,
    "Apache-2.0",
    OL("granite-code"),
    "3.0",
    ["stream"],
  ),
  M(
    "codegemma-7b",
    "CodeGemma 7B",
    "ollama",
    "Coding",
    "7B",
    5.0,
    8,
    8,
    "Gemma Terms",
    OL("codegemma"),
    "1.1",
    ["stream"],
  ),
  M(
    "replit-code-3b",
    "Replit Code v1.5 3B",
    "transformers",
    "Coding",
    "3B",
    6.6,
    4,
    8,
    "Apache-2.0",
    HF("replit/replit-code-v1_5-3b"),
    "1.5",
    ["stream"],
    { format: "Safetensors", quant: "FP16" },
  ),
  M(
    "phi4-mini-code",
    "Phi-4 Mini (code)",
    "ollama",
    "Coding",
    "3.8B",
    2.5,
    128,
    6,
    "MIT",
    OL("phi4-mini"),
    "4.0",
    ["stream", "json"],
  ),

  /* ---------------------------------------------------------- local vision */
  M(
    "llama3.2-vision",
    "Llama 3.2 Vision 11B",
    "ollama",
    "Vision",
    "11B",
    7.9,
    128,
    12,
    "Llama 3.2 Community",
    OL("llama3.2-vision"),
    "3.2",
    ["stream", "vision"],
  ),
  M(
    "qwen2-vl-7b",
    "Qwen2-VL 7B",
    "transformers",
    "Vision",
    "7B",
    16.0,
    32,
    18,
    "Apache-2.0",
    HF("Qwen/Qwen2-VL-7B-Instruct"),
    "2.0",
    ["stream", "vision"],
    { format: "Safetensors", quant: "FP16" },
  ),
  M(
    "qwen3-vl-4b",
    "Qwen3-VL 4B (superseded by multimodal Qwen3.5)",
    "ollama",
    "Vision",
    "4B",
    3.3,
    256,
    5,
    "Apache-2.0",
    OL("qwen3-vl"),
    "3.0",
    ["stream", "vision"],
  ),
  M(
    "qwen3-vl-2b",
    "Qwen3-VL 2B (superseded by multimodal Qwen3.5)",
    "ollama",
    "Vision",
    "2B",
    1.9,
    256,
    3,
    "Apache-2.0",
    OL("qwen3-vl"),
    "3.0",
    ["stream", "vision"],
  ),
  M(
    "glm-ocr",
    "GLM-OCR (English and other Latin text, not Hindi)",
    "ollama",
    "Vision",
    "1.3B",
    2.7,
    128,
    3,
    "MIT (card metadata, to confirm on the HF card)",
    OL("glm-ocr:latest"),
    "1.0",
    ["vision"],
  ),
  M(
    "dots-ocr",
    "dots.ocr (Hindi and English text in pictures, from an 8 GB card)",
    "ollama",
    "Vision",
    "1.8B",
    3.2,
    32,
    6,
    "MIT",
    HF("ggml-org/dots.ocr-GGUF"),
    "1.0",
    ["vision"],
  ),
  M(
    "minicpm-v",
    "MiniCPM-V 2.6",
    "ollama",
    "Vision",
    "8B",
    5.5,
    32,
    10,
    "Apache-2.0",
    OL("minicpm-v"),
    "2.6",
    ["stream", "vision"],
  ),
  M(
    "florence-2",
    "Florence-2 Large",
    "onnx",
    "Vision",
    "770M",
    1.6,
    4,
    4,
    "MIT",
    HF("microsoft/Florence-2-large"),
    "2.0",
    ["vision"],
    { format: "ONNX", quant: "INT8" },
  ),
  M(
    "blip2",
    "BLIP-2 OPT 2.7B",
    "transformers",
    "Vision",
    "2.7B",
    15.5,
    2,
    16,
    "BSD-3",
    HF("Salesforce/blip2-opt-2.7b"),
    "2.0",
    ["vision"],
    { format: "Safetensors", quant: "FP16" },
  ),
  M(
    "blip-caption",
    "BLIP Image Captioning",
    "transformers",
    "Vision",
    "470M",
    1.0,
    2,
    3,
    "BSD-3",
    HF("Salesforce/blip-image-captioning-large"),
    "1.0",
    ["vision"],
    { format: "Safetensors", quant: "FP16" },
  ),
  M(
    "yolov8",
    "YOLOv8 Detection",
    "onnx",
    "Vision",
    "68M",
    0.14,
    1,
    2,
    "AGPL-3.0",
    "https://github.com/ultralytics/ultralytics",
    "8.2",
    ["vision"],
    { format: "ONNX", quant: "FP16" },
  ),
  M(
    "sam2",
    "Segment Anything 2",
    "onnx",
    "Vision",
    "224M",
    0.9,
    1,
    6,
    "Apache-2.0",
    HF("facebook/sam2-hiera-large"),
    "2.0",
    ["vision"],
    { format: "ONNX", quant: "FP16" },
  ),

  /* ----------------------------------------------------------- local image */
  M(
    "sd15",
    "Stable Diffusion 1.5",
    "transformers",
    "Image",
    "860M",
    4.3,
    0,
    6,
    "CreativeML OpenRAIL-M",
    HF("stable-diffusion-v1-5/stable-diffusion-v1-5"),
    "1.5",
    [],
    { format: "Safetensors", quant: "FP16" },
  ),
  M(
    "z-image-turbo",
    "Z-Image Turbo",
    "transformers",
    "Image",
    "6B",
    12.2,
    0,
    6,
    "Apache-2.0",
    HF("Comfy-Org/Z-Image-Turbo"),
    "1.0",
    [],
    { format: "Safetensors", quant: "INT8" },
  ),
  M(
    "flux2-klein-4b",
    "FLUX.2 [klein] 4B",
    "transformers",
    "Image",
    "4B",
    10,
    0,
    6,
    "Apache-2.0",
    HF("black-forest-labs/FLUX.2-klein-4B"),
    "2.0",
    [],
    { format: "Safetensors", quant: "FP8" },
  ),
  M(
    "sdxl",
    "Stable Diffusion XL 1.0",
    "transformers",
    "Image",
    "3.5B",
    6.9,
    0,
    10,
    "CreativeML OpenRAIL++",
    HF("stabilityai/stable-diffusion-xl-base-1.0"),
    "1.0",
    [],
    { format: "Safetensors", quant: "FP16" },
  ),
  M(
    "flux-schnell",
    "FLUX.1 [schnell]",
    "transformers",
    "Image",
    "12B",
    17.2,
    0,
    16,
    "Apache-2.0",
    HF("black-forest-labs/FLUX.1-schnell"),
    "1.0",
    [],
    { format: "Safetensors", quant: "FP8" },
  ),
  M(
    "kandinsky3",
    "Kandinsky 3.0",
    "transformers",
    "Image",
    "3B",
    12.0,
    0,
    16,
    "Apache-2.0",
    HF("kandinsky-community/kandinsky-3"),
    "3.0",
    [],
    { format: "Safetensors", quant: "FP16" },
  ),
  M(
    "playground25",
    "Playground v2.5",
    "transformers",
    "Image",
    "3.5B",
    6.9,
    0,
    10,
    "Playground License",
    HF("playgroundai/playground-v2.5-1024px-aesthetic"),
    "2.5",
    [],
    { format: "Safetensors", quant: "FP16" },
  ),
  M(
    "comfyui",
    "ComfyUI graph runner",
    "localai",
    "Image",
    "graph",
    0.3,
    0,
    6,
    "GPL-3.0",
    "https://github.com/comfyanonymous/ComfyUI",
    "0.3",
    [],
    { format: "PyTorch", quant: "—" },
  ),
  M(
    "a1111",
    "Automatic1111 WebUI",
    "localai",
    "Image",
    "webui",
    0.4,
    0,
    6,
    "AGPL-3.0",
    "https://github.com/AUTOMATIC1111/stable-diffusion-webui",
    "1.10",
    [],
    { format: "PyTorch", quant: "—" },
  ),

  /* ------------------------------------------------------------ local STT */
  M(
    "whisper-large-v3",
    "FRIDAY Ear large-v3 (full precision)",
    "transformers",
    "Speech to Text",
    "1.55B",
    3.1,
    0,
    6,
    "MIT",
    HF("openai/whisper-large-v3"),
    "3.0",
    ["audio"],
    { format: "Safetensors", quant: "FP16" },
  ),
  M(
    "whispercpp-base",
    "FRIDAY Ear base (C++ build)",
    "llamacpp",
    "Speech to Text",
    "74M",
    0.15,
    0,
    1,
    "MIT",
    "https://github.com/ggml-org/whisper.cpp",
    "1.7",
    ["audio"],
    { installed: "1.7" },
  ),
  M(
    "faster-whisper",
    "FRIDAY Ear large-v3",
    "onnx",
    "Speech to Text",
    "1.55B",
    1.6,
    0,
    5,
    "MIT",
    HF("Systran/faster-whisper-large-v3"),
    "3.0",
    ["audio"],
    { format: "ONNX", quant: "INT8" },
  ),
  M(
    "faster-whisper-tiny",
    "FRIDAY Ear tiny",
    "onnx",
    "Speech to Text",
    "39M",
    0.08,
    0,
    0,
    "MIT",
    HF("Systran/faster-whisper-tiny"),
    "tiny",
    ["audio"],
    { format: "ONNX", quant: "INT8", ramGb: 1 },
  ),
  M(
    "faster-whisper-base",
    "FRIDAY Ear base",
    "onnx",
    "Speech to Text",
    "74M",
    0.15,
    0,
    0,
    "MIT",
    HF("Systran/faster-whisper-base"),
    "base",
    ["audio"],
    { format: "ONNX", quant: "INT8", ramGb: 1 },
  ),
  M(
    "faster-whisper-small",
    "FRIDAY Ear small",
    "onnx",
    "Speech to Text",
    "244M",
    0.48,
    0,
    0,
    "MIT",
    HF("Systran/faster-whisper-small"),
    "small",
    ["audio"],
    { format: "ONNX", quant: "INT8", ramGb: 2 },
  ),
  M(
    "faster-whisper-medium",
    "FRIDAY Ear medium",
    "onnx",
    "Speech to Text",
    "769M",
    1.5,
    0,
    0,
    "MIT",
    HF("Systran/faster-whisper-medium"),
    "medium",
    ["audio"],
    { format: "ONNX", quant: "INT8", ramGb: 3 },
  ),
  M(
    "faster-whisper-large-v3-turbo",
    "FRIDAY Ear large v3 turbo",
    "onnx",
    "Speech to Text",
    "809M",
    1.6,
    0,
    0,
    "MIT",
    HF("mobiuslabsgmbh/faster-whisper-large-v3-turbo"),
    "large-v3-turbo",
    ["audio"],
    { format: "ONNX", quant: "INT8", ramGb: 4 },
  ),
  M(
    "vosk-en",
    "FRIDAY Ear English lite",
    "onnx",
    "Speech to Text",
    "40M",
    0.05,
    0,
    1,
    "Apache-2.0",
    "https://alphacephei.com/vosk/models",
    "0.22",
    ["audio"],
    { format: "ONNX", quant: "INT8" },
  ),

  /* ------------------------------------------------------------ local TTS */
  M(
    "piper-en",
    "FRIDAY Voice English lite",
    "onnx",
    "Text to Speech",
    "20M",
    0.06,
    0,
    1,
    "MIT",
    HF("rhasspy/piper-voices"),
    "1.2",
    ["audio"],
    { format: "ONNX", quant: "FP16", installed: "1.2" },
  ),
  M(
    "coqui-tts",
    "FRIDAY Voice Classic",
    "transformers",
    "Text to Speech",
    "83M",
    0.4,
    0,
    2,
    "MPL-2.0",
    "https://github.com/coqui-ai/TTS",
    "0.22",
    ["audio"],
    { format: "PyTorch", quant: "FP32" },
  ),
  M(
    "xtts-v2",
    "FRIDAY Voice Clone",
    "transformers",
    "Text to Speech",
    "460M",
    1.9,
    0,
    4,
    "Coqui CPML",
    HF("coqui/XTTS-v2"),
    "2.0",
    ["audio"],
    { format: "PyTorch", quant: "FP16" },
  ),
  M(
    "silero-vad",
    "FRIDAY Listen Gate",
    "onnx",
    "Speech to Text",
    "2M",
    0.003,
    0,
    0,
    "MIT",
    "https://huggingface.co/istupakov/silero-vad-onnx/resolve/main/silero_vad.onnx",
    "6.2",
    ["audio"],
    { format: "ONNX", quant: "FP32", ramGb: 1 },
  ),
  M(
    "friday-live-voice",
    "FRIDAY Voice Live",
    "onnx",
    "Text to Speech",
    "100M",
    0.15,
    0,
    0,
    "CC-BY-4.0",
    HF("btxev3/pocket-tts-onnx"),
    "4",
    ["audio"],
    { format: "ONNX", quant: "INT8", ramGb: 1 },
  ),
  M(
    "supertonic-3",
    "FRIDAY Voice",
    "onnx",
    "Text to Speech",
    "?",
    0.4,
    0,
    0,
    "MIT code, OpenRAIL-M weights",
    HF("Supertone/supertonic-3"),
    "3",
    ["audio"],
    { format: "ONNX", quant: "FP32", ramGb: 2 },
  ),
  M(
    "smart-turn",
    "FRIDAY Turn",
    "onnx",
    "Speech to Text",
    "8M",
    0.009,
    0,
    0,
    "BSD-2-Clause",
    "https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/main/smart-turn-v3.2-cpu.onnx",
    "3.2",
    ["audio"],
    { format: "ONNX", quant: "FP32", ramGb: 1 },
  ),
  M(
    "hindi-ear",
    "FRIDAY Ear Hindi",
    "onnx",
    "Speech to Text",
    "120M",
    0.14,
    0,
    0,
    "MIT",
    HF("OpenVoiceOS/ai4bharat-indicconformer-hi-onnx"),
    "1",
    ["audio"],
    { format: "ONNX", quant: "INT8", ramGb: 1 },
  ),
  M(
    "hinglish-ear",
    "FRIDAY Ear Hinglish (Roman letters)",
    "onnx",
    "Speech to Text",
    "74M",
    0.08,
    0,
    0,
    "Apache-2.0",
    HF("MSpider3/whisper-hindi2hinglish-swift-ct2"),
    "1",
    ["audio"],
    { format: "ONNX", quant: "INT8", ramGb: 1 },
  ),
  M(
    "hindi-fallback-ear",
    "FRIDAY Ear Hindi Backup",
    "onnx",
    "Speech to Text",
    "244M",
    0.48,
    0,
    0,
    "CC-BY-4.0",
    HF("collabora/faster-whisper-small-hindi"),
    "1",
    ["audio"],
    { format: "ONNX", quant: "INT8", ramGb: 2 },
  ),
  M(
    "hindi-punct",
    "FRIDAY Punctuate Hindi",
    "onnx",
    "Speech to Text",
    "?",
    0.23,
    0,
    0,
    "Apache-2.0",
    HF("1-800-BAD-CODE/punct_cap_seg_47_language"),
    "1",
    ["audio"],
    { format: "ONNX", quant: "FP32", ramGb: 1 },
  ),
  M(
    "hindi-light-tts",
    "FRIDAY Voice Lite",
    "onnx",
    "Text to Speech",
    "22M",
    0.09,
    0,
    0,
    "CC-BY-4.0",
    HF("sulabhkatiyar/indic-tiny-tts-hindi"),
    "1",
    ["audio"],
    { format: "ONNX", quant: "FP32", ramGb: 1 },
  ),
  M(
    "denoise-dpdfnet",
    "FRIDAY Denoise (optional, off by default)",
    "onnx",
    "Speech to Text",
    "2.5M",
    0.01,
    0,
    0,
    "Apache-2.0",
    HF("Ceva-IP/DPDFNet"),
    "dpdfnet2",
    ["audio"],
    { format: "ONNX", quant: "FP32", ramGb: 1 },
  ),
  M(
    "denoise-gtcrn",
    "FRIDAY Denoise Lite (optional, off by default)",
    "onnx",
    "Speech to Text",
    "24K",
    0.0005,
    0,
    0,
    "MIT",
    HF("TigreGotico/audiosronnx-gtcrn"),
    "gtcrn_simple",
    ["audio"],
    { format: "ONNX", quant: "FP32", ramGb: 1 },
  ),
  M(
    "speaker-wespeaker",
    "FRIDAY Speaker",
    "onnx",
    "Speech to Text",
    "ECAPA512",
    0.025,
    0,
    0,
    "CC-BY-4.0",
    HF("Wespeaker/wespeaker-ecapa-tdnn512-LM"),
    "LM",
    ["audio"],
    { format: "ONNX", quant: "FP32", ramGb: 1 },
  ),
  M(
    "hindi-vaani-ear",
    "FRIDAY Ear Hindi Large (candidate)",
    "onnx",
    "Speech to Text",
    "1.5B",
    3.09,
    0,
    5,
    "Apache-2.0",
    HF("bjollans/whisper-large-v3-vaani-hindi-ct2"),
    "1",
    ["audio"],
    { format: "ONNX", quant: "INT8", ramGb: 6 },
  ),
  M(
    "stream-ear-nemotron",
    "FRIDAY Ear Live (candidate)",
    "onnx",
    "Speech to Text",
    "0.6B",
    0.76,
    0,
    0,
    "NVIDIA-Open-Model-License",
    HF("soniqo/Nemotron-3.5-ASR-Streaming-Multilingual-0.6B-ONNX-INT8"),
    "int8-320ms",
    ["audio"],
    { format: "ONNX", quant: "INT8", ramGb: 2 },
  ),
  M(
    "hinglish-ear-trelis",
    "FRIDAY Ear Hinglish Large (candidate, mixed script)",
    "onnx",
    "Speech to Text",
    "1.5B",
    1.56,
    0,
    4,
    "Apache-2.0",
    HF("nikh360pro/capsbro-hinglish-ct2"),
    "int8",
    ["audio"],
    { format: "ONNX", quant: "INT8", ramGb: 4 },
  ),
  M(
    "parakeet-ear",
    "FRIDAY Ear English",
    "onnx",
    "Speech to Text",
    "0.6B",
    0.66,
    0,
    0,
    "CC-BY-4.0",
    HF("istupakov/parakeet-tdt-0.6b-v2-onnx"),
    "int8",
    ["audio"],
    { format: "ONNX", quant: "INT8", ramGb: 2 },
  ),
  M(
    "shruti-ear",
    "FRIDAY Ear Swift",
    "onnx",
    "Speech to Text",
    "small",
    0.09,
    0,
    0,
    "Apache-2.0",
    HF("udgamlabs/Shruti-ONNX"),
    "hi",
    ["audio"],
    { format: "ONNX", quant: "4-bit and INT8", ramGb: 1 },
  ),
  // English streaming speech: the publisher's own nine pinned files (electron/voice-weights.cjs `fileSets`), fetched
  // one by one with a SHA-256 check into `<FRIDAY_ROOT>/models/moonshine-en`, the folder the speech kernel reads.
  M(
    "moonshine-en",
    "FRIDAY Ear Live English",
    "onnx",
    "Speech to Text",
    "tiny streaming",
    0.073,
    0,
    0,
    "MIT",
    "https://github.com/moonshine-ai/moonshine",
    "quantized_26_11_02",
    ["audio"],
    { format: "ONNX", quant: "INT8", ramGb: 1 },
  ),
  M(
    "moonshine-ear",
    "FRIDAY Ear Quick",
    "onnx",
    "Speech to Text",
    "tiny",
    0.03,
    0,
    0,
    "MIT",
    HF("moonshine-ai/moonshine"),
    "tiny-int8",
    ["audio"],
    { format: "ONNX", quant: "INT8", ramGb: 1 },
  ),
  M(
    "moonshine-ear-vocab",
    "FRIDAY Ear Quick Vocabulary",
    "onnx",
    "Speech to Text",
    "text",
    0.002,
    0,
    0,
    "MIT",
    HF("moonshine-ai/moonshine-tiny"),
    "tiny",
    ["audio"],
    { format: "ONNX", quant: "—", ramGb: 1 },
  ),
  // A derived ear: the community int8 conversion of a 1.6 GB source checkpoint. It installs only from that pinned
  // conversion (the downloader ignores the sources a caller sends for it), so the link is the conversion, never the source.
  M(
    "hinglish-ear-pro",
    "FRIDAY Ear Hinglish Pro",
    "onnx",
    "Speech to Text",
    "turbo",
    0.83,
    0,
    3,
    "Apache-2.0",
    "https://huggingface.co/abhayhadez/anchor-hinglish-apex-ct2",
    "pro-int8",
    ["audio"],
    { format: "ONNX", quant: "INT8", ramGb: 3 },
  ),
  M(
    "edge-tts",
    "Edge TTS (online voices)",
    "custom",
    "Text to Speech",
    "hosted",
    0,
    0,
    0,
    "Microsoft ToS",
    "https://github.com/rany2/edge-tts",
    "6.1",
    ["audio"],
    { format: "API" },
  ),

  /* ------------------------------------------------------ local embeddings */
  M(
    "bge-m3",
    "BGE-M3",
    "llamacpp",
    "Embedding",
    "560M",
    1.1,
    8,
    2,
    "MIT",
    HF("BAAI/bge-m3"),
    "1.0",
    [],
    { quant: "F16", installed: "1.0" },
  ),
  M(
    "qwen3-embedding-0.6b",
    "Qwen3 Embedding 0.6B",
    "ollama",
    "Embedding",
    "0.6B",
    0.64,
    32,
    1,
    "Apache-2.0",
    OL("qwen3-embedding"),
    "3.0",
    [],
  ),
  M(
    "embeddinggemma-300m",
    "EmbeddingGemma 300M",
    "ollama",
    "Embedding",
    "300M",
    0.62,
    2,
    1,
    "Gemma Terms",
    OL("embeddinggemma"),
    "1.0",
    [],
  ),
  M(
    "harrier-oss-v1-0.6b",
    "Harrier OSS v1 0.6B (eval-gated, converted from upstream)",
    "transformers",
    "Embedding",
    "0.6B",
    1.2,
    32,
    2,
    "MIT",
    HF("microsoft/harrier-oss-v1-0.6b"),
    "1.0",
    [],
    { format: "Safetensors", quant: "BF16" },
  ),
  M(
    "embeddinggemma-2",
    "EmbeddingGemma 2 (small, strong on Roman Hindi)",
    "ollama",
    "Embedding",
    "270M",
    0.31,
    8,
    1,
    "Apache-2.0",
    OL("embeddinggemma-2:270m-q8_0-text"),
    "2.0",
    [],
  ),
  M(
    "qwen3-embedding-4b",
    "Qwen3 Embedding 4B (from a 12 GB card)",
    "ollama",
    "Embedding",
    "4B",
    2.5,
    32,
    4,
    "Apache-2.0",
    OL("qwen3-embedding:4b"),
    "3.0",
    [],
  ),
  M(
    "bge-large-en",
    "BGE Large EN v1.5",
    "onnx",
    "Embedding",
    "335M",
    0.7,
    0.5,
    2,
    "MIT",
    HF("BAAI/bge-large-en-v1.5"),
    "1.5",
    [],
    { format: "ONNX", quant: "FP16" },
  ),
  M(
    "e5-large",
    "E5 Large v2",
    "transformers",
    "Embedding",
    "335M",
    1.3,
    0.5,
    2,
    "MIT",
    HF("intfloat/e5-large-v2"),
    "2.0",
    [],
    { format: "Safetensors", quant: "FP16" },
  ),
  M(
    "nomic-embed",
    "Nomic Embed Text v1.5",
    "ollama",
    "Embedding",
    "137M",
    0.27,
    8,
    1,
    "Apache-2.0",
    OL("nomic-embed-text"),
    "1.5",
    [],
    { installed: "1.5" },
  ),
  M(
    "all-minilm",
    "Sentence Transformers MiniLM",
    "onnx",
    "Embedding",
    "22M",
    0.09,
    0.5,
    1,
    "Apache-2.0",
    HF("sentence-transformers/all-MiniLM-L6-v2"),
    "2.0",
    [],
    { format: "ONNX", quant: "INT8" },
  ),
  M(
    "jina-embeddings-v3",
    "Jina Embeddings v3",
    "transformers",
    "Embedding",
    "570M",
    1.1,
    8,
    2,
    "CC-BY-NC-4.0",
    HF("jinaai/jina-embeddings-v3"),
    "3.0",
    [],
    { format: "Safetensors", quant: "FP16" },
  ),

  /* -------------------------------------------------------- local reranker */
  M(
    "bge-reranker-v2",
    "BGE Reranker v2 M3",
    "llamacpp",
    "Reranking",
    "568M",
    0.44,
    8,
    0,
    "Apache-2.0",
    HF("gpustack/bge-reranker-v2-m3-GGUF"),
    "2.0",
    [],
    { quant: "Q4_K_M" },
  ),
  M(
    "qwen3-reranker-0.6b",
    "Qwen3 Reranker 0.6B",
    "transformers",
    "Reranking",
    "0.6B",
    1.2,
    32,
    2,
    "Apache-2.0",
    HF("Qwen/Qwen3-Reranker-0.6B"),
    "3.0",
    [],
    { format: "Safetensors", quant: "BF16" },
  ),
  M(
    "qwen3-reranker-4b",
    "Qwen3 Reranker 4B",
    "transformers",
    "Reranking",
    "4B",
    8,
    32,
    10,
    "Apache-2.0",
    HF("Qwen/Qwen3-Reranker-4B"),
    "3.0",
    [],
    { format: "Safetensors", quant: "BF16" },
  ),
  M(
    "jina-reranker-v2",
    "Jina Reranker v2",
    "transformers",
    "Reranking",
    "278M",
    0.6,
    8,
    2,
    "CC-BY-NC-4.0",
    HF("jinaai/jina-reranker-v2-base-multilingual"),
    "2.0",
    [],
    { format: "Safetensors", quant: "FP16" },
  ),

  /* ------------------------------------------------------------ cloud chat */
  M(
    "gpt-6.2-sol",
    "GPT-6.2 Sol",
    "openai",
    "Multimodal",
    "hosted",
    0,
    272,
    0,
    "Commercial",
    "https://developers.openai.com/api/docs/models",
    "6.2",
    ["stream", "tools", "vision", "json"],
  ),
  M(
    "gpt-6-luna",
    "GPT-6 Luna",
    "openai",
    "Chat",
    "hosted",
    0,
    272,
    0,
    "Commercial",
    "https://developers.openai.com/api/docs/models",
    "6",
    ["stream", "tools", "vision", "json"],
  ),
  M(
    "gpt-6.3-astra",
    "GPT-6.3 Astra",
    "openai",
    "Reasoning",
    "hosted",
    0,
    272,
    0,
    "Commercial",
    "https://developers.openai.com/api/docs/models",
    "6.3",
    ["stream", "tools", "vision", "json"],
  ),
  M(
    "text-embedding-3-large",
    "text-embedding-3-large",
    "openai",
    "Embedding",
    "hosted",
    0,
    8,
    0,
    "Commercial",
    "https://platform.openai.com/docs/guides/embeddings",
    "3.0",
    [],
  ),
  M(
    "whisper-api",
    "Whisper API",
    "openai",
    "Speech to Text",
    "hosted",
    0,
    0,
    0,
    "Commercial",
    "https://platform.openai.com/docs/guides/speech-to-text",
    "1.0",
    ["audio"],
  ),
  M(
    "claude-sonnet-5-6",
    "Claude Sonnet 5.6",
    "anthropic",
    "Multimodal",
    "hosted",
    0,
    200,
    0,
    "Commercial",
    "https://platform.claude.com/docs/en/about-claude/models",
    "5.6",
    ["stream", "tools", "vision", "json"],
  ),
  M(
    "claude-opus-5-6",
    "Claude Opus 5.6",
    "anthropic",
    "Reasoning",
    "hosted",
    0,
    200,
    0,
    "Commercial",
    "https://platform.claude.com/docs/en/about-claude/models",
    "5.6",
    ["stream", "tools", "vision"],
  ),
  M(
    "claude-haiku-5-5",
    "Claude Haiku 5.5",
    "anthropic",
    "Chat",
    "hosted",
    0,
    200,
    0,
    "Commercial",
    "https://platform.claude.com/docs/en/about-claude/models",
    "5.5",
    ["stream", "tools", "vision"],
  ),
  M(
    "gemini-helium",
    "Gemini Helium",
    "gemini",
    "Reasoning",
    "hosted",
    0,
    1000,
    0,
    "Commercial",
    "https://ai.google.dev/gemini-api/docs/models",
    "4",
    ["stream", "tools", "vision", "audio", "json"],
  ),
  M(
    "gemini-4-hydrogen",
    "Gemini Hydrogen",
    "gemini",
    "Multimodal",
    "hosted",
    0,
    1000,
    0,
    "Commercial",
    "https://ai.google.dev/gemini-api/docs/models",
    "4",
    ["stream", "tools", "vision", "audio", "json"],
  ),
  M(
    "gemini-3.8-flash",
    "Gemini 3.8 Flash",
    "gemini",
    "Multimodal",
    "hosted",
    0,
    1000,
    0,
    "Commercial",
    "https://ai.google.dev/gemini-api/docs/models",
    "3.8",
    ["stream", "tools", "vision", "audio", "json"],
  ),
  M(
    "gemini-3.5-flash-lite",
    "Gemini 3.5 Flash-Lite",
    "gemini",
    "Chat",
    "hosted",
    0,
    1000,
    0,
    "Commercial",
    "https://ai.google.dev/gemini-api/docs/models",
    "3.5",
    ["stream", "tools", "vision", "json"],
  ),
  M(
    "gemma-4-31b-it",
    "Gemma 4 31B (Gemini API)",
    "gemini",
    "Vision",
    "31B",
    0,
    128,
    0,
    "Apache-2.0",
    "https://ai.google.dev/gemma/docs/core/gemma_on_gemini_api",
    "4",
    ["stream", "tools", "vision"],
  ),
  M(
    "deepseek-flash",
    "DeepSeek Flash",
    "deepseek",
    "Chat",
    "hosted",
    0,
    1000,
    0,
    "Commercial",
    "https://api-docs.deepseek.com/quick_start/pricing",
    "4.1",
    ["stream", "tools", "vision", "json"],
  ),
  M(
    "deepseek-v4-pro",
    "DeepSeek V4 Pro",
    "deepseek",
    "Reasoning",
    "hosted",
    0,
    1000,
    0,
    "Commercial",
    "https://api-docs.deepseek.com/quick_start/pricing",
    "4",
    ["stream", "tools", "json"],
  ),
  M(
    "mistral-large",
    "Mistral Large",
    "mistral",
    "Chat",
    "hosted",
    0,
    128,
    0,
    "Commercial",
    "https://docs.mistral.ai/getting-started/models",
    "2.1",
    ["stream", "tools", "json"],
  ),
  M(
    "codestral-api",
    "Codestral (API)",
    "mistral",
    "Coding",
    "hosted",
    0,
    256,
    0,
    "Commercial",
    "https://docs.mistral.ai/capabilities/code_generation",
    "2.0",
    ["stream", "tools"],
  ),
  M(
    "command-a-plus",
    "Command A+",
    "cohere",
    "Chat",
    "hosted",
    0,
    128,
    0,
    "Commercial",
    "https://docs.cohere.com/docs/models",
    "05-2026",
    ["stream", "tools", "vision", "json"],
  ),
  M(
    "cohere-rerank-3",
    "Cohere Rerank 3",
    "cohere",
    "Reranking",
    "hosted",
    0,
    4,
    0,
    "Commercial",
    "https://docs.cohere.com/docs/rerank",
    "3.0",
    [],
  ),
  M(
    "grok-4.7",
    "Grok 4.7",
    "xai",
    "Reasoning",
    "hosted",
    0,
    256,
    0,
    "Commercial",
    "https://docs.x.ai/docs/models",
    "4.7",
    ["stream", "tools", "vision"],
  ),
  M(
    "groq-gpt-oss-120b",
    "gpt-oss 120B (Groq)",
    "groq",
    "Chat",
    "120B MoE",
    0,
    128,
    0,
    "Apache-2.0",
    "https://console.groq.com/docs/models",
    "1.0",
    ["stream", "tools"],
  ),
  M(
    "openrouter-auto",
    "OpenRouter Auto Router",
    "openrouter",
    "Chat",
    "hosted",
    0,
    200,
    0,
    "Varies",
    "https://openrouter.ai/models",
    "1.0",
    ["stream", "tools", "vision"],
  ),
  M(
    "together-deepseek-v4.1-flash",
    "DeepSeek V4.1 Flash (Together)",
    "together",
    "Chat",
    "hosted",
    0,
    1000,
    0,
    "MIT",
    "https://docs.together.ai/docs/serverless/models",
    "4.1",
    ["stream", "tools", "json"],
  ),
  M(
    "sonar-pro",
    "Perplexity Sonar Pro",
    "perplexity",
    "Chat",
    "hosted",
    0,
    200,
    0,
    "Commercial",
    "https://docs.perplexity.ai/guides/model-cards",
    "1.0",
    ["stream", "json"],
  ),
  M(
    "azure-gpt-4o",
    "Azure GPT-4o deployment",
    "azure-openai",
    "Multimodal",
    "hosted",
    0,
    128,
    0,
    "Commercial",
    "https://learn.microsoft.com/azure/ai-services/openai/concepts/models",
    "2024-11",
    ["stream", "tools", "vision", "json"],
  ),
  M(
    "bedrock-claude",
    "Claude on Bedrock",
    "bedrock",
    "Chat",
    "hosted",
    0,
    200,
    0,
    "Commercial",
    "https://docs.aws.amazon.com/bedrock/latest/userguide/models-supported.html",
    "4.0",
    ["stream", "tools", "vision"],
  ),
  M(
    "vertex-gemini",
    "Gemini on Vertex AI",
    "vertex",
    "Multimodal",
    "hosted",
    0,
    1000,
    0,
    "Commercial",
    "https://cloud.google.com/vertex-ai/generative-ai/docs/models",
    "2.5",
    ["stream", "tools", "vision"],
  ),
  M(
    "compat-model",
    "Any OpenAI-compatible model",
    "openai-compatible",
    "Chat",
    "hosted",
    0,
    32,
    0,
    "Varies",
    "https://platform.openai.com/docs/api-reference",
    "1.0",
    ["stream", "json"],
  ),
  /* ------------------------------------------------------------ NVIDIA */
  M(
    "nemotron-3.5-super-vl",
    "Nemotron 3.5 Super VL 120B",
    "nvidia",
    "Vision",
    "120B MoE",
    0,
    128,
    0,
    "NVIDIA Open Model",
    "https://build.nvidia.com/nvidia/nemotron-3.5-super-vl-120b-a12b",
    "3.5",
    ["stream", "tools", "vision", "json"],
  ),
  M(
    "nemotron-3.5-lightning",
    "Nemotron 3.5 Lightning 30B",
    "nvidia",
    "Chat",
    "30B MoE",
    0,
    128,
    0,
    "NVIDIA Open Model",
    "https://build.nvidia.com/nvidia/nemotron-3.5-lightning-30b-a3b",
    "3.5",
    ["stream", "tools", "json"],
  ),
  M(
    "nemotron-3-ultra",
    "Nemotron 3 Ultra 550B",
    "nvidia",
    "Reasoning",
    "550B MoE",
    0,
    128,
    0,
    "NVIDIA Open Model",
    "https://build.nvidia.com/nvidia/nemotron-3-ultra-550b-a55b",
    "3.0",
    ["stream", "tools", "json"],
  ),
  M(
    "nemotron-nano-9b-local",
    "Nemotron Nano 9B (local GGUF)",
    "ollama",
    "Chat",
    "9B",
    5.6,
    128,
    8,
    "NVIDIA Open Model",
    OL("nemotron-nano"),
    "2.0",
    ["stream", "tools", "json"],
  ),
  M(
    "nemotron-mini-4b-local",
    "Nemotron Mini 4B (local GGUF)",
    "ollama",
    "Chat",
    "4B",
    2.7,
    4,
    6,
    "NVIDIA Open Model",
    OL("nemotron-mini"),
    "1.0",
    ["stream", "json"],
  ),

  /* ------------------------------------------- 2026 refresh · top-tier local */
  M(
    "llama3.3-70b",
    "Llama 3.3 70B Instruct",
    "ollama",
    "Chat",
    "70B",
    42.5,
    128,
    48,
    "Llama 3.3 Community",
    OL("llama3.3"),
    "3.3",
    ["stream", "tools", "json"],
  ),
  M(
    "qwen3-4b",
    "Qwen3 4B",
    "ollama",
    "Reasoning",
    "4B",
    2.5,
    128,
    4,
    "Apache-2.0",
    OL("qwen3"),
    "3.0",
    ["stream", "tools", "json"],
  ),
  M(
    "qwen3-8b",
    "Qwen3 8B",
    "ollama",
    "Reasoning",
    "8B",
    5.2,
    128,
    8,
    "Apache-2.0",
    OL("qwen3"),
    "3.0",
    ["stream", "tools", "json"],
  ),
  M(
    "qwen3-14b",
    "Qwen3 14B",
    "ollama",
    "Reasoning",
    "14B",
    9.3,
    128,
    12,
    "Apache-2.0",
    OL("qwen3"),
    "3.0",
    ["stream", "tools", "json"],
  ),
  M(
    "qwen3-32b",
    "Qwen3 32B",
    "ollama",
    "Reasoning",
    "32B",
    20.0,
    128,
    24,
    "Apache-2.0",
    OL("qwen3"),
    "3.0",
    ["stream", "tools", "json"],
  ),
  M(
    "deepseek-r1-8b",
    "DeepSeek R1 Distill 8B",
    "ollama",
    "Reasoning",
    "8B",
    4.9,
    128,
    8,
    "MIT",
    OL("deepseek-r1"),
    "1.0",
    ["stream", "json"],
  ),
  M(
    "deepseek-r1-14b",
    "DeepSeek R1 Distill 14B",
    "ollama",
    "Reasoning",
    "14B",
    9.0,
    128,
    12,
    "MIT",
    OL("deepseek-r1"),
    "1.0",
    ["stream", "json"],
  ),
  M(
    "gemma3-4b",
    "Gemma 3 4B Instruct",
    "ollama",
    "Multimodal",
    "4B",
    3.3,
    128,
    6,
    "Gemma Terms",
    OL("gemma3"),
    "3.0",
    ["stream", "vision", "json"],
  ),
  M(
    "gemma3-12b",
    "Gemma 3 12B Instruct",
    "ollama",
    "Multimodal",
    "12B",
    8.1,
    128,
    12,
    "Gemma Terms",
    OL("gemma3"),
    "3.0",
    ["stream", "vision", "json"],
  ),
  M(
    "mistral-small3-24b",
    "Mistral Small 3 24B",
    "ollama",
    "Chat",
    "24B",
    14.3,
    128,
    18,
    "Apache-2.0",
    OL("mistral-small"),
    "3.0",
    ["stream", "tools", "json"],
  ),
  M(
    "gpt-oss-20b",
    "GPT-OSS 20B",
    "ollama",
    "Reasoning",
    "20B",
    13.0,
    128,
    16,
    "Apache-2.0",
    OL("gpt-oss"),
    "1.0",
    ["stream", "tools", "json"],
  ),
  M(
    "gpt-oss-120b",
    "GPT-OSS 120B",
    "ollama",
    "Reasoning",
    "120B",
    65.0,
    128,
    80,
    "Apache-2.0",
    OL("gpt-oss"),
    "1.0",
    ["stream", "tools", "json"],
  ),
  M(
    "qwen2.5-vl-7b",
    "Qwen2.5-VL 7B",
    "ollama",
    "Vision",
    "7B",
    6.0,
    128,
    10,
    "Apache-2.0",
    OL("qwen2.5vl"),
    "2.5",
    ["stream", "vision", "json"],
  ),
  M(
    "nomic-embed-text-v15",
    "Nomic Embed Text v1.5",
    "ollama",
    "Embedding",
    "137M",
    0.3,
    8,
    0,
    "Apache-2.0",
    OL("nomic-embed-text"),
    "1.5",
    ["json"],
  ),

  /* ------------------------------------------------ 2026 refresh · cloud API */
  M(
    "fireworks-llama3.3-70b",
    "Llama 3.3 70B (Fireworks)",
    "fireworks",
    "Chat",
    "70B",
    0,
    128,
    0,
    "Llama 3.3 Community",
    "https://fireworks.ai/models",
    "3.3",
    ["stream", "tools", "json"],
  ),
  M(
    "deepinfra-qwen3-235b",
    "Qwen3 235B (DeepInfra)",
    "deepinfra",
    "Reasoning",
    "235B",
    0,
    128,
    0,
    "Apache-2.0",
    "https://deepinfra.com/models",
    "3.0",
    ["stream", "tools", "json"],
  ),
  M(
    "cerebras-gpt-oss-120b",
    "gpt-oss 120B (Cerebras)",
    "cerebras",
    "Chat",
    "120B MoE",
    0,
    128,
    0,
    "Apache-2.0",
    "https://inference-docs.cerebras.ai/models/overview",
    "1.0",
    ["stream", "tools", "json"],
  ),
  M(
    "sambanova-gpt-oss-120b",
    "gpt-oss 120B (SambaNova)",
    "sambanova",
    "Chat",
    "120B MoE",
    0,
    128,
    0,
    "Apache-2.0",
    "https://docs.sambanova.ai",
    "1.0",
    ["stream", "tools", "json"],
  ),
  M(
    "moonshot-kimi-k3.1-pro",
    "Kimi K3.1 Pro",
    "moonshot",
    "Reasoning",
    "hosted",
    0,
    1000,
    0,
    "Commercial",
    "https://platform.kimi.ai/docs/pricing/chat",
    "3.1",
    ["stream", "tools", "json"],
  ),
  M(
    "zhipu-glm-4.6",
    "GLM-4.6",
    "zhipu",
    "Coding",
    "355B MoE",
    0,
    200,
    0,
    "Commercial",
    "https://docs.z.ai",
    "4.6",
    ["stream", "tools", "json"],
  ),
  M(
    "zhipu-glm-4.7-flash",
    "GLM-4.7 Flash (free)",
    "zhipu",
    "Chat",
    "hosted",
    0,
    128,
    0,
    "Commercial",
    "https://docs.z.ai/guides/overview/pricing",
    "4.7",
    ["stream", "tools", "json"],
  ),
  M(
    "zhipu-glm-4.6v-flash",
    "GLM-4.6V Flash (free)",
    "zhipu",
    "Vision",
    "hosted",
    0,
    128,
    0,
    "Commercial",
    "https://docs.z.ai/guides/overview/pricing",
    "4.6",
    ["stream", "vision", "json"],
  ),
  M(
    "zhipu-glm-5.4",
    "GLM-5.4",
    "zhipu",
    "Reasoning",
    "hosted",
    0,
    128,
    0,
    "Commercial",
    "https://docs.z.ai/guides/overview/pricing",
    "5.4",
    ["stream", "tools", "json"],
  ),
  M(
    "cloudflare-gpt-oss-120b",
    "gpt-oss 120B (Cloudflare)",
    "cloudflare",
    "Chat",
    "120B MoE",
    0,
    128,
    0,
    "Apache-2.0",
    "https://developers.cloudflare.com/workers-ai/models/gpt-oss-120b/",
    "1.0",
    ["stream", "tools"],
  ),
  M(
    "cloudflare-gemma-4-26b",
    "Gemma 4 26B (Cloudflare)",
    "cloudflare",
    "Vision",
    "26B MoE",
    0,
    128,
    0,
    "Apache-2.0",
    "https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/",
    "4",
    ["stream", "tools", "vision"],
  ),
  M(
    "cloudflare-flux-2-klein-4b",
    "FLUX.2 klein 4B (Cloudflare)",
    "cloudflare",
    "Image",
    "4B",
    0,
    0,
    0,
    "Apache-2.0",
    "https://developers.cloudflare.com/workers-ai/models/flux-2-klein-4b/",
    "2",
    [],
  ),
  M(
    "hf-router-qwen3-coder",
    "Qwen3 Coder (HF Router)",
    "huggingface",
    "Coding",
    "480B MoE",
    0,
    256,
    0,
    "Apache-2.0",
    "https://huggingface.co/docs/inference-providers",
    "3.0",
    ["stream", "tools", "json"],
  ),
  M(
    "nebius-qwen3-235b",
    "Qwen3 235B (Nebius)",
    "nebius",
    "Reasoning",
    "235B MoE",
    0,
    128,
    0,
    "Apache-2.0",
    "https://docs.tokenfactory.nebius.com",
    "3.0",
    ["stream", "tools", "json"],
  ),
  M(
    "hf-router-llama3.3-70b",
    "Llama 3.3 70B (HF Router)",
    "huggingface",
    "Chat",
    "70B",
    0,
    128,
    0,
    "Llama 3.3 Community",
    "https://huggingface.co/meta-llama/Llama-3.3-70B-Instruct",
    "3.3",
    ["stream", "tools", "json"],
  ),
  M(
    "hf-router-deepseek-v3",
    "DeepSeek V3 (HF Router)",
    "huggingface",
    "Reasoning",
    "671B MoE",
    0,
    128,
    0,
    "DeepSeek",
    "https://huggingface.co/deepseek-ai/DeepSeek-V3-0324",
    "3.0",
    ["stream", "tools", "json"],
  ),
  M(
    "hf-router-qwen3-235b",
    "Qwen3 235B (HF Router)",
    "huggingface",
    "Reasoning",
    "235B MoE",
    0,
    256,
    0,
    "Apache-2.0",
    "https://huggingface.co/Qwen/Qwen3-235B-A22B-Instruct-2507",
    "3.0",
    ["stream", "tools", "json"],
  ),
  M(
    "hf-router-gpt-oss-120b",
    "gpt-oss 120B (HF Router)",
    "huggingface",
    "Reasoning",
    "120B MoE",
    0,
    128,
    0,
    "Apache-2.0",
    "https://huggingface.co/openai/gpt-oss-120b",
    "1.0",
    ["stream", "tools", "json"],
  ),
  M(
    "hf-router-qwen2.5-vl-72b",
    "Qwen2.5 VL 72B (HF Router)",
    "huggingface",
    "Vision",
    "72B",
    0,
    128,
    0,
    "Qwen",
    "https://huggingface.co/Qwen/Qwen2.5-VL-72B-Instruct",
    "2.5",
    ["stream", "vision", "json"],
  ),
  /* --------------------------------------------------- NVIDIA NIM (hosted) */
  M(
    "nvidia-qwen4-35b",
    "Qwen4 35B (NVIDIA NIM)",
    "nvidia",
    "Coding",
    "35B MoE",
    0,
    128,
    0,
    "Apache-2.0",
    "https://build.nvidia.com/qwen/qwen4-35b-a3b",
    "4.0",
    ["stream", "tools", "json"],
  ),
  M(
    "nvidia-kimi-k3.1-pro",
    "Kimi K3.1 Pro (NVIDIA NIM)",
    "nvidia",
    "Reasoning",
    "hosted",
    0,
    128,
    0,
    "Modified MIT",
    "https://build.nvidia.com/moonshotai/kimi-k3.1-pro",
    "3.1",
    ["stream", "tools", "json"],
  ),
  M(
    "nvidia-glm-5.3-flash",
    "GLM-5.3 Flash (NVIDIA NIM)",
    "nvidia",
    "Chat",
    "hosted",
    0,
    128,
    0,
    "MIT",
    "https://build.nvidia.com/z-ai/glm-5.3-flash",
    "5.3",
    ["stream", "tools", "json"],
  ),
  M(
    "nvidia-minimax-m3.1-flash",
    "MiniMax M3.1 Flash (NVIDIA NIM)",
    "nvidia",
    "Chat",
    "hosted",
    0,
    128,
    0,
    "MiniMax",
    "https://build.nvidia.com/minimaxai/minimax-m3.1-flash",
    "3.1",
    ["stream", "tools", "json"],
  ),
  M(
    "nvidia-nemotron-nano-omni",
    "Nemotron 3 Nano Omni 30B (NVIDIA NIM)",
    "nvidia",
    "Vision",
    "30B MoE",
    0,
    128,
    0,
    "NVIDIA Open Model",
    "https://build.nvidia.com/nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
    "3.0",
    ["stream", "vision", "json"],
  ),
];

export const modelById = new Map(modelCatalog.map((m) => [m.id, m] as const));

export const categories: ModelCategory[] = [
  "Chat",
  "Reasoning",
  "Coding",
  "Vision",
  "Multimodal",
  "Image",
  "Speech to Text",
  "Text to Speech",
  "Embedding",
  "Reranking",
];

/* ----------------------------------------------------------------- routing */

/** The job ids of the Models page Task routing. The registry is src/lib/friday/model-jobs.ts. */
export type RoutingTask = ModelJobId;

// The speech sizes voice mode can load, and the one neural voice, live with the job that names them.
export { STT_SIZE_MODEL, NEURAL_VOICE_MODEL };

/** The size a speech model id means, or null when voice mode cannot run it. */
export function sttSizeOf(modelId: string | null | undefined): string | null {
  if (!modelId) return null;
  return Object.entries(STT_SIZE_MODEL).find(([, id]) => id === modelId)?.[0] ?? null;
}

/* ------------------------------------------------------------ voice language packs */

/**
 * The English ear sizes a pack can name, with the size hint the files add up to
 * (electron/voice-pins.cjs `sizeHint`; a test sums them, so a changed weight cannot leave this stale). The exact
 * size and digest of a file come from the resolver when it is installed.
 */
export const ENGLISH_EAR_CHOICES: Record<string, { id: string; bytes: number }> = {
  tiny: { id: "faster-whisper-tiny", bytes: 78203619 },
  base: { id: "faster-whisper-base", bytes: 147882941 },
  small: { id: "faster-whisper-small", bytes: 486212372 },
  medium: { id: "faster-whisper-medium", bytes: 1530571735 },
  "large-v3-turbo": { id: "faster-whisper-large-v3-turbo", bytes: 1621665983 },
  "large-v3": { id: "faster-whisper", bytes: 3090835702 },
};

/**
 * The English ear a pack installs: the size the owner locked in Settings, otherwise `small`, which is what the
 * listening path opens on Auto (electron/voice-install.cjs bootModel; larger sizes load only when locked).
 */
export function englishEarSize(pref?: string | null): string {
  const key = String(pref ?? "").trim();
  return Object.prototype.hasOwnProperty.call(ENGLISH_EAR_CHOICES, key) ? key : "small";
}

export type VoicePackMember = {
  /** A catalog id (a row of `modelCatalog`). */
  id: string;
  /** What this member does for the owner, in plain words. */
  role: string;
  /** The size hint (electron/voice-pins.cjs `sizeHint`), never an estimate. */
  bytes: number;
  /** The English ear: the id is the Auto default and `packMembers` swaps in the locked size. */
  swap?: "english-ear";
};

/**
 * A named bundle of voice models that are already pinned in this repository. The members are listed in the
 * order they install: the small helpers and the ear first, so a download that stops part way still leaves the
 * PC able to listen, then the punctuation and the voices, and the optional fallback ear last.
 */
export type VoicePack = {
  kind: "voice-pack";
  id: string;
  label: string;
  description: string;
  /** The Settings recognition language under which the listening path uses this pack's ear. */
  recognitionLang: string;
  members: VoicePackMember[];
};

const ENGLISH_EAR_MEMBER: VoicePackMember = {
  id: "faster-whisper-small",
  role: "FRIDAY Ear small, the English ear",
  bytes: 486212372,
  swap: "english-ear",
};
const VAD_MEMBER: VoicePackMember = {
  id: "silero-vad",
  role: "Hears when you start and stop speaking",
  bytes: 2327524,
};
const TURN_MEMBER: VoicePackMember = {
  id: "smart-turn",
  role: "Knows when you have finished a sentence",
  bytes: 8679182,
};
const LIVE_VOICE_MEMBER: VoicePackMember = {
  id: "friday-live-voice",
  role: "FRIDAY Voice Live, her own voice, heard while it is being made",
  bytes: 145558317,
};
const NEURAL_VOICE_MEMBER: VoicePackMember = {
  id: "supertonic-3",
  role: "FRIDAY Voice, takes over when the live voice cannot speak",
  bytes: 401276918,
};
const HINDI_EAR_MEMBER: VoicePackMember = {
  id: "hindi-ear",
  role: "FRIDAY Ear Hindi",
  bytes: 137680132,
};
const HINDI_PUNCT_MEMBER: VoicePackMember = {
  id: "hindi-punct",
  role: "Adds commas and the danda to Hindi text",
  bytes: 234173340,
};

export const voicePacks: VoicePack[] = [
  {
    kind: "voice-pack",
    id: "voice-pack-english",
    label: "English pack",
    description:
      "Everything to hear and answer in English on this PC: the FRIDAY Ear English ear, the listen gate and turn helpers, and the fast FRIDAY Voice. One action downloads what is missing.",
    recognitionLang: "en-IN",
    members: [VAD_MEMBER, TURN_MEMBER, ENGLISH_EAR_MEMBER, LIVE_VOICE_MEMBER, NEURAL_VOICE_MEMBER],
  },
  {
    kind: "voice-pack",
    id: "voice-pack-hindi",
    label: "Hindi pack",
    description:
      "Hindi in Devanagari: FRIDAY Ear Hindi, FRIDAY Punctuate Hindi, FRIDAY Voice Lite, FRIDAY Voice, and FRIDAY Ear Hindi Backup that listens if the main one cannot. Choose Hindi in Settings to use it.",
    recognitionLang: "hi-IN",
    members: [
      HINDI_EAR_MEMBER,
      HINDI_PUNCT_MEMBER,
      {
        id: "hindi-light-tts",
        role: "FRIDAY Voice Lite",
        bytes: 91024663,
      },
      LIVE_VOICE_MEMBER,
      NEURAL_VOICE_MEMBER,
      {
        id: "hindi-fallback-ear",
        role: "FRIDAY Ear Hindi Backup",
        bytes: 487097397,
      },
    ],
  },
  {
    kind: "voice-pack",
    id: "voice-pack-hinglish",
    label: "Hinglish pack",
    description:
      "Hindi and English mixed in Roman letters: FRIDAY Ear Hinglish, FRIDAY Ear Hindi and FRIDAY Punctuate Hindi behind it, and the English essentials. Choose Hinglish in Settings to use the Roman-letter ear.",
    recognitionLang: "hi-Latn",
    members: [
      {
        id: "hinglish-ear",
        role: "FRIDAY Ear Hinglish (Roman letters)",
        bytes: 81398368,
      },
      HINDI_EAR_MEMBER,
      HINDI_PUNCT_MEMBER,
      VAD_MEMBER,
      TURN_MEMBER,
      ENGLISH_EAR_MEMBER,
      LIVE_VOICE_MEMBER,
      NEURAL_VOICE_MEMBER,
    ],
  },
];

export const voicePackById = new Map(voicePacks.map((pack) => [pack.id, pack] as const));

/**
 * What each pinned voice model needs from the machine, by catalog id. The same numbers as `FACTS` in
 * electron/voice-pins.cjs (a test compares them, and `diskBytes` with the sum of the pinned bytes). Memory is the
 * model's own working set while loaded (peak resident memory), not the PC's RAM; `basis` says whether the peak was
 * measured on a Linux x86-64 CPU run or estimated from a model of the same architecture.
 */
export type VoiceModelFacts = {
  minRamGb: number;
  recommendedRamGb: number;
  /** Video memory a GPU run needs; 0 when the CPU is enough. */
  minVramGb: number;
  diskBytes: number;
  /** Keeps up with live speech on a typical CPU. */
  cpuOk: boolean;
  gpuOk: boolean;
  quantization: string;
  fallbackPriority: "primary" | "lightweight" | "accuracy" | "experimental" | "optional-cloud";
  basis: "measured" | "estimated";
};

const CT2_INT8 = "int8 (CTranslate2, from float16)";
const CT2_BIG = "int8 on CPU, float16 on GPU (CTranslate2)";

export const voiceModelFacts: Record<string, VoiceModelFacts> = {
  "faster-whisper-tiny": {
    minRamGb: 0.3,
    recommendedRamGb: 0.5,
    minVramGb: 0,
    diskBytes: 78203619,
    cpuOk: true,
    gpuOk: true,
    quantization: CT2_INT8,
    fallbackPriority: "lightweight",
    basis: "measured",
  },
  "faster-whisper-base": {
    minRamGb: 0.4,
    recommendedRamGb: 0.6,
    minVramGb: 0,
    diskBytes: 147882941,
    cpuOk: true,
    gpuOk: true,
    quantization: CT2_INT8,
    fallbackPriority: "lightweight",
    basis: "measured",
  },
  "faster-whisper-small": {
    minRamGb: 0.8,
    recommendedRamGb: 1.2,
    minVramGb: 0,
    diskBytes: 486212372,
    cpuOk: true,
    gpuOk: true,
    quantization: CT2_INT8,
    fallbackPriority: "primary",
    basis: "measured",
  },
  "faster-whisper-medium": {
    minRamGb: 2,
    recommendedRamGb: 3,
    minVramGb: 3,
    diskBytes: 1530571735,
    cpuOk: false,
    gpuOk: true,
    quantization: CT2_BIG,
    fallbackPriority: "accuracy",
    basis: "estimated",
  },
  "faster-whisper-large-v3-turbo": {
    minRamGb: 2.2,
    recommendedRamGb: 3.3,
    minVramGb: 3,
    diskBytes: 1621665983,
    cpuOk: false,
    gpuOk: true,
    quantization: CT2_BIG,
    fallbackPriority: "accuracy",
    basis: "estimated",
  },
  "faster-whisper": {
    minRamGb: 3.8,
    recommendedRamGb: 5.7,
    minVramGb: 5,
    diskBytes: 3090835702,
    cpuOk: false,
    gpuOk: true,
    quantization: CT2_BIG,
    fallbackPriority: "accuracy",
    basis: "estimated",
  },
  "hindi-ear": {
    minRamGb: 0.4,
    recommendedRamGb: 0.6,
    minVramGb: 0,
    diskBytes: 137680132,
    cpuOk: true,
    gpuOk: false,
    quantization: "int8 (ONNX)",
    fallbackPriority: "primary",
    basis: "measured",
  },
  "hinglish-ear": {
    minRamGb: 0.3,
    recommendedRamGb: 0.5,
    minVramGb: 0,
    diskBytes: 81398368,
    cpuOk: true,
    gpuOk: true,
    quantization: CT2_INT8,
    fallbackPriority: "experimental",
    basis: "estimated",
  },
  "hindi-fallback-ear": {
    minRamGb: 0.8,
    recommendedRamGb: 1.2,
    minVramGb: 0,
    diskBytes: 487097397,
    cpuOk: true,
    gpuOk: true,
    quantization: CT2_INT8,
    fallbackPriority: "accuracy",
    basis: "estimated",
  },
  "hindi-punct": {
    minRamGb: 0.5,
    recommendedRamGb: 0.7,
    minVramGb: 0,
    diskBytes: 234173340,
    cpuOk: true,
    gpuOk: false,
    quantization: "fp32 (ONNX)",
    fallbackPriority: "accuracy",
    basis: "measured",
  },
  "hindi-light-tts": {
    minRamGb: 0.2,
    recommendedRamGb: 0.4,
    minVramGb: 0,
    diskBytes: 91024663,
    cpuOk: true,
    gpuOk: false,
    quantization: "fp32 (ONNX)",
    fallbackPriority: "experimental",
    basis: "measured",
  },
  "denoise-dpdfnet": {
    minRamGb: 0.1,
    recommendedRamGb: 0.2,
    minVramGb: 0,
    diskBytes: 10178747,
    cpuOk: true,
    gpuOk: false,
    quantization: "fp32 (ONNX)",
    fallbackPriority: "experimental",
    basis: "measured",
  },
  "denoise-gtcrn": {
    minRamGb: 0.1,
    recommendedRamGb: 0.2,
    minVramGb: 0,
    diskBytes: 535638,
    cpuOk: true,
    gpuOk: false,
    quantization: "fp32 (ONNX)",
    fallbackPriority: "experimental",
    basis: "measured",
  },
  "speaker-wespeaker": {
    minRamGb: 0.2,
    recommendedRamGb: 0.3,
    minVramGb: 0,
    diskBytes: 24861931,
    cpuOk: true,
    gpuOk: false,
    quantization: "fp32 (ONNX)",
    fallbackPriority: "experimental",
    basis: "measured",
  },
  "hindi-vaani-ear": {
    minRamGb: 3.8,
    recommendedRamGb: 5.7,
    minVramGb: 5,
    diskBytes: 3088355085,
    cpuOk: false,
    gpuOk: true,
    quantization: CT2_BIG,
    fallbackPriority: "experimental",
    basis: "estimated",
  },
  "stream-ear-nemotron": {
    minRamGb: 1.2,
    recommendedRamGb: 1.8,
    minVramGb: 0,
    diskBytes: 755387281,
    cpuOk: true,
    gpuOk: false,
    quantization: "int8 encoder, fp32 decoder and joint (ONNX)",
    fallbackPriority: "experimental",
    basis: "measured",
  },
  "hinglish-ear-trelis": {
    minRamGb: 3.2,
    recommendedRamGb: 4.5,
    minVramGb: 4,
    diskBytes: 1560338830,
    cpuOk: false,
    gpuOk: true,
    quantization:
      "int8 on CPU, int8 or float16 on GPU (CTranslate2, community conversion of the parent)",
    fallbackPriority: "experimental",
    basis: "measured",
  },
  "parakeet-ear": {
    minRamGb: 1.2,
    recommendedRamGb: 1.8,
    minVramGb: 0,
    diskBytes: 661191781,
    cpuOk: true,
    gpuOk: false,
    quantization: "int8 (ONNX)",
    fallbackPriority: "experimental",
    basis: "measured",
  },
  "shruti-ear": {
    minRamGb: 0.8,
    recommendedRamGb: 1.2,
    minVramGb: 0,
    diskBytes: 85034864,
    cpuOk: true,
    gpuOk: false,
    quantization: "4-bit weights (ONNX), int8 set optional",
    fallbackPriority: "experimental",
    basis: "measured",
  },
  "moonshine-en": {
    minRamGb: 0.3,
    recommendedRamGb: 0.5,
    minVramGb: 0,
    diskBytes: 78075147,
    cpuOk: true,
    gpuOk: false,
    quantization: "int8 (ONNX)",
    fallbackPriority: "experimental",
    basis: "measured",
  },
  "moonshine-ear": {
    minRamGb: 0.3,
    recommendedRamGb: 0.5,
    minVramGb: 0,
    diskBytes: 28180947,
    cpuOk: true,
    gpuOk: false,
    quantization: "int8 (ONNX)",
    fallbackPriority: "experimental",
    basis: "estimated",
  },
  "moonshine-ear-vocab": {
    minRamGb: 0.1,
    recommendedRamGb: 0.2,
    minVramGb: 0,
    diskBytes: 1985530,
    cpuOk: true,
    gpuOk: false,
    quantization: "vocabulary (text)",
    fallbackPriority: "experimental",
    basis: "estimated",
  },
  // The community conversion's files, not the 1.6 GB source checkpoint the pin names.
  "hinglish-ear-pro": {
    minRamGb: 2,
    recommendedRamGb: 3,
    minVramGb: 3,
    diskBytes: 819109174,
    cpuOk: false,
    gpuOk: true,
    quantization:
      "int8 on CPU, int8 or float16 on GPU (CTranslate2, converted from the BF16 source)",
    fallbackPriority: "experimental",
    basis: "estimated",
  },
  "friday-live-voice": {
    minRamGb: 0.5,
    recommendedRamGb: 0.8,
    minVramGb: 0,
    diskBytes: 145558317,
    cpuOk: true,
    gpuOk: false,
    quantization: "int8 (ONNX)",
    fallbackPriority: "primary",
    basis: "measured",
  },
  "supertonic-3": {
    minRamGb: 0.5,
    recommendedRamGb: 0.8,
    minVramGb: 0,
    diskBytes: 401276918,
    cpuOk: true,
    gpuOk: false,
    quantization: "fp32 (ONNX)",
    fallbackPriority: "primary",
    basis: "measured",
  },
  "silero-vad": {
    minRamGb: 0.1,
    recommendedRamGb: 0.2,
    minVramGb: 0,
    diskBytes: 2327524,
    cpuOk: true,
    gpuOk: false,
    quantization: "fp32 (ONNX)",
    fallbackPriority: "primary",
    basis: "estimated",
  },
  "smart-turn": {
    minRamGb: 0.2,
    recommendedRamGb: 0.3,
    minVramGb: 0,
    diskBytes: 8679182,
    cpuOk: true,
    gpuOk: false,
    quantization: "int8 (ONNX)",
    fallbackPriority: "primary",
    basis: "estimated",
  },
  "wake-embed": {
    minRamGb: 0.1,
    recommendedRamGb: 0.2,
    minVramGb: 0,
    diskBytes: 1326578,
    cpuOk: true,
    gpuOk: false,
    quantization: "fp32 (ONNX)",
    fallbackPriority: "primary",
    basis: "estimated",
  },
};

/** The members with the English ear resolved to the size the owner uses. */
export function packMembers(
  pack: VoicePack,
  options: { sttSize?: string | undefined } = {},
): VoicePackMember[] {
  const size = englishEarSize(options.sttSize);
  return pack.members.map((member) => {
    if (member.swap !== "english-ear") return member;
    const choice = ENGLISH_EAR_CHOICES[size]!;
    return { ...member, id: choice.id, bytes: choice.bytes };
  });
}

/** The size hint of a whole pack. */
export function packBytes(pack: VoicePack, options: { sttSize?: string | undefined } = {}): number {
  return packMembers(pack, options).reduce((sum, member) => sum + member.bytes, 0);
}

/** What the Models page and the voice check know is on disk: a set, a list, or the `installed` record. */
export type InstalledIds =
  ReadonlySet<string> | readonly string[] | Readonly<Record<string, string | null | undefined>>;

function installedSet(installed: InstalledIds): Set<string> {
  if (installed instanceof Set) return new Set(installed as ReadonlySet<string>);
  if (Array.isArray(installed)) return new Set(installed as readonly string[]);
  return new Set(
    Object.entries(installed as Record<string, string | null | undefined>)
      .filter(([, version]) => Boolean(version))
      .map(([id]) => id),
  );
}

export type PackOptions = {
  /** Members found on disk but failing their pin (the voice check names them): installed again in place. */
  damaged?: readonly string[] | undefined;
  /** The owner's locked speech size, for the English ear. */
  sttSize?: string | undefined;
};

export type PackMemberState = "installed" | "missing" | "damaged";

export type PackStatus = {
  id: string;
  state: "installed" | "partial" | "not-installed";
  have: string[];
  missing: string[];
  damaged: string[];
  bytesTotal: number;
  bytesMissing: number;
  members: Array<VoicePackMember & { state: PackMemberState }>;
};

/** The state of a pack from what is really installed. A damaged member is on disk but is not complete. */
export function packStatus(
  pack: VoicePack,
  installed: InstalledIds,
  options: PackOptions = {},
): PackStatus {
  const have = installedSet(installed);
  const bad = new Set(options.damaged ?? []);
  const members = packMembers(pack, options).map((member) => {
    const state: PackMemberState = !have.has(member.id)
      ? "missing"
      : bad.has(member.id)
        ? "damaged"
        : "installed";
    return { ...member, state };
  });
  const present = members.filter((m) => m.state !== "missing");
  const complete = members.filter((m) => m.state === "installed");
  return {
    id: pack.id,
    state:
      complete.length === members.length
        ? "installed"
        : present.length
          ? "partial"
          : "not-installed",
    have: present.map((m) => m.id),
    missing: members.filter((m) => m.state === "missing").map((m) => m.id),
    damaged: members.filter((m) => m.state === "damaged").map((m) => m.id),
    bytesTotal: members.reduce((sum, m) => sum + m.bytes, 0),
    bytesMissing: members
      .filter((m) => m.state !== "installed")
      .reduce((sum, m) => sum + m.bytes, 0),
    members,
  };
}

export type PackStep = { id: string; role: string; bytes: number; action: "install" | "repair" };

export type PackPlan = { packId: string; steps: PackStep[]; skipped: string[]; bytes: number };

/** What one action would do: every member that is missing or damaged, in the pack's order; the rest is skipped. */
export function packPlan(
  pack: VoicePack,
  installed: InstalledIds,
  options: PackOptions = {},
): PackPlan {
  const status = packStatus(pack, installed, options);
  const steps: PackStep[] = status.members
    .filter((member) => member.state !== "installed")
    .map((member) => ({
      id: member.id,
      role: member.role,
      bytes: member.bytes,
      action: member.state === "damaged" ? "repair" : "install",
    }));
  return {
    packId: pack.id,
    steps,
    skipped: status.members.filter((m) => m.state === "installed").map((m) => m.id),
    bytes: steps.reduce((sum, step) => sum + step.bytes, 0),
  };
}

export const routingTasks: {
  key: RoutingTask;
  label: string;
  accepts: ModelCategory[];
  hint: string;
  /** When set, only these ids can do the job; the category alone is not enough. */
  only?: string[];
  /** Who reads the assignment: chat and voice turns, voice mode alone, the memory search, or nobody yet. */
  effect: ModelJobEffect;
  group: ModelJobGroup;
}[] = MODEL_JOBS.map((entry) => ({
  key: entry.id,
  label: entry.label,
  accepts: entry.accepts,
  hint: entry.hint,
  ...(entry.only ? { only: entry.only } : {}),
  effect: entry.effect,
  group: entry.group,
}));

/* ------------------------------------------------------- system capability */

export type SystemProfile = {
  os: string;
  cpu: string;
  cores: number;
  ramGb: number;
  gpu: string;
  vramGb: number;
  cuda: string | null;
  diskFreeGb: number;
  probedAt: number | null;
};

export type SupportLevel =
  "Optimal" | "Supported" | "Tight" | "CPU only" | "Unsupported" | "Unknown";

/** Everything the fit check reads, so a model that is not in the catalog (a found or imported one) can be checked too. */
export type FitInput = Pick<ModelSpec, "kind" | "sizeGb" | "ramGb" | "vramGb">;

/** Rough weights for a GGUF at 4-bit: what a found model costs before its real size is known. */
export function estimateFit(paramsB: number): FitInput {
  const size = Math.max(0.1, Math.round(paramsB * 0.62 * 10) / 10);
  return {
    kind: "local",
    sizeGb: size,
    ramGb: Math.round((size * 1.25 + 1) * 10) / 10,
    vramGb: Math.round(size * 1.15 * 10) / 10,
  };
}

/** Best first when a list is ordered by how well a model runs here. */
export const SUPPORT_RANK: Record<SupportLevel, number> = {
  Optimal: 0,
  Supported: 1,
  Tight: 2,
  "CPU only": 3,
  Unknown: 4,
  Unsupported: 5,
};

export type SupportCheck = {
  level: SupportLevel;
  reason: string;
  tone: "accent" | "primary" | "warning" | "destructive" | "muted";
};

export function checkSupport(model: FitInput, sys: SystemProfile): SupportCheck {
  if (model.kind === "cloud")
    return {
      level: "Supported",
      reason: "hosted — runs on the provider, only needs a key and network",
      tone: "primary",
    };
  // A machine that has not been measured is "not known yet", never "too small":
  // reading zero RAM or zero free disk as real is what marked every model unsupported.
  if (!sys.probedAt)
    return {
      level: "Unknown",
      reason: "this PC has not been checked yet — press Check system",
      tone: "muted",
    };
  if (sys.diskFreeGb > 0 && model.sizeGb > sys.diskFreeGb)
    return {
      level: "Unsupported",
      reason: `needs ${model.sizeGb} GB free disk, ${sys.diskFreeGb} GB available`,
      tone: "destructive",
    };
  if (sys.ramGb > 0 && model.ramGb > sys.ramGb)
    return {
      level: "Unsupported",
      reason: `needs ~${model.ramGb} GB RAM, system has ${sys.ramGb} GB`,
      tone: "destructive",
    };
  if (model.vramGb === 0)
    return { level: "Optimal", reason: "CPU-friendly workload", tone: "accent" };
  if (sys.vramGb === 0)
    return {
      level: "CPU only",
      reason: "no GPU detected — will run on CPU, expect low tokens/sec",
      tone: "warning",
    };
  if (model.vramGb <= sys.vramGb * 0.75)
    return { level: "Optimal", reason: `fits fully in ${sys.vramGb} GB VRAM`, tone: "accent" };
  if (model.vramGb <= sys.vramGb)
    return {
      level: "Supported",
      reason: `close to the ${sys.vramGb} GB VRAM limit — keep context modest`,
      tone: "primary",
    };
  if (model.vramGb <= sys.vramGb + sys.ramGb * 0.5)
    return {
      level: "Tight",
      reason: `needs ${model.vramGb} GB VRAM — will offload layers to RAM`,
      tone: "warning",
    };
  return {
    level: "Unsupported",
    reason: `needs ${model.vramGb} GB VRAM, only ${sys.vramGb} GB present`,
    tone: "destructive",
  };
}

export const supportedFormats: { format: ModelFormat; note: string }[] = [
  { format: "GGUF", note: "llama.cpp, Ollama, LM Studio, Jan" },
  { format: "Safetensors", note: "Transformers, vLLM, diffusers" },
  { format: "ONNX", note: "ONNX Runtime — CPU, DirectML, CUDA" },
  { format: "PyTorch", note: ".pt / .bin checkpoints" },
  { format: "TensorFlow", note: "SavedModel and .h5" },
  { format: "MLX", note: "Apple silicon (planned)" },
];

/* --------------------------------------------------------- registry naming */

/**
 * The real registry tag a model is pulled and run under.
 *
 * Ollama entries carry their library slug in `url` (ollama.com/library/<slug>);
 * combined with the parameter size that yields the exact tag the daemon uses,
 * e.g. `llama3.1:8b`. Cloud models are addressed by their API id, which is the
 * catalog id itself.
 */
export function registryTag(model: ModelSpec): string | null {
  if (model.engineTag) return model.provider === "ollama" ? model.engineTag : null;
  if (model.provider === "ollama") {
    const slug = /ollama\.com\/library\/([^/?#]+)/i.exec(model.url)?.[1];
    if (!slug) return null;
    if (slug.includes(":")) return slug;
    const size = model.params.trim().toLowerCase().replace(/\s+/g, "");
    return size && size !== "—" ? `${slug}:${size}` : slug;
  }
  return null;
}

/**
 * Does an installed tag (`qwen2.5:1.5b`, `qwen2.5:latest`, `qwen2.5`) mean this
 * exact catalog tag? Sizes never match each other: `qwen2.5:latest` is the
 * engine's default build, which is a catalog row only when that row's tag has no
 * size, so one installed model can never mark every size of its family.
 */
export function tagMatches(installedTag: string, specTag: string): boolean {
  const have = installedTag.trim().toLowerCase();
  const want = specTag.trim().toLowerCase();
  if (!have || !want) return false;
  if (have === want) return true;
  const haveBare = have.replace(/:latest$/, "");
  const wantBare = want.replace(/:latest$/, "");
  return !haveBare.includes(":") && !wantBare.includes(":") && haveBare === wantBare;
}

/**
 * Every catalog entry an installed tag stands for. Two entries can name the same
 * engine tag (an alias row), and then one install is both. A `:latest` tag is the
 * engine's own default build, so it names a family row only when the catalog has
 * exactly one size of that family; with several it names none of them.
 */
export function modelsByTag(tag: string): ModelSpec[] {
  const exact = modelCatalog.filter((model) => {
    const t = registryTag(model);
    return Boolean(t) && tagMatches(tag, t!);
  });
  if (exact.length) return exact;
  const wanted = tag.trim().toLowerCase();
  if (!wanted.endsWith(":latest")) return [];
  const family = wanted.slice(0, -":latest".length);
  const sizes = modelCatalog.filter(
    (model) => registryTag(model)?.toLowerCase().split(":")[0] === family,
  );
  return sizes.length === 1 ? sizes : [];
}

/** The first catalog entry an installed tag (`llama3.1:8b`) stands for. */
export function modelByTag(tag: string): ModelSpec | null {
  return modelsByTag(tag)[0] ?? null;
}

/**
 * Cloud providers listed in the catalog that FRIDAY has no connector for. They
 * stay visible (the docs say why) but cannot be "connected"; the dispatch list in
 * electron/models.cjs and this set together cover every cloud provider.
 */
export const UNSUPPORTED_CLOUD: ReadonlySet<string> = new Set([
  "azure-openai",
  "bedrock",
  "vertex",
  "custom",
]);

/* --------------------------------------------- models the catalogue does not know */

/** The id of a model on this PC that the catalogue does not list: its engine and the tag that engine serves it by. */
const OWN_PREFIX = "own:";

export const ownModelId = (provider: ProviderId, tag: string): string =>
  `${OWN_PREFIX}${provider}:${tag}`;

export const isOwnModelId = (id: string): boolean => id.startsWith(OWN_PREFIX);

const EMBED_NAME = /embed|(?:^|[-_/])(?:bge|e5|gte|minilm)(?:[-_.]|$)/i;

/**
 * A row for a model an engine on this PC reports and the catalogue does not know (added by the owner, or found online),
 * so it can be loaded, tested, given a job and deleted like every other one. What is not known stays empty.
 */
export function ownModelSpec(input: {
  provider: ProviderId;
  tag: string;
  name?: string | undefined;
  sizeGb?: number | undefined;
  /** The kind the import read from the file (config/model-runners.json `kinds`). */
  kind?: string | undefined;
  origin?: "imported" | "found" | undefined;
}): ModelSpec {
  const { provider, tag } = input;
  const words = tag.replace(/:latest$/, "");
  const sizeGb = Math.max(0, input.sizeGb ?? 0);
  const embedding = input.kind === "embedding" || (!input.kind && EMBED_NAME.test(words)) || false;
  const rerank = input.kind === "rerank" || /rerank/i.test(words);
  const vision = input.kind === "vision";
  return {
    id: ownModelId(provider, tag),
    name: input.name?.trim() || words,
    provider,
    category: rerank
      ? "Reranking"
      : embedding
        ? "Embedding"
        : input.kind === "ear"
          ? "Speech to Text"
          : vision
            ? "Vision"
            : "Chat",
    kind: "local",
    params: /(\d+(?:\.\d+)?)\s*b\b/i.exec(words)?.[0]?.toUpperCase() ?? "",
    quant:
      /(?:^|[-_:.])(q\d(?:_[a-z0-9]+)*|bf16|f16)(?=[-_:.]|$)/i.exec(words)?.[1]?.toUpperCase() ??
      "",
    format:
      provider === "onnx"
        ? "ONNX"
        : provider === "transformers" || provider === "vllm"
          ? "Safetensors"
          : "GGUF",
    sizeGb,
    ctxK: 0,
    vramGb: Math.round(sizeGb * 12) / 10,
    ramGb: Math.round(sizeGb * 12) / 10,
    license: "",
    source: input.origin === "imported" ? "Your own" : "On this PC",
    url: "",
    version: "own",
    caps: vision ? ["stream", "vision"] : ["stream"],
    engineTag: tag,
    origin: input.origin ?? "found",
  };
}

/**
 * The catalogue row of an id: its own, the row that follows a cloud model the vendor shut down, or an own model rebuilt
 * from its id.
 */
export function specById(id: string): ModelSpec | undefined {
  const known = modelById.get(id) ?? modelById.get(replacedCatalogId(id) ?? "");
  if (known || !isOwnModelId(id)) return known;
  const rest = id.slice(OWN_PREFIX.length);
  const cut = rest.indexOf(":");
  if (cut < 1 || cut === rest.length - 1) return undefined;
  return ownModelSpec({ provider: rest.slice(0, cut) as ProviderId, tag: rest.slice(cut + 1) });
}

/** The parts of a live router row needed to tell which catalog entry it is. */
export type RegistryRowRef = {
  id: string;
  modelName?: string | undefined;
  providerModelId?: string | undefined;
  providerId?: string | undefined;
};

/**
 * Is this live router row (`ollama:qwen2.5:1.5b`, `groq:llama-3.3-70b-versatile`)
 * the catalog entry (`qwen2.5-1.5b`, a short UI handle)? The Models page and the
 * router name models differently, so anything that carries a catalog id into the
 * router goes through here.
 */
export function registryRowMatches(spec: ModelSpec, row: RegistryRowRef): boolean {
  if (row.id === spec.id || row.modelName === spec.id) return true;
  const names = [row.modelName, row.providerModelId].filter((n): n is string => Boolean(n));
  if (spec.kind === "local") {
    if (spec.engineTag) {
      const own = spec.engineTag;
      return (
        (!row.providerId || row.providerId === spec.provider) &&
        names.some((name) => tagMatches(name, own))
      );
    }
    const tag = registryTag(spec);
    return tag !== null && names.some((name) => tagMatches(name, tag));
  }
  return row.providerId === spec.provider && names.includes(apiIdFor(spec));
}

/* ------------------------------------------------------- provider API ids */

/**
 * The real id each hosted model is addressed by on its provider's API.
 * The catalog id is a short handle for the UI; providers want their own
 * string, so routing must translate before a request leaves the app.
 */
const API_IDS: Record<string, string> = {
  // A row whose id is already the provider's own string needs no line here.
  "whisper-api": "gpt-transcribe",
  "mistral-large": "mistral-large-latest",
  "codestral-api": "codestral-latest",
  "command-a-plus": "command-a-plus-05-2026",
  "groq-gpt-oss-120b": "openai/gpt-oss-120b",
  "openrouter-auto": "openrouter/auto",
  "together-deepseek-v4.1-flash": "deepseek-ai/DeepSeek-V4.1-Flash",
  // NVIDIA NIM
  "nemotron-3.5-super-vl": "nvidia/nemotron-3.5-super-vl-120b-a12b",
  "nemotron-3.5-lightning": "nvidia/nemotron-3.5-lightning-30b-a3b",
  "nemotron-3-ultra": "nvidia/nemotron-3-ultra-550b-a55b",
  "nvidia-qwen4-35b": "qwen/qwen4-35b-a3b",
  "nvidia-kimi-k3.1-pro": "moonshotai/kimi-k3.1-pro",
  "nvidia-glm-5.3-flash": "z-ai/glm-5.3-flash",
  "nvidia-minimax-m3.1-flash": "minimaxai/minimax-m3.1-flash",
  "nvidia-nemotron-nano-omni": "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
  // Cloudflare Workers AI
  "cloudflare-gpt-oss-120b": "@cf/openai/gpt-oss-120b",
  "cloudflare-gemma-4-26b": "@cf/google/gemma-4-26b-a4b-it",
  "cloudflare-flux-2-klein-4b": "@cf/black-forest-labs/flux-2-klein-4b",
  // Other hosted fleets
  "fireworks-llama3.3-70b": "accounts/fireworks/models/llama-v3p3-70b-instruct",
  "deepinfra-qwen3-235b": "Qwen/Qwen3-235B-A22B-Instruct-2507",
  "cerebras-gpt-oss-120b": "gpt-oss-120b",
  "sambanova-gpt-oss-120b": "gpt-oss-120b",
  "moonshot-kimi-k3.1-pro": "kimi-k3.1-pro",
  "zhipu-glm-4.7-flash": "glm-4.7-flash",
  "zhipu-glm-4.6v-flash": "glm-4.6v-flash",
  "zhipu-glm-5.4": "glm-5.4",
  "zhipu-glm-4.6": "glm-4.6",
  // Hugging Face router (provider-agnostic repo ids)
  "nebius-qwen3-235b": "Qwen/Qwen3-235B-A22B-Instruct-2507",
  "hf-router-qwen3-coder": "Qwen/Qwen3-Coder-480B-A35B-Instruct",
  "hf-router-llama3.3-70b": "meta-llama/Llama-3.3-70B-Instruct",
  "hf-router-deepseek-v3": "deepseek-ai/DeepSeek-V3-0324",
  "hf-router-qwen3-235b": "Qwen/Qwen3-235B-A22B-Instruct-2507",
  "hf-router-gpt-oss-120b": "openai/gpt-oss-120b",
  "hf-router-qwen2.5-vl-72b": "Qwen/Qwen2.5-VL-72B-Instruct",
};

/** The provider-side id for a model — its own `apiId`, the map, then the id. */
export function apiIdFor(model: ModelSpec): string {
  return model.apiId ?? API_IDS[model.id] ?? model.id;
}

/**
 * Every string that can identify one catalog model on the routing side:
 * the provider API id (cloud), the registry tag (Ollama) and the catalog id.
 * The desktop matcher tries them in order, so a pinned model resolves whether
 * it runs locally or on a provider.
 */
export function routeRefs(ids: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (value: string | null | undefined) => {
    if (!value || seen.has(value)) return;
    seen.add(value);
    out.push(value);
  };
  for (const id of ids) {
    const model = modelById.get(id);
    if (!model) {
      // A stored id of a model that was shut down goes first as it is: while the provider still lists it, it answers.
      add(id);
      const next = modelById.get(replacedCatalogId(id) ?? "");
      if (next) add(apiIdFor(next));
      continue;
    }
    if (model.kind === "cloud") add(apiIdFor(model));
    else add(registryTag(model));
    add(id);
  }
  return out;
}
