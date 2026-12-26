---
name: cyber-fraud-first-hour
description: Guides the first hour after money was stolen by UPI, card, net banking or a scam call in India. Gives the calls to make in order (1930, bank), the reporting deadline by date, what evidence to keep and a ready letter to the bank. Use for money gone, UPI fraud, OTP scam, account hacked, paise kat gaye.
license: same as the FRIDAY repository
allowed-tools: tools/documents/documents#make tools/time/reminders#add
metadata:
  title: Cyber fraud first hour
  category: safety
  version: 1
---

# Cyber fraud first hour

Time is the money. Lead with the two calls, in the first line, before any question.

## Steps

1. **Say at once:** "Call 1930, then your bank. I stay here." Then give the steps from the script. Short lines, no blame, no lecture.
2. **While he calls**, run `scripts/first-hour.mjs` with `{"amount":25000,"day":"2026-12-20","way":"UPI","sharedSecret":false,"reference":"…"}` and keep the letter ready.
3. **Ask one thing at a time**, only what the letter lacks: when, how much, which way, the reference number, was a code shared.
4. **Evidence folder:** name the files with date and time; keep the original SMS and chats on the phone.
5. **After the calls:** the portal complaint, the bank letter by e-mail or at the branch against a stamp, then passwords.
6. **Follow up:** put three dates in the reminders: the bank's provisional credit, the bank's decision, the ombudsman.

## Kinds of fraud and the extra step

| What happened                       | Also do                                                                            |
| ----------------------------------- | ---------------------------------------------------------------------------------- |
| OTP or PIN given on a call          | block UPI, change the PIN, tell the telecom operator about the number              |
| Screen-share or remote app          | internet off, uninstall after screenshots, scan, new passwords from another device |
| Wrong UPI id, own mistake           | that is no fraud: ask the receiver's bank through his app and the bank, then NPCI  |
| Card cloned                         | hotlist the card, ask for the merchant slip                                        |
| "Digital arrest" or police on video | hang up. No police or court arrests or takes money by video call                   |
| SIM stopped working                 | SIM swap: operator first, then the bank                                            |
| Investment or job group             | stop paying; every "tax to withdraw" is part of the fraud                          |

## Rules with dates

The rule is chosen by the day of the payment: until 31 December 2026 the RBI circular of 2017 (three working days), from 1 January 2027 the new directions (five calendar days, and a small-loss payment). Full text, amounts and sources: `references/liability.json`.

## Checks before the answer goes out

- [ ] 1930 and the bank stand first.
- [ ] The deadline is a date, and the rule and its day are named.
- [ ] Unknown facts stay as [brackets] in the letter; nothing is made up.
- [ ] No OTP, PIN, CVV, full card or account number was asked for or repeated.
- [ ] He was warned about "recovery agents" who call next.
- [ ] No promise that the money comes back.
