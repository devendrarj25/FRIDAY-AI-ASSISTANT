---
name: youtube-video-kit
description: "Prepares a YouTube video: the promise and the hook, a script timed to the length, a shot list, five titles, a thumbnail idea, description, tags and chapters, checked against YouTube's limits. It uploads nothing. Use when the owner wants a video script, titles, a description or chapters for YouTube."
license: same as the FRIDAY repository
allowed-tools: tools/media/creator-kit#chapters tools/media/creator-kit#captions_style tools/media/creator-kit#upload_check
metadata:
  title: YouTube video kit
  category: creator
  version: 1
---

# YouTube video kit

Goal: somebody clicks because of the promise and stays because it is kept.

## Steps

1. **Ask for what is missing:** the topic, who should watch, how long, face or screen, language. One question at a time.
2. **One promise in one line:** "After this you can file your return without an agent." If the video cannot keep it, change it now.
3. **The hook, first 15 seconds:** the result, the mistake or the question. No greeting, no logo, no "in this video". Write three and mark the best.
4. **The script in beats** of 60 to 90 seconds: say what comes, show it, give the proof, open the next question. Shots stand in `[brackets]`. Write as he speaks: short sentences, his own mix of Hindi and English.
5. **Run `scripts/check-kit.mjs`** with the script and the minutes. It counts the spoken words (140 a minute; slower for teaching) and says how much to cut.
6. **Five titles,** each with another idea: result, mistake, number, question, comparison. The main word stands early, and the first 60 letters must work alone. Then a thumbnail idea: one face or thing, at most four words, not the title again.
7. **Description:** the first two lines say what the viewer gets; then chapters, links, sources. Tags matter little: a few exact ones and usual misspellings.
8. **Chapters** from the finished cut, checked by the script. Creator Kit can find them from the scenes and checks the file before the upload.

## Shot list

| Time | Said     | Seen       | Sound |
| ---- | -------- | ---------- | ----- |
| 0:00 | the hook | the result | none  |

## Honest and safe

- The title promises only what is in the video. Numbers and quotes have a source in the description.
- Paid promotion is said in the video, and marked with YouTube's own setting.
- Music, clips and pictures only with a licence he can show.
- Health, money and law: say it is no personal advice.

## Checks before the answer goes out

- [ ] The check says ready. Limits and their source: `references/limits.md`.
- [ ] Read aloud once; a line that trips the tongue is rewritten.
- [ ] The end asks for one thing only.
