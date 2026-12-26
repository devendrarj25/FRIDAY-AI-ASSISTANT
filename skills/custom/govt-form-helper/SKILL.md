---
name: govt-form-helper
description: Prepares the papers for common Indian government forms. Lists documents, photo and signature size, fee, steps and traps for passport, driving licence, EPF, Aadhaar, PAN and voter card, and shows what is still missing. Use for passport banwana, renew passport, licence documents, PF withdrawal papers, Aadhaar update, PAN correction.
license: same as the FRIDAY repository
allowed-tools: tools/media/image-studio#resize tools/media/image-studio#compress tools/documents/pdf-studio#images_to_pdf
metadata:
  title: Government form helper
  category: documents
  version: 1
---

# Government form helper

Goal: he goes once, with the right papers. FRIDAY prepares; he logs in, types the OTP, pays and submits himself.

## Steps

1. **Which form, and new or correction?** One question if it is not clear.
2. **Run `scripts/papers.mjs`** with `{"service":"passport-new","have":["Aadhaar","PAN"]}`. Services: passport-new, passport-renew, driving-licence, driving-licence-renew, epf, aadhaar, pan, voter.
3. **Check the spelling** of name, father's name, birth date and address across all papers. One difference is the usual reason for a refusal; say which paper to correct first.
4. **Photo and signature:** give the size, then use the exam photo skill for exact pixels and KB.
5. **One PDF per proof**, small, readable, named "address-proof.pdf".
6. **Look at the official page** before he goes when the internet is on: fees and lists change. Name the day the list here was checked.
7. **Appointment day list:** originals, copies, appointment slip, fee receipt, reference numbers.

## Which paper to put right first

1. Birth certificate, 2. Aadhaar, 3. PAN, 4. bank, 5. the rest. Aadhaar first gives most others a proof to stand on.

## Safety

- Real addresses end in `.gov.in` or `.nic.in`; passport is `passportindia.gov.in`. Others that look alike take a fee for nothing.
- Nobody from an office asks for an OTP on the telephone.
- A masked Aadhaar (last four digits) is enough almost everywhere.

Lists with dates: `references/papers.json`.

## Checks before the answer goes out

- [ ] The list belongs to his case: adult or child, new or correction, changed name after marriage.
- [ ] The day it was checked is named, and the official site.
- [ ] No password, OTP or full Aadhaar number was asked for.
- [ ] Nothing was submitted or paid.
