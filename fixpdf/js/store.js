// Reactive state store for FixPDF v1
// Annotations and form edits are keyed by stable pageId so reordering,
// merging, or deleting pages never shifts or scatters edits.

const RECENT_KEY = 'fixpdf_recent_files_v1';
const SIGS_KEY = 'fixpdf_saved_signatures_v1';
const MAX_HISTORY = 40;
const MAX_RECENT = 6;

let uidCounter = 1;
export function uid(prefix = 'id') {
  uidCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${uidCounter.toString(36)}`;
}

export const state = {
  screen: 'home',            // 'home' | 'editor'
  fileName: 'document.pdf',
  sources: new Map(),        // sourceId -> { id, name, bytes: Uint8Array, pdfJsDoc, pageCount }
  pages: [],                 // [{ id, sourceId, sourcePageIndex, sourceName, split, thumbUrl }]
  deletedCount: 0,
  mergedCount: 0,

  currentPageIdx: 0,
  viewMode: 'page',          // 'page' | 'read'
  tool: 'patch',             // 'patch' | 'text' | 'markup' | 'sign'
  markupMode: 'highlight',   // 'highlight' | 'note'
  highlightColor: '#F7DF8B',
  zoom: 1,
  readFontSize: 16,

  // Keyed by pageId
  patches: {},               // pageId -> Patch[]
  texts: {},                 // pageId -> TextBox[]
  highlights: {},            // pageId -> Highlight[]
  notes: {},                 // pageId -> Note[]
  signatures: {},            // pageId -> Signature[]
  formValues: {},            // `${pageId}::${fieldName}` -> string | boolean
  formMeta: {},              // `${pageId}::${fieldName}` -> { fieldName, type, rectNorm, sourceId }

  // Runtime caches (cleared when opening a new base PDF)
  pageTextCache: {},         // pageId -> { items, paragraphs, hasText }
  pageFormCache: {},         // pageId -> AcroFormField[]

  undoStack: [],
  redoStack: []
};

export function resetDocument(fileName) {
  state.fileName = fileName || 'document.pdf';
  // Destroy previous pdf.js docs cleanly to free memory on mid-range phones
  for (const src of state.sources.values()) {
    try { src.pdfJsDoc?.destroy?.(); } catch (_) {}
  }
  state.sources.clear();
  state.pages = [];
  state.deletedCount = 0;
  state.mergedCount = 0;
  state.currentPageIdx = 0;
  state.viewMode = 'page';
  state.zoom = 1;
  state.patches = {};
  state.texts = {};
  state.highlights = {};
  state.notes = {};
  state.signatures = {};
  state.formValues = {};
  state.formMeta = {};
  state.pageTextCache = {};
  state.pageFormCache = {};
  state.undoStack = [];
  state.redoStack = [];
}

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

export function snapshotForUndo() {
  const snap = {
    pages: state.pages.map((p) => ({
      id: p.id,
      sourceId: p.sourceId,
      sourcePageIndex: p.sourcePageIndex,
      sourceName: p.sourceName,
      split: p.split,
      thumbUrl: p.thumbUrl
    })),
    deletedCount: state.deletedCount,
    currentPageIdx: state.currentPageIdx,
    patches: deepClone(state.patches),
    texts: deepClone(state.texts),
    highlights: deepClone(state.highlights),
    notes: deepClone(state.notes),
    signatures: deepClone(state.signatures),
    formValues: deepClone(state.formValues)
  };
  state.undoStack.push(snap);
  if (state.undoStack.length > MAX_HISTORY) state.undoStack.shift();
  state.redoStack = [];
}

function applySnapshot(snap) {
  state.pages = snap.pages.map((p) => ({ ...p }));
  state.deletedCount = snap.deletedCount;
  state.currentPageIdx = Math.min(snap.currentPageIdx, Math.max(0, state.pages.length - 1));
  state.patches = deepClone(snap.patches);
  state.texts = deepClone(snap.texts);
  state.highlights = deepClone(snap.highlights);
  state.notes = deepClone(snap.notes);
  state.signatures = deepClone(snap.signatures);
  state.formValues = deepClone(snap.formValues);
}

export function undo() {
  if (!state.undoStack.length) return false;
  const current = {
    pages: state.pages.map((p) => ({ ...p })),
    deletedCount: state.deletedCount,
    currentPageIdx: state.currentPageIdx,
    patches: deepClone(state.patches),
    texts: deepClone(state.texts),
    highlights: deepClone(state.highlights),
    notes: deepClone(state.notes),
    signatures: deepClone(state.signatures),
    formValues: deepClone(state.formValues)
  };
  state.redoStack.push(current);
  const prev = state.undoStack.pop();
  applySnapshot(prev);
  return true;
}

export function redo() {
  if (!state.redoStack.length) return false;
  const current = {
    pages: state.pages.map((p) => ({ ...p })),
    deletedCount: state.deletedCount,
    currentPageIdx: state.currentPageIdx,
    patches: deepClone(state.patches),
    texts: deepClone(state.texts),
    highlights: deepClone(state.highlights),
    notes: deepClone(state.notes),
    signatures: deepClone(state.signatures),
    formValues: deepClone(state.formValues)
  };
  state.undoStack.push(current);
  const next = state.redoStack.pop();
  applySnapshot(next);
  return true;
}

export function getCurrentPage() {
  return state.pages[state.currentPageIdx] || null;
}

export function ensurePageList(map, pageId) {
  if (!map[pageId]) map[pageId] = [];
  return map[pageId];
}

export function getEditCounts() {
  const activeIds = new Set(state.pages.map((p) => p.id));
  let patches = 0;
  let texts = 0;
  let highlights = 0;
  let notes = 0;
  let signatures = 0;
  let forms = 0;
  let splitPages = 0;

  for (const p of state.pages) {
    if (p.split) splitPages += 1;
    patches += (state.patches[p.id] || []).length;
    texts += (state.texts[p.id] || []).length;
    highlights += (state.highlights[p.id] || []).length;
    notes += (state.notes[p.id] || []).length;
    signatures += (state.signatures[p.id] || []).length;
  }

  for (const [k, val] of Object.entries(state.formValues)) {
    const pageId = k.split('::')[0];
    if (!activeIds.has(pageId)) continue;
    if (val === true || (typeof val === 'string' && val.trim().length > 0)) {
      forms += 1;
    }
  }

  const total = patches + texts + highlights + notes + signatures + forms + state.deletedCount + state.mergedCount + splitPages;
  return {
    patches,
    texts,
    highlights,
    notes,
    signatures,
    forms,
    deleted: state.deletedCount,
    merged: state.mergedCount,
    splitPages,
    total
  };
}

// Recent local files (metadata only — never stores PDF bytes)
export function loadRecentFiles() {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (_) {
    return [];
  }
}

export function recordRecentFile(name, pageCount, sizeBytes) {
  try {
    const list = loadRecentFiles().filter((r) => r.name !== name);
    list.unshift({
      name,
      pageCount,
      sizeBytes,
      openedAt: Date.now()
    });
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, MAX_RECENT)));
  } catch (_) {}
}

export function clearRecentFiles() {
  try {
    localStorage.removeItem(RECENT_KEY);
  } catch (_) {}
}

// Saved Signatures (local device only)
export function loadSavedSignatures() {
  try {
    const raw = localStorage.getItem(SIGS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (_) {
    return [];
  }
}

export function saveSignatureData(dataUrl, label = 'Signature') {
  try {
    const list = loadSavedSignatures();
    if (list.some((s) => s.dataUrl === dataUrl)) return;
    list.unshift({ id: uid('sig'), label, dataUrl, createdAt: Date.now() });
    localStorage.setItem(SIGS_KEY, JSON.stringify(list.slice(0, 5)));
  } catch (_) {}
}

export function deleteSavedSignature(id) {
  try {
    const list = loadSavedSignatures().filter((s) => s.id !== id);
    localStorage.setItem(SIGS_KEY, JSON.stringify(list));
  } catch (_) {}
}
