---
name: exam-form-photo-kit
description: Makes a photo, signature or PDF fit an Indian exam or government form to the exact KB and pixels. Gives the crop, size and JPEG quality, uses the image tools, and checks the finished file. Use for photo 50 KB, signature 20 KB, SSC, UPSC, IBPS, NEET photo size, compress photo for form.
license: same as the FRIDAY repository
allowed-tools: tools/media/image-studio#info tools/media/image-studio#crop tools/media/image-studio#resize tools/media/image-studio#convert tools/documents/pdf-studio#compress
metadata:
  title: Exam form photo kit
  category: documents
  version: 1
---

# Exam form photo kit

Goal: a file the form takes at the first try, and the original untouched.

## Steps

1. **What does the form ask for?** KB from and to, pixels or cm, background. Read it from this year's notice if he has it; else the table of common exams.
2. **Look at the picture:** width, height, bytes, format (image tools: info).
3. **Run `scripts/plan.mjs`** with `{"exam":"ssc","what":"photo","sourceWidth":3000,"sourceHeight":4000}`: crop, target size and a first JPEG quality.
4. **Do it with the image tools** on a copy: straighten, crop, resize, save as JPEG with that quality. Name: `photo-ssc-200x230.jpg`.
5. **Check the real file:** run the script again with `{"exam":"ssc","what":"photo","finalBytes":41984,"finalWidth":200,"finalHeight":230}`. Not ready means change the quality by 10 and check again, four times at most.
6. **Signature:** black ink on white paper, in good light; lift the contrast, crop tight, white background, same steps.
7. **PDF too large:** grey instead of colour first, then 150 dpi, then split if the form allows.

## What gets photos refused

- Shadow on the face or the wall, dark glasses, cap, selfie angle, filter or beauty mode.
- Face too small: it fills 70 to 80% of the height; both ears visible where asked.
- Older than the notice allows, or name and day missing below the photo.
- PNG renamed to .jpg: it must be saved as JPEG.
- Signature in capital letters, or not the same as on the ID.

Sizes with the day they were checked: `references/sizes.json`.

## Checks before the answer goes out

- [ ] The finished file was measured; "ready" comes from the script, not from a guess.
- [ ] The original is still there.
- [ ] He was told that this year's notice decides.
- [ ] Face and signature were not changed by AI tools: cropping, light and size only.
