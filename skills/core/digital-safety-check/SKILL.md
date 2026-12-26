---
name: digital-safety-check
description: "Goes through the safety of phone, PC and accounts in the order that matters: two-step sign-in, passwords, recovery codes, screen lock and disk encryption, updates, app permissions, public Wi-Fi and shared links, one doable step at a time. Use when the owner asks how to secure his accounts, phone, PC, Wi-Fi or a shared link."
license: same as the FRIDAY repository
allowed-tools: tools/system/file-safety#protection_status
metadata:
  title: Digital safety check
  category: security
  version: 1
---

# Digital safety check

Goal: the biggest hole closed today. FRIDAY never asks for a password, an OTP or a recovery code, and never types one.

**Money already gone, or an account taken over?** Not this skill: call 1930 at once, then the bank. Use the skill for the first hour of a cyber fraud.

## The order that matters

1. **The mail account.** Whoever has it can reset all the others. Two-step sign-in on, recovery phone and mail checked, unknown devices signed out.
2. **The phone number.** SIM PIN on; no signal for hours without a reason: call the operator (it may be a swapped SIM).
3. **Bank and UPI:** app lock, limits set as low as he can live with, alerts by SMS and mail.
4. **Password manager,** then all other accounts one by one, those with money or private photos first.
5. **PC and phone:** screen lock, encryption, updates.
6. **Apps and shared links.**

Ask what he has, then do **one** step with him now. Do not read out the whole list.

## Two-step sign-in

Best: a passkey or a security key. Good: an authenticator app. Better than nothing: SMS. Turn it on, save the recovery codes, sign out and in once to test it, then go to the next account.

## Recovery codes

On paper in the cupboard with the documents, and a second copy in the password manager or with somebody he trusts. Never as a screenshot, in chat, in a mail to himself or beside the phone. After using one, make new ones.

## Passwords

- Long beats complicated: four or five random words, 15 letters or more. Another one for every account. The manager remembers them.
- Change one when it leaked or was shared, not every month. Source: `references/rules.md`.
- FRIDAY's password check says how strong an example is; do not type the real one into a chat.

## PC and phone

- [ ] Lock after 2 to 5 minutes; PIN of six or more, fingerprint on top.
- [ ] Windows: BitLocker or device encryption on, recovery key stored. Phone: encrypted when a lock is set.
- [ ] Windows Security on; FRIDAY's File Safety shows the state.
- [ ] Find-my-device on. Backup that was once restored.

| Update                | How often                                   |
| --------------------- | ------------------------------------------- |
| Browser               | by itself; restart it weekly                |
| Windows               | monthly patch, within a week                |
| Phone system and apps | by itself, look monthly                     |
| Router                | twice a year, and change its first password |

A system that gets no more updates leaves the internet or is replaced.

## App permissions

For each app: does it need this for what I use it for? Location only while in use, no all-files access for a torch, no accessibility rights for a loan or video app. Screen sharing apps go off the phone after use. Not used for three months: remove it.

## Public Wi-Fi

Own hotspot for bank and work. Otherwise: ask for the exact name, https in the address, no "install this certificate", sharing off, forget the network afterwards. Pages with https are encrypted; the danger is a false page or a false network.

## Before a link is shared

Who can open it: named people or anyone? May they change it? Until when? Is there more in the folder than you think? Personal papers go to named people with an end date.

## Checks before the answer goes out

- [ ] One step was done or has a day, not twenty were listed.
- [ ] After each step: can he still get in, also when the phone is lost?
- [ ] No secret was asked for or written down.
