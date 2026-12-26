/**
 * The caption of a Live answer follows the played sound: whichever of words and sound comes first, a word is shown when
 * the speaker is there, the last one with the last sound, and a cut freezes the words that were heard.
 */
import { describe, expect, it } from "vitest";
import { LEAD_MS, LiveCaptionClock } from "../../src/lib/friday/voice-engine/live-caption-clock";

const TEN = "ek do teen char paanch chhe saat aath nau das";

describe("the caption clock of a streamed answer", () => {
  it("shows nothing before the first sound and only grows after it", () => {
    const clock = new LiveCaptionClock();
    clock.setText(TEN);
    expect(clock.at(0)).toEqual({ text: "", words: 0, complete: false });
    clock.addAudio(4_000);
    clock.end();
    let last = 0;
    for (let ms = 100; ms <= 4_000; ms += 100) {
      const { words, text } = clock.at(ms);
      expect(words).toBeGreaterThanOrEqual(last);
      expect(TEN.startsWith(text)).toBe(true);
      last = words;
    }
    expect(last).toBe(10);
    // A clock that is asked about an earlier moment takes nothing back.
    expect(clock.at(500).words).toBe(10);
  });

  it("half the sound is about half the words, and the last word waits for the last sound", () => {
    const clock = new LiveCaptionClock();
    clock.setText(TEN);
    clock.addAudio(4_000);
    clock.end();
    const half = clock.at(2_000).words;
    expect(half).toBeGreaterThanOrEqual(4);
    expect(half).toBeLessThanOrEqual(7);
    const late = new LiveCaptionClock();
    late.setText(TEN);
    late.addAudio(4_000);
    late.end();
    expect(late.at(3_000).complete).toBe(false);
    expect(late.at(4_000)).toEqual({ text: TEN, words: 10, complete: true });
  });

  it("words that come all at once before the sound are not read out ahead of it", () => {
    const clock = new LiveCaptionClock();
    clock.setText(TEN);
    clock.addAudio(200); // the first piece of many
    expect(clock.at(200).words).toBeLessThanOrEqual(3);
    clock.addAudio(3_800);
    clock.end();
    expect(clock.at(1_000).words).toBeLessThanOrEqual(4);
  });

  it("sound that comes before its words shows them as soon as they are known, never past the speaker", () => {
    const clock = new LiveCaptionClock();
    clock.addAudio(3_000);
    expect(clock.at(1_000).words).toBe(0);
    clock.setText("namaste aap kaise");
    expect(clock.at(1_500).words).toBeGreaterThan(0);
    clock.setText("namaste aap kaise hain aaj");
    clock.end();
    expect(clock.at(3_000).text).toBe("namaste aap kaise hain aaj");
  });

  it("weighs Devanagari like Latin by its syllables: a long word holds the next one back", () => {
    const long = new LiveCaptionClock();
    long.setText("विश्वविद्यालय है");
    long.addAudio(1_400);
    long.end();
    expect(long.at(700).words).toBe(1);
    const short = new LiveCaptionClock();
    short.setText("है विश्वविद्यालय");
    short.addAudio(1_400);
    short.end();
    expect(short.at(700).words).toBe(2);
  });

  it("a cut keeps exactly the words that were shown, whatever arrives later", () => {
    const clock = new LiveCaptionClock();
    clock.setText(TEN);
    clock.addAudio(4_000);
    const shown = clock.at(1_500).text;
    expect(clock.cut(1_500)).toBe(shown);
    clock.setText(`${TEN} gyarah`);
    clock.addAudio(500);
    clock.end();
    expect(clock.at(9_000).text).toBe(shown);
    expect(shown.split(" ").length).toBeLessThan(10);
  });

  it("a word may lead its sound by a blink, no more", () => {
    expect(LEAD_MS).toBeLessThanOrEqual(100);
    const clock = new LiveCaptionClock();
    clock.setText("aa aa aa aa");
    clock.addAudio(4_000);
    clock.end();
    // Four equal words over four seconds: the second one starts near the first second.
    expect(clock.at(700).words).toBe(1);
    expect(clock.at(1_100).words).toBe(2);
  });
});
