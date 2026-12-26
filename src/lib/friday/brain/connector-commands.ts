/**
 * What the owner says about his connected services, MCP servers and channels, in English, Hinglish and Hindi, read into
 * one command. Pure: the lists of what exists are handed in. A line that is about something else (a post to a service, a
 * Bluetooth connection, a video channel) gives null, so the rest of FRIDAY gets it.
 */
import type { ChannelId } from "../channels";

export type ServiceName = { id: string; name: string };

export type ConnectorCommand =
  | { kind: "list"; what: "services" | "servers" | "channels" | "ready" }
  | { kind: "about" | "check" | "connect" | "disconnect" | "why"; service: ServiceName }
  /** Work a service would do; answered only while it is not connected. */
  | { kind: "needs"; service: ServiceName }
  | { kind: "history" }
  | { kind: "alone"; service: ServiceName; mode: "read" | "never" }
  | { kind: "channel"; channel: ChannelId; on: boolean }
  | { kind: "channel-about" | "test"; channel: ChannelId }
  | { kind: "pair"; channel?: ChannelId; role: "me" | "guest"; name?: string }
  | { kind: "pair-cancel" }
  /** "Who is paired with you", "can I talk to you from my phone". */
  | { kind: "paired" }
  | { kind: "from-phone" }
  | { kind: "person"; person: string; channel?: ChannelId; act: "remove" | "pause" | "resume" }
  | { kind: "phone"; what: "approvals" | "reminders" | "orders"; on: boolean; channel?: ChannelId }
  | { kind: "say"; person: string; channel: ChannelId; text: string }
  | { kind: "server"; server: ServiceName; act: "on" | "off" | "remove" | "read" | "tools" }
  | { kind: "tool"; server: ServiceName; tool: string; on: boolean }
  | { kind: "server-add"; name: string; command?: string }
  | { kind: "open"; section: "services" | "servers" | "friday" | "channels" | "activity" };

const edge = (source: string) =>
  new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])(?:${source})(?![\\p{L}\\p{M}\\p{N}_])`, "iu");

const CHANNEL_NAMES: Record<ChannelId, string> = {
  telegram: "telegram|टेलीग्राम|टेलिग्राम",
  slack: "slack|स्लैक",
  discord: "discord|डिस्कॉर्ड|डिस्कोर्ड",
};
/** Services whose names are often written in Devanagari. */
const HINDI_NAMES: Record<string, string> = {
  "google-gmail": "जीमेल",
  "google-calendar": "(?:गूगल )?कैलेंडर",
  "google-drive": "गूगल ड्राइव",
  github: "गिटहब",
  notion: "नोशन",
  outlook: "आउटलुक",
  whatsapp: "व्हाट्सएप|व्हाट्सऐप|वॉट्सऐप",
  telegram: CHANNEL_NAMES.telegram,
  slack: CHANNEL_NAMES.slack,
  discord: CHANNEL_NAMES.discord,
};

const SERVICE = edge(
  "connectors?|connections?|integrations?|connected (?:services?|accounts?)|कनेक्टर(?:्स|ों)?|कनेक्शन",
);
const CHANNEL = edge("channels?|चैनल(?:्स|ों)?");
const SERVER = edge("mcp(?: servers?)?|एमसीपी(?: सर्वर(?:्स)?)?");
const PHONE = edge("phone|mobile|फ़ोन|फोन|मोबाइल");

const ON = edge("turn on|switch on|enable|start|chalu|shuru|on (?:kar|kardo|karo|do)|on|चालू|शुरू|ऑन");
const OFF = edge("turn off|switch off|disable|stop|band|off (?:kar|kardo|karo|do)|off|बंद|ऑफ");
const NOT = edge("do(?:n'?t| not)|stop|no|never|mat|na|nahi|band|मत|न|नहीं|बंद");
const LIST = edge(
  "list|show|which|what(?:'s| is| are)?|how many|dikhao|dikha|batao|bata|kaun ?se|kaun|kitne|kya|दिखाओ|दिखा|बताओ|बता|कौन(?: ?से| ?सी| ?सा)?|कितने|क्या",
);
const CONNECT = edge(
  "connect|link|set up|setup|add|jodo|jodu|jodun|jodna|jod do|jod|connect (?:karo|kar do|kardo)|जोड़ो|जोड़ूँ|जोड़ूं|जोड़ना|जोड़|कनेक्ट",
);
const DISCONNECT = edge(
  "disconnect|unlink|log ?out of|sign out of|remove|hata(?:o| do)?|tod(?:o| do)|डिस्कनेक्ट|हटाओ|हटा|तोड़ो",
);
const CHECK = edge("check|recheck|re-check|verify|test|jaanch|jaancho|जाँचो|जांचो|जाँच|जांच|टेस्ट|चेक");
const WHY = edge("why|kyu?n|kyo|क्यों|क्यूं|क्यूँ");
const ALIVE = edge(
  "is|status|connected|working|hai|kya hai|haal|state|how is|juda|chal raha|स्थिति|है|हाल|जुड़ा|चल रहा",
);
const ABILITY = edge("what can|can (?:it|the|my)|kya kar sakta|kya kya|क्या कर सकता|क्या क्या");
const REMOVE = edge(
  "remove|unpair|delete|hata(?:o| do)?|nikal(?:o| do)?|हटाओ|हटा दो|हटा|निकालो|निकाल दो",
);
const PAUSE = edge("pause|mute|rok(?:o| do)?|रोको|रोक दो|पॉज़|पॉज");
const RESUME = edge("resume|unpause|unmute|read again|phir se|wapas|फिर से|वापस");
const PAIR = edge("pair(?:ing)?|jodo|jod do|jod|link|connect|पेयर(?:िंग)?|जोड़ो|जोड़ दो|जोड़");
const HISTORY = edge("history|activity|calls?|did|used|log|kya kiya|इतिहास|क्या किया|गतिविधि");
const OPEN = edge("open|go to|kholo|khol do|खोलो|खोल दो");
const ALONE = edge(
  "without me|by (?:itself|themselves|yourself)|unattended|on (?:its|their|your) own|mere bina|apne aap|bina mujhse|मेरे बिना|अपने आप",
);

const cut = (line: string, ...parts: RegExp[]) =>
  parts
    .reduce((rest, part) => rest.replace(new RegExp(part.source, "giu"), " "), line)
    .replace(
      /(?<![\p{L}\p{M}])(?:please|friday|the|my|a|an|ko|ka|ki|ke|se|par|pe|mein|me|mera|meri|mere|from|on|of|in|to|for|with|person|user|account|do|karo|kar|kardo|को|का|की|के|से|पर|में|मेरा|मेरी|मेरे|करो|कर|दो)(?![\p{L}\p{M}])/giu,
      " ",
    )
    .replace(/[?.!,;:।"“”']/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export const channelIn = (line: string): ChannelId | undefined =>
  (Object.keys(CHANNEL_NAMES) as ChannelId[]).find((id) => edge(CHANNEL_NAMES[id]).test(line));

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The service a line names, the longest name first ("Google Calendar" before "Google"). */
export function serviceIn(line: string, services: readonly ServiceName[]): ServiceName | undefined {
  return [...services]
    .sort((a, b) => b.name.length - a.name.length)
    .find(
      ({ id, name }) =>
        edge(literal(name)).test(line) ||
        (id.length > 3 &&
          edge(literal(id.replace(/^mcp:/, "")).replace(/-/g, "[- ]")).test(line)) ||
        (HINDI_NAMES[id] !== undefined && edge(HINDI_NAMES[id]!).test(line)),
    );
}

/** "tell Asha on telegram: I am late", "telegram par Asha ko bolo ki main late hoon", "टेलीग्राम पर आशा को बोलो कि …" */
function sayIn(line: string, channel: ChannelId): ConnectorCommand | null {
  const name = CHANNEL_NAMES[channel];
  const forms = [
    // "send hi to Ravi on telegram": the words stand before the name.
    new RegExp(
      `^(?:please\\s+)?(?:send|text|message|say)\\s+(?!a message to|(?:the |my )?(?:reminders?|approvals?|orders?)\\b)(?<text>.+?)\\s+to\\s+(?<who>[\\p{L}][\\p{L}\\p{M} .'-]{0,39}?)\\s+(?:on|by|through|via|in)\\s+(?:${name})[.!]?$`,
      "iu",
    ),
    new RegExp(
      `^(?:please\\s+)?(?:tell|message|text|write to|send)\\s+(?:a message to\\s+)?(\\S[^:]*?)\\s+(?:a message\\s+)?(?:on|by|through|via|in)\\s+(?:${name})\\s*(?:[:,]|that|saying)\\s*(\\S[\\s\\S]*)$`,
      "iu",
    ),
    new RegExp(
      `^(?:${name})\\s+(?:par|pe|mein|me|पर|में)\\s+(\\S.*?)\\s+(?:ko|को)\\s+(?:message (?:bhejo|karo|kar do)|bolo|bol do|batao|bata do|likho|kaho|bhejo|संदेश भेजो|मैसेज (?:भेजो|करो)|बोलो|बोल दो|बताओ|बता दो|लिखो|कहो|भेजो)\\s*(?:[:,]|ki|कि)?\\s*(\\S[\\s\\S]*)$`,
      "iu",
    ),
    new RegExp(
      `^(\\S.*?)\\s+(?:ko|को)\\s+(?:${name})\\s+(?:par|pe|पर|में)\\s+(?:message (?:bhejo|karo|kar do)|bolo|bol do|batao|bata do|likho|kaho|bhejo|संदेश भेजो|मैसेज (?:भेजो|करो)|बोलो|बोल दो|बताओ|बता दो|लिखो|कहो|भेजो)\\s*(?:[:,]|ki|कि)?\\s*(\\S[\\s\\S]*)$`,
      "iu",
    ),
  ];
  for (const form of forms) {
    const found = form.exec(line);
    if (found)
      return {
        kind: "say",
        person: (found.groups?.["who"] ?? found[1]!).trim(),
        channel,
        text: (found.groups?.["text"] ?? found[2]!).trim(),
      };
  }
  return null;
}

export function parseConnectorCommand(
  raw: string,
  known: { services: readonly ServiceName[]; people: readonly string[] },
): ConnectorCommand | null {
  const line = String(raw ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!line || line.length > 1500) return null;
  const channel = channelIn(line);
  if (channel) {
    const say = sayIn(line, channel);
    if (say) return say;
  }
  // Anything longer than an order is a text that happens to name a service.
  if (line.length > 240) return null;

  const servers = known.services.filter((row) => row.id.startsWith("mcp:"));
  const services = known.services.filter((row) => !row.id.startsWith("mcp:"));
  const at = channel ? { channel } : {};

  if (
    /(?<!\p{L})(?:cancel|raddh?|रद्द)(?!\p{L})/iu.test(line) &&
    edge("pairing|pair code|पेयरिंग").test(line)
  )
    return { kind: "pair-cancel" };

  if (
    PHONE.test(line) &&
    edge("who|kaun|कौन").test(line) &&
    edge(
      "orders?|commands?|write to you|message you|talk to you|hukum|order de|baat kar|बात कर",
    ).test(line)
  )
    return { kind: "paired" };

  // Approvals, reminders and orders on the phone.
  if (channel || (PHONE.test(line) && edge("phone|mobile|फ़ोन|फोन|मोबाइल").test(line))) {
    const what = edge("reminders?|yaad|yaad ?dahani|रिमाइंडर|याद").test(line)
      ? ("reminders" as const)
      : edge("approvals?|manzoori|permission|अप्रूवल|मंज़ूरी|मंजूरी").test(line)
        ? ("approvals" as const)
        : edge("orders?|commands?|hukum|हुक्म|आदेश|ऑर्डर").test(line)
          ? ("orders" as const)
          : null;
    const verb = edge(
      "send|get|give|allow|take|accept|want|bhejo|bhej|do|lo|aane|chahiye|mat|भेजो|दो|लो|मत|चाहिए",
    );
    if (what && (ON.test(line) || OFF.test(line) || verb.test(line)) && !WHY.test(line))
      return { kind: "phone", what, on: !(OFF.test(line) || NOT.test(line)), ...at };
  }

  const person = known.people.find((name) => edge(literal(name)).test(line));
  if (person && (channel || CHANNEL.test(line) || PHONE.test(line) || edge("unpair").test(line))) {
    if (RESUME.test(line)) return { kind: "person", person, act: "resume", ...at };
    if (REMOVE.test(line)) return { kind: "person", person, act: "remove", ...at };
    if (PAUSE.test(line)) return { kind: "person", person, act: "pause", ...at };
  }

  // "pair my phone with telegram", "telegram pe mera phone jodo", "pair Asha on telegram"
  if (
    PAIR.test(line) &&
    (channel
      ? PHONE.test(line) || edge("pair(?:ing)?|पेयर(?:िंग)?").test(line)
      : PHONE.test(line) && edge("channel|pair(?:ing)?|पेयर(?:िंग)?|चैनल").test(line))
  ) {
    if (edge("bluetooth|headphones?|earbuds|ब्लूटूथ").test(line)) return null;
    const rest = cut(
      line,
      PAIR,
      PHONE,
      CHANNEL,
      edge(Object.values(CHANNEL_NAMES).join("|")),
      edge("new|code|naya|नया|कोड|make|give|me|mujhe|मुझे"),
    );
    const guest = rest.length > 1 && rest.length < 40 && !edge("i|mine|apna|अपना").test(rest);
    return { kind: "pair", role: guest ? "guest" : "me", ...(guest ? { name: rest } : {}), ...at };
  }

  if (
    !SERVICE.test(line) &&
    !SERVER.test(line) &&
    !edge("bluetooth|headphones?|earbuds|ब्लूटूथ").test(line) &&
    ((edge("who|which phones?|kaun|kis ?ka|kiska|कौन|किसका").test(line) &&
      edge("paired|pair hai|jud[aei]|connected (?:to|with) you|जुड़ा|जुड़े|पेयर").test(line)) ||
      /^(?:is|are) (?:my phone|anyone|anybody|any phones?) paired/iu.test(line)) &&
    !channel
  )
    return { kind: "paired" };
  if (
    PHONE.test(line) &&
    edge(
      "talk to you|chat with you|message you|write to you|reach you|use you|tumse baat|aapse baat|baat kar sakt[ae]|तुमसे बात|आपसे बात|बात कर सकता",
    ).test(line)
  )
    return { kind: "from-phone" };

  // "My phone" alone: the ways a phone reaches FRIDAY are said, a Bluetooth phone is the Devices page's.
  if (
    /^(?:(?:mera|mere|my|apna|मेरा|मेरे|अपना) (?:phone|mobile|फ़ोन|फोन|मोबाइल) (?:ko |को )?(?:jodo|jod do|connect karo|link karo|जोड़ो|जोड़ दो|कनेक्ट करो)|(?:pair|connect|link) my (?:phone|mobile))[\s.!।]*$/iu.test(
      line.normalize("NFC"),
    )
  )
    return { kind: "from-phone" };

  // MCP servers.
  if (SERVER.test(line)) {
    const own =
      /^(?:please\s+)?(?:add|create|make)\s+(?:an?\s+)?(?:new\s+)?mcp server\s+(?:called|named|with the name)\s+(\S.*?)\s+(?:with|that runs|using)(?:\s+the)?(?:\s+command)?\s*[:=]?\s+(\S.+)$/iu.exec(
        line,
      );
    if (own) return { kind: "server-add", name: own[1]!, command: own[2]! };
    const server = serviceIn(line, servers);
    if (server) {
      const tool = /(?:tool|टूल)\s+([\w.-]+)|([\w.-]+)\s+(?:tool|टूल)(?!s)/iu.exec(
        line.replace(new RegExp(literal(server.name), "giu"), " "),
      );
      const toolName = tool?.[1] ?? tool?.[2] ?? "";
      const isTool =
        toolName &&
        !ON.test(toolName) &&
        !OFF.test(toolName) &&
        !/^(?:the|its|a|which|what|of)$/i.test(toolName);
      if (isTool && (OFF.test(line) || ON.test(line)))
        return { kind: "tool", server, tool: toolName, on: !OFF.test(line) };
      const act = REMOVE.test(line)
        ? "remove"
        : edge("read|refresh|reload|again|phir se|dobara|दोबारा|फिर से").test(line)
          ? "read"
          : OFF.test(line)
            ? "off"
            : ON.test(line)
              ? "on"
              : "tools";
      return { kind: "server", server, act };
    }
    if (
      edge("ready|can i add|available|suggest|add kar sakt[ae]|kaun ?se add|तैयार|सुझाओ").test(
        line,
      ) &&
      LIST.test(line)
    )
      return { kind: "list", what: "ready" };
    if (CONNECT.test(line) && !LIST.test(line)) {
      const name = cut(line, SERVER, CONNECT, edge("server|new|naya|नया|सर्वर"));
      return name ? { kind: "server-add", name } : { kind: "list", what: "ready" };
    }
    if (edge("friday as|programs?|clients?|cursor").test(line) && OPEN.test(line))
      return { kind: "open", section: "friday" };
    if (LIST.test(line)) return { kind: "list", what: "servers" };
    if (OPEN.test(line)) return { kind: "open", section: "servers" };
    return null;
  }

  // "Turn on telegram", "stop answering on telegram": the channel, nothing beside it.
  if (channel && !CHANNEL.test(line)) {
    const rest = cut(
      line,
      ON,
      OFF,
      edge(CHANNEL_NAMES[channel]),
      edge("answer(?:ing)?|reply(?:ing)?|listening|reading|messages?|there|jawab|dena|जवाब|देना"),
    );
    if (rest.length < 2 && (OFF.test(line) || ON.test(line)))
      return { kind: "channel", channel, on: !OFF.test(line) };
  }

  // Channels.
  if (channel && CHANNEL.test(line)) {
    if (CHECK.test(line) && !OFF.test(line)) return { kind: "test", channel };
    if (OFF.test(line)) return { kind: "channel", channel, on: false };
    if (ON.test(line) && !edge("is|kya|क्या|hai kya").test(line))
      return { kind: "channel", channel, on: true };
    return { kind: "channel-about", channel };
  }
  if (channel && edge("who|kaun|कौन").test(line) && edge("paired|juda|jude|जुड़ा|जुड़े").test(line))
    return { kind: "channel-about", channel };
  // "channels" alone may be a video or a TV: FRIDAY's own are asked for with a word of hers.
  if (CHANNEL.test(line) && !channel) {
    if (
      edge("your|friday|talk|baat|phone|paired|on|chalu|kitne|तुम्हारे|बात|चालू").test(line) ||
      /^(?:show|list|open)?\s*(?:my |mere |मेरे |सारे )?(?:channels?|चैनल(?:्स)?)\s*(?:dikhao|kholo|दिखाओ|खोलो)?[?.!]?$/iu.test(
        line,
      )
    ) {
      if (edge("youtube|tv|video|यूट्यूब|टीवी").test(line)) return null;
      return OPEN.test(line)
        ? { kind: "open", section: "channels" }
        : LIST.test(line) || /^(?:my |mere )?channels?[?.!]?$/iu.test(line)
          ? { kind: "list", what: "channels" }
          : null;
    }
    return null;
  }

  const service = serviceIn(line, services);
  if (service) {
    const about = SERVICE.test(line);
    if (ALONE.test(line))
      return { kind: "alone", service, mode: NOT.test(line) || OFF.test(line) ? "never" : "read" };
    if (edge("disconnect|unlink|डिस्कनेक्ट").test(line) || (about && DISCONNECT.test(line)))
      return { kind: "disconnect", service };
    if (WHY.test(line) && (about || edge("fail(?:ed)?|connected|juda|chala|चला|जुड़ा").test(line)))
      return { kind: "why", service };
    if (CHECK.test(line) && (about || edge("connected|connection|कनेक्शन").test(line)))
      return { kind: "check", service };
    if (ABILITY.test(line) && about) return { kind: "about", service };
    if (
      edge("connected|juda|जुड़ा|status|haal|स्थिति|हाल").test(line) &&
      (ALIVE.test(line) || edge("ka|का|status").test(line)) &&
      line.length < 60
    )
      return { kind: "about", service };
    const rest = cut(
      line,
      SERVICE,
      CONNECT,
      edge(literal(service.name)),
      edge(HINDI_NAMES[service.id] ?? "(?!)"),
      edge(
        "how (?:do|can|to)|i|with you|friday|kaise|kese|main|mai|hai|hoga|hota|chahiye|so|can|write|talk|chat|you|there|कैसे|मैं|है|होगा",
      ),
    );
    // "connect telegram", nothing else beside it.
    if (CONNECT.test(line) && rest.length < 4 && !edge("add").test(line))
      return { kind: "connect", service };
    if (about && (ALIVE.test(line) || LIST.test(line))) return { kind: "about", service };
    // "Slack se message padho": work for the service itself, which first has to be connected.
    if (
      line.length < 90 &&
      edge("messages?|mails?|emails?|posts?|dms?|मैसेज|मेल|ईमेल").test(line) &&
      edge("padho|padh|read|show|dikhao|check|get|latest|new|naye|पढ़ो|दिखाओ").test(line)
    )
      return { kind: "needs", service };
    return null;
  }

  if (/^(?:(?:what|which) are|show(?: me)?|list) (?:my|your|the) services[\s?.!]*$/iu.test(line))
    return { kind: "list", what: "services" };
  if (SERVICE.test(line) && !edge("internet|network|wifi|wi-fi|वाईफाई").test(line)) {
    if (HISTORY.test(line)) return { kind: "history" };
    if (OPEN.test(line)) return { kind: "open", section: "services" };
    if (
      edge("connectors?|integrations?|connected (?:services?|accounts?)|कनेक्टर(?:्स|ों)?").test(
        line,
      ) &&
      LIST.test(line)
    )
      return { kind: "list", what: "services" };
  }
  return null;
}
