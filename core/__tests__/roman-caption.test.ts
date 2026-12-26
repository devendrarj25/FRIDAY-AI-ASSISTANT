/**
 * What she says is Devanagari Hindi with English words in Latin, because the voice reads it right; what the owner reads is
 * Roman Hinglish in his spelling. The conversion is word by word, so a caption timed by word number stays in step.
 */
import { describe, expect, it } from "vitest";
import {
  captionText,
  captionWords,
  cleanCaptionScript,
  devanagariShare,
  romanCaption,
  romanCaptionWord,
  romanChatText,
} from "../../src/lib/friday/voice-engine/roman-caption";

/** Devanagari and the way he types it: the shared tables, his own spellings and the letter rules together. */
const WORDS = `
मैं main|में me|है hai|हैं hain|हूँ hoon|हूं hoon|हो ho|था tha|थी thi|थे the|हाँ haan|हां haan|नहीं nahi|जी ji|ये ye|यह ye|वो wo|वह wo|क्या kya|क्यों kyun
कैसे kaise|कैसी kaisi|कौन kaun|कहाँ kahan|यहाँ yahan|वहाँ wahan|कब kab|अब ab|तब tab|जब jab|आप aap|आपका aapka|आपको aapko|तुम tum|हम hum|मेरा mera|मेरी meri|मुझे mujhe
हमारा hamara|कोई koi|कुछ kuch|सब sab|और aur|या ya|लेकिन lekin|मगर magar|फिर phir|तो to|भी bhi|ही hi|से se|को ko|का ka|की ki|के ke|ने ne|पर par
अरे arre|चलो chalo|बताओ batao|सुनो suno|देखो dekho|आओ aao|जाओ jao|रुको ruko|करो karo|करना karna|करूँगी karungi|जाऊँगी jaungi|रही rahi|रहा raha|रहे rahe|गया gaya|गई gayi|गए gaye
हुआ hua|हुई hui|आया aaya|आई aayi|दिया diya|लिया liya|किया kiya|होगा hoga|होगी hogi|सकती sakti|सकता sakta|चाहिए chahiye|कीजिए kijiye|दीजिए dijiye|लीजिए lijiye|बनाया banaya|जाएगा jayega
अच्छा accha|अच्छी acchi|ठीक theek|सही sahi|बहुत bahut|थोड़ा thoda|ज़्यादा zyada|ज्यादा zyada|जल्दी jaldi|धीरे dheere|आसान aasaan|मुश्किल mushkil|नया naya|पुराना purana|बड़ा bada|छोटा chhota
आज aaj|कल kal|परसों parso|सुबह subah|शाम shaam|रात raat|दिन din|महीना mahina|साल saal|समय samay|मौसम mausam|बारिश baarish|गर्मी garmi|सर्दी sardi|पानी paani|खाना khana|चाय chai
घर ghar|काम kaam|नाम naam|बात baat|साथ saath|दोस्त dost|भाई bhai|बहन behen|माँ maa|परिवार parivaar|बच्चा baccha|लड़का ladka|लड़की ladki|दुनिया duniya|गाँव gaon|किताब kitaab
मतलब matlab|समझना samajhna|निकलना nikalna|बदलना badalna|पढ़ाई padhai|कमरा kamra|सड़क sadak|दूध doodh|चीज़ cheez|इंतज़ार intezaar|ज़रूर zaroor|शायद shayad|बिल्कुल bilkul|वैसे waise
एक ek|दो do|तीन teen|चार chaar|पाँच paanch|सात saat|आठ aath|दस das|सौ sau|पूरा poora|दूसरा doosra|ऊपर upar|नीचे neeche|नमस्ते namaste|शुक्रिया shukriya|धन्यवाद dhanyavaad
जानकारी jaankari|विश्वास vishwaas|तापमान taapmaan|मित्र mitra|पत्थर patthar|इच्छा ichha|महत्व mahatva|ज्ञान gyaan|राष्ट्र rashtra|वाला wala|शुरू shuru|कहानियाँ kahaniyan
प्रोजेक्ट project|मीटिंग meeting|फ़ाइल file|फाइल file|स्क्रीन screen|वीडियो video|कंप्यूटर computer|टाइमर timer|ओपन open|न्यूज़ news|कंपनी company
`
  .split(/[|\n]/)
  .map((row) => row.trim().split(" "))
  .filter((row): row is [string, string] => row.length === 2);

describe("words the way he types them", () => {
  it("writes the common Hindi words in his spelling", () => {
    expect(WORDS.length).toBeGreaterThan(190);
    const wrong = WORDS.filter(([deva, roman]) => romanCaptionWord(deva) !== roman).map(
      ([deva, roman]) => `${deva}: ${romanCaptionWord(deva)}, wanted ${roman}`,
    );
    expect(wrong).toEqual([]);
  });

  it("reads one word in every way it can be stored", () => {
    // the nukta as its own letter or in one, and chandrabindu written as anusvara
    expect(romanCaptionWord("ज़रूर")).toBe(romanCaptionWord("ज़रूर".normalize("NFC")));
    expect(romanCaptionWord("पाँच")).toBe(romanCaptionWord("पांच"));
  });

  it("voice B's own sentence reads like a line he would type", () => {
    expect(
      romanCaption(
        "अरे, आप आ गए! मैं कब से wait कर रही थी। चलो जल्दी बताओ, आज का क्या plan है? वैसे एक good news है, आपका project पूरा हो गया, और एक भी error नहीं आई!",
      ),
    ).toBe(
      "Arre, aap aa gaye! Main kab se wait kar rahi thi. Chalo jaldi batao, aaj ka kya plan hai? Waise ek good news hai, aapka project poora ho gaya, aur ek bhi error nahi aayi!",
    );
  });
});

describe("the words and their order never change", () => {
  const lines = [
    "हाँ, हो गया। अब next step देखते हैं।",
    "  दो   spaces  और\tटैब ",
    "मैंने README.md खोल दी है (पूरी) और 2.5 GB बाकी है।",
    "क्या? — नहीं… ठीक है",
    "ऋषि ने ॐ लिखा ॥",
  ];

  it("gives word i of the caption for word i of the answer", () => {
    for (const line of lines) {
      const words = line.trim().split(/\s+/);
      const shown = captionWords(words);
      expect(shown).toHaveLength(words.length);
      expect(shown.join(" ")).toBe(captionText(words.join(" ")));
      // The space between the words is the same too.
      expect(romanCaption(line).replace(/\S+/g, "x")).toBe(line.replace(/\S+/g, "x"));
    }
  });

  it("no Devanagari letter is left, whatever the word", () => {
    for (const line of lines) expect(romanCaption(line)).not.toMatch(/[\u0900-\u097F]/);
  });

  it("Latin words, digits and links pass through untouched", () => {
    for (const same of [
      "next",
      "iPhone",
      "2.5",
      "https://example.com/a?b=1",
      "C:\\FRIDAY",
      "",
      "😊",
    ])
      expect(romanCaptionWord(same)).toBe(same);
    expect(romanCaption("१२:३० बजे")).toBe("12:30 baje");
  });

  it("Devanagari stays when he chose it, and any other stored word means Roman", () => {
    expect(captionText("ठीक है", "devanagari")).toBe("ठीक है");
    expect(captionWords(["ठीक", "है"], "devanagari")).toEqual(["ठीक", "है"]);
    expect(cleanCaptionScript("devanagari")).toBe("devanagari");
    for (const other of [undefined, null, "roman", "x", 3])
      expect(cleanCaptionScript(other)).toBe("roman");
  });
});

describe("a chat answer a model wrote in Devanagari", () => {
  it("turns Roman outside code and links, also while it is still arriving", () => {
    const answer = "फ़ाइल यह है:\n\n- `कोड` देखो\n\n```\nprint('नमस्ते')\n```\nठीक है?";
    const shown = romanChatText(answer);
    expect(shown).toContain("File ye hai:");
    expect(shown).toContain("- `कोड` dekho");
    expect(shown).toContain("print('नमस्ते')");
    expect(shown).toContain("Theek hai?");
    // An open block at the end of a half-streamed answer is code already.
    expect(romanChatText("देखो\n```\nनमस्ते")).toBe("Dekho\n```\nनमस्ते");
  });

  it("the share of Devanagari tells an answer in Hindi from one that quotes a word", () => {
    expect(devanagariShare("हाँ, हो गया। अब next step देखते हैं।")).toBeGreaterThan(0.5);
    expect(
      devanagariShare('The word "नमस्ते" is a greeting that people use every day.'),
    ).toBeLessThan(0.3);
    expect(devanagariShare("123 !")).toBe(0);
  });
});
