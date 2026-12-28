// FixPDF v1 — Main UI Controller (Zero-build ES Modules, Offline-First PWA)
import { hydrateIcons, ICONS } from './icons.js';
import {
  state,
  uid,
  resetDocument,
  snapshotForUndo,
  undo,
  redo,
  getCurrentPage,
  ensurePageList,
  getEditCounts,
  loadRecentFiles,
  recordRecentFile,
  clearRecentFiles,
  loadSavedSignatures,
  saveSignatureData,
  deleteSavedSignature
} from './store.js';
import {
  loadPdfSource,
  renderPageToCanvas,
  renderThumbnail,
  extractPageText,
  extractFormFields,
  sampleBackgroundHex,
  exportPdfs
} from './pdf-engine.js';
import { pickPdfFromGoogleDrive } from './drive.js';

// Pending action when launching from one of the 3 home tool cards
let pendingHomeAction = null;

// Modal editing contexts
let activePatchCtx = null;   // { mode: 'new'|'edit', pageId, patchId?, rectNorm, itemMeta? }
let activeTextCtx = null;    // { mode: 'new'|'edit', pageId, textId?, x, y }
let activeNoteCtx = null;    // { mode: 'new'|'edit', pageId, noteId?, x, y }
let sigMode = 'draw';        // 'draw' | 'type' | 'saved'
let sigInk = '#0F4C4C';
let sigHasStroke = false;
let selectedSavedSigUrl = null;
let dragCardId = null;

// Current page geometry in CSS pixels
let currentPageGeom = { widthPt: 612, heightPt: 792, cssWidth: 360, cssHeight: 465 };
let exportBlobUrls = [];

// DOM helpers
const $ = (id) => document.getElementById(id);
let toastTimer = null;

function showToast(msg, type = 'info') {
  const el = $('toast');
  el.textContent = msg;
  el.className = `toast${type === 'success' ? ' toast-success' : type === 'warn' ? ' toast-warn' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
}

function openModal(id) {
  $(id)?.classList.remove('hidden');
}

function closeModal(id) {
  $(id)?.classList.add('hidden');
}

function formatSize(bytes) {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

function formatDateShort(ts) {
  try {
    return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  } catch (_) {
    return '';
  }
}

// =========================================================
// INITIALIZATION
// =========================================================
function init() {
  hydrateIcons();
  renderRecentFiles();
  bindHomeEvents();
  bindEditorEvents();
  bindModalEvents();
  bindSignaturePad();
  registerServiceWorker();
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

// =========================================================
// HOME SCREEN
// =========================================================
function renderRecentFiles() {
  const list = loadRecentFiles();
  const section = $('recent-section');
  const ul = $('recent-list');
  if (!list.length) {
    section.classList.add('hidden');
    return;
  }
  section.classList.remove('hidden');
  ul.innerHTML = '';
  for (const item of list) {
    const li = document.createElement('li');
    li.className = 'recent-item';
    li.innerHTML = `
      <div class="recent-item-info">
        <div class="recent-file-icon">${ICONS.file}</div>
        <div style="min-width:0">
          <div class="recent-item-name"></div>
          <div class="recent-item-meta">${item.pageCount} page${item.pageCount === 1 ? '' : 's'} · ${formatSize(item.sizeBytes)} · ${formatDateShort(item.openedAt)}</div>
        </div>
      </div>
      <button class="text-link-btn" type="button">Open</button>
    `;
    li.querySelector('.recent-item-name').textContent = item.name;
    li.querySelector('button').addEventListener('click', () => {
      showToast('Select this file from your device (files stay private and are never saved in the browser).');
      $('file-input-main').click();
    });
    ul.appendChild(li);
  }
}

function bindHomeEvents() {
  const triggerMainPicker = (action = null) => {
    pendingHomeAction = action;
    $('file-input-main').value = '';
    $('file-input-main').click();
  };

  $('btn-pick-pdf').addEventListener('click', () => triggerMainPicker(null));
  $('btn-nav-open').addEventListener('click', () => triggerMainPicker(null));
  $('btn-menu-open-pdf').addEventListener('click', () => {
    closeModal('modal-menu');
    triggerMainPicker(null);
  });

  document.querySelectorAll('[data-home-action]').forEach((btn) => {
    btn.addEventListener('click', () => triggerMainPicker(btn.getAttribute('data-home-action')));
  });

  $('btn-home-menu').addEventListener('click', () => openModal('modal-menu'));

  $('btn-clear-recent').addEventListener('click', () => {
    clearRecentFiles();
    renderRecentFiles();
    showToast('Recent list cleared.', 'success');
  });

  // Google Drive import
  const handleDriveClick = async () => {
    closeModal('modal-menu');
    try {
      const res = await pickPdfFromGoogleDrive();
      if (!res.configured) {
        openModal('modal-drive');
        return;
      }
      if (res.file) await handleOpenPrimaryPdf(res.file);
    } catch (err) {
      showToast(err?.message || 'Google Drive import failed. Try Choose PDF instead.', 'warn');
    }
  };
  $('btn-import-drive').addEventListener('click', handleDriveClick);
  $('btn-menu-drive').addEventListener('click', handleDriveClick);
  $('btn-drive-fallback-local').addEventListener('click', () => {
    closeModal('modal-drive');
    triggerMainPicker(null);
  });

  // File input change
  $('file-input-main').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (file) await handleOpenPrimaryPdf(file);
  });

  $('file-input-merge').addEventListener('change', async (e) => {
    const files = [...(e.target.files || [])];
    if (files.length) await handleMergePdfs(files);
    e.target.value = '';
  });

  // Drag & drop on home screen
  const dz = $('drop-zone');
  const home = $('screen-home');
  ['dragenter', 'dragover'].forEach((ev) => {
    home.addEventListener(ev, (e) => {
      e.preventDefault();
      dz.classList.add('drag-over');
    });
  });
  ['dragleave', 'drop'].forEach((ev) => {
    home.addEventListener(ev, (e) => {
      e.preventDefault();
      dz.classList.remove('drag-over');
    });
  });
  home.addEventListener('drop', async (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
      showToast('Please drop a PDF file.', 'warn');
      return;
    }
    await handleOpenPrimaryPdf(file);
  });
}

async function handleOpenPrimaryPdf(file) {
  try {
    showToast('Opening PDF locally…');
    resetDocument(file.name);
    const { source, pages } = await loadPdfSource(file);
    state.pages = pages;
    recordRecentFile(source.name, source.pageCount, file.size);
    renderRecentFiles();

    switchScreen('editor');
    setActiveTool(pendingHomeAction === 'sign' ? 'sign' : pendingHomeAction === 'text' ? 'text' : 'patch');
    await renderCurrentView();

    if (pendingHomeAction === 'organize') {
      openOrganizer();
    } else if (pendingHomeAction === 'sign') {
      openSignatureModal();
    }
    pendingHomeAction = null;
  } catch (err) {
    console.error(err);
    showToast('Could not open this PDF. It may be corrupted or encrypted.', 'warn');
  }
}

async function handleMergePdfs(files) {
  try {
    snapshotForUndo();
    let added = 0;
    for (const file of files) {
      const { pages } = await loadPdfSource(file);
      state.pages.push(...pages);
      added += pages.length;
    }
    state.mergedCount += added;
    updateEditorChrome();
    await renderOrganizerGrid();
    showToast(`Added ${added} page${added === 1 ? '' : 's'} to the end.`, 'success');
  } catch (err) {
    console.error(err);
    showToast('Could not merge one of the selected PDFs.', 'warn');
  }
}

function switchScreen(screen) {
  state.screen = screen;
  $('screen-home').classList.toggle('active', screen === 'home');
  $('screen-editor').classList.toggle('active', screen === 'editor');
  if (screen === 'home') {
    $('markup-popover').classList.add('hidden');
  }
}

// =========================================================
// EDITOR WORKSPACE
// =========================================================
function bindEditorEvents() {
  $('btn-editor-home').addEventListener('click', () => {
    const counts = getEditCounts();
    if (counts.total > 0 && !confirm('Leave this PDF? Unsaved edits will be cleared.')) return;
    switchScreen('home');
  });

  $('btn-undo').addEventListener('click', async () => {
    if (undo()) {
      await renderCurrentView();
      showToast('Undid last change');
    }
  });

  $('btn-redo').addEventListener('click', async () => {
    if (redo()) {
      await renderCurrentView();
      showToast('Redid change');
    }
  });

  $('btn-view-page').addEventListener('click', async () => {
    state.viewMode = 'page';
    await renderCurrentView();
  });
  $('btn-view-read').addEventListener('click', async () => {
    state.viewMode = 'read';
    await renderCurrentView();
  });
  $('btn-read-jump-page').addEventListener('click', async () => {
    state.viewMode = 'page';
    await renderCurrentView();
  });

  // Zoom controls
  $('btn-zoom-out').addEventListener('click', async () => {
    state.zoom = Math.max(0.6, Math.round((state.zoom - 0.15) * 100) / 100);
    await renderPageView();
  });
  $('btn-zoom-in').addEventListener('click', async () => {
    state.zoom = Math.min(2.4, Math.round((state.zoom + 0.15) * 100) / 100);
    await renderPageView();
  });
  $('btn-zoom-fit').addEventListener('click', async () => {
    state.zoom = 1;
    await renderPageView();
  });

  // Reading font size controls
  $('btn-font-dec').addEventListener('click', () => {
    state.readFontSize = Math.max(13, state.readFontSize - 2);
    updateReadFontSize();
  });
  $('btn-font-inc').addEventListener('click', () => {
    state.readFontSize = Math.min(24, state.readFontSize + 2);
    updateReadFontSize();
  });

  // Page navigation
  $('btn-prev-page').addEventListener('click', () => goToPage(state.currentPageIdx - 1));
  $('btn-next-page').addEventListener('click', () => goToPage(state.currentPageIdx + 1));

  // Organizer triggers
  $('btn-open-organizer-strip').addEventListener('click', openOrganizer);
  $('btn-tool-organize').addEventListener('click', openOrganizer);

  // Tool dock buttons
  document.querySelectorAll('.tool-tab[data-tool]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tool = btn.getAttribute('data-tool');
      setActiveTool(tool);
      if (tool === 'sign') {
        openSignatureModal();
      }
    });
  });

  // Markup subbar popover
  document.querySelectorAll('#markup-popover [data-markup]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.markupMode = btn.getAttribute('data-markup');
      document.querySelectorAll('#markup-popover [data-markup]').forEach((b) => b.classList.toggle('active', b === btn));
      updateToolHint();
    });
  });
  document.querySelectorAll('#markup-popover [data-color]').forEach((sw) => {
    sw.addEventListener('click', () => {
      state.highlightColor = sw.getAttribute('data-color');
      document.querySelectorAll('#markup-popover [data-color]').forEach((s) => s.classList.toggle('active', s === sw));
    });
  });

  // Export button
  $('btn-export-open').addEventListener('click', openExportModal);

  // Stage pointer interactions (drag-to-patch box, tap-to-type, drag-to-highlight, tap-to-note)
  bindPageCardPointerEvents();

  // Keyboard shortcuts (Undo/Redo & page arrows on laptop)
  window.addEventListener('keydown', (e) => {
    if (state.screen !== 'editor') return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) $('btn-redo').click();
      else $('btn-undo').click();
    }
  });

  // Responsive refit on window resize/rotate
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    if (state.screen !== 'editor' || state.viewMode !== 'page') return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => renderPageView(), 180);
  });
}

function setActiveTool(tool) {
  state.tool = tool;
  document.querySelectorAll('.tool-tab[data-tool]').forEach((btn) => {
    const active = btn.getAttribute('data-tool') === tool;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });

  const pageCard = $('page-card');
  pageCard.className = `page-card tool-${tool}`;
  $('text-hit-layer').classList.toggle('active', tool === 'patch');
  $('markup-popover').classList.toggle('hidden', !(state.screen === 'editor' && state.viewMode === 'page' && tool === 'markup'));
  updateToolHint();
}

function updateToolHint() {
  const txt = $('tool-hint-text');
  if (state.viewMode === 'read') {
    txt.textContent = 'Reading View: tap any word or line to fix a typo without pinching.';
    return;
  }
  switch (state.tool) {
    case 'patch':
      txt.textContent = 'Tap any word to patch it, or drag a box over scanned text.';
      break;
    case 'text':
      txt.textContent = 'Tap a highlighted form box to fill it, or tap anywhere to add text.';
      break;
    case 'markup':
      txt.textContent = state.markupMode === 'highlight'
        ? 'Drag across any area to highlight it.'
        : 'Tap anywhere on the page to drop a sticky note.';
      break;
    case 'sign':
      txt.textContent = 'Tap Sign again to add a signature, or drag to move/resize one.';
      break;
    default:
      txt.textContent = '';
  }
}

function updateReadFontSize() {
  $('read-content').style.fontSize = `${state.readFontSize}px`;
  $('read-font-label').textContent = `${state.readFontSize}px`;
}

function updateEditorChrome() {
  $('editor-filename').textContent = state.fileName;
  const counts = getEditCounts();
  const badge = $('editor-edit-badge');
  if (counts.total > 0) {
    badge.textContent = `${counts.total} change${counts.total === 1 ? '' : 's'}`;
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }

  $('btn-undo').disabled = state.undoStack.length === 0;
  $('btn-redo').disabled = state.redoStack.length === 0;

  const total = state.pages.length;
  const idx = state.currentPageIdx;
  $('page-counter').textContent = `${idx + 1} / ${total}`;
  $('btn-prev-page').disabled = idx <= 0;
  $('btn-next-page').disabled = idx >= total - 1;

  // Quick page selector dots
  const dots = $('page-strip-dots');
  dots.innerHTML = '';
  state.pages.forEach((p, i) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `page-dot${i === idx ? ' active' : ''}${p.split ? ' is-split' : ''}`;
    btn.textContent = String(i + 1);
    btn.title = p.split ? `Page ${i + 1} (Split)` : `Page ${i + 1}`;
    btn.addEventListener('click', () => goToPage(i));
    dots.appendChild(btn);
  });

  // View toggle state
  const isPage = state.viewMode === 'page';
  $('btn-view-page').classList.toggle('active', isPage);
  $('btn-view-page').setAttribute('aria-selected', String(isPage));
  $('btn-view-read').classList.toggle('active', !isPage);
  $('btn-view-read').setAttribute('aria-selected', String(!isPage));
  $('zoom-controls').classList.toggle('hidden', !isPage);
  $('read-controls').classList.toggle('hidden', isPage);
  $('page-view-container').classList.toggle('hidden', !isPage);
  $('read-view-container').classList.toggle('hidden', isPage);
  $('markup-popover').classList.toggle('hidden', !(state.screen === 'editor' && isPage && state.tool === 'markup'));
  $('btn-zoom-fit').textContent = `${Math.round(state.zoom * 100)}%`;

  updateToolHint();
}

async function goToPage(newIdx) {
  if (newIdx < 0 || newIdx >= state.pages.length) return;
  state.currentPageIdx = newIdx;
  await renderCurrentView();
}

async function renderCurrentView() {
  updateEditorChrome();
  if (state.viewMode === 'page') {
    await renderPageView();
  } else {
    await renderReadingView();
  }
}

async function renderPageView() {
  const pageEntry = getCurrentPage();
  if (!pageEntry) return;

  const loading = $('page-loading');
  loading.classList.remove('hidden');

  try {
    const stageW = Math.max(280, $('editor-stage').clientWidth - 22);
    const fitW = Math.min(stageW, 820);
    const targetW = Math.max(240, Math.round(fitW * state.zoom));

    const canvas = $('pdf-canvas');
    currentPageGeom = await renderPageToCanvas(pageEntry, canvas, targetW);
    const pageCard = $('page-card');
    pageCard.style.width = `${currentPageGeom.cssWidth}px`;
    pageCard.style.height = `${currentPageGeom.cssHeight}px`;

    const [textData, formFields] = await Promise.all([
      extractPageText(pageEntry),
      extractFormFields(pageEntry)
    ]);

    renderTextHitLayer(pageEntry, textData);
    renderFormLayer(pageEntry, formFields);
    renderAnnotationLayer(pageEntry);
    updateEditorChrome();
  } finally {
    loading.classList.add('hidden');
  }
}

function renderTextHitLayer(pageEntry, textData) {
  const layer = $('text-hit-layer');
  layer.innerHTML = '';
  layer.classList.toggle('active', state.tool === 'patch');

  for (const item of textData.items) {
    const div = document.createElement('button');
    div.type = 'button';
    div.className = 'text-hit';
    div.style.left = `${item.x * 100}%`;
    div.style.top = `${item.y * 100}%`;
    div.style.width = `${Math.max(item.w * 100, 1.8)}%`;
    div.style.height = `${Math.max(item.h * 100, 1.5)}%`;
    div.title = `Patch "${item.text}"`;
    div.addEventListener('click', (e) => {
      if (state.tool !== 'patch') return;
      e.stopPropagation();
      openNewPatchFromItem(pageEntry, item);
    });
    layer.appendChild(div);
  }
}

function renderFormLayer(pageEntry, formFields) {
  const layer = $('form-layer');
  layer.innerHTML = '';
  const scaleRatio = currentPageGeom.cssWidth / currentPageGeom.widthPt;

  for (const field of formFields) {
    const val = state.formValues[field.key];
    if (field.type === 'checkbox') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `pdf-form-checkbox${val ? ' checked' : ''}`;
      btn.style.left = `${field.rectNorm.x * 100}%`;
      btn.style.top = `${field.rectNorm.y * 100}%`;
      btn.style.width = `${field.rectNorm.w * 100}%`;
      btn.style.height = `${field.rectNorm.h * 100}%`;
      btn.style.fontSize = `${Math.max(10, field.rectNorm.h * currentPageGeom.cssHeight * 0.7)}px`;
      btn.textContent = val ? '✓' : '';
      btn.setAttribute('aria-label', field.fieldName);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        snapshotForUndo();
        state.formValues[field.key] = !state.formValues[field.key];
        renderFormLayer(pageEntry, formFields);
        updateEditorChrome();
      });
      layer.appendChild(btn);
    } else {
      const el = document.createElement(field.multiline ? 'textarea' : 'input');
      if (!field.multiline) el.type = 'text';
      el.className = 'pdf-form-field';
      el.value = typeof val === 'string' ? val : '';
      el.placeholder = field.fieldName;
      el.style.left = `${field.rectNorm.x * 100}%`;
      el.style.top = `${field.rectNorm.y * 100}%`;
      el.style.width = `${field.rectNorm.w * 100}%`;
      el.style.height = `${field.rectNorm.h * 100}%`;
      el.style.fontSize = `${Math.max(10, Math.min(18, (field.fontSizePt || 11) * scaleRatio))}px`;
      el.addEventListener('click', (e) => e.stopPropagation());
      el.addEventListener('pointerdown', (e) => e.stopPropagation());
      el.addEventListener('focus', () => snapshotForUndo(), { once: true });
      el.addEventListener('input', () => {
        state.formValues[field.key] = el.value;
        updateEditorChrome();
      });
      layer.appendChild(el);
    }
  }
}

function renderAnnotationLayer(pageEntry) {
  const layer = $('annotation-layer');
  layer.innerHTML = '';
  const pid = pageEntry.id;
  const scaleRatio = currentPageGeom.cssWidth / currentPageGeom.widthPt;

  // Highlights
  for (const h of state.highlights[pid] || []) {
    const el = document.createElement('div');
    el.className = 'anno-highlight';
    el.style.left = `${h.x * 100}%`;
    el.style.top = `${h.y * 100}%`;
    el.style.width = `${h.w * 100}%`;
    el.style.height = `${h.h * 100}%`;
    el.style.background = h.color || '#F7DF8B';
    el.title = 'Tap to remove highlight';
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      if (confirm('Remove this highlight?')) {
        snapshotForUndo();
        state.highlights[pid] = state.highlights[pid].filter((x) => x.id !== h.id);
        renderAnnotationLayer(pageEntry);
        updateEditorChrome();
      }
    });
    layer.appendChild(el);
  }

  // Patches
  for (const p of state.patches[pid] || []) {
    const el = document.createElement('div');
    el.className = 'anno-patch';
    el.style.left = `${p.x * 100}%`;
    el.style.top = `${p.y * 100}%`;
    el.style.minWidth = `${p.w * 100}%`;
    el.style.height = `${Math.max(p.h * 100, 2.2)}%`;
    el.style.background = p.bgColor || '#FFFFFF';
    el.style.color = p.textColor || '#22312F';
    el.style.fontSize = `${Math.max(8, (p.fontSizePt || 12) * scaleRatio)}px`;
    el.style.fontWeight = p.isBold ? '700' : '400';
    el.style.fontStyle = p.isItalic ? 'italic' : 'normal';
    el.style.fontFamily = p.isMono ? '"Courier New", monospace' : p.isSerif ? 'Georgia, serif' : 'Arial, sans-serif';
    el.textContent = p.replacementText;
    el.title = 'Tap to edit patch';
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      openEditPatchModal(pageEntry, p);
    });
    layer.appendChild(el);
  }

  // Tap-to-type text boxes (draggable + tap to edit)
  for (const t of state.texts[pid] || []) {
    const el = document.createElement('div');
    el.className = 'anno-text';
    el.style.left = `${t.x * 100}%`;
    el.style.top = `${t.y * 100}%`;
    el.style.fontSize = `${Math.max(9, (t.fontSizePt || 12) * scaleRatio)}px`;
    el.style.color = t.color || '#22312F';
    el.textContent = t.text;
    makeDraggable(el, t, () => {
      openEditTextModal(pageEntry, t);
    });
    layer.appendChild(el);
  }

  // Sticky Notes
  for (const n of state.notes[pid] || []) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'anno-note';
    el.style.left = `${n.x * 100}%`;
    el.style.top = `${n.y * 100}%`;
    el.innerHTML = ICONS.note;
    el.title = n.text;
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      openEditNoteModal(pageEntry, n);
    });
    layer.appendChild(el);
  }

  // Signatures (draggable + resizable + quick delete)
  for (const s of state.signatures[pid] || []) {
    const el = document.createElement('div');
    el.className = 'anno-signature';
    el.style.left = `${s.x * 100}%`;
    el.style.top = `${s.y * 100}%`;
    el.style.width = `${s.w * 100}%`;
    el.style.height = `${s.h * 100}%`;
    el.innerHTML = `
      <img src="${s.dataUrl}" alt="Signature" draggable="false" />
      <div class="anno-sig-controls">
        <button class="sig-mini-del" type="button" aria-label="Remove signature">×</button>
      </div>
      <div class="sig-resize-handle" aria-label="Resize signature"></div>
    `;
    el.querySelector('.sig-mini-del').addEventListener('pointerdown', (e) => e.stopPropagation());
    el.querySelector('.sig-mini-del').addEventListener('click', (e) => {
      e.stopPropagation();
      snapshotForUndo();
      state.signatures[pid] = state.signatures[pid].filter((x) => x.id !== s.id);
      renderAnnotationLayer(pageEntry);
      updateEditorChrome();
    });

    makeDraggable(el, s);
    makeResizable(el.querySelector('.sig-resize-handle'), el, s);
    layer.appendChild(el);
  }
}

function makeDraggable(el, model, onTap) {
  let startX = 0;
  let startY = 0;
  let origX = 0;
  let origY = 0;
  let moved = false;

  el.addEventListener('pointerdown', (e) => {
    if (e.target.classList.contains('sig-resize-handle') || e.target.classList.contains('sig-mini-del')) return;
    e.stopPropagation();
    el.setPointerCapture(e.pointerId);
    startX = e.clientX;
    startY = e.clientY;
    origX = model.x;
    origY = model.y;
    moved = false;
  });

  el.addEventListener('pointermove', (e) => {
    if (!el.hasPointerCapture?.(e.pointerId)) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (Math.hypot(dx, dy) > 4) moved = true;
    if (!moved) return;
    const card = $('page-card').getBoundingClientRect();
    model.x = Math.max(0, Math.min(0.95, origX + dx / card.width));
    model.y = Math.max(0, Math.min(0.95, origY + dy / card.height));
    el.style.left = `${model.x * 100}%`;
    el.style.top = `${model.y * 100}%`;
  });

  el.addEventListener('pointerup', (e) => {
    if (el.hasPointerCapture?.(e.pointerId)) el.releasePointerCapture(e.pointerId);
    if (!moved && onTap) onTap();
  });
}

function makeResizable(handle, parentEl, model) {
  let startX = 0;
  let origW = 0;
  let origH = 0;
  const aspect = model.h / Math.max(model.w, 0.01);

  handle.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    handle.setPointerCapture(e.pointerId);
    startX = e.clientX;
    origW = model.w;
    origH = model.h;
  });

  handle.addEventListener('pointermove', (e) => {
    if (!handle.hasPointerCapture?.(e.pointerId)) return;
    const card = $('page-card').getBoundingClientRect();
    const dx = (e.clientX - startX) / card.width;
    const newW = Math.max(0.1, Math.min(0.75, origW + dx));
    const newH = Math.max(0.03, newW * aspect);
    model.w = newW;
    model.h = newH;
    parentEl.style.width = `${model.w * 100}%`;
    parentEl.style.height = `${model.h * 100}%`;
  });

  handle.addEventListener('pointerup', (e) => {
    if (handle.hasPointerCapture?.(e.pointerId)) handle.releasePointerCapture(e.pointerId);
  });
}

// Pointer drawing on empty page card (drag mask box for patch, tap for text/note, drag for highlight)
function bindPageCardPointerEvents() {
  const card = $('page-card');
  const preview = $('drag-preview');
  let startPt = null;
  let curPt = null;

  const toNorm = (e) => {
    const r = card.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
      y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))
    };
  };

  card.addEventListener('pointerdown', (e) => {
    if (state.viewMode !== 'page') return;
    if (e.target !== $('pdf-canvas') && e.target !== $('text-hit-layer')) return;
    if (state.tool === 'text' || state.tool === 'markup' || state.tool === 'patch') {
      startPt = toNorm(e);
      curPt = startPt;
    }
  });

  card.addEventListener('pointermove', (e) => {
    if (!startPt) return;
    curPt = toNorm(e);
    const dx = Math.abs(curPt.x - startPt.x);
    const dy = Math.abs(curPt.y - startPt.y);
    if ((state.tool === 'patch' || (state.tool === 'markup' && state.markupMode === 'highlight')) && (dx > 0.015 || dy > 0.012)) {
      preview.classList.remove('hidden');
      preview.style.left = `${Math.min(startPt.x, curPt.x) * 100}%`;
      preview.style.top = `${Math.min(startPt.y, curPt.y) * 100}%`;
      preview.style.width = `${dx * 100}%`;
      preview.style.height = `${dy * 100}%`;
    }
  });

  window.addEventListener('pointerup', () => {
    if (!startPt || !curPt) return;
    const s = startPt;
    const c = curPt;
    startPt = null;
    curPt = null;
    preview.classList.add('hidden');

    const pageEntry = getCurrentPage();
    if (!pageEntry) return;

    const dx = Math.abs(c.x - s.x);
    const dy = Math.abs(c.y - s.y);
    const isDrag = dx > 0.025 || dy > 0.015;

    if (state.tool === 'text' && !isDrag) {
      openNewTextModal(pageEntry, s.x, s.y);
    } else if (state.tool === 'markup' && state.markupMode === 'note' && !isDrag) {
      openNewNoteModal(pageEntry, s.x, s.y);
    } else if (state.tool === 'markup' && state.markupMode === 'highlight' && isDrag) {
      snapshotForUndo();
      ensurePageList(state.highlights, pageEntry.id).push({
        id: uid('hl'),
        x: Math.min(s.x, c.x),
        y: Math.min(s.y, c.y),
        w: Math.max(dx, 0.03),
        h: Math.max(dy, 0.018),
        color: state.highlightColor
      });
      renderAnnotationLayer(pageEntry);
      updateEditorChrome();
    } else if (state.tool === 'patch' && isDrag) {
      const rect = {
        x: Math.min(s.x, c.x),
        y: Math.min(s.y, c.y),
        w: Math.max(dx, 0.05),
        h: Math.max(dy, 0.022)
      };
      const bg = sampleBackgroundHex($('pdf-canvas'), rect);
      openNewPatchCustomRect(pageEntry, rect, bg);
    }
  });
}

// =========================================================
// REFLOWED READING VIEW
// =========================================================
async function renderReadingView() {
  const pageEntry = getCurrentPage();
  if (!pageEntry) return;
  $('read-page-pill').textContent = `Page ${state.currentPageIdx + 1} of ${state.pages.length}`;
  updateReadFontSize();

  const container = $('read-content');
  container.innerHTML = '<div class="read-empty">Extracting readable text…</div>';
  const textData = await extractPageText(pageEntry);

  if (!textData.hasText) {
    container.innerHTML = `
      <div class="read-empty">
        <strong>No selectable text on this page.</strong><br/>
        This looks like a scanned or image-only PDF page. Switch to <strong>Page</strong> view and drag a box with the <strong>Patch</strong> tool or tap with <strong>Type</strong> to edit visually.
      </div>
    `;
    return;
  }

  const patches = state.patches[pageEntry.id] || [];
  container.innerHTML = '';

  for (const para of textData.paragraphs) {
    const p = document.createElement('p');
    p.className = `read-para${para.isHeading ? ' is-heading' : ''}`;

    for (const line of para.lines) {
      for (const item of line.items) {
        const existingPatch = patches.find((pt) => pt.sourceItemId === item.id);
        const span = document.createElement('span');
        span.className = `read-token${existingPatch ? ' is-patched' : ''}`;
        span.textContent = existingPatch ? existingPatch.replacementText : item.text;
        span.title = existingPatch
          ? `Patched from "${item.text}" — tap to edit`
          : 'Tap to patch this text';
        span.addEventListener('click', () => {
          if (existingPatch) openEditPatchModal(pageEntry, existingPatch);
          else openNewPatchFromItem(pageEntry, item);
        });
        p.appendChild(span);
        p.appendChild(document.createTextNode(' '));
      }
    }
    container.appendChild(p);
  }
}

// =========================================================
// MODALS: PATCH, TEXT, NOTE, SIGNATURE
// =========================================================
function bindModalEvents() {
  // Generic close handlers
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.getAttribute('data-close-modal')));
  });
  document.querySelectorAll('.modal-backdrop').forEach((bd) => {
    bd.addEventListener('click', (e) => {
      if (e.target === bd) bd.classList.add('hidden');
    });
  });

  // Patch modal color sync
  $('patch-bg-color').addEventListener('input', (e) => {
    $('patch-bg-hex').textContent = e.target.value.toUpperCase();
  });
  $('text-box-color').addEventListener('input', (e) => {
    $('text-box-color-hex').textContent = e.target.value.toUpperCase();
  });

  $('btn-patch-apply').addEventListener('click', async () => {
    if (!activePatchCtx) return;
    const replacementText = $('patch-input').value;
    const fontSizePt = parseFloat($('patch-font-size').value) || 12;
    const bgColor = $('patch-bg-color').value || '#FFFFFF';
    const pageEntry = state.pages.find((p) => p.id === activePatchCtx.pageId);
    if (!pageEntry) return;

    snapshotForUndo();
    const list = ensurePageList(state.patches, pageEntry.id);
    if (activePatchCtx.mode === 'edit') {
      const existing = list.find((p) => p.id === activePatchCtx.patchId);
      if (existing) {
        existing.replacementText = replacementText;
        existing.fontSizePt = fontSizePt;
        existing.bgColor = bgColor;
      }
    } else {
      const meta = activePatchCtx.itemMeta || {};
      list.push({
        id: uid('pt'),
        sourceItemId: meta.id || null,
        originalText: meta.text || '',
        replacementText,
        x: activePatchCtx.rectNorm.x,
        y: activePatchCtx.rectNorm.y,
        w: activePatchCtx.rectNorm.w,
        h: activePatchCtx.rectNorm.h,
        fontSizePt,
        bgColor,
        textColor: '#22312F',
        isBold: Boolean(meta.isBold),
        isItalic: Boolean(meta.isItalic),
        isSerif: Boolean(meta.isSerif),
        isMono: Boolean(meta.isMono),
        isCustomFont: Boolean(meta.isCustomFont),
        fontName: meta.fontName || 'standard'
      });
    }

    closeModal('modal-patch');
    await renderCurrentView();
    showToast('Patch applied!', 'success');
  });

  $('btn-patch-delete').addEventListener('click', async () => {
    if (!activePatchCtx || activePatchCtx.mode !== 'edit') return;
    snapshotForUndo();
    state.patches[activePatchCtx.pageId] = (state.patches[activePatchCtx.pageId] || [])
      .filter((p) => p.id !== activePatchCtx.patchId);
    closeModal('modal-patch');
    await renderCurrentView();
    showToast('Patch removed');
  });

  // Text box modal
  $('btn-text-apply').addEventListener('click', async () => {
    if (!activeTextCtx) return;
    const text = $('text-box-input').value;
    if (!text.trim()) {
      showToast('Enter some text first.', 'warn');
      return;
    }
    const fontSizePt = parseFloat($('text-box-size').value) || 12;
    const color = $('text-box-color').value || '#22312F';
    const pageEntry = state.pages.find((p) => p.id === activeTextCtx.pageId);
    if (!pageEntry) return;

    snapshotForUndo();
    const list = ensurePageList(state.texts, pageEntry.id);
    if (activeTextCtx.mode === 'edit') {
      const existing = list.find((t) => t.id === activeTextCtx.textId);
      if (existing) {
        existing.text = text;
        existing.fontSizePt = fontSizePt;
        existing.color = color;
      }
    } else {
      list.push({
        id: uid('tx'),
        x: Math.min(0.88, Math.max(0.02, activeTextCtx.x)),
        y: Math.min(0.92, Math.max(0.02, activeTextCtx.y)),
        text,
        fontSizePt,
        color
      });
    }
    closeModal('modal-text');
    renderAnnotationLayer(pageEntry);
    updateEditorChrome();
    showToast('Text placed on page.', 'success');
  });

  $('btn-text-delete').addEventListener('click', async () => {
    if (!activeTextCtx || activeTextCtx.mode !== 'edit') return;
    snapshotForUndo();
    state.texts[activeTextCtx.pageId] = (state.texts[activeTextCtx.pageId] || [])
      .filter((t) => t.id !== activeTextCtx.textId);
    closeModal('modal-text');
    await renderCurrentView();
  });

  // Note modal
  $('btn-note-apply').addEventListener('click', async () => {
    if (!activeNoteCtx) return;
    const text = $('note-input').value.trim();
    if (!text) {
      showToast('Write a quick note first.', 'warn');
      return;
    }
    const pageEntry = state.pages.find((p) => p.id === activeNoteCtx.pageId);
    if (!pageEntry) return;

    snapshotForUndo();
    const list = ensurePageList(state.notes, pageEntry.id);
    if (activeNoteCtx.mode === 'edit') {
      const existing = list.find((n) => n.id === activeNoteCtx.noteId);
      if (existing) existing.text = text;
    } else {
      list.push({
        id: uid('nt'),
        x: activeNoteCtx.x,
        y: activeNoteCtx.y,
        text
      });
    }
    closeModal('modal-note');
    renderAnnotationLayer(pageEntry);
    updateEditorChrome();
    showToast('Sticky note saved.', 'success');
  });

  $('btn-note-delete').addEventListener('click', async () => {
    if (!activeNoteCtx || activeNoteCtx.mode !== 'edit') return;
    snapshotForUndo();
    state.notes[activeNoteCtx.pageId] = (state.notes[activeNoteCtx.pageId] || [])
      .filter((n) => n.id !== activeNoteCtx.noteId);
    closeModal('modal-note');
    await renderCurrentView();
  });

  // Organizer buttons
  $('btn-org-merge').addEventListener('click', () => {
    $('file-input-merge').value = '';
    $('file-input-merge').click();
  });
  $('btn-org-export').addEventListener('click', () => {
    closeModal('modal-organizer');
    openExportModal();
  });

  // Export modal buttons
  $('btn-run-export').addEventListener('click', runExport);
  $('btn-edit-another').addEventListener('click', () => {
    closeModal('modal-export');
    switchScreen('home');
  });
}

function openNewPatchFromItem(pageEntry, item) {
  const rectNorm = { x: item.x, y: item.y, w: item.w, h: item.h };
  const bg = state.viewMode === 'page' ? sampleBackgroundHex($('pdf-canvas'), rectNorm) : '#FFFFFF';
  activePatchCtx = { mode: 'new', pageId: pageEntry.id, rectNorm, itemMeta: item };

  $('patch-modal-title').textContent = 'Patch typo';
  $('patch-original-wrap').classList.remove('hidden');
  $('patch-original-text').textContent = item.text;
  $('patch-input').value = item.text;
  $('patch-font-size').value = String(item.fontSizePt || 12);
  $('patch-bg-color').value = bg;
  $('patch-bg-hex').textContent = bg.toUpperCase();
  $('btn-patch-delete').classList.add('hidden');
  $('patch-font-notice').classList.toggle('hidden', !item.isCustomFont);
  if (item.isCustomFont) {
    $('patch-font-notice-text').textContent = `Original font (${item.fontName}) isn't standard; FixPDF will match closely or use an overlay and note it on export.`;
  }
  openModal('modal-patch');
  setTimeout(() => {
    const inp = $('patch-input');
    inp.focus();
    inp.select();
  }, 60);
}

function openNewPatchCustomRect(pageEntry, rectNorm, bgColor) {
  activePatchCtx = {
    mode: 'new',
    pageId: pageEntry.id,
    rectNorm,
    itemMeta: { text: '', isCustomFont: true, fontName: 'visual mask overlay' }
  };
  $('patch-modal-title').textContent = 'Cover & replace area';
  $('patch-original-wrap').classList.add('hidden');
  $('patch-input').value = '';
  $('patch-font-size').value = String(Math.max(8, Math.round(rectNorm.h * currentPageGeom.heightPt * 0.72)));
  $('patch-bg-color').value = bgColor;
  $('patch-bg-hex').textContent = bgColor.toUpperCase();
  $('btn-patch-delete').classList.add('hidden');
  $('patch-font-notice').classList.remove('hidden');
  $('patch-font-notice-text').textContent = 'Custom area mask: covers the area cleanly and draws replacement text on top.';
  openModal('modal-patch');
  setTimeout(() => $('patch-input').focus(), 60);
}

function openEditPatchModal(pageEntry, patch) {
  activePatchCtx = { mode: 'edit', pageId: pageEntry.id, patchId: patch.id, rectNorm: patch };
  $('patch-modal-title').textContent = 'Edit patch';
  $('patch-original-wrap').classList.toggle('hidden', !patch.originalText);
  $('patch-original-text').textContent = patch.originalText || '';
  $('patch-input').value = patch.replacementText || '';
  $('patch-font-size').value = String(patch.fontSizePt || 12);
  $('patch-bg-color').value = patch.bgColor || '#FFFFFF';
  $('patch-bg-hex').textContent = (patch.bgColor || '#FFFFFF').toUpperCase();
  $('btn-patch-delete').classList.remove('hidden');
  $('patch-font-notice').classList.toggle('hidden', !patch.isCustomFont);
  openModal('modal-patch');
  setTimeout(() => $('patch-input').focus(), 60);
}

function openNewTextModal(pageEntry, x, y) {
  activeTextCtx = { mode: 'new', pageId: pageEntry.id, x, y };
  $('text-modal-title').textContent = 'Add text';
  $('text-box-input').value = '';
  $('text-box-size').value = '12';
  $('text-box-color').value = '#22312F';
  $('text-box-color-hex').textContent = '#22312F';
  $('btn-text-delete').classList.add('hidden');
  openModal('modal-text');
  setTimeout(() => $('text-box-input').focus(), 60);
}

function openEditTextModal(pageEntry, textObj) {
  activeTextCtx = { mode: 'edit', pageId: pageEntry.id, textId: textObj.id, x: textObj.x, y: textObj.y };
  $('text-modal-title').textContent = 'Edit text';
  $('text-box-input').value = textObj.text || '';
  $('text-box-size').value = String(textObj.fontSizePt || 12);
  $('text-box-color').value = textObj.color || '#22312F';
  $('text-box-color-hex').textContent = (textObj.color || '#22312F').toUpperCase();
  $('btn-text-delete').classList.remove('hidden');
  openModal('modal-text');
  setTimeout(() => $('text-box-input').focus(), 60);
}

function openNewNoteModal(pageEntry, x, y) {
  activeNoteCtx = { mode: 'new', pageId: pageEntry.id, x, y };
  $('note-modal-title').textContent = 'Add sticky note';
  $('note-input').value = '';
  $('btn-note-delete').classList.add('hidden');
  openModal('modal-note');
  setTimeout(() => $('note-input').focus(), 60);
}

function openEditNoteModal(pageEntry, note) {
  activeNoteCtx = { mode: 'edit', pageId: pageEntry.id, noteId: note.id, x: note.x, y: note.y };
  $('note-modal-title').textContent = 'Edit sticky note';
  $('note-input').value = note.text || '';
  $('btn-note-delete').classList.remove('hidden');
  openModal('modal-note');
  setTimeout(() => $('note-input').focus(), 60);
}

// =========================================================
// SIGNATURE PAD & SAVED SIGNATURES
// =========================================================
function bindSignaturePad() {
  const canvas = $('sig-canvas');
  const ctx = canvas.getContext('2d');
  let drawing = false;
  let lastPt = null;

  const getPt = (e) => {
    const r = canvas.getBoundingClientRect();
    return {
      x: (e.clientX - r.left) * (canvas.width / r.width),
      y: (e.clientY - r.top) * (canvas.height / r.height)
    };
  };

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    drawing = true;
    lastPt = getPt(e);
    ctx.beginPath();
    ctx.moveTo(lastPt.x, lastPt.y);
  });

  canvas.addEventListener('pointermove', (e) => {
    if (!drawing) return;
    const pt = getPt(e);
    ctx.strokeStyle = sigInk;
    ctx.lineWidth = 4.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
    lastPt = pt;
    sigHasStroke = true;
  });

  const endDraw = (e) => {
    if (canvas.hasPointerCapture?.(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    drawing = false;
  };
  canvas.addEventListener('pointerup', endDraw);
  canvas.addEventListener('pointercancel', endDraw);

  $('btn-sig-clear').addEventListener('click', () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    sigHasStroke = false;
  });

  document.querySelectorAll('[data-ink]').forEach((sw) => {
    sw.addEventListener('click', () => {
      sigInk = sw.getAttribute('data-ink');
      document.querySelectorAll('[data-ink]').forEach((s) => s.classList.toggle('active', s === sw));
      $('sig-type-preview').style.color = sigInk;
    });
  });

  $('sig-type-input').addEventListener('input', (e) => {
    $('sig-type-preview').textContent = e.target.value.trim() || 'Your Signature';
  });

  const switchTab = (mode) => {
    sigMode = mode;
    ['draw', 'type', 'saved'].forEach((m) => {
      $(`sig-tab-${m}`).classList.toggle('active', m === mode);
      $(`sig-panel-${m}`).classList.toggle('hidden', m !== mode);
    });
    if (mode === 'saved') renderSavedSignatures();
  };
  $('sig-tab-draw').addEventListener('click', () => switchTab('draw'));
  $('sig-tab-type').addEventListener('click', () => switchTab('type'));
  $('sig-tab-saved').addEventListener('click', () => switchTab('saved'));

  $('btn-sig-use').addEventListener('click', async () => {
    const pageEntry = getCurrentPage();
    if (!pageEntry) return;

    let dataUrl = null;
    if (sigMode === 'draw') {
      if (!sigHasStroke) {
        showToast('Draw your signature first.', 'warn');
        return;
      }
      dataUrl = canvas.toDataURL('image/png');
    } else if (sigMode === 'type') {
      const name = $('sig-type-input').value.trim();
      if (!name) {
        showToast('Type your name first.', 'warn');
        return;
      }
      dataUrl = renderTypedSignaturePng(name, sigInk);
    } else if (sigMode === 'saved') {
      dataUrl = selectedSavedSigUrl;
      if (!dataUrl) {
        showToast('Select a saved signature first.', 'warn');
        return;
      }
    }

    if (sigMode !== 'saved' && $('sig-save-checkbox').checked) {
      saveSignatureData(dataUrl, sigMode === 'type' ? $('sig-type-input').value.trim() : 'Drawn signature');
    }

    snapshotForUndo();
    ensurePageList(state.signatures, pageEntry.id).push({
      id: uid('sig'),
      x: 0.3,
      y: 0.68,
      w: 0.34,
      h: 0.11,
      dataUrl
    });

    // Clear canvas for next use
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    sigHasStroke = false;
    closeModal('modal-sign');

    if (state.viewMode === 'read') {
      state.viewMode = 'page';
      await renderCurrentView();
    } else {
      renderAnnotationLayer(pageEntry);
      updateEditorChrome();
    }
    showToast('Signature placed! Drag or resize it on the page.', 'success');
  });
}

function renderTypedSignaturePng(name, color) {
  const c = document.createElement('canvas');
  c.width = 520;
  c.height = 170;
  const ctx = c.getContext('2d');
  ctx.font = 'italic 68px "Brush Script MT", "Segoe Script", Georgia, serif';
  ctx.fillStyle = color || '#0F4C4C';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(name, c.width / 2, c.height / 2);
  return c.toDataURL('image/png');
}

function openSignatureModal() {
  renderSavedSignatures();
  openModal('modal-sign');
}

function renderSavedSignatures() {
  const list = loadSavedSignatures();
  const container = $('saved-sigs-list');
  container.innerHTML = '';
  if (!list.length) {
    container.innerHTML = '<div class="read-empty">No saved signatures yet. Draw or type one and keep "Save signature" checked.</div>';
    selectedSavedSigUrl = null;
    return;
  }
  if (!selectedSavedSigUrl || !list.some((s) => s.dataUrl === selectedSavedSigUrl)) {
    selectedSavedSigUrl = list[0].dataUrl;
  }
  for (const sig of list) {
    const row = document.createElement('div');
    row.className = `saved-sig-item${sig.dataUrl === selectedSavedSigUrl ? ' active' : ''}`;
    row.innerHTML = `
      <img src="${sig.dataUrl}" alt="${sig.label}" />
      <button class="icon-btn" type="button" aria-label="Delete saved signature">${ICONS.trash}</button>
    `;
    row.addEventListener('click', () => {
      selectedSavedSigUrl = sig.dataUrl;
      renderSavedSignatures();
    });
    row.querySelector('button').addEventListener('click', (e) => {
      e.stopPropagation();
      deleteSavedSignature(sig.id);
      renderSavedSignatures();
    });
    container.appendChild(row);
  }
}

// =========================================================
// PAGE ORGANIZER DRAWER
// =========================================================
async function openOrganizer() {
  openModal('modal-organizer');
  await renderOrganizerGrid();
}

async function renderOrganizerGrid() {
  const grid = $('org-grid');
  grid.innerHTML = '';

  const splitCount = state.pages.filter((p) => p.split).length;
  const splitPill = $('org-split-pill');
  if (splitCount > 0) {
    splitPill.textContent = `${splitCount} marked for split`;
    splitPill.classList.remove('hidden');
  } else {
    splitPill.classList.add('hidden');
  }

  for (let i = 0; i < state.pages.length; i++) {
    const p = state.pages[i];
    const card = document.createElement('div');
    card.className = `org-card${i === state.currentPageIdx ? ' is-current' : ''}${p.split ? ' is-split' : ''}`;
    card.draggable = true;
    card.dataset.pageId = p.id;

    card.innerHTML = `
      <div class="org-card-head">
        <span class="org-num-badge">${i + 1}</span>
        ${p.split ? '<span class="org-split-flag">SPLIT</span>' : ''}
      </div>
      <div class="org-thumb-wrap" title="Jump to page ${i + 1}">
        ${p.thumbUrl ? `<img src="${p.thumbUrl}" alt="Page ${i + 1}" />` : ''}
      </div>
      <div class="org-source-tag" title="${p.sourceName}">${p.sourceName}</div>
      <div class="org-card-actions">
        <button class="org-act-btn" type="button" data-act="left" ${i === 0 ? 'disabled' : ''} aria-label="Move left" title="Move earlier">${ICONS.arrowLeft}</button>
        <button class="org-act-btn" type="button" data-act="right" ${i === state.pages.length - 1 ? 'disabled' : ''} aria-label="Move right" title="Move later">${ICONS.arrowRight}</button>
        <button class="org-act-btn${p.split ? ' active' : ''}" type="button" data-act="split" aria-label="Toggle split" title="Split out into second PDF">${ICONS.scissors}</button>
        <button class="org-act-btn danger" type="button" data-act="delete" ${state.pages.length <= 1 ? 'disabled' : ''} aria-label="Delete page" title="Delete page">${ICONS.trash}</button>
      </div>
    `;

    // Lazy thumbnail render
    if (!p.thumbUrl) {
      renderThumbnail(p).then((url) => {
        if (!url) return;
        const wrap = card.querySelector('.org-thumb-wrap');
        if (wrap && !wrap.querySelector('img')) {
          const img = document.createElement('img');
          img.src = url;
          img.alt = `Page ${i + 1}`;
          wrap.prepend(img);
        }
      });
    }

    // Click thumbnail -> jump to page
    card.querySelector('.org-thumb-wrap').addEventListener('click', async () => {
      state.currentPageIdx = i;
      closeModal('modal-organizer');
      await renderCurrentView();
    });

    // Actions
    card.querySelector('[data-act="left"]').addEventListener('click', () => movePage(i, i - 1));
    card.querySelector('[data-act="right"]').addEventListener('click', () => movePage(i, i + 1));
    card.querySelector('[data-act="split"]').addEventListener('click', async () => {
      snapshotForUndo();
      p.split = !p.split;
      updateEditorChrome();
      await renderOrganizerGrid();
    });
    card.querySelector('[data-act="delete"]').addEventListener('click', async () => {
      if (state.pages.length <= 1) return;
      snapshotForUndo();
      state.pages.splice(i, 1);
      state.deletedCount += 1;
      if (state.currentPageIdx >= state.pages.length) {
        state.currentPageIdx = Math.max(0, state.pages.length - 1);
      }
      await renderCurrentView();
      await renderOrganizerGrid();
      showToast('Page deleted.', 'success');
    });

    // HTML5 drag-to-reorder
    card.addEventListener('dragstart', () => {
      dragCardId = p.id;
      card.classList.add('dragging');
    });
    card.addEventListener('dragend', () => {
      dragCardId = null;
      card.classList.remove('dragging');
      grid.querySelectorAll('.drag-target').forEach((el) => el.classList.remove('drag-target'));
    });
    card.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (dragCardId && dragCardId !== p.id) card.classList.add('drag-target');
    });
    card.addEventListener('dragleave', () => card.classList.remove('drag-target'));
    card.addEventListener('drop', async (e) => {
      e.preventDefault();
      card.classList.remove('drag-target');
      if (!dragCardId || dragCardId === p.id) return;
      const fromIdx = state.pages.findIndex((x) => x.id === dragCardId);
      const toIdx = state.pages.findIndex((x) => x.id === p.id);
      if (fromIdx >= 0 && toIdx >= 0) await movePage(fromIdx, toIdx);
    });

    grid.appendChild(card);
  }
}

async function movePage(fromIdx, toIdx) {
  if (toIdx < 0 || toIdx >= state.pages.length || fromIdx === toIdx) return;
  snapshotForUndo();
  const currentId = getCurrentPage()?.id;
  const [moved] = state.pages.splice(fromIdx, 1);
  state.pages.splice(toIdx, 0, moved);
  const newCurrent = state.pages.findIndex((p) => p.id === currentId);
  if (newCurrent >= 0) state.currentPageIdx = newCurrent;
  updateEditorChrome();
  await renderOrganizerGrid();
}

// =========================================================
// EXPORT / SAVE CONFIRMATION
// =========================================================
function clearExportBlobUrls() {
  for (const url of exportBlobUrls) URL.revokeObjectURL(url);
  exportBlobUrls = [];
}

function openExportModal() {
  clearExportBlobUrls();
  const c = getEditCounts();
  const box = $('export-summary-box');
  const lines = [
    ['Output pages', `${state.pages.length}`],
    c.patches ? ['Typo patches', `${c.patches}`] : null,
    c.forms ? ['Form fields filled', `${c.forms}`] : null,
    c.texts ? ['Text boxes added', `${c.texts}`] : null,
    c.highlights ? ['Highlights', `${c.highlights}`] : null,
    c.notes ? ['Sticky notes', `${c.notes}`] : null,
    c.signatures ? ['Signatures', `${c.signatures}`] : null,
    c.merged ? ['Pages merged in', `${c.merged}`] : null,
    c.deleted ? ['Pages removed', `${c.deleted}`] : null,
    c.splitPages && c.splitPages < state.pages.length ? ['Split range pages', `${c.splitPages} (exports as 2 PDFs)`] : null
  ].filter(Boolean);

  box.innerHTML = lines.map(([k, v]) => `<div class="summary-line"><span>${k}</span><strong>${v}</strong></div>`).join('');
  $('export-warning-box').classList.add('hidden');
  $('export-progress').classList.add('hidden');
  $('export-done-actions').classList.add('hidden');
  $('export-footer-initial').classList.remove('hidden');
  openModal('modal-export');
}

async function runExport() {
  $('export-footer-initial').classList.add('hidden');
  $('export-progress').classList.remove('hidden');

  try {
    const result = await exportPdfs();
    clearExportBlobUrls();

    const baseName = state.fileName.replace(/\.pdf$/i, '');
    const mainUrl = URL.createObjectURL(new Blob([result.mainBytes], { type: 'application/pdf' }));
    exportBlobUrls.push(mainUrl);

    const mainLink = $('link-download-main');
    mainLink.href = mainUrl;
    mainLink.download = result.splitBytes ? `${baseName}-main.pdf` : `${baseName}-fixed.pdf`;
    $('label-download-main').textContent = result.splitBytes
      ? `Download Main PDF (${result.mainPageCount} page${result.mainPageCount === 1 ? '' : 's'})`
      : `Download PDF (${result.mainPageCount} page${result.mainPageCount === 1 ? '' : 's'})`;

    const splitLink = $('link-download-split');
    if (result.splitBytes) {
      const splitUrl = URL.createObjectURL(new Blob([result.splitBytes], { type: 'application/pdf' }));
      exportBlobUrls.push(splitUrl);
      splitLink.href = splitUrl;
      splitLink.download = `${baseName}-split.pdf`;
      $('label-download-split').textContent = `Download Split Range (${result.splitPageCount} page${result.splitPageCount === 1 ? '' : 's'})`;
      splitLink.classList.remove('hidden');
    } else {
      splitLink.classList.add('hidden');
    }

    if (result.warnings.length) {
      const warnBox = $('export-warning-box');
      warnBox.innerHTML = `<strong>Note:</strong> ${result.warnings.length} edit${result.warnings.length === 1 ? '' : 's'} used a close font or crisp overlay:<br/>• ${result.warnings.slice(0, 4).join('<br/>• ')}`;
      warnBox.classList.remove('hidden');
    }

    $('export-progress').classList.add('hidden');
    $('export-done-actions').classList.remove('hidden');
    showToast('Ready to download! All edits applied locally.', 'success');
  } catch (err) {
    console.error(err);
    $('export-progress').classList.add('hidden');
    $('export-footer-initial').classList.remove('hidden');
    showToast('Export failed. Try removing unusual edits and retry.', 'warn');
  }
}

init();
