---
name: shorts-from-long
description: "Takes a long video or its transcript to a few short vertical clips: finds parts that start and end on a sentence and make sense alone, says why each was chosen, and prepares cut, captions and titles. Use when the owner wants shorts, reels or clips from a long video or podcast."
license: same as the FRIDAY repository
allowed-tools: tools/media/media-studio#transcribe tools/media/creator-kit#vertical_clip tools/media/creator-kit#captions_style
metadata:
  title: Shorts from long video
  category: creator
  version: 1
---

# Shorts from long video

Goal: a few clips that a stranger understands without the long video.

## Steps

1. **Get the transcript with times.** Media Studio (`transcribe`) makes one from the file; an SRT he has works too. Read the first lines against the sound: wrong words make wrong captions.
2. **Run `scripts/pick-clips.mjs`** with the SRT, the number wanted and the lengths. It keeps to whole sentences, never overlaps, and ranks by signs it names: opens with a question, promises something, has figures, tells a story, stands by itself.
3. **Judge its list yourself.** Read each part alone and drop one that needs "as I said before", has its point after the cut, or turns the speaker's meaning around. The score is a start, not a verdict.
4. **Open strong:** the first two seconds carry the question or the claim. A slow start may be cut to the next sentence. Never join two parts so that he says something he did not say.
5. **Show the list** with times, the first sentence and the reason. He picks.
6. **Make them** with Creator Kit: `vertical_clip` for each, then `captions_style`. These write new files, so they ask; the long video stays as it is. Two lines of captions at most, in the middle third, away from the buttons at the bottom and right.
7. **For each clip:** a title of up to 60 letters, one line of text, a link to the long video. Give a day for each, not all at once.

## Lengths

| Use                   | Seconds  |
| --------------------- | -------- |
| One tip or one answer | 15 to 30 |
| A small story         | 30 to 60 |
| How to do it          | 45 to 90 |

The place he posts to sets its own maximum and changes it: check it there before the cut.

## Checks before the answer goes out

- [ ] Each clip starts and ends on a sentence, seen in the transcript.
- [ ] Guests agreed to clips; nobody is made to look foolish.
- [ ] No music from the long video that is not cleared for shorts.
- [ ] Captions were read once from start to end.
