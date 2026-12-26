// @vitest-environment jsdom
/**
 * Ordinary requests of the owner about the things he keeps with FRIDAY: automations, prompts, packs, his to-do list,
 * channels, collections, rules and projects; typed and spoken, in English, Hinglish and Hindi, with no model within
 * reach. Each group is one talk in its order, over the real sections and the real main-process parts.
 */
import fs from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openChat, type OwnerChat } from "./helpers/owner-chat";

let chat: OwnerChat;
beforeAll(async () => {
  chat = await openChat("friday-sections-");
  fs.writeFileSync(
    chat.file("data", "warranty.txt"),
    "Washing machine warranty ends on 14 March 2028. Dealer: Suresh Traders.",
  );
  fs.writeFileSync(
    chat.file("data", "bijli.txt"),
    "October electricity bill: amount Rs 2,340, last date 12 November.",
  );
}, 90_000);
afterAll(() => chat?.close());

/** One spoken line, as the voice sends it. */
async function speak(line: string): Promise<string> {
  const brain = chat.brain as unknown as {
    send: (line: string, options: unknown) => { accepted: boolean };
    state: { activeRunId: string | null };
  };
  chat.desk.answer = () => 0;
  const sent = brain.send(line, { promptOrigin: "owner-voice", routingSurface: "voice" });
  expect(sent.accepted, line).toBe(true);
  await vi.waitFor(() => expect(brain.state.activeRunId, line).toBeNull(), {
    timeout: 90_000,
    interval: 20,
  });
  return chat.last().text;
}

const NO_ANSWER =
  /No AI model is reachable right now|ai model connected nahi|एआई मॉडल जुड़ा नहीं|That did not work/i;
type Ask = [line: string, reads: RegExp, how?: "spoken"];
const TALKS: Record<string, Ask[]> = {
  automations: [
    ["what can my automations do", /^\d+ automations:/],
    ["which of my automations failed", /^(?:\d+ automations?|No automation|None)/],
    ["har subah 8 baje mujhe aaj ka schedule batao", /08:00[\s\S]*plan for a day/],
    ["haan", /set up and on/],
    ["pause all scheduled workflows", /^Pause the one workflow that starts by itself: /, "spoken"],
    ["no", /nothing was changed/i],
    ["mere saare scheduled workflows band karo", /^Pause the one workflow/, "spoken"],
    ["nahi", /nothing was changed/i],
    ["kal kaun kaun se automation chalenge", /Tomorrow:\n- 08:00/],
    ["when a download finishes tell me its name", /A download is finished: \(its name\)/],
    ["no", /nothing was changed/i],
    ["जब मैं पीसी खोलूँ तो आज के काम बताओ", /When you unlock the PC\.\nThen: List tasks/],
    ["नहीं", /nothing was changed/i],
    ["har hafte sunday ko weekly report ka reminder lagao", /^Tracked: weekly report\./, "spoken"],
    ["automation kaise banau", /Say what should happen and when/],
    ["agla automation kab chalega", /^Next: /, "spoken"],
    ["jab koi nayi PDF downloads me aaye to mujhe batao", /\*\.pdf/],
    ["rehne do", /nothing was changed/i],
    ["open automations", /Automations is /],
  ],
  prompts: [
    ["prompt library me kya kya hai", /^\d+ prompts, 0 of them yours/],
    ["ईमेल लिखने के लिए कोई प्रॉम्प्ट है", /Formal mail/],
    [
      "save this as a prompt called Site update: Write a short site update for {field:site}.",
      /^Saved the prompt “Site update”/,
    ],
    ["Site update prompt ka naam Daily site report rakho", /is called “Daily site report” now/],
    ["undo", /called “Site update” again/],
    ["mere likhe hue prompts dikhao", /^You have 1 of your own:\n- Site update/],
    ["kaunse prompt sabse zyada use hote hain", /not used a prompt yet/, "spoken"],
    ["copy the reply prompt", /clipboard|Copied the words/],
    ["prompts aur skills me kya farak hai", /A prompt is a request you keep/],
    ["mere prompts sunao", /^You have \d+ prompts, 1 of them your own/, "spoken"],
  ],
  packs: [
    ["which pack is good for studying", /^Study: /, "spoken"],
    ["GST ke liye kaunsa pack hai", /Business and GST/],
    ["kaunse pack on hain", /^\d+ packs, none is on/],
    ["what will the travel pack turn on", /^Travel: [\s\S]*Turning it on turns on/],
    ["money pack me kya kya hai", /No pack is called “money”\. Near it: /],
    ["is the developer pack on", /^Developer: [\s\S]*The pack is off/],
    ["पढ़ाई वाला पैक चालू करो", /^The Study pack waits for your yes/],
    ["yes", /The yes for the Study pack is a button/],
    ["study pack band karo", /Its request to be turned on is withdrawn/],
    ["make a pack called Office with PDF Studio", /^Made the pack “Office”/],
    ["office pack ka naam Work rakho", /is called “Work” now/],
    ["delete the work pack", /^Deleted the pack “Work”/, "spoken"],
    ["undo", /“Work” is back/],
  ],
  tasks: [
    ["add buy paint, call plumber and pay rent to my list", /^Added 3 to-dos:/],
    ["mark buy paint done", /^Done: buy paint\./],
    ["undo", /buy paint is open again/],
    ["move call plumber to friday", /^call plumber is due .* 09:00 now\./],
    ["what should I do first today", /^Start with /, "spoken"],
    ["call the electrician tomorrow at 10 am, urgent", /\(tomorrow 10:00\), high priority/],
    ["kal ke kaam kya hain", /call the electrician \(tomorrow 10:00\)/],
    ["electrician wala kaam ho gaya", /^Done: call the electrician\./],
    ["kitne kaam pure hue is hafte", /^You finished 1 task this week/, "spoken"],
    ["paint is waiting for Ravi", /buy paint waits for Ravi now/],
    ["which tasks wait for somebody", /buy paint, waits for Ravi/],
    ["add milk and bread, eggs to my shopping list", /to the list shopping/],
    ["shopping list dikhao", /^shopping, \d to-dos open:/],
    ["call mummy", /Shall I put “call mummy” on your to-do list\?/],
    ["haan", /^On your list: call mummy\./],
    ["delete all done tasks", /^Deleted 1 finished task\./],
    ["kal 11 baje client call hai", /remind you: client call, tomorrow 11:00\?/],
    ["ha", /^On your list: client call \(tomorrow 11:00\)/],
    ["har 2 ghante me paani peene ki yaad dilao", /paani peene \(.*\), every 2 hours/],
    ["meri list saaf karo", /^No finished task is on your list/],
    ["क्या क्या बाकी है", /^\d+ left:/],
  ],
  channels: [
    ["can I talk to you from my phone", /^Yes, through Telegram, Slack, Discord\./],
    ["telegram se kaise jodu", /needs its key once/],
    ["who is paired with me", /^Nobody is paired\./],
    ["phone par approvals bhejo", /^No phone is paired/, "spoken"],
    ["slack ka status", /^Slack is not set up/],
    ["send hi to Ravi on telegram", /cannot write to Ravi/],
    ["who can send me orders from phone", /^Nobody is paired\./],
    ["turn on telegram", /^Telegram is not ready yet/],
    ["slack se message padho", /^Slack is not set up/],
    ["what are my services", /services is connected yet/, "spoken"],
  ],
  collections: [
    ["make a collection of my data folder called House papers", /Added data\. 3 files read\./],
    ["what does House papers say about the washing machine warranty", /14 March 2028/],
    ["House papers me bijli ka bill kitna hai", /2,340/],
    ["which collections do you have", /^You have 1 collection: House papers\./, "spoken"],
    ["add data/warranty.txt to House papers", /^Added warranty\.txt\./],
    ["House papers se warranty ki date batao", /14 March 2028/, "spoken"],
    ["use House papers in chat", /is given to chat/],
    ["मेरे कागज़ात वाले कलेक्शन में वॉरंटी कब तक है", /no collection called कागज़ात/],
    ["delete House papers collection", /Say yes to remove it/],
    ["no", /nothing was changed/i],
  ],
  rules: [
    ["in Excel always give me the formula, make it a rule", /It holds for Excel/],
    ["always answer me in short sentences when I am on voice", /You want this always to apply/],
    ["no", /./],
    ["मेरे अपने नियम दिखाओ", /1 of them your own/],
    ["which rule is first", /^Rule 1 /],
    ["are you following my rules", /1 of them your own/],
    ["rule book kholo", /Your rules are on the Brain page/],
  ],
  projects: [
    ["create a project called Green Heights", /^Made the project Green Heights\./],
    ["Green Heights project kholo", /^Green Heights is in use/, "spoken"],
    ["add a note to Green Heights: slab casting on Monday", /^Noted in Green Heights/],
    ["Green Heights me note karo ki lift ka kaam pending hai", /^Noted in Green Heights/],
    ["what do you know about the Green Heights project", /It holds 2 facts/],
    ["ग्रीन हाइट्स प्रोजेक्ट आर्काइव करो", /^Green Heights is archived/],
    ["list archived projects", /^1 archived project: Green Heights/],
    ["open the Blue Tower project", /no project called Blue Tower/],
    ["delete the Green Heights project", /Say yes to delete it/],
    ["no", /nothing was changed/i],
  ],
};

describe.each(Object.entries(TALKS))("the owner about his %s", (_section, asks) => {
  it.each(asks)(
    "%s",
    async (line, reads, how) => {
      const text = how === "spoken" ? await speak(line) : await chat.say(line);
      expect(text, line).toMatch(reads);
      if (reads.source !== ".") expect(text, line).not.toMatch(NO_ANSWER);
    },
    120_000,
  );
});

describe("an answer given at once", () => {
  it("still names its run, so a page can show what was asked from it", async () => {
    const brain = chat.brain as unknown as {
      send: (line: string, options: unknown) => { accepted: boolean; runId?: string };
      state: { activeRunId: string | null; messages: { runId?: string; text: string }[] };
    };
    for (const line of ["hello", "what is 2 + 2"]) {
      const sent = brain.send(line, { promptOrigin: "typed" });
      expect(sent.runId, line).toBeTruthy();
      await chat.until(() => expect(brain.state.activeRunId).toBeNull());
      const own = brain.state.messages.filter((message) => message.runId === sent.runId);
      expect(own.map((message) => message.text)[0], line).toBe(line);
      expect(own.length, line).toBeGreaterThan(1);
    }
  });
});
