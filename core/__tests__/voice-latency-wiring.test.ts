import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  recordTurnBudget,
  stampEndpoint,
  voiceBudgetLine,
} from "../../src/lib/friday/assistant-mode";
import {
  finishReplyClock,
  LatencyMonitor,
  LiveStageClock,
  StageClock,
  TurnClocks,
  UNSTAMPED_STAGES,
  VOICE_STAGES,
} from "../../src/lib/friday/voice-engine/latency-monitor";
import { SoakRecorder } from "../../src/lib/friday/voice-engine/soak-recorder";

/** A fixed-clock turn: speech 0..1000, endpoint hold 400, first sound 700 ms after the speech end. */
function turn(firstSoundAt: number, monitor: LatencyMonitor) {
  const clock = new StageClock(() => 0);
  clock.mark("micSpeechStart", 0);
  stampEndpoint(clock, 400, 1000);
  clock.mark("sttFinalReceived", 1200);
  clock.mark("brainRequestStarted", 1210);
  clock.mark("brainFirstToken", 1300);
  clock.mark("ttsRequestStarted", 1350);
  clock.mark("ttsFirstAudioReceived", 1500);
  clock.mark("playbackFirstSample", firstSoundAt);
  return { clock, recorded: recordTurnBudget(clock, monitor) };
}

describe("voice latency budget wiring", () => {
  it("a simulated turn stamps the endpoint and ends with a recorded budget turn", () => {
    const monitor = new LatencyMonitor();
    const { clock, recorded } = turn(1600, monitor);
    expect(recorded).toBe(true);
    expect(clock.at("micSpeechEnd")).toBe(600);
    expect(clock.at("endpointConfirmed")).toBe(1000);
    const v = monitor.budgetVerdict();
    expect(v.turns).toBe(1);
    expect(v.firstSound?.p50).toBe(1000);
    expect(v.stages.eou?.p50).toBe(400);
    expect(v.stages.finalAsr?.p50).toBe(200);
    expect(v.stages.llmFirstToken?.p50).toBe(90);
    expect(v.stages.ttsFirstByte?.p50).toBe(150);
  });

  it("a turn with no first sound records nothing, and the speech end never precedes the speech start", () => {
    const monitor = new LatencyMonitor();
    const clock = new StageClock(() => 0);
    clock.mark("micSpeechStart", 500);
    stampEndpoint(clock, 5000, 900);
    expect(clock.at("micSpeechEnd")).toBe(500);
    expect(recordTurnBudget(clock, monitor)).toBe(false);
    expect(monitor.budgetVerdict().verdict).toBe("unmeasured");
  });

  it("the diagnostics row reads unmeasured, within, slow end and over honestly", () => {
    const monitor = new LatencyMonitor();
    expect(voiceBudgetLine(monitor)).toBe("no voice turn measured yet");
    turn(1300, monitor); // first sound 700 ms after speech end
    expect(voiceBudgetLine(monitor)).toMatch(/within budget, biggest stage/);
    expect(voiceBudgetLine(monitor)).toMatch(/700 ms typical, 700 ms slow end/);
    const slow = new LatencyMonitor();
    for (let i = 0; i < 4; i++) turn(1300, slow);
    turn(3000, slow);
    expect(voiceBudgetLine(slow)).toMatch(/slow end is over budget/);
    const over = new LatencyMonitor();
    turn(3000, over);
    expect(voiceBudgetLine(over)).toMatch(/, over budget, biggest stage/);
  });

  it("assistant mode stamps at the existing mic and playback events and the row is in the diagnostics", () => {
    const mode = readFileSync("src/lib/friday/assistant-mode.ts", "utf8");
    // The endpoint lands on the clip's own hearing clock, which then waits in recognition.
    expect(mode).toMatch(
      /listening === "thinking"\)\s*stampEndpoint\(this\.hearingStages\.listening, this\.endpointHoldMs\(\)\);\s*if \(listening === "thinking"\) this\.hearingStages\.sent\(\)\.mark\("sttAudioFirstSent"\);/,
    );
    // The first sound is the first sample really playing (onFirstSample), never the clip in hand (onStart).
    expect(mode).toMatch(
      /onFirstSample: \(\) => \{[\s\S]*?mark\("playbackFirstSample"\);\s*if \(!this\.budgetRecorded\) this\.budgetRecorded = recordTurnBudget[\s\S]*?markTurnStage\("spoken", true, "", this\.spokenDetail\(\), Date\.now\(\), turnId\)/,
    );
    const onStart =
      /onStart: \(\) => \{\s*if \(gen !== this\.speechGen\) return;[\s\S]*?\n {6}\},/.exec(
        mode,
      )?.[0] ?? "";
    expect(onStart).toContain("pauseForSpeech");
    expect(onStart).not.toContain("playbackFirstSample");
    const ui = readFileSync("src/components/friday/VoiceDiagnostics.tsx", "utf8");
    expect(ui).toContain("Voice latency budget");
    expect(ui).toContain("voiceBudgetLine()");
  });

  it("the true first brain token is stamped where the answer first appears, never in speak()", () => {
    const mode = readFileSync("src/lib/friday/assistant-mode.ts", "utf8");
    const speak =
      /private speak\(text: string, meta: SpeakMeta = \{\}\) \{[\s\S]*?\n {2}\}\n/.exec(
        mode,
      )?.[0] ?? "";
    expect(speak).toContain("tokenAt");
    expect(speak).not.toContain('mark("brainFirstToken")');
    expect(mode).toMatch(/if \(live\?\.answer\) \{\s*this\.turnStages\.mark\("brainFirstToken"\);/);
    expect(mode).toMatch(
      /this\.stampFirstClause\(\);\s*const before = text\.slice\(0, this\.voicedChars\);\s*this\.voicedChars \+= chunk\.consumed/,
    );
    // the one place that stamps the first clause also learns its time from the confirmed end of the sentence
    expect(mode).toMatch(
      /private stampFirstClause\(\) \{\s*this\.turnStages\.mark\("firstClauseReady"\);[\s\S]*?recordFirstClause\(/,
    );
    expect(mode).toMatch(/this\.narrator\.begin\(\);\s*this\.turnStages\.mark\("ackArmed"\)/);
    // The acknowledgement's own first sample is stamped as ackAudible, spends a narrator line, and is never the
    // answer's first sound (playbackFirstSample stays in playSpoken's onStart only).
    expect(mode).toMatch(
      /this\.turnStages\.mark\("ackAudible"\);\s*this\.ackSaid \+= 1;[\s\S]*?this\.narrator\.spend\(\)/,
    );
    const playAck = /private async playAck\([\s\S]*?\n {2}\}\n/.exec(mode)?.[0] ?? "";
    expect(playAck).toContain('mark("ackAudible")');
    expect(playAck).not.toContain("playbackFirstSample");
  });

  it("every voice stage is stamped at a source site or listed as not yet used, and the list stays honest", () => {
    const dir = "src/lib/friday";
    const files = [
      "assistant-mode.ts",
      ...["sarvam-realtime-stt.ts", "sarvam-streaming-tts.ts", "latency-monitor.ts"].map((f) =>
        join("voice-engine", f),
      ),
    ];
    const source = files.map((f) => readFileSync(join(dir, f), "utf8")).join("\n");
    for (const stage of VOICE_STAGES) {
      const stamped = new RegExp(`mark\\(\\s*"${stage}"`).test(source);
      const unused = (UNSTAMPED_STAGES as readonly string[]).includes(stage);
      expect(stamped !== unused, `${stage}: stamped=${stamped} unused=${unused}`).toBe(true);
    }
  });

  it("the diagnostics show the new figures and the stages nothing stamps", () => {
    const ui = readFileSync("src/components/friday/VoiceDiagnostics.tsx", "utf8");
    for (const metric of [
      "finalToFirstAudible",
      "endToFirstAudible",
      "brainTokenToFirstAudible",
      "firstClauseToFirstAudible",
      "wakeToFirstSound",
    ])
      expect(ui).toContain(`figureLine("${metric}")`);
    // The two figures behind an owner switch are told whether the switch is on.
    expect(ui).toMatch(/figureLine\("eagerOverlap", voiceLatency, \{\s*eagerTurn: preferences/);
    expect(ui).toMatch(
      /figureLine\("ackArmedToAudible", voiceLatency, \{\s*instantAck: preferences/,
    );
    expect(ui).toContain("unstampedStagesLine()");
    expect(ui).toContain("speech end is an estimate");
    expect(ui).toContain("Voice latency budget (speech end to first sound)");
  });
});

/** A reply clock in the shape assistant mode leaves it: a clip heard, sent, transcribed and accepted. */
function heardTurn(clocks: TurnClocks, start: number, endAt: number, finalAt: number): StageClock {
  clocks.speechStart(start);
  stampEndpoint(clocks.listening, 400, endAt);
  clocks.sent().mark("sttAudioFirstSent", endAt);
  clocks.heard().mark("sttFinalReceived", finalAt);
  const reply = clocks.take();
  if (!reply) throw new Error("no clock taken");
  return reply;
}

describe("a reply in flight keeps its own clock (the owner's PC: 21 empty drops, 19 ambient lines, 4.6 s replies)", () => {
  it("a noise onset between the endpoint and the first sample no longer wipes the budget", () => {
    const monitor = new LatencyMonitor();
    const clocks = new TurnClocks(() => 0);
    clocks.speechStart(0);
    stampEndpoint(clocks.listening, 400, 1000);
    clocks.sent().mark("sttAudioFirstSent", 1000);
    // Noise starts while the clip is in recognition, and again while the reply is being made.
    clocks.speechStart(1300);
    clocks.heard().mark("sttFinalReceived", 2700);
    const reply = clocks.take();
    expect(reply?.at("micSpeechEnd")).toBe(600);
    clocks.speechStart(3000);
    reply?.mark("brainRequestStarted", 2710);
    reply?.mark("brainFirstToken", 3900);
    reply?.mark("ttsRequestStarted", 4000);
    reply?.mark("ttsFirstAudioReceived", 4800);
    reply?.mark("audioFirstDecoded", 4800);
    reply?.mark("playbackFirstSample", 4920);
    expect(recordTurnBudget(reply as StageClock, monitor)).toBe(true);
    expect(monitor.budgetVerdict().firstSound?.p50).toBe(4320);
    expect(reply?.durations()).toMatchObject({
      sttFinal: 1700,
      ttsDecode: 0,
      finalToFirstAudible: 2220,
      endToFirstAudible: 4320,
    });
    // The noise onset only started a new listening clock.
    expect(clocks.listening.at("micSpeechStart")).toBe(3000);
    expect(clocks.listening.at("micSpeechEnd")).toBeNull();
  });

  it("an ambient transcript in between is never taken, and the next accepted clip is its own", () => {
    const clocks = new TurnClocks(() => 0);
    const reply = heardTurn(clocks, 0, 1000, 2000);
    // An ambient line: heard, sent and transcribed, then routed ✗ (nothing takes it).
    clocks.speechStart(2500);
    stampEndpoint(clocks.listening, 400, 3500);
    clocks.sent();
    clocks.heard().mark("sttFinalReceived", 4000);
    reply.mark("playbackFirstSample", 4600);
    expect(reply.budgetTurn().firstSound).toBe(4000);
    // The next accepted turn replaces the ambient clip, which never reached the reply clock.
    const next = heardTurn(clocks, 6000, 7000, 7500);
    expect(next.at("micSpeechStart")).toBe(6000);
    expect(next).not.toBe(reply);
  });

  it("a routed ✓ with nothing waiting changes nothing, and a typed turn gets a clean clock", () => {
    const clocks = new TurnClocks(() => 0);
    expect(clocks.take()).toBeNull();
    const fresh = clocks.take(true);
    expect(fresh?.at("micSpeechStart")).toBeNull();
    // A streaming ear that finished before the clip was handed over is taken too.
    clocks.speechStart(10);
    clocks.listening.mark("sttFinalReceived", 50);
    expect(clocks.take()?.at("micSpeechStart")).toBe(10);
  });

  it("a typed or queued turn never inherits a dropped clip's stale speech end", () => {
    const clocks = new TurnClocks(() => 0);
    // An empty or ambient clip: sent to recognition, its transcript dropped before the final was stamped.
    clocks.speechStart(0);
    stampEndpoint(clocks.listening, 400, 1000);
    clocks.sent();
    const typed = clocks.take(true);
    expect(typed?.at("micSpeechEnd")).toBeNull();
    expect(typed?.at("micSpeechStart")).toBeNull();
    // The dropped clip is gone: a routed ✓ that follows has nothing stale to take either.
    expect(clocks.take()).toBeNull();
    // An accepted clip (its final stamped) is still taken by a fresh take, as the voice turn's own clock.
    clocks.speechStart(2000);
    stampEndpoint(clocks.listening, 400, 3000);
    clocks.sent().mark("sttAudioFirstSent", 3000);
    clocks.heard().mark("sttFinalReceived", 3600);
    expect(clocks.take(true)?.at("micSpeechStart")).toBe(2000);
  });

  it("closing a reply gives the soak a real first sound: speech end to first sample", () => {
    const monitor = new LatencyMonitor();
    const soak = new SoakRecorder();
    soak.start(0);
    const clocks = new TurnClocks(() => 0);
    const reply = heardTurn(clocks, 0, 1000, 2000);
    reply.mark("ttsRequestStarted", 2100);
    reply.mark("playbackFirstSample", 2500);
    const budgetRecorded = recordTurnBudget(reply, monitor);
    const done = finishReplyClock(reply, budgetRecorded, monitor);
    if (done) soak.turn(3000, done.firstSoundMs);
    expect(soak.record().turns).toEqual([{ at: 3000, firstSoundMs: 1900 }]);
    // The budget was recorded once, at the first sample, not again at the close.
    expect(monitor.budgetVerdict().turns).toBe(1);
    // A clock with no gap at all adds no soak row.
    expect(finishReplyClock(new StageClock(() => 0), false, monitor)).toBeNull();
    // With no speech end (a typed turn), the soak keeps the request-to-first-sound time.
    const typed = new StageClock(() => 0);
    typed.mark("ttsRequestStarted", 100);
    typed.mark("playbackFirstSample", 350);
    expect(finishReplyClock(typed, false, monitor)?.firstSoundMs).toBe(250);
  });

  it("a session-long stream stamps through a live clock into the clock of that moment", () => {
    let current = new StageClock(() => 0);
    const live = new LiveStageClock(() => current);
    live.mark("ttsRequestStarted", 5);
    const first = current;
    current = new StageClock(() => 0);
    live.mark("ttsRequestStarted", 9);
    expect(first.at("ttsRequestStarted")).toBe(5);
    expect(current.at("ttsRequestStarted")).toBe(9);
    expect(live.at("ttsRequestStarted")).toBe(9);
  });

  it("assistant mode wires the hearing clock, the promotion and the first sample", () => {
    const mode = readFileSync("src/lib/friday/assistant-mode.ts", "utf8");
    const onSpeech = mode.slice(
      mode.indexOf("onSpeechStart: () => {"),
      mode.indexOf("wakeProbe: async"),
    );
    expect(onSpeech).toContain("this.hearingStages.speechStart();");
    // A voice onset never finishes or resets the reply in flight.
    expect(onSpeech).not.toMatch(/turnStages\.(reset|finish)\(/);
    expect(mode).toMatch(
      /private markTurnAccepted\(command = ""\) \{\s*this\.promoteTurnStages\(true\);/,
    );
    expect(mode).toMatch(
      /onTurnRouted\(\(turnId\) => \{\s*if \(this\.routingSideQuestion\) \{[\s\S]{0,400}?this\.hearingStages\.take\(\);\s*return;\s*\}\s*this\.replyTurnId = turnId;\s*this\.promoteTurnStages\(false\);/,
    );
    // A quick-lane side question is routed ✓ while the main reply plays: it must not close that reply's clock.
    expect(mode).toMatch(
      /this\.routingSideQuestion = side && result\.accepted && result\.reason === "quick-lane";\s*try \{\s*markTurnStage\(\s*"routed",/,
    );
    expect(mode).toMatch(/\} finally \{\s*this\.routingSideQuestion = false;\s*\}/);
    // An adopted draft's lines belong to the turn that adopted it, even if they are replayed before its routed ✓.
    expect(mode).toMatch(
      /this\.replyTurnId = currentVoiceTurnId\(\) \?\? this\.replyTurnId;\s*if \(brain\.adoptDraft\(/,
    );
    expect(mode).toMatch(/this\.finishTurnStages\(\);\s*this\.soak\.stop\(Date\.now\(\)\);/);
    expect(mode).toMatch(/this\.hearingStages\.heard\(\)\.mark\("sttFinalReceived"\);/);
    // Wake: the early wake, the wake probe and a partial land on the utterance being heard; the transcript fallback
    // lands on the clip in recognition. None of them stamps the reply in flight.
    expect(mode.match(/this\.hearingStages\.listening\.mark\("wakeDetected"\)/g)?.length).toBe(3);
    expect(mode).toMatch(
      /if \(wake\.matched\) this\.hearingStages\.heard\(\)\.mark\("wakeDetected"\);/,
    );
    expect(mode).not.toMatch(/this\.turnStages\.mark\("wakeDetected"\)/);
    expect(mode).toMatch(
      /if \(!started\.started\) return;\s*this\.hearingStages\.heard\(\)\.mark\("eagerStarted"\);/,
    );
    expect(mode).toMatch(/seen\?\.mark\("eagerResolved"\)/);
    // The brain request is stamped where the brain is really asked, not with the final transcript.
    expect(mode).toMatch(
      /\.mark\("brainRequestStarted"\);\s*let result = brain\.send\(command, payload\);/,
    );
    expect(mode).not.toMatch(
      /mark\("sttFinalReceived"\);\s*this\.turnStages\.mark\("brainRequestStarted"\)/,
    );
  });
});
