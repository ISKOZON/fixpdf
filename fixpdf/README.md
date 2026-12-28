# FixPDF v1

Local-first, mobile-first PDF patch & markup PWA. **Created by ISKOZON**.

Everything runs inside your browser — files are never uploaded to a server.

## Must-Have Features (v1)
1. **Mobile-Friendly Reader + Smart Patch Editor** — Switch between **Page** view and reflowed **Read** view, tap any word or line to mask the original text (sampling the background color automatically) and draw replacement text cleanly in place. Drag a custom box to patch scanned/image-only areas.
2. **Form Filling, Signatures & Markup** — Fill interactive AcroForm fields (text inputs & checkboxes), tap-to-type text on flat forms, highlight regions, drop sticky notes (saved as real PDF comment annotations), and draw/type/reuse signatures stored locally on your device.
3. **Quick Page Organizer** — Merge extra PDFs, drag or use arrows to reorder pages, delete unwanted pages, and toggle pages to split out a second PDF on export.

## Run Locally
Because ES modules and the offline service worker require HTTP (not `file://`), run a tiny local server from this folder:

```powershell
cd C:\Users\ISKOZON\Documents\Projects\fixpdf
python -m http.server 4173
```

Then open `http://localhost:4173` in your browser (or phone on the same Wi-Fi).

## Deploy
This project has **no build step** and vendors `pdf.js` and `pdf-lib` locally in `./vendor/`. Deploy the folder straight to Vercel, Netlify, Cloudflare Pages, or GitHub Pages. (`vercel.json` is included for proper `.mjs` and manifest MIME headers.)

## Optional: Enable Google Drive Picker
1. Enable **Google Drive API** and **Google Picker API** in Google Cloud Console.
2. Create an OAuth 2.0 Web Client ID and a restricted API Key.
3. Copy `config.example.js` values into `config.js`.

When left blank, the Google Drive button gracefully informs users how to pick Drive files straight through their phone's native file picker.

## Contact
iskozoncreativestudio@gmail.com
