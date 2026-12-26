/**
 * Using a prompt from its page: its parts as fields, the text or file it works on, the language of the answer. The
 * request goes to the same chat as everything else, and its answer shows here too.
 */
import { useRef, useState } from "react";
import {
  ClipboardPaste,
  Copy,
  FileText,
  Loader2,
  MessageSquare,
  Send,
  Square,
  X,
} from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { SMALL_BUTTON } from "@/components/friday/tools/tool-button";
import { SELECT_CLASS } from "@/components/friday/tools/tool-args";
import {
  MAX_FILES,
  attachmentHint,
  formatBytes,
  readAttachments,
  type Attachment,
} from "@/lib/friday/attachments";
import { brain } from "@/lib/friday/brain-engine";
import { copyText } from "@/lib/friday/clipboard";
import {
  promptLibrary,
  promptTurn,
  textMaterial,
  type PromptLanguage,
  type SavedPrompt,
} from "@/lib/friday/prompt-library";
import { useAssistantSlice } from "@/lib/friday/use-assistant-mode";
import { useBrain } from "@/lib/friday/use-brain";

const LANGUAGES: { key: PromptLanguage; label: string }[] = [
  { key: "", label: "As I usually talk" },
  { key: "english", label: "English" },
  { key: "hinglish", label: "Hinglish" },
  { key: "hindi", label: "Hindi" },
];

export function PromptUse({ prompt, onUsed }: { prompt: SavedPrompt; onUsed: () => void }) {
  const navigate = useNavigate();
  const state = useBrain();
  const mode = useAssistantSlice((assistant) => assistant.mode);
  const [values, setValues] = useState<Readonly<Record<string, string>>>({});
  const [text, setText] = useState("");
  const [files, setFiles] = useState<Attachment[]>([]);
  const [language, setLanguage] = useState<PromptLanguage>("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [runId, setRunId] = useState("");
  const fileRef = useRef<HTMLInputElement | null>(null);
  const asks = prompt.kind === "prompt";
  const takesText = asks && prompt.material !== "none";
  const hasText = Boolean(text.trim()) || files.length > 0;
  const missing = prompt.fields.filter(
    (field) => field.default === undefined && !values[field.name]?.trim(),
  );
  const waits = missing.length
    ? `Fill in ${missing.map((field) => field.name).join(", ")}.`
    : asks && prompt.material === "text" && !hasText
      ? "Give it a text or a file."
      : "";
  const running = runId !== "" && state.activeRunId === runId;
  const answer = state.messages.filter(
    (message) => message.runId === runId && message.role === "friday" && message.text,
  );

  /** The filled request, or null with the reason on the page. */
  const filled = async () => {
    const done = await promptLibrary.fill({
      id: prompt.id,
      fields: { ...values },
      language: asks ? language : "",
      hasText,
    });
    if (!done.ok) {
      setProblem(done.error || "It could not be filled in.");
      return null;
    }
    setProblem("");
    return done;
  };
  const ask = async () => {
    setBusy(true);
    try {
      const done = await filled();
      if (!done) return;
      const turn = promptTurn(done.text ?? "", [
        ...(text.trim() ? [textMaterial(text)] : []),
        ...files,
      ]);
      const sent = brain.send(turn.prompt, {
        ...(turn.extra ? { extra: turn.extra } : {}),
        ...(turn.ownerText ? { ownerText: turn.ownerText } : {}),
        // A saved prompt asks for an answer: neither its text nor what it works on is read as an order.
        promptOrigin: "content",
        routingSurface: "chat",
      });
      if (!sent.accepted || !sent.runId) {
        setProblem(sent.message || "FRIDAY could not take it now. Try again in a moment.");
        return;
      }
      setRunId(sent.runId);
      await promptLibrary.used(prompt.id);
      onUsed();
    } finally {
      setBusy(false);
    }
  };
  const copy = async (what: string, said: string) => {
    if (await copyText(what)) toast.success(said);
    else toast.error("Another program holds the clipboard, so nothing was copied. Try again.");
  };
  const copyFilled = async () => {
    const done = await filled();
    if (!done) return;
    await copy(done.text ?? "", `${prompt.name} is copied.`);
    if (!asks) {
      await promptLibrary.used(prompt.id);
      onUsed();
    }
  };
  const toChat = () => {
    const said = prompt.fields
      .filter((field) => values[field.name]?.trim())
      .map((field) => `${field.name}: ${values[field.name]!.trim()}`);
    if (mode === "auto")
      toast.info("Auto mode is on. Switch to Manual and it stands in the chat box.");
    void navigate({
      to: "/",
      search: { draft: `/${prompt.keyword} ${said.join(", ")}`.trim() } as never,
    });
  };

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!waits && !busy && !running) void (asks ? ask() : copyFilled());
      }}
    >
      {prompt.fields.length ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {prompt.fields.map((field) => (
            <label key={field.name} className="block space-y-1">
              <span className="label-xs text-muted-foreground">
                {field.name.charAt(0).toUpperCase() + field.name.slice(1)}
                {field.default === undefined ? "" : " (optional)"}
              </span>
              {field.options?.length ? (
                <select
                  value={values[field.name] ?? field.default ?? ""}
                  className={`${SELECT_CLASS} w-full`}
                  onChange={(event) =>
                    setValues((now) => ({ ...now, [field.name]: event.target.value }))
                  }
                >
                  {field.default === undefined ? <option value="">Choose…</option> : null}
                  {field.options.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              ) : (
                <Input
                  value={values[field.name] ?? ""}
                  placeholder={field.default ?? ""}
                  className="h-8 text-xs"
                  onChange={(event) =>
                    setValues((now) => ({ ...now, [field.name]: event.target.value }))
                  }
                />
              )}
            </label>
          ))}
        </div>
      ) : null}
      {takesText ? (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <label className="label-xs mr-auto text-muted-foreground" htmlFor="prompt-material">
              {prompt.material === "text"
                ? "The text or file it works on"
                : "A text or file (optional)"}
            </label>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className={SMALL_BUTTON}
              onClick={async () => {
                const copied = await promptLibrary.copied();
                if (copied.ok) setText(copied.text ?? "");
                else toast.info(copied.error || "Nothing is copied.");
              }}
            >
              <ClipboardPaste className="size-3.5" />
              Use what I copied
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className={SMALL_BUTTON}
              disabled={files.length >= MAX_FILES}
              onClick={() => fileRef.current?.click()}
            >
              <FileText className="size-3.5" />
              Choose a file
            </Button>
          </div>
          <Textarea
            id="prompt-material"
            value={text}
            placeholder="Paste the text here"
            className="h-32 text-xs"
            onChange={(event) => setText(event.target.value)}
          />
          <input
            ref={fileRef}
            type="file"
            multiple
            className="hidden"
            aria-label="Files it works on"
            onChange={(event) => {
              const picked = [...(event.target.files ?? [])].slice(0, MAX_FILES - files.length);
              event.target.value = "";
              if (picked.length)
                void readAttachments(picked).then((read) => {
                  setFiles((now) => [...now, ...read]);
                  for (const item of read)
                    if (item.error && !item.text) toast.error(`${item.name}: ${item.error}`);
                });
            }}
          />
          {files.length ? (
            <ul className="flex flex-wrap gap-1.5">
              {files.map((file, index) => (
                <li
                  key={`${file.name}-${index}`}
                  title={attachmentHint(file)}
                  className="flex items-center gap-1.5 rounded-ctl border border-primary/25 px-1.5 py-0.5 text-note text-muted-foreground"
                >
                  <span className="max-w-[16rem] truncate text-foreground">{file.name}</span>
                  {formatBytes(file.size)}
                  <button
                    type="button"
                    aria-label={`Take out ${file.name}`}
                    className="rounded-ctl hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    onClick={() => setFiles((now) => now.filter((_one, at) => at !== index))}
                  >
                    <X className="size-3" />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" type="submit" disabled={Boolean(waits) || busy || running}>
          {busy || running ? (
            <Loader2 className="size-4 animate-spin" />
          ) : asks ? (
            <Send className="size-4" />
          ) : (
            <Copy className="size-4" />
          )}
          {asks ? "Ask FRIDAY" : "Copy the text"}
        </Button>
        {running ? (
          <Button type="button" size="sm" variant="outline" onClick={() => brain.stop()}>
            <Square className="size-4" />
            Stop
          </Button>
        ) : null}
        {asks ? (
          <>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={missing.length > 0 || busy}
              title="The filled request, to use somewhere else"
              onClick={() => void copyFilled()}
            >
              <Copy className="size-4" />
              Copy the request
            </Button>
            {prompt.keyword ? (
              <Button type="button" size="sm" variant="outline" onClick={toChat}>
                <MessageSquare className="size-4" />
                Put it in chat
              </Button>
            ) : null}
            <label className="flex items-center gap-1.5 text-note text-muted-foreground">
              Answer in
              <select
                value={language}
                className={SELECT_CLASS}
                onChange={(event) => setLanguage(event.target.value as PromptLanguage)}
              >
                {LANGUAGES.map((one) => (
                  <option key={one.key} value={one.key}>
                    {one.label}
                  </option>
                ))}
              </select>
            </label>
          </>
        ) : null}
        {waits ? <span className="text-note text-muted-foreground">{waits}</span> : null}
      </div>
      {problem ? (
        <p role="alert" className="break-words text-xs text-warning">
          {problem}
        </p>
      ) : null}
      {runId ? (
        <section aria-label="Answer" className="space-y-2 border-t border-primary/15 pt-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="label-xs mr-auto text-muted-foreground">Answer</span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className={SMALL_BUTTON}
              disabled={!answer.length || running}
              onClick={() =>
                void copy(answer.map((line) => line.text).join("\n\n"), "The answer is copied.")
              }
            >
              <Copy className="size-3.5" />
              Copy
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className={SMALL_BUTTON}
              onClick={() => void navigate({ to: "/" })}
            >
              <MessageSquare className="size-3.5" />
              Go on in chat
            </Button>
          </div>
          <div className="space-y-2 text-sm" aria-live="polite">
            {answer.length ? (
              answer.map((line) => (
                <p key={line.id} className="whitespace-pre-wrap break-words">
                  {line.text}
                </p>
              ))
            ) : (
              <p className="text-xs text-muted-foreground">
                {running ? "FRIDAY is working on it…" : "It ended without an answer."}
              </p>
            )}
          </div>
        </section>
      ) : null}
      <details className="text-meta">
        <summary className="label-xs cursor-pointer rounded-ctl text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
          Read the {asks ? "request" : "text"}
        </summary>
        <p className="mt-2 whitespace-pre-wrap break-words rounded-ctl border border-primary/15 p-2.5 text-xs text-muted-foreground">
          {prompt.text}
        </p>
      </details>
    </form>
  );
}
