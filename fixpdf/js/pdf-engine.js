// Local-first PDF engine powered by pdf.js (rendering/extraction) & pdf-lib (editing/export)
import * as pdfjsLib from '../vendor/pdf.min.mjs';
import { state, uid } from './store.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.mjs';

const STANDARD_FONT_PATTERNS = /helvetica|arial|times|courier|symbol|zapfdingbats|sans|serif|mono/i;

export async function loadPdfSource(file) {
  const arrayBuffer = await file.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);
  // Clone bytes for pdf.js because workers may transfer/detach the buffer
  const pdfJsDoc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
  const sourceId = uid('src');

  const source = {
    id: sourceId,
    name: file.name || 'document.pdf',
    bytes,
    pdfJsDoc,
    pageCount: pdfJsDoc.numPages
  };

  state.sources.set(sourceId, source);

  const newPages = [];
  for (let i = 0; i < pdfJsDoc.numPages; i++) {
    newPages.push({
      id: uid('pg'),
      sourceId,
      sourcePageIndex: i,
      sourceName: source.name,
      split: false,
      thumbUrl: null
    });
  }
  return { source, pages: newPages };
}

export async function renderPageToCanvas(pageEntry, canvas, targetCssWidth) {
  const src = state.sources.get(pageEntry.sourceId);
  if (!src) throw new Error('Missing PDF source');

  const pdfPage = await src.pdfJsDoc.getPage(pageEntry.sourcePageIndex + 1);
  const baseViewport = pdfPage.getViewport({ scale: 1 });
  const scale = targetCssWidth / baseViewport.width;
  const dpr = Math.min(window.devicePixelRatio || 1, 2.2);

  const renderViewport = pdfPage.getViewport({ scale: scale * dpr });
  const cssHeight = Math.round(baseViewport.height * scale);

  canvas.width = Math.round(renderViewport.width);
  canvas.height = Math.round(renderViewport.height);
  canvas.style.width = `${Math.round(targetCssWidth)}px`;
  canvas.style.height = `${cssHeight}px`;

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await pdfPage.render({
    canvasContext: ctx,
    viewport: renderViewport
  }).promise;

  return {
    widthPt: baseViewport.width,
    heightPt: baseViewport.height,
    cssWidth: Math.round(targetCssWidth),
    cssHeight
  };
}

export async function renderThumbnail(pageEntry) {
  if (pageEntry.thumbUrl) return pageEntry.thumbUrl;
  const src = state.sources.get(pageEntry.sourceId);
  if (!src) return null;

  const pdfPage = await src.pdfJsDoc.getPage(pageEntry.sourcePageIndex + 1);
  const baseViewport = pdfPage.getViewport({ scale: 1 });
  const targetW = 190;
  const scale = targetW / baseViewport.width;
  const vp = pdfPage.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(vp.width);
  canvas.height = Math.round(vp.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await pdfPage.render({ canvasContext: ctx, viewport: vp }).promise;

  const url = canvas.toDataURL('image/jpeg', 0.72);
  pageEntry.thumbUrl = url;
  return url;
}

// Extract positioned text runs + grouped paragraphs for Reading View
export async function extractPageText(pageEntry) {
  if (state.pageTextCache[pageEntry.id]) return state.pageTextCache[pageEntry.id];

  const src = state.sources.get(pageEntry.sourceId);
  if (!src) return { items: [], paragraphs: [], hasText: false, pageWidthPt: 612, pageHeightPt: 792 };

  const pdfPage = await src.pdfJsDoc.getPage(pageEntry.sourcePageIndex + 1);
  const vp = pdfPage.getViewport({ scale: 1 });
  const textContent = await pdfPage.getTextContent();
  const styles = textContent.styles || {};

  const items = [];
  for (const raw of textContent.items) {
    if (!raw.str || !raw.str.trim()) continue;
    // Transform maps text space -> viewport space
    const tx = pdfjsLib.Util.transform(vp.transform, raw.transform);
    const fontHeight = Math.hypot(tx[2], tx[3]) || Math.abs(raw.height) || 12;
    const baselineX = tx[4];
    const baselineY = tx[5];
    const width = Math.max(raw.width * (vp.scale || 1), 6);
    const top = baselineY - fontHeight * 0.88;
    const height = fontHeight * 1.15;

    const styleInfo = styles[raw.fontName] || {};
    const fontFamilyHint = `${styleInfo.fontFamily || ''} ${raw.fontName || ''}`;
    const isBold = /bold|black|heavy|demi|semi/i.test(fontFamilyHint);
    const isItalic = /italic|oblique/i.test(fontFamilyHint);
    const isSerif = /times|georgia|serif|garamond|palatino|cambria/i.test(fontFamilyHint) && !/sans/i.test(fontFamilyHint);
    const isMono = /courier|mono|consolas|code/i.test(fontFamilyHint);
    const isCustomFont = !STANDARD_FONT_PATTERNS.test(fontFamilyHint);

    items.push({
      id: `${pageEntry.id}_t_${items.length}`,
      text: raw.str,
      x: Math.max(0, baselineX / vp.width),
      y: Math.max(0, top / vp.height),
      w: Math.min(1, width / vp.width),
      h: Math.min(1, height / vp.height),
      fontSizePt: Math.max(6, Math.round(fontHeight * 2) / 2),
      isBold,
      isItalic,
      isSerif,
      isMono,
      isCustomFont,
      fontName: styleInfo.fontFamily || raw.fontName || 'standard',
      baselineY,
      baselineX
    });
  }

  // Group items into reading lines & paragraphs
  const sorted = [...items].sort((a, b) => {
    if (Math.abs(a.baselineY - b.baselineY) > 4) return a.baselineY - b.baselineY;
    return a.baselineX - b.baselineX;
  });

  const lines = [];
  for (const item of sorted) {
    const prevLine = lines[lines.length - 1];
    if (prevLine && Math.abs(item.baselineY - prevLine.baselineY) <= Math.max(item.fontSizePt * 0.45, 4)) {
      prevLine.items.push(item);
      prevLine.maxFont = Math.max(prevLine.maxFont, item.fontSizePt);
    } else {
      lines.push({
        baselineY: item.baselineY,
        maxFont: item.fontSizePt,
        items: [item]
      });
    }
  }

  const medianFont = items.length
    ? [...items].map((i) => i.fontSizePt).sort((a, b) => a - b)[Math.floor(items.length / 2)]
    : 12;

  const paragraphs = [];
  for (const line of lines) {
    const prevPara = paragraphs[paragraphs.length - 1];
    const gap = prevPara ? line.baselineY - prevPara.lastY : 0;
    const isHeading = line.maxFont >= medianFont * 1.24;
    const prevHeading = prevPara?.isHeading;

    if (prevPara && !isHeading && !prevHeading && gap < line.maxFont * 1.78) {
      prevPara.lines.push(line);
      prevPara.lastY = line.baselineY;
    } else {
      paragraphs.push({
        isHeading,
        lastY: line.baselineY,
        lines: [line]
      });
    }
  }

  const result = {
    items,
    paragraphs,
    hasText: items.length > 0,
    pageWidthPt: vp.width,
    pageHeightPt: vp.height
  };
  state.pageTextCache[pageEntry.id] = result;
  return result;
}

// Extract interactive AcroForm fields (text inputs & checkboxes) with normalized bounds
export async function extractFormFields(pageEntry) {
  if (state.pageFormCache[pageEntry.id]) return state.pageFormCache[pageEntry.id];

  const src = state.sources.get(pageEntry.sourceId);
  if (!src) return [];

  const pdfPage = await src.pdfJsDoc.getPage(pageEntry.sourcePageIndex + 1);
  const vp = pdfPage.getViewport({ scale: 1 });
  const annotations = await pdfPage.getAnnotations({ intent: 'display' });

  const fields = [];
  for (const ann of annotations) {
    if (ann.subtype !== 'Widget') continue;
    if (ann.fieldType !== 'Tx' && ann.fieldType !== 'Btn') continue;
    if (!ann.fieldName || !ann.rect) continue;

    // Skip push buttons / radio buttons we can't safely toggle in v1
    if (ann.fieldType === 'Btn' && !ann.checkBox) continue;

    const r = pdfjsLib.Util.normalizeRect(vp.convertToViewportRectangle(ann.rect));
    const rectNorm = {
      x: Math.max(0, r[0] / vp.width),
      y: Math.max(0, r[1] / vp.height),
      w: Math.max(0.015, (r[2] - r[0]) / vp.width),
      h: Math.max(0.015, (r[3] - r[1]) / vp.height)
    };

    const key = `${pageEntry.id}::${ann.fieldName}`;
    const type = ann.fieldType === 'Tx' ? 'text' : 'checkbox';
    const initialVal = type === 'checkbox'
      ? (ann.fieldValue === 'Yes' || ann.fieldValue === 'On' || ann.buttonValue === ann.fieldValue)
      : (typeof ann.fieldValue === 'string' ? ann.fieldValue : '');

    if (!(key in state.formValues)) {
      state.formValues[key] = initialVal;
    }

    const meta = {
      key,
      fieldName: ann.fieldName,
      type,
      multiline: Boolean(ann.multiLine),
      rectNorm,
      sourceId: pageEntry.sourceId,
      fontSizePt: ann.fontSize || Math.max(9, Math.min(13, rectNorm.h * vp.height * 0.65))
    };
    state.formMeta[key] = meta;
    fields.push(meta);
  }

  state.pageFormCache[pageEntry.id] = fields;
  return fields;
}

// Sample the background color around a normalized rect on the rendered canvas
export function sampleBackgroundHex(canvas, rectNorm) {
  try {
    if (!canvas || !canvas.width || !canvas.height) return '#FFFFFF';
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const px = Math.floor(rectNorm.x * canvas.width);
    const py = Math.floor(rectNorm.y * canvas.height);
    const pw = Math.max(2, Math.floor(rectNorm.w * canvas.width));
    const ph = Math.max(2, Math.floor(rectNorm.h * canvas.height));

    // Sample corner pixels just outside the text glyph strokes
    const samplePts = [
      [Math.max(0, px - 2), Math.max(0, py + 1)],
      [Math.min(canvas.width - 1, px + pw + 2), Math.max(0, py + 1)],
      [Math.max(0, px - 2), Math.min(canvas.height - 1, py + ph - 1)],
      [Math.min(canvas.width - 1, px + pw + 2), Math.min(canvas.height - 1, py + ph - 1)],
      [Math.min(canvas.width - 1, px + Math.floor(pw / 2)), Math.max(0, py - 2)]
    ];

    let rSum = 0; let gSum = 0; let bSum = 0; let count = 0;
    for (const [sx, sy] of samplePts) {
      const data = ctx.getImageData(sx, sy, 1, 1).data;
      // Ignore very dark samples (likely adjacent ink stroke)
      const lum = (data[0] + data[1] + data[2]) / 3;
      if (data[3] > 200 && lum > 110) {
        rSum += data[0];
        gSum += data[1];
        bSum += data[2];
        count += 1;
      }
    }
    if (!count) return '#FFFFFF';
    const r = Math.round(rSum / count).toString(16).padStart(2, '0');
    const g = Math.round(gSum / count).toString(16).padStart(2, '0');
    const b = Math.round(bSum / count).toString(16).padStart(2, '0');
    return `#${r}${g}${b}`;
  } catch (_) {
    return '#FFFFFF';
  }
}

// =========================================================
// EXPORT ENGINE (pdf-lib + smart font/Unicode fallback)
// =========================================================
function hexToRgbNorm(hex) {
  const clean = (hex || '#000000').replace('#', '');
  const full = clean.length === 3
    ? clean.split('').map((c) => c + c).join('')
    : clean.padEnd(6, '0');
  const num = parseInt(full, 16);
  return {
    r: ((num >> 16) & 255) / 255,
    g: ((num >> 8) & 255) / 255,
    b: (num & 255) / 255
  };
}

function isWinAnsiSafe(text) {
  // Check printable ASCII + Latin-1 safe subset supported cleanly by pdf-lib StandardFonts
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 10 || code === 13 || code === 9) continue;
    if (code >= 32 && code <= 126) continue;
    if (code >= 160 && code <= 255) continue;
    return false;
  }
  return true;
}

// Render text to a high-DPI transparent PNG when Unicode/special characters need an overlay fallback
function renderTextOverlayPng(text, { fontSizePt, colorHex, isBold, isItalic, isSerif, isMono, bgColorHex }) {
  const scale = 3.5;
  const family = isMono
    ? '"Courier New", monospace'
    : isSerif
      ? 'Georgia, "Times New Roman", serif'
      : 'Arial, Helvetica, sans-serif';
  const weight = isBold ? '700' : '400';
  const style = isItalic ? 'italic' : 'normal';
  const fontPx = Math.max(10, fontSizePt * scale);

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  ctx.font = `${style} ${weight} ${fontPx}px ${family}`;
  const metrics = ctx.measureText(text || ' ');
  const padX = Math.ceil(2 * scale);
  const padY = Math.ceil(2 * scale);
  canvas.width = Math.max(8, Math.ceil(metrics.width) + padX * 2);
  canvas.height = Math.max(12, Math.ceil(fontPx * 1.32) + padY * 2);

  if (bgColorHex) {
    ctx.fillStyle = bgColorHex;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.font = `${style} ${weight} ${fontPx}px ${family}`;
  ctx.fillStyle = colorHex || '#22312F';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, padX, canvas.height / 2);

  return {
    dataUrl: canvas.toDataURL('image/png'),
    widthPt: canvas.width / scale,
    heightPt: canvas.height / scale
  };
}

function dataUrlToBytes(dataUrl) {
  const base64 = dataUrl.split(',')[1];
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function pickStandardFont(pdfDoc, fontCache, { isBold, isItalic, isSerif, isMono }) {
  const { StandardFonts } = window.PDFLib;
  let key = 'Helvetica';
  if (isMono) {
    if (isBold && isItalic) key = 'CourierBoldOblique';
    else if (isBold) key = 'CourierBold';
    else if (isItalic) key = 'CourierOblique';
    else key = 'Courier';
  } else if (isSerif) {
    if (isBold && isItalic) key = 'TimesRomanBoldItalic';
    else if (isBold) key = 'TimesRomanBold';
    else if (isItalic) key = 'TimesRomanItalic';
    else key = 'TimesRoman';
  } else {
    if (isBold && isItalic) key = 'HelveticaBoldOblique';
    else if (isBold) key = 'HelveticaBold';
    else if (isItalic) key = 'HelveticaOblique';
    else key = 'Helvetica';
  }

  if (!fontCache[key]) {
    fontCache[key] = await pdfDoc.embedFont(StandardFonts[key]);
  }
  return fontCache[key];
}

// Add standard PDF popup Text Annotation for sticky notes so desktop PDF viewers show the comment
function attachPdfStickyNote(pdfDoc, pdfPage, xPt, yPt, content) {
  const { PDFName, PDFString } = window.PDFLib;
  const rect = [xPt - 10, yPt - 10, xPt + 10, yPt + 10];
  const annot = pdfDoc.context.obj({
    Type: 'Annot',
    Subtype: 'Text',
    Rect: rect,
    Contents: PDFString.of(content || ''),
    Name: 'Comment',
    C: [0.96, 0.81, 0.42],
    Open: false
  });
  const annotRef = pdfDoc.context.register(annot);
  let annots = pdfPage.node.lookup(PDFName.of('Annots'));
  if (!annots) {
    annots = pdfDoc.context.obj([]);
    pdfPage.node.set(PDFName.of('Annots'), annots);
  }
  annots.push(annotRef);
}

async function buildSinglePdf(pageEntries, warnings) {
  const { PDFDocument, rgb } = window.PDFLib;
  const outDoc = await PDFDocument.create();
  const fontCache = {};
  const loadedSources = new Map();

  for (const pageEntry of pageEntries) {
    const src = state.sources.get(pageEntry.sourceId);
    if (!src) continue;

    if (!loadedSources.has(pageEntry.sourceId)) {
      const srcDoc = await PDFDocument.load(src.bytes, { ignoreEncryption: true });
      loadedSources.set(pageEntry.sourceId, srcDoc);
    }
    const srcDoc = loadedSources.get(pageEntry.sourceId);
    const [copiedPage] = await outDoc.copyPages(srcDoc, [pageEntry.sourcePageIndex]);
    outDoc.addPage(copiedPage);

    const { width: pw, height: ph } = copiedPage.getSize();
    const pid = pageEntry.id;

    // 1) Highlights (drawn first so text/patches stay sharp on top)
    for (const h of state.highlights[pid] || []) {
      const c = hexToRgbNorm(h.color || '#F7DF8B');
      copiedPage.drawRectangle({
        x: h.x * pw,
        y: (1 - h.y - h.h) * ph,
        width: h.w * pw,
        height: h.h * ph,
        color: rgb(c.r, c.g, c.b),
        opacity: 0.36
      });
    }

    // 2) Interactive Form Values (drawn cleanly into the PDF page as text/checkmarks
    //    so filled values stay intact even after merging/reordering pages!)
    for (const field of state.pageFormCache[pid] || []) {
      const val = state.formValues[field.key];
      if (val === undefined || val === '' || val === false) continue;

      const fx = field.rectNorm.x * pw;
      const fw = field.rectNorm.w * pw;
      const fh = field.rectNorm.h * ph;
      const fy = (1 - field.rectNorm.y - field.rectNorm.h) * ph;

      if (field.type === 'checkbox' && val === true) {
        const font = await pickStandardFont(outDoc, fontCache, { isBold: true });
        copiedPage.drawText('X', {
          x: fx + fw * 0.22,
          y: fy + fh * 0.18,
          size: Math.max(8, Math.min(fh * 0.72, 14)),
          font,
          color: rgb(0.06, 0.3, 0.3)
        });
      } else if (field.type === 'text' && typeof val === 'string' && val.trim()) {
        const sz = Math.max(8, Math.min(field.fontSizePt || 11, fh * 0.74));
        if (isWinAnsiSafe(val)) {
          const font = await pickStandardFont(outDoc, fontCache, {});
          copiedPage.drawText(val, {
            x: fx + 3,
            y: fy + Math.max(2, (fh - sz) / 2),
            size: sz,
            font,
            color: rgb(0.13, 0.19, 0.18)
          });
        } else {
          const png = renderTextOverlayPng(val, { fontSizePt: sz, colorHex: '#22312F' });
          const img = await outDoc.embedPng(dataUrlToBytes(png.dataUrl));
          copiedPage.drawImage(img, {
            x: fx + 2,
            y: fy + Math.max(1, (fh - png.heightPt) / 2),
            width: png.widthPt,
            height: png.heightPt
          });
          warnings.push(`Form field "${field.fieldName}" used an overlay for special characters.`);
        }
      }
    }

    // 3) Smart Patches (mask original text + draw replacement cleanly in place)
    for (const p of state.patches[pid] || []) {
      const mx = p.x * pw;
      const my = (1 - p.y - p.h) * ph;
      const mw = Math.max(p.w * pw, 12);
      const mh = Math.max(p.h * ph, 10);
      const bg = hexToRgbNorm(p.bgColor || '#FFFFFF');

      // Mask original text with sampled background color (slight padding avoids edge halos)
      copiedPage.drawRectangle({
        x: Math.max(0, mx - 1.5),
        y: Math.max(0, my - 1),
        width: mw + 3,
        height: mh + 2,
        color: rgb(bg.r, bg.g, bg.b)
      });

      const text = p.replacementText || '';
      if (!text) continue;

      const textColor = hexToRgbNorm(p.textColor || '#22312F');
      if (isWinAnsiSafe(text)) {
        const font = await pickStandardFont(outDoc, fontCache, p);
        const fontSize = p.fontSizePt || Math.max(8, mh * 0.8);
        copiedPage.drawText(text, {
          x: mx,
          y: my + Math.max(1, (mh - fontSize) * 0.42),
          size: fontSize,
          font,
          color: rgb(textColor.r, textColor.g, textColor.b)
        });
        if (p.isCustomFont) {
          warnings.push(`Patch "${text}" used a close standard font because "${p.fontName || 'embedded font'}" isn't embedded for editing.`);
        }
      } else {
        const png = renderTextOverlayPng(text, {
          fontSizePt: p.fontSizePt || 12,
          colorHex: p.textColor || '#22312F',
          isBold: p.isBold,
          isItalic: p.isItalic,
          isSerif: p.isSerif,
          isMono: p.isMono,
          bgColorHex: p.bgColor || '#FFFFFF'
        });
        const img = await outDoc.embedPng(dataUrlToBytes(png.dataUrl));
        copiedPage.drawImage(img, {
          x: mx,
          y: my + Math.max(0, (mh - png.heightPt) * 0.5),
          width: png.widthPt,
          height: png.heightPt
        });
        warnings.push(`Patch "${text}" fell back to a crisp image overlay to preserve special characters.`);
      }
    }

    // 4) Tap-to-type text boxes
    for (const t of state.texts[pid] || []) {
      if (!t.text) continue;
      const tx = t.x * pw;
      const ty = (1 - t.y) * ph - (t.fontSizePt || 12);
      const col = hexToRgbNorm(t.color || '#22312F');
      if (isWinAnsiSafe(t.text)) {
        const font = await pickStandardFont(outDoc, fontCache, {});
        const lines = t.text.split('\n');
        lines.forEach((line, idx) => {
          copiedPage.drawText(line, {
            x: tx,
            y: ty - idx * (t.fontSizePt || 12) * 1.25,
            size: t.fontSizePt || 12,
            font,
            color: rgb(col.r, col.g, col.b)
          });
        });
      } else {
        const png = renderTextOverlayPng(t.text, { fontSizePt: t.fontSizePt || 12, colorHex: t.color || '#22312F' });
        const img = await outDoc.embedPng(dataUrlToBytes(png.dataUrl));
        copiedPage.drawImage(img, {
          x: tx,
          y: ty - (png.heightPt - (t.fontSizePt || 12)) * 0.5,
          width: png.widthPt,
          height: png.heightPt
        });
        warnings.push(`Added text "${t.text.slice(0, 24)}" used a crisp overlay for special characters.`);
      }
    }

    // 5) Signatures
    for (const s of state.signatures[pid] || []) {
      const img = await outDoc.embedPng(dataUrlToBytes(s.dataUrl));
      const sw = s.w * pw;
      const sh = s.h * ph;
      copiedPage.drawImage(img, {
        x: s.x * pw,
        y: (1 - s.y - s.h) * ph,
        width: sw,
        height: sh
      });
    }

    // 6) Sticky Notes (visual Warm Gold pin + real PDF comment annotation)
    for (const n of state.notes[pid] || []) {
      const nx = n.x * pw;
      const ny = (1 - n.y) * ph;
      copiedPage.drawRectangle({
        x: nx - 9,
        y: ny - 9,
        width: 18,
        height: 18,
        color: rgb(0.96, 0.81, 0.42),
        borderColor: rgb(0.62, 0.47, 0.11),
        borderWidth: 1.2
      });
      attachPdfStickyNote(outDoc, copiedPage, nx, ny, n.text);
    }
  }

  return outDoc.save();
}

export async function exportPdfs() {
  const warnings = [];
  const mainPages = state.pages.filter((p) => !p.split);
  const splitPages = state.pages.filter((p) => p.split);

  let mainBytes = null;
  let splitBytes = null;

  if (splitPages.length > 0 && mainPages.length > 0) {
    mainBytes = await buildSinglePdf(mainPages, warnings);
    splitBytes = await buildSinglePdf(splitPages, warnings);
  } else {
    mainBytes = await buildSinglePdf(state.pages, warnings);
  }

  // Deduplicate identical warnings
  const uniqueWarnings = [...new Set(warnings)];

  return {
    mainBytes,
    splitBytes,
    mainPageCount: mainBytes && splitBytes ? mainPages.length : state.pages.length,
    splitPageCount: splitBytes ? splitPages.length : 0,
    warnings: uniqueWarnings
  };
}
