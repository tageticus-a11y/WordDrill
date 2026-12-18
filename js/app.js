// UI: Today (current cards), Prepared (next cards), Weekly check, Archive, Settings. All changes go through the sync engine
// as ops (see js/ops.js, js/sync.js); the UI never writes files itself.

import { createDropbox, AuthError, REDIRECT_URI } from './dropbox.js';
import { createEngine } from './sync.js';
import { createDemoDropbox } from './demo.js';
import { allCards, normalizeBody } from './format.js';
import { today, weekday, WEEKDAYS, WEEK_FILES, isDue, isOverdue, missedDays, monthLabel } from './dates.js';
import {
  CURRENT, STATE, PREPARED, addOp, editOp, deleteOp, restoreOp, orderOp, archiveOp, moveOp, stateOp,
  findCard, targetsOf, rememberPlan, toTodayOp, toPreparedOp, preparedShortage, backToTodayOp, sectionOp,
  sectionsList, activeSections, sectionKey, addSectionPlan, renameSectionPlan, removeSectionPlan, moveSectionPlan,
  splitPlan, splitAllPlan, splitParts, coverage, coverageText, minCoverage, daysText, mergePlan, queueAddOp, queueToPreparedPlan, queueToEndPlan, toTopPlan, forgotPlan, ATTEMPTS, attemptOps, clearAttemptsOps, CHALLENGE, challengeResultOps, clearChallengeOps
} from './ops.js';
import { queueSettings, queueFiles, isQueueFile, queueNumber, queuePath, appendTarget, soonTarget, QUEUE_SECTION, soonDaysOf, soonPlace, clampDays } from './queue.js';
import { createVersions } from './versions.js';
import { captureText, captureMode, captureUrl, bookmarklet, joinCapture, CAPTURE_LOCK } from './capture.js';
import { mountTimer } from './timer-ui.js';
import { timerSettings, clampTotal, shortcutOf, shortcutLabel, matchesShortcut, DEFAULT_SHORTCUT } from './timer.js';
import { DEFAULT_IMAGE_PROMPT, imagePromptOf, buildImageText } from './recall.js';
import { PICTURE_DIR, picturePath, pictureProblem, firstImage } from './picture.js';
import { createLog, opBrief, cardBrief, docBrief, LOG_DIR, LOG_DAYS, localTime } from './log.js';
import { DEFAULT_CHECK_PROMPT, promptOf, recallFor, typedTexts, buildCheckText, copyShortcutOf, DEFAULT_COPY_SHORTCUT, checkTypedFor, attemptBody, previousText } from './recall.js';
import { cardPromptOf, wordOf, pickKnown, buildCardPrompt, DEFAULT_CARD_PROMPT } from './cardprompt.js';
import { challengeOf, buildChallenge, challengeId, challengeWordsFor, DEFAULT_CHALLENGE_PROMPT } from './challenge.js';
import { toDom, plainText, toggleWrap, toggleLinePrefix, toggleFence, firstLine, insertTable, insertRule } from './markdown.js';

const APP_VERSION = '50';   // shown in Settings; keep in step with CACHE in sw.js
const CORE = [CURRENT, PREPARED, STATE, ATTEMPTS, CHALLENGE, ...WEEK_FILES];
const $ = s => document.querySelector(s);

/* ============ Storage ============ */
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
  set(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); }
    catch (e) { toast('Couldn’t save on this device: browser storage is full.', { error: true }); }
  },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} }
};
const DEMO = new URLSearchParams(location.search).has('demo');   // fake Dropbox in browser storage, for trying the UI
// Earlier texts of cards for this session only (sessionStorage): a safety net for autosave
const versions = createVersions({
  get(k) { try { return JSON.parse(sessionStorage.getItem(k)); } catch (e) { return null; } },
  set(k, v) { try { sessionStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
});
const dbx = DEMO ? createDemoDropbox(store) : createDropbox(store);
// Capture window (?add=…, opened by the bookmarklet in Settings): works like a separate device with its own
// storage keys, so it never overwrites the pending changes of a WordDrill tab that is open at the same time.
// Its engine is made once it holds the capture lock (see startCapture).
// WD Add (add.html → ?app=add) is the same page as a small app of its own: after Save the next note is ready.
const { capture: CAPTURE, app: APP_MODE } = captureMode(location.search);
const CAPTURE_KEY = DEMO ? 'demo.capture' : 'wd.capture';
const DRAFT_KEY = CAPTURE ? 'wd.captureDraft' : 'wd.draft';
// The activity log (js/log.js): actions on this device and Dropbox's answers, for the last few days. Uploaded
// as log/<device>.jsonl so a problem can be traced later by its time. Not on the capture pages.
const log = CAPTURE ? null : createLog(store, DEMO ? 'demo.log' : 'wd.log');
const L = (kind, data) => { if (log) log.add(kind, data); };
// This device's name in the log file: its kind and a random tag kept in this browser's storage
function deviceName() {
  let tag = store.get('wd.device');
  if (!tag) { tag = Math.random().toString(36).slice(2, 6); store.set('wd.device', tag); }
  const ua = navigator.userAgent;
  return (/iPhone|iPad|iPod/.test(ua) ? 'iphone' : /Android/.test(ua) ? 'android' : 'pc') + (navigator.standalone || matchMedia('(display-mode: standalone)').matches ? '-app' : '') + '-' + tag;
}
// The api the engine uses, with every call and its answer (or error) in the log
function loggedApi(api) {
  const wrap = (name, brief) => async (...a) => {
    try { const r = await api[name](...a); L('dropbox', { call: name, ...brief(a, r) }); return r; }
    catch (e) { L('dropbox', { call: name, path: a[0], error: e.message || String(e), status: e.status, conflict: e.conflict || undefined, offline: e instanceof TypeError || undefined }); throw e; }
  };
  return { ...api,
    list: wrap('list', (a, r) => ({ files: r.length })),
    download: wrap('download', (a, r) => ({ path: a[0], found: !!r, rev: r ? r.rev : undefined, bytes: r ? r.text.length : undefined })),
    upload: wrap('upload', (a, r) => ({ path: a[0], baseRev: a[2] || null, rev: r && r.rev, bytes: a[1].length })),
    remove: wrap('remove', a => ({ path: a[0], rev: a[1] })) };
}
let engine = CAPTURE ? null : createEngine({ api: loggedApi(dbx.api), storage: store, key: DEMO ? 'demo.data' : 'wd.data' });

/* ============ UI state ============ */
let tab = store.get('wd.tab') || 'today';
let checkDay = null;                        // weekday number picked in Weekly check; null = today
let archiveKey = null, archiveMonth = null, archiveQuery = '';
let prepArea = store.get('wd.prepArea');      // Preparation: the area sub-tab shown
let prepView = store.get('wd.prepView') === 'queue' ? 'queue' : 'prepared';   // Preparation: Prepared or Queue
const queueAt = {};                          // area key → the queue file shown (front by default)
let quickArea = store.get('wd.quickArea');   // Today → Add to a queue: the area key picked
let editing = store.get(DRAFT_KEY);         // { path, section, id|null, index?, text } — survives reloads
let menuFor = null;                         // card id whose extra actions are shown
let renderPending = false;
let showLater = false;
const revealed = new Set();                 // Weekly check: cards whose answer is shown (collapsed by default)
let animateNext = false;                    // the next render slides cards to their new places
let timer = null;                           // the header timer (js/timer-ui.js)
let recordingShortcut = null;               // Settings: 'timer' / 'copy' while waiting for a new shortcut

// Recall: cards typed from memory (this browser only, for today) before Today's list is shown. The list is
// hidden at the start of a session, after a long break (LIST_HIDE_AFTER) and after a visit to Prepared; hiding
// clears the typed cards. (k = 'today': the code keeps the key so another list could use it again.)
const RECALL = { today: { key: 'wd.recall', shown: 'wd.listShown' } };
const recalls = { today: recallFor(store.get(RECALL.today.key), today()) };
store.del('wd.recallCheck');                // the weekly check had a Recall list until v18
// Weekly check: what is typed under each collapsed card (this browser only, for today), shown next to the card
let checkTyped = checkTypedFor(store.get('wd.checkTyped'), today());
const typedFor = id => { checkTyped = checkTypedFor(checkTyped, today()); return checkTyped.byId[id] || ''; };
const setTypedFor = (id, text) => {
  checkTyped = checkTypedFor(checkTyped, today());
  if (text.trim()) checkTyped.byId[id] = text; else delete checkTyped.byId[id];
  store.set('wd.checkTyped', checkTyped);
};
let focusRecall = null;                     // typed card to focus after the next render
const LIST_HIDE_AFTER = 30 * 60 * 1000;
const session = {
  get(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { if (v == null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, v); } catch (e) {} }
};
const listShown = k => session.get(RECALL[k].shown) === today();
const setListShown = (k, on) => session.set(RECALL[k].shown, on ? today() : null);

/* ============ Small helpers ============ */
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k);
  return e;
}
// Runs fn and puts the page back where it was: iOS scrolls on its own when a text box changes or
// shrinks for a moment (the editor then jumped to the top of the card)
function keepScroll(fn) {
  const x = window.scrollX, y = window.scrollY;
  fn();
  if (window.scrollX !== x || window.scrollY !== y) window.scrollTo(x, y);
}
// Fits a text box to its text. Growing needs no measuring; shrinking sets the height to auto for a
// moment, which makes the page shorter, so the scroll position is kept.
function fitHeight(t) {
  if (t.scrollHeight > t.clientHeight) { t.style.height = t.scrollHeight + 2 + 'px'; return; }
  keepScroll(() => { t.style.height = 'auto'; t.style.height = t.scrollHeight + 2 + 'px'; });
}
// Changes only the part of the text that differs (a toolbar edit), instead of replacing the whole value,
// which moves the caret to the end and makes iOS scroll there and back
function replaceText(t, value) {
  const old = t.value;
  if (old === value) return;
  let a = 0;
  while (a < old.length && a < value.length && old[a] === value[a]) a++;
  let b = 0;
  while (b < old.length - a && b < value.length - a && old[old.length - 1 - b] === value[value.length - 1 - b]) b++;
  t.setRangeText(value.slice(a, value.length - b), a, old.length - b, 'preserve');
}
const btn = (text, onclick, cls, title) => h('button', { type: 'button', class: cls, onclick, title, 'aria-label': title }, text);
const shortDate = d => { if (!d) return ''; const [y, m, dd] = d.split('-').map(Number); return new Date(y, m - 1, dd).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); };
const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');

let toastTimer;
function toast(msg, opts = {}) {
  const el = $('#toast');
  el.replaceChildren(h('span', { text: msg }));
  if (opts.undo) el.append(btn('Undo', () => { el.className = ''; opts.undo(); }, 'link'));
  el.className = 'show' + (opts.error ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ''; }, opts.error ? 7000 : opts.undo ? 6000 : 2500);
}
const OFFLINE = 'Offline — changes are kept on this device';
function updateStatus(text) {
  if (!engine) return;   // a capture window still waiting for its engine
  const n = engine.pending();
  $('#sync').textContent = text || (!navigator.onLine ? OFFLINE : n ? plural(n, 'change') + ' to save' : 'Synced');
}
function show(id) { ['login', 'app'].forEach(s => { $('#' + s).hidden = s !== id; }); }

/* ============ Sync ============ */
function handleErr(e) {
  console.error(e);
  L('error', { msg: e && e.message, name: e && e.name });
  if (e instanceof AuthError) { show('login'); toast(e.message, { error: true }); return; }
  if (e instanceof TypeError) { updateStatus(OFFLINE); return; }
  toast(e.message, { error: true });
}
let flushTimer;
function scheduleFlush() { clearTimeout(flushTimer); flushTimer = setTimeout(flush, 600); }
async function flush() {
  if (!engine) return;
  if (!dbx.connected() || !engine.pending()) return updateStatus();
  if (!navigator.onLine) return updateStatus();
  updateStatus('Saving…');
  try { await engine.flush(); updateStatus(); } catch (e) { handleErr(e); }
}
async function sync() {
  if (!engine || !dbx.connected()) return;
  if (!navigator.onLine) return updateStatus();
  updateStatus('Syncing…');
  try {
    if (CAPTURE) { await engine.sync([STATE, PREPARED]); updateStatus(); return; }
    await flushCaptureLeftovers();
    const changed = await engine.sync(CORE);
    if (changed.length) L('sync', { changed, today: docBrief(engine.doc(CURRENT)) });
    syncPicture();
    syncLog();
    if (changed.length) backgroundRender();
    updateStatus();
  } catch (e) { handleErr(e); }
}
// ops / undo: one op or a list; Undo in the toast commits the undo ops
function commit(ops, message, undo) {
  L('commit', { msg: message, ops: [ops].flat().map(opBrief), undo: !!(undo && [undo].flat().length) || undefined, pending: engine.pending() });
  [ops].flat().forEach(op => engine.add(op));
  animateNext = true;
  render();
  if (CAPTURE) { captureSave(message); return; }
  scheduleFlush();
  if (undo && [undo].flat().length) {
    const entry = pushUndo(message || 'the last change', undo);
    if (message) toast(message, { undo: () => undoEntry(entry) });
  } else if (message) toast(message);
}
// Undo stays available after its toast is gone: ↶ in the header (and Ctrl+Z on a computer) undoes the latest
// change, then the one before (up to 20, this page only). The undo ops are idempotent, like all ops.
const undoStack = [];
function pushUndo(message, undo) {
  const entry = { message, undo };
  undoStack.push(entry);
  if (undoStack.length > 20) undoStack.shift();
  updateUndo();
  return entry;
}
function undoEntry(entry) {
  const i = undoStack.indexOf(entry);
  if (!entry || i < 0) return;
  undoStack.splice(i, 1);
  updateUndo();
  commit(entry.undo, 'Undone: ' + entry.message.replace(/\.$/, '') + '.');
}
function updateUndo() {
  const b = $('#undoBtn'), last = undoStack[undoStack.length - 1];
  if (!b) return;
  b.hidden = !last;
  if (last) b.title = 'Undo: ' + last.message + (desktop() ? ' (Ctrl+Z)' : '');
}
$('#undoBtn')?.addEventListener('click', () => undoEntry(undoStack[undoStack.length - 1]));
document.addEventListener('keydown', ev => {
  if (CAPTURE || !(ev.ctrlKey || ev.metaKey) || ev.shiftKey || ev.altKey || ev.code !== 'KeyZ') return;
  const a = document.activeElement;
  if (a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable)) return;   // the text box's own undo
  if (!undoStack.length) return;
  ev.preventDefault();
  undoEntry(undoStack[undoStack.length - 1]);
});
// A computer: ↑ / ↓ buttons at the bottom right go to the top or the end of the page (hidden where they'd do nothing)
function updateScrollBtns() {
  const box = $('#scrollBtns');
  if (!box) return;
  const y = window.scrollY, max = document.documentElement.scrollHeight - window.innerHeight;
  box.classList.toggle('at-top', y < 120);
  box.classList.toggle('at-end', y > max - 120);
}
{
  const go = top => window.scrollTo({ top: top ? 0 : document.documentElement.scrollHeight, behavior: reducedMotion() ? 'auto' : 'smooth' });
  $('#toTop')?.addEventListener('click', () => go(true));
  $('#toEnd')?.addEventListener('click', () => go(false));
  addEventListener('scroll', updateScrollBtns, { passive: true });
  addEventListener('resize', updateScrollBtns);
  if (window.ResizeObserver) new ResizeObserver(updateScrollBtns).observe(document.body);
}

/* ============ Motion ============ */
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
// The card slides out (to the right, or to the left when it goes to a tab on the left), then the change
// is made (and the cards below move up)
function leave(ev, fn, dir) {
  const el = ev && ev.currentTarget && ev.currentTarget.closest('.card');
  if (!el || reducedMotion() || !el.animate) return fn();
  el.querySelectorAll('button').forEach(b => { b.disabled = true; });
  el.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateX(' + (dir === 'left' ? -48 : 48) + 'px)' }],
    { duration: 200, easing: 'ease-in', fill: 'forwards' }).finished.then(fn, fn);
}
const cardRects = () => new Map([...document.querySelectorAll('#view .card[data-id]')].map(e => [e.dataset.id, e.getBoundingClientRect().top]));
// FLIP: cards that moved glide from their old place; cards that just appeared rise from below
function playMoves(before) {
  for (const el of document.querySelectorAll('#view .card[data-id]')) {
    if (!el.animate) return;
    const old = before.get(el.dataset.id);
    if (old != null) {
      const dy = old - el.getBoundingClientRect().top;
      if (Math.abs(dy) > 1) el.animate([{ transform: 'translateY(' + dy + 'px)' }, { transform: 'none' }],
        { duration: 380, easing: 'cubic-bezier(.2, .7, .3, 1)' });
    } else {
      el.animate([{ opacity: 0, transform: 'translateY(56px)' }, { opacity: 1, transform: 'none' }],
        { duration: 650, delay: 150, easing: 'cubic-bezier(.2, .7, .3, 1)', fill: 'backwards' });
    }
  }
}

/* ============ Editing ============ */
function saveDraft() {
  if (editing) store.set(DRAFT_KEY, editing); else store.del(DRAFT_KEY);
  if (CAPTURE && editing && !editing.id) captureSoon = editing.soon !== false;
}
function startEdit(path, section, card, index) {
  if (editing) {
    if (editing.id === (card && card.id) && editing.path === path && (card || editing.index === index)) return;
    autoSave();
  }
  editing = { path, section, id: card ? card.id : null, index, text: card ? card.body : '' };
  saveDraft();
  render();
  focusEditor();
}
function focusEditor() {
  const t = $('.editor textarea');
  if (t) { t.focus(); t.setSelectionRange(t.value.length, t.value.length); t.scrollIntoView({ block: 'nearest' }); }
}
function closeEditor() {
  editing = null; saveDraft();
  render();
}
function saveEdit() {
  const e = editing, text = normalizeBody(e.text);
  if (!text) { toast(e.id ? 'The card is empty. To remove it, use Delete.' : 'Type something first.'); return; }
  if (!e.id) {
    closeEditor();
    if (isQueueFile(e.path)) {
      commit(queueAddOp({ path: e.path, index: e.index }, text, today()), 'Added to the ' + queueName(e.path) + ': file ' + queueNumber(e.path) + ', card ' + ((e.index || 0) + 1) + '.');
    } else commit(e.index != null ? { ...addOp(e.path, e.section, text, today()), index: e.index } : addOp(e.path, e.section, text, today()));
    return;
  }
  const f = findCard(engine.doc(e.path), e.id);
  const card = f ? f.card : { id: e.id, meta: {} };
  closeEditor();
  if (!f || f.card.body !== text) {
    if (f) versions.add(e.id, f.card.body);
    commit(editOp(e.path, e.section, card, text));
  }
}
// The open card is saved when the focus leaves it: a tap or click outside the editor, another tab,
// leaving the app. Save stays as a button. An empty card is not saved (Delete removes cards).
function autoSave() {
  if (!editing) return;
  if (CAPTURE) { saveDraft(); return; }
  if (!normalizeBody(editing.text)) {
    const id = editing.id;
    closeEditor();
    if (id) toast('An empty card isn’t saved. To remove a card, use Delete.');
    return;
  }
  saveEdit();
}
// The Markdown buttons for a text box (card editor, Translate's result): set(r) applies a {value, start, end}
// edit; onRule runs after a ― line is put in. The buttons keep the focus (and the selection) in the box.
function formatTools(t, set, onRule) {
  const wrap = m => set(toggleWrap(t.value, t.selectionStart, t.selectionEnd, m));
  const prefix = p => set(toggleLinePrefix(t.value, t.selectionStart, t.selectionEnd, p));
  const tool = (label, title, fn, cls) => h('button', { type: 'button', class: 'tool ' + (cls || ''), title, 'aria-label': title,
    onmousedown: ev => ev.preventDefault(), onclick: () => keepScroll(() => { t.focus({ preventScroll: true }); fn(); }) }, label);
  return [
    tool('B', 'Bold (Ctrl+B)', () => wrap('**'), 'b'), tool('I', 'Italic (Ctrl+I)', () => wrap('*'), 'i'),
    tool('U', 'Underline (Ctrl+U): ~text~', () => wrap('~'), 'u'),
    tool('H', 'Heading: # at the start of the line', () => prefix('# '), 'h'), tool('❝', 'Quote', () => prefix('> ')), tool('•', 'List', () => prefix('- ')), tool('1.', 'Numbered list', () => prefix('1. ')),
    tool('{ }', 'Box, e.g. for etymology', () => set(toggleFence(t.value, t.selectionStart, t.selectionEnd)), 'box'),
    tool('⊞', 'Table', () => set(insertTable(t.value, t.selectionStart, t.selectionEnd)), 'table'),
    tool('―', onRule ? 'Line (---); also marks where ✂ At ― lines splits the card' : 'Line (---)', () => { set(insertRule(t.value, t.selectionStart, t.selectionEnd)); if (onRule) onRule(); }, 'rule')];
}
// Ctrl+B / I / U in a text box with formatTools
function formatKeys(t, set) {
  t.addEventListener('keydown', ev => {
    if (!(ev.ctrlKey || ev.metaKey)) return;
    const m = { b: '**', i: '*', u: '~' }[ev.key.toLowerCase()];
    if (m) { ev.preventDefault(); set(toggleWrap(t.value, t.selectionStart, t.selectionEnd, m)); }
  });
}
function renderEditor() {
  const e = editing;
  const t = h('textarea', { rows: 3, spellcheck: 'true', autocapitalize: 'sentences', placeholder: 'Word, meaning, examples…' });
  t.value = e.text;
  const grow = () => fitHeight(t);
  const set = r => { replaceText(t, r.value); t.setSelectionRange(r.start, r.end); e.text = t.value; saveDraft(); grow(); };
  t.addEventListener('input', () => { e.text = t.value; saveDraft(); grow(); splitButtons(); });
  t.addEventListener('keydown', ev => {
    const mod = ev.ctrlKey || ev.metaKey;
    if (mod && ev.key === 'Enter') { ev.preventDefault(); saveEdit(); }
    else if (ev.key === 'Escape') { ev.preventDefault(); cancelEdit(); }
  });
  formatKeys(t, set);
  t.addEventListener('blur', () => {
    if (renderPending) setTimeout(() => { if (renderPending && !typingFocused()) render(); }, 0);
    // Focus moved elsewhere without a click (keyboard, or a tap on iOS that makes no click event).
    // Clicks are handled earlier, in the document click listener. Switching windows is not leaving.
    setTimeout(() => {
      if (editing === e && !editorFocused() && document.hasFocus() && !(document.activeElement && document.activeElement.closest('.editor, .keep-edit'))) autoSave();
    }, 400);
  });
  requestAnimationFrame(grow);
  // Split into many cards: at the --- lines (the ― button marks the places), or every line its own card
  const many = (mode, short) => h('button', { type: 'button', class: 'split', onmousedown: ev => ev.preventDefault(), onclick: () => splitAllEdit(mode),
    title: mode === 'marks' ? 'Split the card at every ― line (--- on a line of its own)' : 'Every non-empty line becomes a card of its own' },
    short ? (e.id ? '✂ ' : '✂ Save ') + (mode === 'marks' ? 'at ―' : 'by line')
      : (e.id ? '✂ ' : '✂ Save ') + (mode === 'marks' ? 'at ― lines' : 'line by line').replace(/^./, c => e.id ? c.toUpperCase() : c));
  const atMarks = [many('marks'), many('marks', true)], byLine = [many('lines'), many('lines', true)];
  const splitButtons = () => {
    // always shown (so they can be found), dimmed while there is nothing to split; a tap then explains
    atMarks.forEach(b => b.classList.toggle('idle', splitParts(t.value, 'marks').length < 2));
    byLine.forEach(b => b.classList.toggle('idle', splitParts(t.value, 'lines').length < 2));
  };
  const splitHere = short => e.id ? h('button', { type: 'button', class: 'split', title: 'Split the card at the cursor: the text after it becomes a new card below',
    onmousedown: ev => ev.preventDefault(), onclick: () => splitEdit(t.selectionStart) }, short ? '✂ Here' : '✂ Split here') : null;
  splitButtons();
  const keep = (label, fn, cls) => h('button', { type: 'button', class: cls, onmousedown: ev => ev.preventDefault(), onclick: fn }, label);
  // WD Add and the other capture pages: 📋 Paste (iOS asks with its own Paste bubble)
  const paste = CAPTURE && navigator.clipboard && navigator.clipboard.readText ? keep('📋 Paste', () => {
    navigator.clipboard.readText().then(txt => {
      if (!txt) { toast('The clipboard is empty.'); return; }
      t.focus({ preventScroll: true });
      t.setRangeText(txt.replace(/\r\n?/g, '\n'), t.selectionStart, t.selectionEnd, 'end');
      e.text = t.value; saveDraft(); grow(); splitButtons();
    }, () => toast('Couldn’t read the clipboard. Long-press in the box and choose Paste.'));
  }, 'paste') : null;
  // Earlier texts of this card from this session; picking one puts it in the text box
  const earlier = e.id ? versions.list(e.id) : [];
  const list = h('div', { class: 'versions', hidden: true },
    h('p', { class: 'note', text: 'Earlier texts of this card from this session. Tap one to put it back in the box.' }),
    earlier.map(v => keep([h('span', { class: 'when', text: new Date(v.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) }),
      h('span', { class: 'what', text: plainText(v.text).split('\n').join(' · ') })], () => {
      versions.add(e.id, e.text);
      keepScroll(() => { t.value = v.text; e.text = v.text; saveDraft(); grow(); t.focus({ preventScroll: true }); });
    }, 'version')));
  return h('div', { class: 'editor' },
    // the same buttons as below, smaller, so a long card needn't be scrolled to its end (not on the capture pages)
    CAPTURE ? null : h('div', { class: 'row editor-top' }, keep('Save', saveEdit, 'primary'), keep('Cancel', cancelEdit),
      h('span', { class: 'splits' }, splitHere(true), atMarks[1], byLine[1])),
    h('div', { class: 'toolbar' }, formatTools(t, set, splitButtons),
      earlier.length ? h('button', { type: 'button', class: 'tool hist', title: 'Earlier versions', 'aria-label': 'Earlier versions',
        onmousedown: ev => ev.preventDefault(), onclick: () => { list.hidden = !list.hidden; } }, '↺ ' + earlier.length) : null),
    t,
    list,
    h('div', { class: 'row' }, keep('Save', saveEdit, 'primary'), paste, keep('Cancel', cancelEdit),
      h('span', { class: 'splits' }, splitHere(), atMarks[0], byLine[0])));
}
// Splits the text being edited into many cards (mode: 'marks' or 'lines', see splitParts). A saved card keeps the
// first part and the others go right below it; a new card is saved as that many cards.
function splitAllEdit(mode) {
  const e = editing;
  if (!e) return;
  const parts = splitParts(e.text, mode);
  if (parts.length < 2) { toast(mode === 'marks' ? 'Put ― lines (---) where the cards should be cut, then tap again.' : 'There is only one line.'); return; }
  if (!e.id) {
    closeEditor();
    const date = today(), queue = isQueueFile(e.path);
    const ops = parts.map((body, j) => queue ? queueAddOp({ path: e.path, index: (e.index || 0) + j }, body, date)
      : e.index != null ? { ...addOp(e.path, e.section, body, date), index: e.index + j } : addOp(e.path, e.section, body, date));
    commit(ops, 'Added ' + parts.length + ' cards' + (queue ? ' to the ' + queueName(e.path) + ': file ' + queueNumber(e.path) + (e.index < 1e9 ? ', from card ' + ((e.index || 0) + 1) : '') : '') + '.',
      ops.map(o => deleteOp(o.path, o.card.id)));
    return;
  }
  const f = findCard(engine.doc(e.path), e.id);
  if (!f) return;
  const p = splitAllPlan(e.path, f.section.name, f.card, f.index, parts);
  if (f.card.body !== e.text) versions.add(e.id, f.card.body);
  if (revealed.has(e.id)) p.cards.forEach(c => revealed.add(c.id));
  closeEditor();
  commit(p.ops, 'Split into ' + parts.length + ' cards.', p.undo);
}
// Splits the card being edited at the cursor: the text before it stays, the rest becomes a new card below
function splitEdit(pos) {
  const e = editing, f = e && e.id && findCard(engine.doc(e.path), e.id);
  if (!f) return;
  const p = splitPlan(e.path, f.section.name, f.card, f.index, e.text, pos);
  if (!p) { toast('Put the cursor where the second card should start, then tap Split here.'); return; }
  if (f.card.body !== e.text) versions.add(e.id, f.card.body);
  if (revealed.has(e.id)) revealed.add(p.card.id);
  closeEditor();
  commit(p.ops, 'Split into two cards.', p.undo);
}
// Joins a card with the next one (the lower card's text goes to the end of the upper one)
function mergeButton(path, section, card, next, nextIndex) {
  return next ? btn('Merge with next', ev => leave(ev, () => {
    menuFor = null;
    const p = mergePlan(path, section, card, next, nextIndex);
    commit(p.ops, 'Merged into one card.', p.undo);
  }), null, 'Join this card with the one below it') : null;
}
function cancelEdit() {
  const e = editing;
  const f = e.id && findCard(engine.doc(e.path), e.id);
  const original = e.id ? (f ? f.card.body : '') : '';
  if (normalizeBody(e.text) !== normalizeBody(original) && !confirm('Discard your changes to this card?')) return;
  closeEditor();
  if (CAPTURE) window.close();
}
const editorFocused = () => !!document.activeElement && document.activeElement.matches('.editor textarea');
const typingFocused = () => !!document.activeElement && document.activeElement.matches('.editor textarea, .typed textarea, textarea.prompt, input.area-name');

/* ============ Cards ============ */
// "Move to…" another section of the same file; Undo puts the card back in its place
function sectionPicker(path, section, card, index) {
  const others = activeSections(engine.state()).map(x => x.name).filter(n => n !== section);
  return h('select', { class: 'move-sec', 'aria-label': 'Move to section', onchange: ev => {
    const to = ev.target.value;
    menuFor = null;
    commit(sectionOp(path, card.id, to), 'Moved to ' + to + '.', sectionOp(path, card.id, section, index));
  } }, h('option', { value: '', selected: true, disabled: true }, 'Move to…'), others.map(n => h('option', { value: n }, n)));
}

// typed: what the user typed for this card (Weekly check), shown side by side with the card
function cardView(card, { path, section, actions = [], meta, editable = true, typed }) {
  if (editing && editing.path === path && editing.id === card.id) return renderEditor();
  // Read-only: the text is there to select and copy; ✎ Edit (next to the main button) opens the editor
  const body = h('div', { class: 'md' });
  body.append(toDom(card.body));
  if (editable) actions = [...actions.slice(0, 1), btn('✎ Edit', () => startEdit(path, section, card), 'edit'), ...actions.slice(1)];
  const main = typed
    ? h('div', { class: 'compare' },
      h('div', { class: 'compare-typed' }, h('div', { class: 'label', text: 'You typed' }), h('div', { class: 'typed-text', text: typed })),
      h('div', { class: 'compare-card' }, h('div', { class: 'label', text: 'Card' }), body))
    : body;
  return h('article', { class: 'card', 'data-id': card.id }, main,
    meta ? h('div', { class: 'meta', text: meta }) : null,
    actions.length ? h('div', { class: 'actions' }, actions) : null);
}
// The active areas in their order, then any other heading in the file that holds cards (nothing is hidden)
const sectionsOf = doc => {
  const names = activeSections(engine.state()).map(s => s.name);
  const extra = doc.sections.filter(s => s.cards.length).map(s => s.name).filter((n, i, a) => !names.includes(n) && a.indexOf(n) === i);
  return names.concat(extra).map(name => ({ name, cards: (doc.sections.find(s => s.name === name) || { cards: [] }).cards }));
};

/* ============ Today and Prepared ============ */
// Both tabs show the same three sections; path is CURRENT or PREPARED
function renderList(path) {
  const date = today(), doc = engine.doc(path), isToday = path === CURRENT;
  const targets = targetsOf(engine.state());
  const dateLine = () => h('p', { class: 'date', text: new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }) });
  if (isToday && !listShown('today')) {
    const counts = sectionsOf(doc).filter(sec => sec.cards.length || targets[sec.name]).map(sec => sec.name + ' ' + sec.cards.length + covers(sec.name, targets)).join(' · ');
    return [dateLine(), recallPanel('today', 'today’s cards'),
      h('p', { class: 'note hidden-list', text: 'Today’s cards are hidden: ' + (counts || 'none') + '.' }),
      reminder(date), preparedReminder(), pictureSection(true), quickQueue()];
  }
  const out = isToday ? [dateLine(), recallBar('today')] : [];
  let secs = sectionsOf(doc);
  if (!isToday) {
    // Preparation: one sub-tab per area with its count; red when it holds less than a day's target
    const names = secs.map(s => s.name), areas = sectionsList(engine.state());
    if (editing && editing.path === path && names.includes(editing.section)) { prepArea = editing.section; prepView = 'prepared'; }
    if (editing && isQueueFile(editing.path)) {   // a queue card (or a new one) is being edited: show it
      const area = areas.find(a => a.key === editing.path.split('/')[1]);
      if (area && names.includes(area.name)) { prepArea = area.name; prepView = 'queue'; queueAt[area.key] = editing.path; }
    }
    if (!names.includes(prepArea)) prepArea = names[0];
    out.push(h('div', { class: 'subtabs', role: 'tablist' }, secs.map(sec => {
      const target = targets[sec.name] || 0, low = target > 0 && sec.cards.length < target, on = sec.name === prepArea;
      return h('button', { type: 'button', role: 'tab', 'aria-selected': String(on), class: 'subtab' + (on ? ' on' : '') + (low ? ' low' : ''),
        title: plural(sec.cards.length, 'card') + ' prepared' + (target ? ', ' + target + ' a day' : '') + (low ? ': not enough for tomorrow' : ''),
        onclick: () => openPrepArea(sec.name) },
        sec.name || 'No area', h('span', { class: 'n', text: String(sec.cards.length) }));
    })));
    secs = secs.filter(s => s.name === prepArea);
    // Prepared (the next cards, in order) or Queue (raw notes waiting to be prepared); only real areas have a queue
    const area = activeSections(engine.state()).find(a => a.name === prepArea);
    const view = area ? prepView : 'prepared';
    if (area) out.push(h('div', { class: 'seg', role: 'tablist' },
      [['prepared', 'Prepared ' + (secs[0] ? secs[0].cards.length : 0)], ['queue', 'Queue']].map(([v, label]) =>
        h('button', { type: 'button', role: 'tab', 'aria-selected': String(v === view), class: v === view ? 'on' : null,
          onclick: () => { prepView = v; store.set('wd.prepView', v); menuFor = null; render(); } }, label))));
    if (view === 'queue') return out.concat(renderQueue(area));
    out.push(h('p', { class: 'date', text: 'Next cards, top first. ✓ (Remembered) in Today brings the top card of the same area into Today.' }));
  }
  for (const sec of secs) {
    const ids = sec.cards.map(c => c.id);
    const target = targets[sec.name] || 0;
    const cards = sec.cards.map((card, i) => {
      const swap = j => { const n = ids.slice(); [n[i], n[j]] = [n[j], n[i]]; commit(orderOp(path, sec.name, n)); };
      const more = menuFor === card.id;
      const main = isToday
        ? h('button', { type: 'button', class: 'primary remember', title: 'Remembered', 'aria-label': 'Remembered', onclick: ev => leave(ev, () => {
          const plan = rememberPlan(engine.doc(CURRENT), engine.doc(PREPARED), sec.name, card, date, target);
          L('remember', { section: sec.name, card: cardBrief(card), target, today: docBrief(engine.doc(CURRENT))[sec.name],
            preparedTop: (docBrief(engine.doc(PREPARED))[sec.name] || []).slice(0, 4), refills: plan.refills.map(c => c.id) });
          const erased = clearPicture(true);   // the picture was for this set of cards, and so were the attempts
          const attempts = clearAttemptsOps(engine.doc(ATTEMPTS));
          const cleared = [erased ? 'the picture' : '', attempts.length ? 'the earlier attempts' : ''].filter(Boolean).join(' and ');
          commit(plan.ops.concat(attempts), 'Moved to ' + weekday(date).name + '’s check.' + (plan.refills.length > 1 ? ' ' + plan.refills.length + ' next cards added from Preparation.' : plan.refill ? ' Next card added from Preparation.' : '') + (cleared ? ' Cleared ' + cleared + '.' : ''), plan.undo);
        }) }, '✓')
        : btn('← Today', ev => leave(ev, () => commit(toTodayOp(sec.name, card, date), 'Moved to Today.', moveOp(CURRENT, PREPARED, sec.name, card, {}, i)), 'left'), 'primary');
      const actions = cardButtons(main, card.id, more, {
        up: i > 0 && (() => swap(i - 1)), down: i < sec.cards.length - 1 && (() => swap(i + 1)),
        del: () => commit(deleteOp(path, card.id), 'Card deleted.', restoreOp(path, sec.name, card, i)),
        rest: [sectionPicker(path, sec.name, card, i), mergeButton(path, sec.name, card, sec.cards[i + 1], i + 1),
          isToday ? btn('Preparation →', ev => leave(ev, () => { menuFor = null; commit(toPreparedOp(sec.name, card), 'Moved back to the top of Preparation.', moveOp(PREPARED, CURRENT, sec.name, card, {}, i)); }))
            : i > 0 ? btn('To the top', () => { menuFor = null; const p = toTopPlan(engine.doc(path), path, sec.name, card, i); commit(p.ops, p.message, p.undo); }) : null]
      });
      return cardView(card, { path, section: sec.name, actions });
    });
    const adding = editing && editing.path === path && !editing.id && editing.section === sec.name;
    const addingTop = adding && editing.index === 0;   // Preparation → + Add to the top
    const low = !isToday && target > 0 && sec.cards.length < target;
    out.push(h('section', { class: 'sec' },
      isToday ? h('h2', {}, sec.name, h('span', { class: 'count', text: sec.cards.length + ' / ' + target }), coverView(sec.name, target))
        : low ? h('p', { class: 'low', text: (sec.cards.length ? 'Less than a day’s ' + target + ': not enough for tomorrow.' : 'Empty: nothing for tomorrow.') }) : null,
      isToday ? null : addingTop ? renderEditor() : btn('+ Add to the top', () => startEdit(path, sec.name, null, 0), 'add add-top'),
      cards,
      adding && !addingTop ? renderEditor() : btn(isToday ? '+ Add' : '+ Add to the end', () => startEdit(path, sec.name, null), 'add')));
  }
  if (isToday) {
    // With a picture, cards and picture share a .today-split: on a wide computer window (CSS) the picture is a
    // column on the left of the cards; elsewhere it stays below them, as before
    const rest = out.splice(2).concat(reminder(date), preparedReminder());
    out.push(pic ? h('div', { class: 'today-split' }, h('div', { class: 'today-cards' }, rest), pictureSection()) : [...rest, pictureSection()], quickQueue(), pic ? pictureDrawer() : null);
    return out.flat();
  }
  return out;
}
// How many days Preparation lasts for an area (P prepared / T a day), shown on Today: "(2.5 days, 250%)"
const preparedCount = name => (sectionsOf(engine.doc(PREPARED)).find(s => s.name === name) || { cards: [] }).cards.length;
const covers = (name, targets) => { const c = coverage(preparedCount(name), targets[name]); return c ? ' ' + coverageText(c) : ''; };
function coverView(name, target) {
  const c = coverage(preparedCount(name), target);
  return c ? h('span', { class: 'cover' + (c.days < 1 ? ' low' : ''), title: 'Preparation lasts ' + daysText(c.days) + ' at ' + target + ' a day', text: coverageText(c) }) : null;
}
// A card's buttons: main, then ⋯ (the other actions). On a computer ↑ ↓ and Delete stay in the row; on a
// phone (touch) they are under ⋯ with the rest.
const desktop = () => matchMedia('(hover: hover) and (pointer: fine)').matches;
// The header's height (the timer panel changes it), for the sticky picture column beside Today's cards
{ const top = $('header.top'); if (top && window.ResizeObserver) new ResizeObserver(() => document.documentElement.style.setProperty('--header-h', top.offsetHeight + 'px')).observe(top); }
function cardButtons(main, id, more, { up, down, del, rest, extra }) {
  const toggle = btn('⋯', () => { menuFor = more ? null : id; render(); }, 'icon' + (more ? ' on' : ''), 'More actions');
  const arrow = (label, title, fn) => h('button', { type: 'button', class: 'icon', title, 'aria-label': title, disabled: !fn, onclick: fn || null }, label);
  const ud = [arrow('↑', 'Move up', up), arrow('↓', 'Move down', down)];
  const delBtn = btn('Delete', ev => leave(ev, () => { menuFor = null; del(); }), 'danger' + (desktop() ? ' end' : ''));
  if (desktop()) return [main, extra || null, ...ud, toggle, more ? h('span', { class: 'more' }, rest) : null, delBtn];
  return [main, extra || null, toggle, more ? h('span', { class: 'more' }, ud, rest, delBtn) : null];
}
/* ============ Recall ============ */
// k: 'today' (the only Recall list now)
function curRecall(k) { if (recalls[k].date !== today()) recalls[k] = recallFor(null, today()); return recalls[k]; }
const saveRecall = k => store.set(RECALL[k].key, recalls[k]);
const newRecallId = () => Math.random().toString(36).slice(2, 9);
const restoreTyped = (k, items, round) => { const r = curRecall(k); r.items = items; if (round) r.round = round; saveRecall(k); render(); };
// Each checked round is kept as an attempt in attempts.md (Dropbox; id = the round's), so the next AI check can
// compare with it. Recorded on Copy for AI check (copying the same round again updates it, not adds).
function recordAttempt(k) {
  const r = curRecall(k), typed = typedTexts(r);
  if (!typed.length) return r.round || null;
  if (!r.round) { r.round = 'r' + newRecallId(); saveRecall(k); }
  const ops = attemptOps(engine.doc(ATTEMPTS), r.round, attemptBody(typed), localTime(Date.now()).slice(0, 16));
  if (ops.length) commit(ops);
  return r.round;
}
// Earlier attempts (not this round's), and whether they go into the AI check (this session; on unless switched off)
const earlierAttempts = round => allCards(engine.doc(ATTEMPTS)).filter(c => c.id !== round);
const withPrevious = () => session.get('wd.withPrevious') !== 'off';
function previousToggle(k) {
  const n = earlierAttempts(curRecall(k).round).length;
  if (!n) return null;
  const box = h('input', { type: 'checkbox', onchange: ev => { session.set('wd.withPrevious', ev.target.checked ? null : 'off'); } });
  box.checked = withPrevious();
  return h('label', { class: 'with-prev', title: 'Your earlier attempts at these cards (since a card was last remembered) go into the AI check, so it can tell your progress' },
    box, h('span', { text: 'with ' + plural(n, 'earlier attempt') }));
}
// recall.shown: the list was shown after this round of typing; the next Recall panel starts a new round
function showList(k) {
  const r = curRecall(k);
  r.shown = true; saveRecall(k);
  setListShown(k, true); animateNext = true; render(); window.scrollTo(0, 0);
}
const editingIn = k => !!editing && k === 'today' && editing.path === CURRENT;
// Hides a list again (not while one of its cards is being edited)
function hideList(k) { if (!editingIn(k)) setListShown(k, false); }
// Clears the typed cards (with Undo); hide: also hides the list again
function clearRecall(k, hide) {
  const r = curRecall(k), old = r.items.slice(), oldRound = r.round;
  r.items = []; r.shown = false; delete r.round; saveRecall(k);
  if (hide) setListShown(k, false);
  render();
  if (hide) window.scrollTo(0, 0);
  if (typedTexts({ items: old }).length) toast('Typed cards cleared.', { undo: () => restoreTyped(k, old, oldRound) });
}
// The real cards a list is checked against
const recallCards = () => sectionsOf(engine.doc(CURRENT));
// Hover text of the Copy for AI check buttons: with the current shortcut
const copyTitle = () => { const sc = copyShortcutOf(engine.state()); return 'Copy for AI check' + (sc ? ' (' + shortcutLabel(sc) + ')' : ''); };
function copyCheck(k) {
  const round = recordAttempt(k);
  const earlier = withPrevious() ? earlierAttempts(round) : [];
  const text = buildCheckText(promptOf(engine.state()), typedTexts(curRecall(k)), recallCards(k), previousText(earlier));
  copyText(text).then(ok => toast(ok ? 'Copied: the prompt, your typed cards' + (earlier.length ? ', ' + plural(earlier.length, 'earlier attempt') : '') + ' and the real cards. Paste it into the AI chat.'
    : 'Couldn’t copy to the clipboard.', ok ? {} : { error: true }));
}
// Clipboard: the API where allowed, else the old select-and-copy way
function copyText(text) {
  const old = () => {
    const t = h('textarea', { readonly: true, style: 'position:fixed;top:0;left:0;opacity:0' });
    t.value = text; document.body.append(t); t.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) {}
    t.remove();
    return ok;
  };
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).then(() => true, old);
  return Promise.resolve(old());
}
// Above a shown list: what was typed, Copy for AI check, Hide and type again
function recallBar(k) {
  const n = typedTexts(curRecall(k)).length;
  return h('div', { class: 'bar recall-bar' },
    h('span', { class: 'note', text: n ? 'Typed from memory: ' + plural(n, 'card') + '.' : 'Nothing typed from memory.' }),
    n ? btn('Copy for AI check', () => copyCheck(k), null, copyTitle()) : null,
    n ? previousToggle(k) : null,
    btn('Hide and type again', () => clearRecall(k, true), 'link'));
}
// The typing boxes shown instead of a hidden list; what: "today’s cards" / "the cards to check"
function recallPanel(k, what) {
  const r = curRecall(k);
  if (r.shown) {
    // The list was shown since these were typed: a new round starts empty (Undo brings them back)
    const old = r.items.slice(), oldRound = r.round;
    r.items = []; r.shown = false; delete r.round; saveRecall(k);
    if (typedTexts({ items: old }).length) setTimeout(() => toast('Typed cards from the last round were cleared.', { undo: () => restoreTyped(k, old, oldRound) }));
  }
  if (!r.items.length) r.items.push({ id: newRecallId(), text: '' });   // always one box to type in
  const addAfter = it => {
    const n = { id: newRecallId(), text: '' };
    r.items.splice(r.items.indexOf(it) + 1, 0, n);
    saveRecall(k); focusRecall = n.id; render();
  };
  const remove = it => {
    const i = r.items.indexOf(it);
    r.items.splice(i, 1); saveRecall(k);
    if (r.items.length) focusRecall = r.items[Math.max(0, i - 1)].id;
    render();
  };
  // Enter: to an empty box right below, or a new one; nothing from an empty box (no piles of empty cards)
  const next = it => {
    if (!String(it.text || '').trim()) return;
    const below = r.items[r.items.indexOf(it) + 1];
    if (below && !String(below.text || '').trim()) {
      const b = document.querySelector('.recall textarea[data-rid="' + below.id + '"]');
      if (b) { b.focus(); return; }
    }
    addAfter(it);
  };
  const box = (it, i) => {
    // No spellcheck or autocorrect: the point is to see your own spelling
    const t = h('textarea', { rows: 1, spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off', autocomplete: 'off',
      placeholder: i ? 'Next card' : 'Type a card from memory', 'aria-label': 'Card ' + (i + 1), 'data-rid': it.id });
    t.value = it.text;
    const grow = () => fitHeight(t);
    t.addEventListener('input', () => { it.text = t.value; saveRecall(k); grow(); updateRecallButtons(); });
    // Enter (Return on the phone) starts the next card; Shift+Enter adds a line inside this one. Backspace in an
    // empty box stays there (it never runs on into the card above); ✕ removes a box.
    let lineBreak = false;
    t.addEventListener('beforeinput', ev => {
      // The phone's keyboards (also custom ones) send Return as an input, not always as a key press
      const enter = ev.inputType === 'insertLineBreak' || ev.inputType === 'insertParagraph' || (ev.inputType === 'insertText' && ev.data === '\n');
      if (!enter) return;
      if (lineBreak) { lineBreak = false; return; }
      ev.preventDefault();
      next(it);
    });
    t.addEventListener('keydown', ev => {
      if (ev.key === 'Enter' && ev.shiftKey && !ev.ctrlKey && !ev.metaKey) { lineBreak = true; return; }
      if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); next(it); }
      // ↓ on the last line goes to the box below, ↑ on the first line to the box above (nothing past the ends)
      else if ((ev.key === 'ArrowDown' || ev.key === 'ArrowUp') && !ev.shiftKey && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
        const down = ev.key === 'ArrowDown';
        const edge = down ? !t.value.slice(t.selectionEnd).includes('\n') : !t.value.slice(0, t.selectionStart).includes('\n');
        if (!edge) return;
        ev.preventDefault();
        const to = r.items[r.items.indexOf(it) + (down ? 1 : -1)];
        const box = to && document.querySelector('.recall textarea[data-rid="' + to.id + '"]');
        if (box) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
      }
    });
    t.addEventListener('blur', () => { if (renderPending) setTimeout(() => { if (renderPending && !typingFocused()) render(); }, 0); });
    requestAnimationFrame(grow);
    return h('div', { class: 'typed' }, h('span', { class: 'num', text: (i + 1) + '.' }), t,
      btn('✕', () => remove(it), 'icon', 'Remove'));
  };
  const count = h('span', { class: 'count' });
  const showBtn = btn('', () => showList(k), 'primary');
  const copyBtn = btn('Copy for AI check', () => copyCheck(k), null, copyTitle());
  const clearBtn = btn('Clear', () => clearRecall(k, false), 'link');
  // Kept up to date while typing (no redraw, so the text box keeps the focus)
  updateRecallButtons = () => {
    const n = typedTexts(r).length;
    count.textContent = String(n);
    showBtn.textContent = (n ? 'Show ' : 'Skip — show ') + what;
    copyBtn.hidden = clearBtn.hidden = !n;
  };
  updateRecallButtons();
  return h('section', { class: 'sec recall' },
    h('h2', {}, 'Recall', count),
    h('p', { class: 'note', text: 'Type every card you remember, in any order, then show ' + what + '. Enter (Return) starts the next card, Shift+Enter a new line in a card. Kept on this device only, for today.' }),
    r.items.map(box),
    btn('+ Next card', () => addAfter(r.items[r.items.length - 1]), 'add', '+ Next card (Enter)'),
    h('div', { class: 'row' }, showBtn, copyBtn, previousToggle(k), clearBtn));
}
let updateRecallButtons = () => {};

function preparedReminder() {
  const short = preparedShortage(engine.doc(PREPARED), targetsOf(engine.state()));
  if (!short.length) return null;
  return h('div', { class: 'reminder' },
    h('span', { text: 'Preparation is running low: ' + short.map(x => x.section + ' ' + x.have + ' of ' + x.need).join(', ') + '.' }),
    btn('Open Preparation', () => { prepArea = short[0].section; setTab('prepared'); }, 'primary'));
}
/* ============ Queue ============ */
// Raw notes waiting to be prepared, per area: queue/<key>/0001.md … (js/queue.js). Front first. The files
// are loaded when shown or needed; a file left without cards is deleted by the sync engine.
const queuePaths = key => queueFiles(engine.paths('queue/' + key + '/'), key);
const queueCount = p => allCards(engine.doc(p)).length;
const queueLoading = new Set(), queueFailed = new Set();
function loadQueueFile(p) {
  if (queueLoading.has(p) || queueFailed.has(p)) return;
  queueLoading.add(p);
  engine.load(p).then(() => { queueLoading.delete(p); backgroundRender(); },
    e => { queueLoading.delete(p); queueFailed.add(p); handleErr(e); render(); });
}
// Soon: where the card comes up in about `days` days (the area's setting unless given): days × the area's cards
// a day ahead of it, Preparation's cards counted first (soonPlace in queue.js). → { path, index, days? }
const perDayOf = area => (area ? targetsOf(engine.state())[area.name] : 0) || 0;
// Where a new card goes (soon, or the end); loads the queue files it needs
async function queueTarget(key, soon, days) {
  const paths = queuePaths(key), set = queueSettings(engine.state()), files = [];
  let skip = 0;
  if (soon === true) {
    const area = sectionsList(engine.state()).find(a => a.key === key);
    days = days || soonDaysOf(engine.state(), key);
    skip = soonPlace(days, perDayOf(area), area ? preparedCount(area.name) : 0).skip;
  }
  try {
    if (soon === 'top') {
      if (paths.length) await engine.load(paths[0]);
      return { path: paths[0] || queuePath(key, 1), index: 0 };
    }
    if (soon) {
      let seen = 0;
      for (const p of paths) {
        await engine.load(p);
        files.push({ path: p, count: queueCount(p) });
        if ((seen += files[files.length - 1].count) >= skip) break;
      }
      return { ...soonTarget(files, key, { ...set, soonAfter: skip }), days };
    }
    if (paths.length) { const p = paths[paths.length - 1]; await engine.load(p); files.push({ path: p, count: queueCount(p) }); }
    return appendTarget(files, key, set);
  } catch (e) {
    if (!(e instanceof TypeError)) throw e;
    // Offline with the files not on this device: soon → into the front file (about the right place), end → the last file
    return soon ? { path: paths[0] || queuePath(key, 1), index: skip, days } : { path: paths[paths.length - 1] || queuePath(key, 1), index: 1e9 };
  }
}
// ✗ Forgot: back where it comes up in about the area's soon days; it was prepared already, so it may land in Preparation
async function forgotTarget(area) {
  const days = soonDaysOf(engine.state(), area.key);
  const place = soonPlace(days, perDayOf(area), preparedCount(area.name));
  if (place.prepared != null) return { path: PREPARED, section: area.name, index: place.prepared, days };
  return queueTarget(area.key, true, days);
}
// Opens a new queue note (soon in `days` days, or at the end), or moves the open one there with its text
function openQueueNote(key, soon, days) {
  const moving = !!editing && !editing.id && isQueueFile(editing.path);
  // a new object right away: a save pending from the text box's blur (iOS) leaves this note alone
  const e = moving ? (editing = { ...editing, soon, days }) : null;
  queueTarget(key, soon, days).then(t => {
    if (moving ? editing !== e : editing) return;
    editing = moving ? { ...e, path: t.path, index: t.index, days: t.days } : { path: t.path, section: QUEUE_SECTION, id: null, index: t.index, text: '', soon, days: t.days };
    saveDraft(); render(); focusEditor();
  }, handleErr);
}
// Where the open note goes; for Soon with a days box (starts from the area's setting each time, not remembered)
function queueNoteLine(note, areaName, onDays) {
  const where = areaName + ' queue, file ' + queueNumber(note.path) + (note.index < 1e9 ? ', card ' + (note.index + 1) : ', at the end') + '.';
  if (note.soon === false || !note.days) return h('p', { class: 'note', text: where });
  return h('p', { class: 'note soon-line' }, 'Comes up in about ',
    h('input', { type: 'number', class: 'days', min: '1', max: '365', inputmode: 'numeric', value: String(note.days), 'aria-label': 'Days until it comes up',
      onchange: ev => { const d = clampDays(ev.target.value); if (d && d !== note.days) onDays(d); else ev.target.value = String(note.days); } }),
    ' days: ' + where);
}
// How to add several cards at once (above an editor for new queue cards)
const manyHint = () => h('p', { class: 'note', text: 'One card: type and Save. Several: one per line, then ✂ Save line by line; or put ― lines between them (the ― button), then ✂ Save at ― lines.' });
const queueName = p => { const a = sectionsList(engine.state()).find(x => x.key === p.split('/')[1]); return (a ? a.name + ' ' : '') + 'queue'; };
/* ============ Capture window ============ */
let captureCut = false, captureReady = false, captureDone = null, captureSoon = true;
let captureEmpty = false;   // opened by the bookmarklet, but no selected text came with it
const CAPTURE_TEXT = 'wd.captureText';   // text that came in while not signed in, kept for the next time
// Saves at once. When everything is in Dropbox: the bookmarklet's window closes; a page opened by the iPhone
// Shortcut (Safari can't close it) says it is saved and offers another note.
async function captureSave(message) {
  updateStatus('Saving…');
  try { await engine.flush(); } catch (e) { handleErr(e); }
  updateStatus();
  if (engine.pending()) { render(); return; }   // the view offers Try again
  captureEmpty = false;
  if (APP_MODE) { toast(message || 'Saved.'); newCaptureNote('', captureSoon); return; }   // WD Add: the next note
  captureDone = message || 'Saved.';
  render();
  if (window.opener) { toast(captureDone); setTimeout(() => window.close(), 1500); }
}
// A new note in the last area picked, soon (or at the end); text: what came in
async function newCaptureNote(text, soon = true) {
  const areas = activeSections(engine.state());
  const area = areas.find(a => a.key === quickArea) || areas[0];
  try {
    const t = await queueTarget(area.key, soon);
    editing = { path: t.path, section: QUEUE_SECTION, id: null, index: t.index, text: text || '', soon, days: t.days };
  } catch (e) { handleErr(e); }
  saveDraft(); render(); focusEditor();
}
function captureView() {
  const out = [];
  if (captureCut) out.push(h('p', { class: 'low', text: 'The selection was very long, so only its start is here.' }));
  if (captureEmpty && editing && !normalizeBody(editing.text)) out.push(h('p', { class: 'low', text: 'No selected text reached WordDrill: it may be in a part of the page that can’t be read (a frame from another site). Copy it (Ctrl+C), then tap 📋 Paste.' }));
  if (engine.pending()) out.push(h('div', { class: 'reminder' },
    h('span', { text: 'Not saved to Dropbox yet (' + plural(engine.pending(), 'change') + '). It is kept here until it is.' }),
    btn('Try again', () => captureSave(), 'primary')));
  if (!captureReady) out.push(h('p', { class: 'empty', text: 'Loading…' }));
  else if (captureDone && !editing) out.push(h('section', { class: 'sec capture-done' },
    h('h2', { text: '✓ Saved' }),
    h('p', { text: captureDone }),
    h('p', { class: 'note', text: 'You can go back to where you were: swipe back, or tap ◀ with the app’s name in the top-left corner.' }),
    btn('+ Add another', () => { captureDone = null; newCaptureNote(''); }, 'add')));
  else out.push(quickQueue());
  return out;
}
async function startCapture() {
  document.documentElement.classList.add('capture');
  document.title = 'Add to WordDrill';
  const got = captureText(location.search);
  // a reload never adds the text twice (WD Add keeps ?app=add, so it stays WD Add)
  const keep = [DEMO ? 'demo' : '', APP_MODE ? 'app=add' : ''].filter(Boolean).join('&');
  history.replaceState(null, '', location.pathname + (keep ? '?' + keep : ''));
  if (APP_MODE) { document.title = 'WD Add'; $('.titlebar h1').textContent = 'WD Add'; }
  captureCut = !!(got && got.cut);
  // One capture engine at a time (another window, or the main app saving what one left behind)
  if (navigator.locks) await new Promise(res => navigator.locks.request(CAPTURE_LOCK, () => { res(); return new Promise(() => {}); }));
  engine = createEngine({ api: dbx.api, storage: store, key: CAPTURE_KEY });
  show('app');
  // text that came in earlier while not signed in goes first
  const kept = store.get(CAPTURE_TEXT) || '';
  const incoming = joinCapture(kept, got ? got.text : '');
  if (!dbx.connected()) {
    if (incoming) store.set(CAPTURE_TEXT, incoming);   // kept for when this browser is signed in
    if (APP_MODE) { show('login'); return; }   // WD Add signs in on its own (each Home Screen app has its own storage)
    $('#view').replaceChildren(h('section', { class: 'sec' }, h('h2', { text: 'Add to a queue' }),
      h('p', { text: 'Sign in to Dropbox in WordDrill in this browser first. (On the iPhone, Safari and the Home Screen app sign in separately.) The text below is kept and comes back the next time.' }),
      incoming ? h('pre', { class: 'captured', text: incoming }) : null,
      h('div', { class: 'row' },
        h('a', { class: 'button primary', href: location.pathname + (DEMO ? '?demo' : '') }, 'Open WordDrill to sign in'),
        incoming ? btn('Copy the text', () => copyText(incoming).then(ok => toast(ok ? 'Copied.' : 'Couldn’t copy.'))) : null)));
    return;
  }
  render();
  await sync();   // the areas and queue settings (and saves what an earlier window left)
  captureReady = true;
  // opened by the bookmarklet with nothing selected (and nothing kept): the view says why
  captureEmpty = !!got && !got.text && !incoming && !(editing && !editing.id && normalizeBody(editing.text || ''));
  // a note left open by an earlier window keeps its text; the new selection goes after it
  if (editing && !editing.id && isQueueFile(editing.path)) {
    if (incoming) editing = { ...editing, text: joinCapture(editing.text, incoming) };
    saveDraft(); render(); focusEditor();
  } else await newCaptureNote(incoming);
  if (editing) store.del(CAPTURE_TEXT);   // now in the draft
}
// Main app: saves what a capture window couldn't (it closed before Dropbox answered), unless one is open now
async function flushCaptureLeftovers() {
  const d = store.get(CAPTURE_KEY);
  if (!d || !d.ops || !d.ops.length || !navigator.locks) return;
  try {
    await navigator.locks.request(CAPTURE_LOCK, { ifAvailable: true }, async lock => {
      if (lock) await createEngine({ api: dbx.api, storage: store, key: CAPTURE_KEY }).flush();
    });
  } catch (e) { console.error(e); }   // tried again on the next sync
}
// Settings → Add from any page: the bookmarklet (computer) and the Share-sheet Shortcut (iPhone)
function captureSettings() {
  const code = bookmarklet(location.href, DEMO), url = captureUrl(location.href, DEMO);
  const computer = [h('h3', { text: 'Computer (Chrome)' }),
    h('p', { class: 'note', text: 'Drag this link to the bookmarks bar. Then select text on any page and click it: a small WordDrill window opens with the text, to put it into a queue (soon or at the end).' }),
    h('div', { class: 'row' },
      h('a', { class: 'bookmarklet', href: code, title: 'Drag me to the bookmarks bar', onclick: ev => { ev.preventDefault(); toast('Drag this link to the bookmarks bar.'); } }, '📇 + WordDrill'),
      btn('Copy the code', () => copyText(code).then(ok => toast(ok ? 'Copied. Paste it as the address (URL) of a new bookmark.' : 'Couldn’t copy.')), 'link')),
    h('p', { class: 'note', text: 'Updated in v36: it also finds text selected inside frames of the same site (course players). If yours is older, delete it from the bookmarks bar and drag this one again. A bookmarklet can’t have a real icon in Chrome; the 📇 in its name stands in for one. Not in Chrome’s PDF viewer, on chrome:// pages or in frames from other sites (there: Ctrl+C, then 📋 Paste).' })];
  const step = (...kids) => h('li', {}, ...kids);
  const b = t => h('b', { text: t });
  const addApp = new URL('add.html', location.href.split(/[?#]/)[0]).href + (DEMO ? '?demo' : '');
  const phone = [h('h3', { text: 'iPhone: the WD Add app' }),
    h('p', { class: 'note', text: 'A small separate app that only adds notes: copy text anywhere, tap WD Add on the Home Screen, tap 📋 Paste, pick the area and Save. The next note is ready at once. Works offline too (saves when online).' }),
    h('ol', { class: 'steps' },
      h('li', {}, 'Open ', h('a', { href: addApp, target: '_blank', rel: 'noopener' }, 'add.html'), ' in ', h('b', { text: 'Safari' }), ' (or copy the address below into Safari).'),
      h('li', {}, 'Tap ', h('b', { text: 'Share → Add to Home Screen' }), '.'),
      h('li', {}, 'Open ', h('b', { text: 'WD Add' }), ' and sign in to Dropbox once (each Home Screen app signs in on its own).')),
    h('input', { class: 'capture-url', readonly: true, value: addApp, 'aria-label': 'WD Add address', onfocus: ev => ev.target.select() }),
    h('div', { class: 'row' }, btn('Copy the address', () => copyText(addApp).then(ok => toast(ok ? 'Copied. Open it in Safari.' : 'Couldn’t copy.')), 'primary'))];
  const shortcut = h('details', { class: 'shortcut' }, h('summary', { text: 'Or: a Share-sheet Shortcut (iPhone)' }),
    h('p', { class: 'note', text: 'Select text in any app → Share → Add to WordDrill. A WordDrill page opens in Safari with the text, to put it into a queue. Set up once in the Shortcuts app:' }),
    h('ol', { class: 'steps' },
      step('Tap +, and name the shortcut ', b('Add to WordDrill'), '.'),
      step('In its ⓘ details turn on ', b('Show in Share Sheet'), ', and let it receive only ', b('Text'), '.'),
      step('Add the action ', b('URL Encode'), ' (it encodes the Shortcut Input).'),
      step('Add the action ', b('Open URLs'), ': paste the address below, then put the variable ', b('URL Encoded Text'), ' right after ', h('code', { text: 'add=' }), '.'),
      step('Open WordDrill in ', b('Safari'), ' once and sign in to Dropbox there (the Home Screen app signs in separately).')),
    h('input', { class: 'capture-url', readonly: true, value: url, 'aria-label': 'Address for the Shortcut', onfocus: ev => ev.target.select() }),
    h('div', { class: 'row' }, btn('Copy the address', () => copyText(url).then(ok => toast(ok ? 'Copied. Paste it into Open URLs.' : 'Couldn’t copy.')), 'primary')),
    h('p', { class: 'note', text: 'Saved cards reach the Home Screen app on its next sync. Safari can’t open the Home Screen app itself; swipe back when done.' }));
  computer.push(h('p', { class: 'note' }, 'Or install ', h('a', { href: addApp, target: '_blank', rel: 'noopener' }, 'WD Add'), ' as a small window of its own (the install icon in Chrome’s address bar).'));
  return h('section', { class: 'sec capture-settings' }, h('h2', { text: 'Add from any page' }),
    ...(desktop() ? [computer, phone] : [phone, computer]).flat(), shortcut);
}
// Today → Add to a queue: a note goes into the picked area's queue, soon or at the end, without leaving Today
function quickQueue() {
  const areas = activeSections(engine.state());
  if (!areas.length) return null;
  const adding = editing && !editing.id && isQueueFile(editing.path) ? editing : null;
  const area = areas.find(a => a.key === (adding ? adding.path.split('/')[1] : quickArea)) || areas[0];
  let soon = adding ? adding.soon !== false : true;
  const open = (a, s, d) => openQueueNote(a.key, s, d);
  const pick = a => { quickArea = a.key; store.set('wd.quickArea', a.key); if (adding) open(a, soon); else render(); };
  const keep = (label, on, fn, title) => h('button', { type: 'button', class: on ? 'on' : null, 'aria-pressed': String(on), title,
    onmousedown: ev => ev.preventDefault(), onclick: fn }, label);
  const add = s => btn(s ? '+ Soon' : '+ To the end', () => { autoSave(); open(area, s); }, 'add',
    s ? 'Comes up in about ' + soonDaysOf(engine.state(), area.key) + ' days (Settings → Queue)' : 'At the end of the ' + area.name + ' queue');
  return h('section', { class: 'sec quick-queue keep-edit' },
    h('h2', { text: 'Add to a queue' }),
    h('div', { class: 'seg' }, areas.map(a => keep(a.name, a === area, () => pick(a)))),
    adding ? [
      h('div', { class: 'seg' }, keep('Soon', soon, () => open(area, true), 'Comes up in about ' + soonDaysOf(engine.state(), area.key) + ' days'), keep('At the end', !soon, () => open(area, false))),
      queueNoteLine(adding, area.name, d => open(area, true, d)), manyHint(),
      renderEditor()]
    : h('div', { class: 'row queue-add' }, add(true), add(false)));
}
function renderQueue(area) {
  // a file just emptied is deleted on the next flush: not shown meanwhile
  const key = area.key, paths = queuePaths(key).filter(p => !engine.isLoaded(p) || queueCount(p) > 0), set = queueSettings(engine.state());
  const adding = editing && !editing.id && isQueueFile(editing.path) && editing.path.split('/')[1] === key;
  const addBtn = soon => btn(soon === 'top' ? '+ To the top' : soon ? '+ Soon' : '+ To the end', () => { autoSave(); openQueueNote(key, soon); },
    'add', soon === 'top' ? 'At the front of the queue, before every other note' : soon ? 'Comes up in about ' + soonDaysOf(engine.state(), key) + ' days (Settings → Queue)' : 'At the end of the queue');
  const out = [h('p', { class: 'date', text: 'Notes waiting to become cards, front first. ↑ Prepared puts one at the end of Prepared.' })];
  if (adding) out.push(h('div', { class: 'keep-edit' }, queueNoteLine(editing, area.name, d => openQueueNote(key, true, d))), manyHint(), renderEditor());
  else out.push(h('div', { class: 'row queue-add' }, addBtn('top'), addBtn(true), addBtn(false)));
  if (!paths.length) { out.push(h('p', { class: 'empty', text: 'The ' + area.name + ' queue is empty.' })); return out; }
  let p = queueAt[key];
  if (!paths.includes(p)) p = queueAt[key] = paths[0];
  const at = paths.indexOf(p), loaded = engine.isLoaded(p);
  const go = d => { queueAt[key] = paths[at + d]; menuFor = null; render(); };
  const doc = engine.doc(p);
  const items = doc.sections.flatMap(sec => sec.cards.map((card, i) => ({ card, sec, i })));
  out.push(h('div', { class: 'bar queue-bar' },
    h('button', { type: 'button', class: 'icon', title: 'Previous file', 'aria-label': 'Previous file', disabled: at === 0, onclick: () => go(-1) }, '‹'),
    h('span', { class: 'note', text: 'File ' + (at + 1) + ' of ' + paths.length + (loaded ? ' · ' + plural(items.length, 'card') : '') }),
    h('button', { type: 'button', class: 'icon', title: 'Next file', 'aria-label': 'Next file', disabled: at === paths.length - 1, onclick: () => go(1) }, '›')));
  if (!loaded) {
    if (queueFailed.has(p)) out.push(h('p', { class: 'empty' }, 'Couldn’t load this file. ', btn('Try again', () => { queueFailed.delete(p); render(); }, 'link')));
    else { out.push(h('p', { class: 'empty', text: 'Loading…' })); loadQueueFile(p); }
    return out;
  }
  out.push(h('section', { class: 'sec queue' }, items.map(({ card, sec, i }) => {
    const ids = sec.cards.map(c => c.id), more = menuFor === card.id;
    const swap = j => { const n = ids.slice(); [n[i], n[j]] = [n[j], n[i]]; commit(orderOp(p, sec.name, n)); };
    const run = plan => commit(plan.ops, plan.message, plan.undo);
    const actions = cardButtons(
      btn('↑ Prepared', ev => leave(ev, () => run(queueToPreparedPlan(p, area.name, card, i))), 'primary', 'To the end of Prepared ' + area.name),
      card.id, more, {
        extra: cardPromptOf(engine.state(), key).on ? btn('🃏 Card prompt', () => copyCardPrompt(area, card), null,
          'Copies a prompt for the AI to make this note into a card, with ' + plural(cardPromptOf(engine.state(), key).known, 'word') + ' you already learned for the examples (Settings → Card prompt)') : null,
        up: i > 0 && (() => swap(i - 1)), down: i < sec.cards.length - 1 && (() => swap(i + 1)),
        del: () => commit(deleteOp(p, card.id), 'Card deleted.', restoreOp(p, sec.name, card, i)),
        rest: [mergeButton(p, sec.name, card, sec.cards[i + 1], i + 1),
          at > 0 || i > 0 ? btn('To the front of the queue', ev => leave(ev, () => { menuFor = null; run(toTopPlan(engine.doc(p), p, sec.name, card, i, paths[0])); })) : null,
          btn('To the end of the queue', ev => leave(ev, () => {
            menuFor = null;
            return queueTarget(key, false).then(t => run(queueToEndPlan(engine.doc(p), p, card, i, t)), e => { handleErr(e); render(); });
          }))]
      });
    return cardView(card, { path: p, section: sec.name, actions });
  })));
  if (at < paths.length - 1 && items.length > 3) out.push(btn('Next file ›', () => { go(1); window.scrollTo(0, 0); }, 'add'));
  return out;
}
// Settings → Queue: cards per file and the "soon" place (state.json "queue")
function queueSettingsView() {
  const q = queueSettings(engine.state());
  const save = (k, raw) => {
    const old = engine.state().queue, v = queueSettings({ queue: { ...q, [k]: parseInt(raw, 10) } })[k];
    if (v === q[k]) { render(); return; }
    commit(stateOp('queue', { ...(old && typeof old === 'object' ? old : {}), [k]: v }),
      k === 'fileSize' ? 'Queue: ' + v + ' cards per file.' : 'Add soon: after ' + v + ' cards.', stateOp('queue', old ?? null));
  };
  const num = (k, label) => h('label', { class: 'setting' }, h('span', { text: label }),
    h('input', { type: 'number', min: '5', max: '500', inputmode: 'numeric', value: String(q[k]), 'aria-label': label, onchange: ev => save(k, ev.target.value) }));
  return h('section', { class: 'sec' }, h('h2', { text: 'Queue' }),
    h('p', { class: 'note', text: 'Notes waiting to be prepared (Preparation → Queue), kept in files of up to this many cards. A new file starts at the end of the queue when the last one is full; an empty file is deleted.' }),
    num('fileSize', 'Cards per file'),
    h('p', { class: 'note', text: 'Add soon and ✗ Forgot (in the weekly check) put a card where it comes up in about this many days: days × the area’s cards a day ahead of it, counting the Preparation cards first. A new note goes into the queue (right after Preparation if that is already longer); a forgotten card goes into Preparation when it lands there. When adding, you can change the days for that one note.' }),
    activeSections(engine.state()).map(a => h('label', { class: 'setting' }, h('span', { text: a.name + ': soon in … days' }),
      h('input', { type: 'number', min: '1', max: '365', inputmode: 'numeric', value: String(soonDaysOf(engine.state(), a.key)), 'aria-label': a.name + ' soon days',
        onchange: ev => saveSoonDays(a, ev.target.value) }))),
    h('p', { class: 'note', text: 'Saved in Dropbox, so all your devices use these.' }));
}
function saveSoonDays(area, raw) {
  const state = engine.state(), old = state.queue, v = clampDays(raw);
  if (!v || v === soonDaysOf(state, area.key)) { render(); return; }
  const q = old && typeof old === 'object' ? old : {};
  commit(stateOp('queue', { ...q, soonDays: { ...(q.soonDays && typeof q.soonDays === 'object' ? q.soonDays : {}), [area.key]: v } }),
    area.name + ': soon = in about ' + v + ' days.', stateOp('queue', old ?? null));
}
function openPrepArea(name) {
  prepArea = name; store.set('wd.prepArea', name); menuFor = null;
  render();
}
// Cards waiting for today's check: remembered on this weekday in earlier weeks, plus cards of other weekdays
// whose check was missed (remembered a week or more ago), so they don't wait another week
const missedToday = date => missedDays(date).reduce((n, d) => n + allCards(engine.doc(d.file)).filter(c => isOverdue(c, date)).length, 0);
const dueToday = date => allCards(engine.doc(weekday(date).file)).filter(c => isDue(c, date)).length + missedToday(date);
function reminder(date) {
  const due = dueToday(date), missed = missedToday(date);
  if (!due) return null;
  return h('div', { class: 'reminder' },
    h('span', { text: 'Weekly check for ' + weekday(date).name + ': ' + plural(due, 'card') + ' to check' + (missed ? ', ' + missed + ' of them from missed days.' : '.') }),
    btn('Open weekly check', () => { checkDay = null; setTab('check'); }, 'primary'));
}

/* ============ Weekly check ============ */
// The box under a collapsed card: what you remember (this browser only). Ctrl+Enter shows the answer;
// ↓ / ↑ on the last / first line go to the next / previous card's box.
function checkBox(card, reveal) {
  const t = h('textarea', { rows: 1, spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off', autocomplete: 'off',
    placeholder: 'Type what you remember', 'aria-label': 'What you remember' });
  t.value = typedFor(card.id);
  const grow = () => fitHeight(t);
  t.addEventListener('input', () => { setTypedFor(card.id, t.value); grow(); });
  t.addEventListener('keydown', ev => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') { ev.preventDefault(); reveal(); return; }
    if ((ev.key === 'ArrowDown' || ev.key === 'ArrowUp') && !ev.shiftKey && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
      const down = ev.key === 'ArrowDown';
      const edge = down ? !t.value.slice(t.selectionEnd).includes('\n') : !t.value.slice(0, t.selectionStart).includes('\n');
      if (!edge) return;
      ev.preventDefault();
      const boxes = [...document.querySelectorAll('.check-typed textarea')], to = boxes[boxes.indexOf(t) + (down ? 1 : -1)];
      if (to) { to.focus(); to.setSelectionRange(to.value.length, to.value.length); }
    }
  });
  t.addEventListener('blur', () => { if (renderPending) setTimeout(() => { if (renderPending && !typingFocused()) render(); }, 0); });
  requestAnimationFrame(grow);
  return t;
}
const checkedDay = () => checkDay ? WEEKDAYS[checkDay - 1] : weekday(today());
// Sections of a weekday file with only the cards due on date
const dueSections = (day, date, due = isDue) => sectionsOf(engine.doc(day.file)).map(sec => ({ name: sec.name, cards: sec.cards.filter(c => due(c, date)) }));
function renderCheck() {
  const date = today(), todayDay = weekday(date);
  const day = checkedDay();
  const doc = engine.doc(day.file);
  const select = h('select', { 'aria-label': 'Day', onchange: ev => { checkDay = +ev.target.value === todayDay.n ? null : +ev.target.value; render(); } },
    WEEKDAYS.map(d => h('option', { value: d.n, selected: d.n === day.n }, d.name + (d.n === todayDay.n ? ' (today)' : ''))));
  const out = [h('div', { class: 'bar' }, h('label', { text: 'Cards remembered on' }), select)];
  // The chosen day's cards; on today's view also the cards of days whose check was missed (most recent day first)
  const groups = [{ day, secs: dueSections(day, date) }];
  if (!checkDay) for (const d of missedDays(date)) groups.push({ day: d, missed: true, secs: dueSections(d, date, isOverdue) });
  let shown = 0;
  for (const g of groups) {
    const secs = g.secs.filter(s => s.cards.length);
    if (!secs.length) continue;
    const n = secs.reduce((k, s) => k + s.cards.length, 0);
    shown += n;
    if (g.missed) out.push(h('p', { class: 'missed-day', text: 'Missed check: ' + g.day.name + ' · ' + plural(n, 'card') }));
    for (const { name, cards: due } of secs) out.push(dueSection(g.day.file, name, due, date));
  }
  const later = allCards(doc).filter(c => !isDue(c, date)).length;
  if (!shown) out.push(h('p', { class: 'empty', text: 'Nothing to check for ' + day.name + '.' }));
  else out.splice(1, 0, h('p', { class: 'note', text: 'Type what you remember under a card, then tap Show answer to compare it side by side. What you type stays on this device, for today.' }));
  if (later) {
    out.push(h('p', { class: 'note' }, plural(later, 'card') + ' remembered today — they come up next ' + day.name + '. ',
      btn(showLater ? 'Hide' : 'Show', () => { showLater = !showLater; render(); }, 'link')));
    // Remembered by mistake? Bring a card back to Today
    if (showLater) for (const sec of sectionsOf(doc)) {
      const notDue = sec.cards.filter(c => !isDue(c, date));
      if (!notDue.length) continue;
      out.push(h('section', { class: 'sec later' },
        h('h2', {}, sec.name, h('span', { class: 'count', text: String(notDue.length) })),
        notDue.map(card => {
          const i = sec.cards.indexOf(card);
          return cardView(card, { path: day.file, section: sec.name, meta: 'Remembered today',
            actions: [btn('← Back to Today', ev => leave(ev, () =>
              commit(backToTodayOp(day.file, sec.name, card), 'Back in Today.', moveOp(CURRENT, day.file, sec.name, card, {}, i)), 'left'))] });
        })));
    }
  }
  return out;
}
// One area's due cards of a weekday file (file): collapsed with a typing box, then Still know / Forgot
function dueSection(file, name, due, date) {
    const sec = sectionsOf(engine.doc(file)).find(s => s.name === name);
    return h('section', { class: 'sec' },
      h('h2', {}, sec.name, h('span', { class: 'count', text: String(due.length) })),
      due.map(card => {
        const i = sec.cards.indexOf(card);
        // Collapsed first: only the first line, so the answer can't be peeked at, and a box to type what you remember
        if (!revealed.has(card.id) && !(editing && editing.id === card.id)) {
          const reveal = () => { revealed.add(card.id); render(); };
          const line = h('div', { class: 'md' });
          line.append(toDom(firstLine(card.body)));
          line.addEventListener('click', reveal);
          return h('article', { class: 'card collapsed', 'data-id': card.id }, line,
            h('div', { class: 'typed check-typed' }, checkBox(card, reveal)),
            h('div', { class: 'actions' }, btn('Show answer', reveal, 'primary', 'Show answer (Ctrl+Enter in the box)')));
        }
        return cardView(card, {
          path: file, section: sec.name, typed: typedFor(card.id).trim(),
          meta: card.meta.moved ? 'Remembered ' + shortDate(card.meta.moved) : null,
          actions: [
            btn('✓ Still know', ev => leave(ev, () => {
              const op = archiveOp(file, sec.name, card, date, sectionKey(sec.name, sectionsList(engine.state())));
              commit(op, 'Archived.', moveOp(op.to, file, sec.name, card, {}, i));
            }), 'primary'),
            btn('✗ Forgot', ev => {
              // Back into its area's queue, after the first cards (soon); a heading that isn't an area: removed, text copied
              const area = sectionsList(engine.state()).find(a => a.name === sec.name);
              if (!area) {
                if (navigator.clipboard) navigator.clipboard.writeText(card.body).catch(() => {});   // inside the tap (iOS)
                leave(ev, () => commit(deleteOp(file, card.id), 'Removed. The text is copied.', restoreOp(file, sec.name, card, i)));
                return;
              }
              leave(ev, () => forgotTarget(area).then(t => {
                const plan = forgotPlan(file, sec.name, card, i, t, date);
                commit(plan.ops, plan.message, plan.undo);
              }, e => { handleErr(e); render(); }));
            }, null, 'Back where it comes up again in about ' + soonDaysOf(engine.state(), (sectionsList(engine.state()).find(a => a.name === sec.name) || {}).key) + ' days'),
            btn('⋯', () => { menuFor = menuFor === card.id ? null : card.id; render(); }, 'icon' + (menuFor === card.id ? ' on' : ''), 'More actions'),
            menuFor === card.id ? h('span', { class: 'more' }, sectionPicker(file, sec.name, card, i),
              (n => mergeButton(file, sec.name, card, n, sec.cards.indexOf(n)))(due[due.indexOf(card) + 1])) : null
          ].filter(Boolean)
        });
      }));
}

/* ============ Archive ============ */
function renderArchive() {
  // Active areas first, then removed ones and other folders that have an archive
  const areas = sectionsList(engine.state()), stored = engine.paths('archive/').map(p => p.split('/')[1]);
  const keys = areas.filter(s => !s.removed).map(s => s.key).concat(areas.filter(s => s.removed).map(s => s.key).filter(k => stored.includes(k)), stored)
    .filter((k, i, a) => a.indexOf(k) === i);
  if (!keys.includes(archiveKey)) archiveKey = keys[0];
  const nameOf = k => (areas.find(s => s.key === k) || { name: k }).name;
  const months = engine.paths('archive/' + archiveKey + '/').map(p => p.split('/')[2].replace(/\.md$/, '')).sort().reverse();
  if (!months.includes(archiveMonth)) archiveMonth = months[0] || null;
  const out = [h('div', { class: 'chips' }, keys.map(k => btn(nameOf(k), () => { archiveKey = k; archiveMonth = null; render(); }, k === archiveKey ? 'chip on' : 'chip')))];
  if (!archiveMonth) { out.push(h('p', { class: 'empty', text: 'No archived ' + nameOf(archiveKey) + ' cards yet.' })); return out; }
  const path = 'archive/' + archiveKey + '/' + archiveMonth + '.md';
  const search = h('input', { type: 'search', placeholder: 'Search this month', value: archiveQuery, 'aria-label': 'Search',
    oninput: ev => { archiveQuery = ev.target.value; renderList(); } });
  const monthSel = h('select', { 'aria-label': 'Month', onchange: ev => { archiveMonth = ev.target.value; render(); } },
    months.map(m => h('option', { value: m, selected: m === archiveMonth }, monthLabel(m))));
  const list = h('div', {});
  const renderList = () => {
    if (!engine.isLoaded(path)) {
      list.replaceChildren(h('p', { class: 'empty', text: 'Loading…' }));
      engine.load(path).then(() => renderList(), handleErr);
      return;
    }
    const q = archiveQuery.trim().toLowerCase();
    const cards = allCards(engine.doc(path)).filter(c => !q || plainText(c.body).toLowerCase().includes(q));
    list.replaceChildren(
      h('p', { class: 'note', text: plural(cards.length, 'card') }),
      ...cards.slice().reverse().map(c => cardView(c, { path, section: nameOf(archiveKey), editable: false,
        meta: c.meta.archived ? 'Archived ' + shortDate(c.meta.archived) : null })));
  };
  renderList();
  out.push(h('div', { class: 'bar' }, monthSel, search), list);
  return out;
}

/* ============ Settings ============ */
function renderSettings() {
  const n = engine.pending();
  return [
    areasSettings(),
    queueSettingsView(),
    captureSettings(),
    timerSettingsView(),
    promptSettings(),
    imagePromptSettings(),
    cardPromptSettings(),
    challengeSettings(),
    logSettings(),
    h('section', { class: 'sec' }, h('h2', { text: 'Dropbox' }),
      h('p', { text: 'Cards are Markdown files in Dropbox → Apps → WordDrill.' }),
      h('p', { class: 'note', text: n ? plural(n, 'change') + ' not saved to Dropbox yet.' : 'Everything is saved to Dropbox.' }),
      h('div', { class: 'row' }, btn('Sync now', sync, 'primary'),
        btn('Disconnect', () => {
          if (n && !confirm(plural(n, 'change') + ' are not in Dropbox yet and will stay on this device until you connect again. Disconnect?')) return;
          dbx.disconnect(); show('login');
        }))),
    h('p', { class: 'note', text: 'WordDrill version ' + APP_VERSION })
  ];
}

// The log to Dropbox: at most every 2 minutes (forced when the app goes to the background), only when it grew
let logSent = -1, logSentAt = 0;
async function syncLog(force) {
  if (!log || !dbx.connected() || !dbx.api.putBlob || !navigator.onLine) return;
  const n = log.changes();
  if (n === logSent || (!force && Date.now() - logSentAt < 120000)) return;
  logSentAt = Date.now();
  try { await dbx.api.putBlob(LOG_DIR + deviceName() + '.jsonl', new Blob([log.text()], { type: 'text/plain' })); logSent = n; } catch (e) {}
}
function logSettings() {
  const name = LOG_DIR + deviceName() + '.jsonl';
  const copy = () => navigator.clipboard.writeText(log.text()).then(() => toast('The log is copied.'), () => toast('Couldn’t copy. Use Download.', { error: true }));
  const download = () => {
    const a = h('a', { href: URL.createObjectURL(new Blob([log.text()], { type: 'text/plain' })), download: 'worddrill-' + deviceName() + '-' + today() + '.jsonl' });
    document.body.append(a); a.click(); a.remove();
  };
  return h('section', { class: 'sec' }, h('h2', { text: 'Activity log' }),
    h('p', { class: 'note', text: 'This device notes what you do and what Dropbox answers, for the last ' + LOG_DAYS + ' days (' + (log.entries().length === 1 ? '1 entry' : log.entries().length + ' entries') + '), so a problem can be traced by its time. It is saved to Dropbox → Apps → WordDrill → ' + name + ' every few minutes and when the app goes to the background. Cards appear in it by their first line only.' }),
    h('div', { class: 'row' }, btn('Copy log', copy), btn('Download', download), btn('Save to Dropbox now', () => { logSent = -1; syncLog(true).then(() => toast('Saved to ' + name + '.')); }, 'link')));
}

// Areas (sections): name, cards per day, order; add, rename, remove (state.json "sections" and "targets")
const AREA_PATHS = [CURRENT, PREPARED, ...WEEK_FILES];
function applyPlan(p, after) {
  if (!p || p.error === null) return;
  if (p.error) { toast(p.error, { error: true }); render(); return; }
  if (after) after();
  commit(p.ops, p.message, p.undo);
}
function areasSettings() {
  const state = engine.state(), targets = targetsOf(state);
  const active = activeSections(state), removed = sectionsList(state).filter(s => s.removed);
  const docs = () => AREA_PATHS.map(p => engine.doc(p));
  const rename = (area, value) => applyPlan(renameSectionPlan(engine.state(), area.key, value, AREA_PATHS, docs()), () => {
    // a card being added in that area goes under the new heading
    if (editing && editing.section === area.name) { editing.section = value.replace(/\s+/g, ' ').trim(); saveDraft(); }
  });
  const rows = active.map((area, i) => h('div', { class: 'area' },
    h('input', { type: 'text', class: 'area-name', value: area.name, maxlength: '60', 'aria-label': 'Name of ' + area.name, spellcheck: 'false',
      onchange: ev => rename(area, ev.target.value),
      onkeydown: ev => { if (ev.key === 'Enter') { ev.preventDefault(); ev.target.blur(); } else if (ev.key === 'Escape') { ev.target.value = area.name; ev.target.blur(); } } }),
    h('select', { 'aria-label': area.name + ' cards per day', title: 'Cards per day',
      onchange: ev => commit(stateOp('targets', { ...(engine.state().targets || {}), [area.name]: +ev.target.value })) },
      [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(v => h('option', { value: v, selected: v === targets[area.name] }, String(v)))),
    h('button', { type: 'button', class: 'icon', title: 'Move up', 'aria-label': 'Move ' + area.name + ' up', disabled: i === 0,
      onclick: () => applyPlan(moveSectionPlan(engine.state(), area.key, -1)) }, '↑'),
    h('button', { type: 'button', class: 'icon', title: 'Move down', 'aria-label': 'Move ' + area.name + ' down', disabled: i === active.length - 1,
      onclick: () => applyPlan(moveSectionPlan(engine.state(), area.key, 1)) }, '↓'),
    h('button', { type: 'button', class: 'icon danger', title: 'Remove ' + area.name, 'aria-label': 'Remove ' + area.name, disabled: active.length < 2,
      onclick: () => {
        const p = removeSectionPlan(engine.state(), area.key, docs(), today(), queuePaths(area.key).length);
        if (p.error || confirm('Remove the area ' + area.name + '? Its archive stays, and adding an area with the same name brings it back.')) applyPlan(p);
      } }, '✕')));
  const name = h('input', { type: 'text', class: 'area-name', maxlength: '60', placeholder: 'New area, e.g. Idioms', 'aria-label': 'New area name',
    onkeydown: ev => { if (ev.key === 'Enter') { ev.preventDefault(); add(); } } });
  const add = () => applyPlan(addSectionPlan(engine.state(), name.value, engine.paths('archive/').map(p => p.split('/')[1])));
  return h('section', { class: 'sec' }, h('h2', { text: 'Areas and cards per day' }),
    h('p', { class: 'note', text: 'The number is how many cards an area keeps in Today: ✓ (Remembered) tops it up from Preparation, and Preparation warns when it holds less. Renaming changes the headings in your files; the archive stays where it is. An area can be removed once it has no cards in Today, Preparation or the weekly check; its archive stays.' }),
    h('div', { class: 'areas' }, rows),
    h('div', { class: 'area add-area' }, name, btn('+ Add area', add)),
    removed.length ? h('p', { class: 'note' }, 'Removed: ',
      removed.map((s, i) => [i ? ', ' : '', s.name + ' ', btn('Bring back', () => applyPlan(addSectionPlan(engine.state(), s.name)), 'link')])) : null);
}

// state.json "timer": other keys there are kept
function saveTimerSettings(patch, message) {
  const old = engine.state().timer;
  commit(stateOp('timer', { ...(old && typeof old === 'object' ? old : {}), ...patch }), message, stateOp('timer', old ?? null));
}
// The keyboard shortcuts (state.json): kind 'timer' (start / pause) or 'copy' (Copy for AI check)
const SHORTCUTS = {
  timer: { name: 'Timer start / pause', current: () => timerSettings(engine.state()).shortcut, def: DEFAULT_SHORTCUT,
    save: (sc, msg) => saveTimerSettings({ shortcut: sc }, msg) },
  copy: { name: 'Copy for AI check', current: () => copyShortcutOf(engine.state()), def: DEFAULT_COPY_SHORTCUT,
    save: (sc, msg) => commit(stateOp('aiShortcut', sc), msg, stateOp('aiShortcut', engine.state().aiShortcut ?? null)) }
};
// One shortcut row: the keys, Change (records the next key press), Turn off, Default
function shortcutSetting(kind) {
  const k = SHORTCUTS[kind], sc = k.current();
  return h('div', { class: 'setting' }, h('span', { text: k.name + ' shortcut' }),
    recordingShortcut === kind
      ? [h('strong', { text: 'Press the new keys…' }), btn('Cancel', () => { recordingShortcut = null; render(); }, 'link')]
      : [h('kbd', { text: shortcutLabel(sc) }),
        btn('Change', () => { recordingShortcut = kind; render(); }),
        sc ? btn('Turn off', () => k.save('', k.name + ' shortcut turned off.'), 'link') : null,
        sc !== k.def ? btn('Default (' + shortcutLabel(k.def) + ')', () => k.save(k.def, k.name + ': ' + shortcutLabel(k.def) + '.'), 'link') : null]);
}
const SHORTCUT_NOTE = 'For the keyboard on a computer. Hold Ctrl, Alt or Win/Cmd with a key, or use an F key. Browser shortcuts such as Ctrl+T or Ctrl+W can’t be used. Saved in Dropbox, so all your devices use these.';
function timerSettingsView() {
  const t = timerSettings(engine.state());
  const cycles = h('input', { type: 'number', min: '1', max: '999', inputmode: 'numeric', value: String(t.cycles), 'aria-label': 'Cycles by default',
    onchange: ev => saveTimerSettings({ cycles: clampTotal(ev.target.value) }, 'Timer: ' + clampTotal(ev.target.value) + ' cycles by default.') });
  return h('section', { class: 'sec' }, h('h2', { text: 'Timer' }),
    h('p', { class: 'note', text: 'Cycles of 10 seconds. The timer starts with this number after Reset or when it finishes; the timer panel can change it for one run.' }),
    h('label', { class: 'setting' }, h('span', { text: 'Cycles by default' }), cycles),
    shortcutSetting('timer'),
    h('p', { class: 'note', text: SHORTCUT_NOTE }));
}
function promptSettings() {
  const saved = engine.state().aiPrompt ?? null;
  const t = h('textarea', { class: 'prompt', rows: 12, spellcheck: 'true', 'aria-label': 'AI check prompt' });
  t.value = promptOf(engine.state());
  const save = value => commit(stateOp('aiPrompt', value), value == null ? 'Prompt reset to the default.' : 'Prompt saved.', stateOp('aiPrompt', saved));
  return h('section', { class: 'sec' }, h('h2', { text: 'AI check prompt' }),
    shortcutSetting('copy'),
    h('p', { class: 'note', text: 'Copy for AI check on Today copies this text. {typed} is replaced with the cards you typed from memory, {cards} with today’s cards and {previous} with your earlier attempts at them (each checked round is kept until a card is remembered; the “with earlier attempts” box next to Copy leaves them out). Text between {if previous} and {end} is used only when there are earlier attempts. Without a placeholder its list goes at the end. Saved in Dropbox, so all your devices use it.' }),
    t,
    h('div', { class: 'row' },
      btn('Save prompt', () => {
        const v = t.value.trim();
        save(!v || v === DEFAULT_CHECK_PROMPT.trim() ? null : t.value);
      }, 'primary'),
      saved != null ? btn('Reset to default', () => { if (confirm('Replace your prompt with the default one?')) save(null); }) : null));
}

// The Card prompt button on queue notes, per area (state.json "cardPrompts"; js/cardprompt.js)
function saveCardPrompt(area, patch, message) {
  const all = engine.state().cardPrompts, old = all && typeof all === 'object' ? all : {};
  const cur = old[area.key] && typeof old[area.key] === 'object' ? old[area.key] : {};
  commit(stateOp('cardPrompts', { ...old, [area.key]: { ...cur, ...patch } }), message, stateOp('cardPrompts', all ?? null));
}
function cardPromptSettings() {
  const state = engine.state();
  return h('section', { class: 'sec' }, h('h2', { text: 'Card prompt' }),
    h('p', { class: 'note', text: 'In Preparation → Queue, “🃏 Card prompt” on a note copies a prompt for your AI card maker (e.g. a Gemini skill): {word} is the note and {known} a few words you already learned, picked at random from the area’s archive (from different months where possible; the weekly check files when the archive has too few), for the example sentences. The word of an archived card is taken from the line set below (Armenian cards: line 2, after the English meaning), without what is in brackets. Saved in Dropbox.' }),
    activeSections(state).map(area => {
      const c = cardPromptOf(state, area.key);
      const on = h('input', { type: 'checkbox', onchange: ev => saveCardPrompt(area, { on: ev.target.checked }, area.name + ': Card prompt ' + (ev.target.checked ? 'on' : 'off') + '.') });
      on.checked = c.on;
      const num = (k, label, min, max) => h('label', { class: 'setting' }, h('span', { text: label }),
        h('input', { type: 'number', min: String(min), max: String(max), inputmode: 'numeric', value: String(c[k]), 'aria-label': area.name + ' ' + label,
          onchange: ev => { const v = parseInt(ev.target.value, 10); if (v >= min && v <= max && v !== c[k]) saveCardPrompt(area, { [k]: v }, area.name + ': ' + label.toLowerCase() + ' ' + v + '.'); else render(); } }));
      const t = h('textarea', { class: 'prompt', rows: 4, spellcheck: 'true', 'aria-label': area.name + ' card prompt' });
      t.value = c.prompt;
      return h('div', { class: 'card-prompt-area' },
        h('label', { class: 'setting check' }, on, h('span', { text: area.name })),
        c.on ? [num('line', 'Word on line', 1, 9), num('known', 'Known words', 0, 5), t,
          h('div', { class: 'row' },
            btn('Save prompt', () => { const v = t.value.trim(); saveCardPrompt(area, { prompt: !v || v === DEFAULT_CARD_PROMPT.trim() ? null : t.value }, area.name + ': card prompt saved.'); }, 'primary'),
            c.custom ? btn('Reset to default', () => saveCardPrompt(area, { prompt: null }, area.name + ': card prompt reset to the default.')) : null)] : null);
    }));
}
// Copies the card prompt for a queue note: the note, and learned words picked from the archive (loaded as needed)
function copyCardPrompt(area, card) {
  const c = cardPromptOf(engine.state(), area.key);
  const word = plainText(card.body).trim();
  let lastKnown = [];
  const text = (async () => {
    const known = await learnedWords(area.key, c.line, c.known, word.split('\n')[0]);
    L('cardPrompt', { area: area.key, card: cardBrief(card), known });
    lastKnown = known;
    return buildCardPrompt(c.prompt, word, known);
  })();
  copyLater(text).then(ok => toast(ok ? 'Copied the card prompt' + (lastKnown.length ? ' with ' + lastKnown.join(', ') : ' (no learned words found)') + '. Paste it into your AI card maker.'
    : 'Couldn’t copy to the clipboard.', ok ? {} : { error: true }));
}
// Words the user already learned in an area: n picked at random from a few archive files (one word per file
// first; files loaded if not yet on this device), from the given line of each card; the weekday files of the
// area too when the archive has too few. Never the excluded word.
async function learnedWords(key, line, n, exclude) {
  const files = engine.paths('archive/' + key + '/');
  const chosen = files.slice().sort(() => Math.random() - 0.5).slice(0, Math.max(n + 2, 4));
  const pools = [];
  for (const p of chosen) {
    try { await engine.load(p); } catch (e) { continue; }
    pools.push({ path: p, words: allCards(engine.doc(p)).map(x => wordOf(x.body, line)) });
  }
  const area = sectionsList(engine.state()).find(a => a.key === key);
  if (area && pools.reduce((k, p) => k + p.words.filter(Boolean).length, 0) < n)
    for (const p of WEEK_FILES) pools.push({ path: p, words: (sectionsOf(engine.doc(p)).find(s => s.name === area.name) || { cards: [] }).cards.map(x => wordOf(x.body, line)) });
  return pickKnown(pools, n, exclude);
}

/* ============ Translate: the daily translation challenge (js/challenge.js) ============ */
// Copy the prompt → the AI gives an English sentence around a learned word → translate it in the AI chat →
// paste the AI's feedback here and save. The tab has a red dot until today's result is saved. The previous
// day's result stays (challenge.md) until Clear. Today's word is kept on this device (wd.challenge).
const CH_DRAFT = 'wd.challengeDraft';
function copyChallenge(another) {
  const c = challengeOf(engine.state()), d = today(), had = challengeWordsFor(store.get('wd.challenge'), d);
  let words = another ? null : had;
  const text = (async () => {
    if (!words) {
      words = await learnedWords(c.area, c.line, c.words, had ? had[0] : '');
      if (!words.length && had) words = had;
      store.set('wd.challenge', { date: d, words });
    }
    L('challenge', { area: c.area, words });
    return buildChallenge(c.prompt, words);
  })();
  text.then(() => render(), () => {});   // shows today’s word as soon as it is picked
  Promise.all([copyLater(text), text.catch(() => '')]).then(([ok]) => {
    toast(ok ? (another ? 'Copied with another word.' : 'Copied today’s challenge.') + ' Paste it into the AI chat and translate the sentence it gives you.' + (words && words.length ? '' : ' (No learned words found in the archive.)')
      : 'Couldn’t copy to the clipboard.', ok ? {} : { error: true });
    render();
  });
}
function saveChallenge(text) {
  const d = today(), words = challengeWordsFor(store.get('wd.challenge'), d) || [];
  const body = text.trim() ? text : 'Done.';
  commit(challengeResultOps(engine.doc(CHALLENGE), d, body, words), 'Today’s challenge result saved.');
  session.set(CH_DRAFT, null);
  render();
}
function renderChallenge() {
  const c = challengeOf(engine.state()), d = today();
  const cards = allCards(engine.doc(CHALLENGE)), mine = cards.find(x => x.id === challengeId(d)), older = cards.filter(x => x !== mine);
  const area = sectionsList(engine.state()).find(a => a.key === c.area);
  const picked = challengeWordsFor(store.get('wd.challenge'), d);
  const draft = session.get(CH_DRAFT);
  const box = h('textarea', { class: 'prompt challenge-box', rows: 6, spellcheck: 'true', 'aria-label': 'Today’s result',
    placeholder: 'Paste the AI’s feedback here (or write your own notes)', oninput: ev => { session.set(CH_DRAFT, ev.target.value); fitHeight(box); } });
  box.value = draft ?? (mine ? mine.body : '');
  const setBox = r => { replaceText(box, r.value); box.setSelectionRange(r.start, r.end); session.set(CH_DRAFT, box.value); fitHeight(box); };
  formatKeys(box, setBox);
  requestAnimationFrame(() => fitHeight(box));
  const showSaved = mine && draft == null;
  const out = [h('section', { class: 'sec' }, h('h2', { text: 'Translation challenge' }),
    h('p', { class: 'note', text: '1. Copy the prompt and paste it into your AI chat: it gives you a short English sentence built around a word you learned' + (area ? ' (' + area.name + ' archive)' : '') + '. 2. Translate it there. 3. Paste the AI’s feedback below and save.' }),
    h('p', { class: mine ? 'challenge-state done' : 'challenge-state', text: mine ? '✓ Done today' : 'Not done yet today' }),
    h('div', { class: 'row' },
      btn('📋 Copy challenge prompt', () => copyChallenge(false), 'primary', 'The same word all day; “Another word” picks a new one'),
      picked ? btn('Another word', () => copyChallenge(true), 'link') : null),
    picked ? h('p', { class: 'challenge-word' }, h('span', { class: 'note', text: (picked.length > 1 ? 'Today’s words: ' : 'Today’s word: ') }), h('strong', { text: picked.join(', ') })) : null),
    h('section', { class: 'sec' }, h('h2', { text: 'Today’s result' }),
      showSaved
        ? [h('div', { class: 'card challenge-result' }, h('div', { class: 'body md' }, toDom(mine.body))),
           h('div', { class: 'row' }, btn('✎ Edit', () => { session.set(CH_DRAFT, mine.body); render(); }))]
        : [h('div', { class: 'challenge-editor' }, h('div', { class: 'toolbar' }, formatTools(box, setBox)), box), h('div', { class: 'row' },
            btn(mine ? 'Save' : 'Save result', () => saveChallenge(box.value), 'primary', 'Saved in Dropbox; the red dot goes'),
            draft != null && mine ? btn('Cancel', () => { session.set(CH_DRAFT, null); render(); }, 'link') : null)])];
  if (older.length) out.push(h('section', { class: 'sec' }, h('h2', { text: older.length > 1 ? 'Earlier results' : 'Previous result' }),
    older.map(x => h('div', { class: 'card challenge-result' },
      h('p', { class: 'note', text: (x.meta.date ? weekday(x.meta.date).name + ' ' + shortDate(x.meta.date) : '') + (x.meta.words ? ' · ' + x.meta.words : '') }),
      h('div', { class: 'body md' }, toDom(x.body)))),
    h('div', { class: 'row' }, btn('Clear', () => {
      const ops = clearChallengeOps(engine.doc(CHALLENGE), d);
      commit(ops, older.length > 1 ? 'Earlier results cleared.' : 'Previous result cleared.', older.map(x => ({ type: 'add', path: CHALLENGE, section: '', card: x })));
      render();
    }, 'link danger-link', 'Removes it from Dropbox (Undo brings it back)'))));
  return out;
}
function challengeSettings() {
  const state = engine.state(), c = challengeOf(state), old = state.challenge ?? null;
  const save = (patch, message) => commit(stateOp('challenge', { ...(old && typeof old === 'object' ? old : {}), ...patch }), message, stateOp('challenge', old));
  const on = h('input', { type: 'checkbox', onchange: ev => save({ on: ev.target.checked }, 'Translate tab ' + (ev.target.checked ? 'on' : 'off') + '.') });
  on.checked = c.on;
  const areas = activeSections(state);
  const sel = h('select', { 'aria-label': 'Area for the challenge', onchange: ev => save({ area: ev.target.value }, 'Challenge words from ' + ev.target.selectedOptions[0].textContent + '.') },
    areas.map(a => { const o = h('option', { value: a.key, text: a.name }); if (a.key === c.area) o.selected = true; return o; }));
  const num = (k, label, min, max) => h('label', { class: 'setting' }, h('span', { text: label }),
    h('input', { type: 'number', min: String(min), max: String(max), inputmode: 'numeric', value: String(c[k]), 'aria-label': label,
      onchange: ev => { const v = parseInt(ev.target.value, 10); if (v >= min && v <= max && v !== c[k]) save({ [k]: v }, label + ': ' + v + '.'); else render(); } }));
  const t = h('textarea', { class: 'prompt', rows: 10, spellcheck: 'true', 'aria-label': 'Challenge prompt' });
  t.value = c.prompt;
  return h('section', { class: 'sec' }, h('h2', { text: 'Translation challenge' }),
    h('p', { class: 'note', text: 'The Translate tab: a daily prompt for your AI chat with a word you learned, picked at random from the area’s archive, taken from the line set below ({word} in the prompt). Line 1 of an Armenian card is its English meaning, so the Armenian word isn’t given away; line 2 would give the word itself. The tab has a red dot until today’s result is saved. Saved in Dropbox.' }),
    h('label', { class: 'setting check' }, on, h('span', { text: 'Show the Translate tab' })),
    c.on ? [h('label', { class: 'setting' }, h('span', { text: 'Words from' }), sel),
      num('line', 'Word on line', 1, 9), num('words', 'Words per sentence', 1, 3), t,
      h('div', { class: 'row' },
        btn('Save prompt', () => { const v = t.value.trim(); save({ prompt: !v || v === DEFAULT_CHALLENGE_PROMPT.trim() ? null : t.value }, 'Challenge prompt saved.'); }, 'primary'),
        c.custom ? btn('Reset to default', () => { if (confirm('Replace your challenge prompt with the default one?')) save({ prompt: null }, 'Challenge prompt reset to the default.'); }) : null)] : null);
}

// Copies text that is still being made (archive files may load first): iOS allows the clipboard only inside the
// tap, so the clipboard item is given the promise right away where the browser can take one
function copyLater(textPromise) {
  if (window.ClipboardItem && navigator.clipboard && navigator.clipboard.write && window.isSecureContext) {
    try {
      const item = new ClipboardItem({ 'text/plain': textPromise.then(t => new Blob([t], { type: 'text/plain' })) });
      return navigator.clipboard.write([item]).then(() => true, () => textPromise.then(copyText));
    } catch (e) {}
  }
  return textPromise.then(copyText);
}

function imagePromptSettings() {
  const saved = engine.state().imagePrompt ?? null;
  const t = h('textarea', { class: 'prompt', rows: 9, spellcheck: 'true', 'aria-label': 'Picture prompt' });
  t.value = imagePromptOf(engine.state());
  const save = value => commit(stateOp('imagePrompt', value), value == null ? 'Picture prompt reset to the default.' : 'Picture prompt saved.', stateOp('imagePrompt', saved));
  return h('section', { class: 'sec' }, h('h2', { text: 'Picture prompt' }),
    h('p', { class: 'note', text: 'Today → Picture → Copy picture prompt copies this text for an AI that makes pictures (e.g. Gemini). {cards} is replaced with today’s cards as one numbered list, in order; without it the list goes at the end. Saved in Dropbox, so all your devices use it.' }),
    t,
    h('div', { class: 'row' },
      btn('Save prompt', () => { const v = t.value.trim(); save(!v || v === DEFAULT_IMAGE_PROMPT.trim() ? null : t.value); }, 'primary'),
      saved != null ? btn('Reset to default', () => { if (confirm('Replace your picture prompt with the default one?')) save(null); }) : null));
}

/* ============ Today's picture ============ */
// One AI-made picture of today's cards (js/picture.js). It is kept in Dropbox as picture/today.<ext>, outside
// the card files and the op engine, and in this browser's Cache Storage (so it shows offline). Saving or
// erasing waits in PIC_PENDING until Dropbox has it. ✓ Remembered erases it: it was made for that set of cards.
const PIC_CACHE = DEMO ? 'wd-picture-demo' : 'wd-picture', PIC_KEY = './__today-picture';
const PIC_PENDING = DEMO ? 'demo.picturePending' : 'wd.picturePending';
let pic = null;      // { path, rev, url } on show now
let picBusy = false;
const picCache = () => ('caches' in window ? caches.open(PIC_CACHE) : Promise.resolve(null));
function setPic(blob, path, rev) {
  if (pic) URL.revokeObjectURL(pic.url);
  pic = blob ? { path, rev: rev || '', url: URL.createObjectURL(blob) } : null;
}
async function cachePic(blob, path, rev) {
  try {
    const c = await picCache();
    if (!c) return;
    if (blob) await c.put(PIC_KEY, new Response(blob, { headers: { 'Content-Type': blob.type || 'image/png', 'x-path': path, 'x-rev': rev || '' } }));
    else await c.delete(PIC_KEY);
  } catch (e) { console.error(e); }
}
async function loadPicture() {
  try {
    const c = await picCache(), r = c && await c.match(PIC_KEY);
    if (r) setPic(await r.blob(), r.headers.get('x-path'), r.headers.get('x-rev'));
  } catch (e) { console.error(e); }
}
async function savePicture(file) {
  const why = pictureProblem(file);
  if (why) { toast(why, { error: true }); return; }
  const path = picturePath(file.type);
  setPic(file, path, '');
  render();
  await cachePic(file, path, '');
  store.set(PIC_PENDING, { upload: path });
  toast('Picture saved.');
  syncPicture();
}
// silent: no render (the caller renders)
function clearPicture(silent) {
  if (!pic) return false;
  setPic(null);
  cachePic(null);
  store.set(PIC_PENDING, { remove: true });
  if (!silent) render();
  syncPicture();
  return true;
}
// Sends what waits (an upload or an erase); else takes a newer picture from another device
async function syncPicture() {
  if (CAPTURE || picBusy || !dbx.connected() || !navigator.onLine || !dbx.api.putBlob) return;
  picBusy = true;
  try {
    const pending = store.get(PIC_PENDING);
    const remote = engine.paths(PICTURE_DIR).map(p => ({ path: p, rev: (engine.data.files[p] || {}).remoteRev })).filter(x => x.rev);
    if (pending && pending.remove) {
      for (const r of remote) await dbx.api.remove(r.path, r.rev);
      store.del(PIC_PENDING);
    } else if (pending && pending.upload) {
      const c = await picCache(), res = c && await c.match(PIC_KEY);
      if (res) {
        const blob = await res.blob(), { rev } = await dbx.api.putBlob(pending.upload, blob);
        for (const r of remote) if (r.path !== pending.upload) await dbx.api.remove(r.path, r.rev);
        await cachePic(blob, pending.upload, rev);
        if (pic && pic.path === pending.upload) pic.rev = rev;
      }
      store.del(PIC_PENDING);
    } else {
      const r = remote[0];
      if (!r) { if (pic && pic.rev) { setPic(null); await cachePic(null); backgroundRender(); } }   // erased on another device
      else if (!pic || pic.rev !== r.rev || pic.path !== r.path) {
        const got = await dbx.api.getBlob(r.path);
        if (got) { setPic(got.blob, r.path, got.rev); await cachePic(got.blob, r.path, got.rev); backgroundRender(); }
      }
    }
  } catch (e) { console.error(e); }   // tried again on the next sync
  picBusy = false;
}
function copyImagePrompt() {
  const secs = sectionsOf(engine.doc(CURRENT)), n = secs.reduce((k, s) => k + s.cards.length, 0);
  copyText(buildImageText(imagePromptOf(engine.state()), secs)).then(ok => toast(ok
    ? 'Copied the picture prompt with ' + plural(n, 'card') + '. Paste it into Gemini (or another AI that makes pictures).'
    : 'Couldn’t copy to the clipboard.', ok ? {} : { error: true }));
}
// A picture dragged in: a file (from the computer, or an image dragged from another tab), else its address
async function dropPicture(dt) {
  const f = firstImage(dt && dt.files);
  if (f) { savePicture(f); return; }
  const url = dt && (dt.getData('text/uri-list') || dt.getData('text/plain') || '').split('\n')[0].trim();
  if (url && /^(https?:|data:image\/|blob:)/.test(url)) {
    try {
      const blob = await (await fetch(url)).blob();
      if (/^image\//.test(blob.type)) { savePicture(blob); return; }
    } catch (e) { /* the other site doesn't allow it */ }
  }
  toast('Couldn’t take the picture from there. Copy it in that tab (right-click → Copy image), then press Ctrl+V here.', { error: true });
}
// 📋 Paste picture (phones; also works on a computer): reads an image from the clipboard (iOS asks with its Paste bubble)
async function pastePicture() {
  try {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find(t => t.startsWith('image/'));
      if (type) { savePicture(await item.getType(type)); return; }
    }
    toast('No picture in the clipboard. In the AI app, long-press the picture → Copy, then try again.');
  } catch (e) { toast('Couldn’t read the clipboard. In the AI app, long-press the picture → Copy (or Save to Photos, then Choose a file).'); }
}
// Full screen: tap the picture to see it bigger (scroll around), tap outside or ✕ (Esc) to close
function openPicture() {
  if (!pic) return;
  const img = h('img', { src: pic.url, alt: 'Today’s picture' });
  const closeBtn = h('button', { type: 'button', class: 'icon close', 'aria-label': 'Close', text: '✕' });
  const box = h('div', { class: 'picture-full', role: 'dialog', 'aria-label': 'Today’s picture' }, img, closeBtn);
  const key = ev => { if (ev.key === 'Escape') close(); };
  const close = () => { box.remove(); document.removeEventListener('keydown', key); };
  closeBtn.onclick = ev => { ev.stopPropagation(); close(); };
  img.onclick = ev => { ev.stopPropagation(); box.classList.toggle('zoom'); };
  box.onclick = close;
  document.addEventListener('keydown', key);
  document.body.append(box);
}
// Phones and narrower windows: the picture also slides in from the left edge (a swipe from the edge or the
// 🖼 tab), so it needn't be scrolled to; a swipe to the left, a tap outside or ‹ puts it away. Not open after a render.
function pictureDrawer() {
  const wrap = h('div', { class: 'pic-drawer-wrap' });
  const close = () => wrap.classList.remove('open');
  const panel = h('div', { class: 'pic-drawer', role: 'dialog', 'aria-label': 'Today’s picture' },
    h('button', { type: 'button', class: 'picture-thumb', title: 'Open full screen', onclick: openPicture }, h('img', { src: pic.url, alt: 'Today’s picture' })),
    h('button', { type: 'button', class: 'pic-drawer-close', 'aria-label': 'Put the picture away', text: '‹', onclick: close }));
  wrap.append(h('button', { type: 'button', class: 'pic-handle', title: 'Show the picture', 'aria-label': 'Show the picture', text: '🖼', onclick: () => wrap.classList.add('open') }),
    h('div', { class: 'pic-backdrop', onclick: close }), panel);
  return wrap;
}
// The swipe: from the left edge to the right opens the drawer; to the left closes it (wired once)
function wirePictureSwipe() {
  let start = null;
  document.addEventListener('touchstart', ev => {
    const w = document.querySelector('.pic-drawer-wrap'), t = ev.touches[0];
    if (!w || ev.touches.length !== 1 || getComputedStyle(w).display === 'none') { start = null; return; }
    const open = w.classList.contains('open');
    start = open || t.clientX < 28 ? { x: t.clientX, y: t.clientY, open, w } : null;
  }, { passive: true });
  document.addEventListener('touchmove', ev => {
    if (!start) return;
    const t = ev.touches[0], dx = t.clientX - start.x, dy = t.clientY - start.y;
    if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 12) { start = null; return; }   // scrolling, not a swipe
    if (!start.open && dx > 40) { start.w.classList.add('open'); start = null; }
    else if (start.open && dx < -40) { start.w.classList.remove('open'); start = null; }
  }, { passive: true });
  document.addEventListener('touchend', () => { start = null; }, { passive: true });
}
// hidden: Today's cards are hidden for recall, so the picture (a hint) is too; saving one still works
function pictureSection(hidden) {
  const file = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: ev => { const f = ev.target.files[0]; if (f) savePicture(f); ev.target.value = ''; } });
  const paste = navigator.clipboard && navigator.clipboard.read ? btn('📋 Paste picture', pastePicture) : null;
  const choose = btn('Choose a file…', () => file.click(), 'link');
  // On a wide computer window the picture is a panel at the left edge (CSS); this rolls it away and back
  const roll = pic && !hidden ? h('button', { type: 'button', class: 'picture-roll', onclick: () => {
    const r = sec.classList.toggle('rolled'); store.set('wd.pictureRolled', r); rollLabel(r);
  } }) : null;
  const rollLabel = r => { if (!roll) return; roll.textContent = r ? '🖼 ›' : '‹'; roll.title = r ? 'Show the picture' : 'Roll the picture away'; roll.setAttribute('aria-label', roll.title); };
  const sec = h('section', { class: 'sec picture' + (roll && store.get('wd.pictureRolled') === true ? ' rolled' : '') }, roll, h('h2', { text: 'Picture' }),
    h('div', { class: 'row' }, btn('🖼 Copy picture prompt', copyImagePrompt, null, 'Today’s cards in a prompt for an AI that makes pictures (Settings → Picture prompt)')),
    pic && hidden
      ? h('p', { class: 'note', text: 'Today’s picture is saved; it shows with today’s cards. A new one (drop or Ctrl+V here) replaces it.' })
      : pic
      ? [h('button', { type: 'button', class: 'picture-thumb', title: 'Open full screen', onclick: openPicture }, h('img', { src: pic.url, alt: 'Today’s picture' })),
         h('div', { class: 'row' }, paste, choose, btn('Remove', () => clearPicture(), 'link danger-link')),
         h('p', { class: 'note', text: 'Tap it for full screen. A new one (drop, paste or choose) replaces it; ✓ Remembered clears it.' })]
      : h('div', { class: 'picture-drop' },
          h('p', { class: 'note', text: desktop() ? 'Drag the picture here from the AI’s tab, or copy it there and press Ctrl+V here.' : 'Copy the picture in the AI app (long-press → Copy), then:' }),
          h('div', { class: 'row' }, paste, choose)),
    file);
  rollLabel(sec.classList.contains('rolled'));
  sec.addEventListener('dragover', ev => { ev.preventDefault(); sec.classList.add('drag'); });
  sec.addEventListener('dragleave', ev => { if (!sec.contains(ev.relatedTarget)) sec.classList.remove('drag'); });
  sec.addEventListener('drop', ev => { ev.preventDefault(); sec.classList.remove('drag'); dropPicture(ev.dataTransfer); });
  return sec;
}

/* ============ Rendering ============ */
function setTab(t) {
  autoSave();
  // Filling Prepared or doing the weekly check, then back to type today's cards: Today is hidden again
  if (t === 'prepared' || t === 'check') hideList('today');
  tab = t; store.set('wd.tab', t); menuFor = null; recordingShortcut = null;
  render();
  window.scrollTo(0, 0);
}
// Changes from another device must not rebuild the page under the user's fingers while they type
function backgroundRender() {
  if (typingFocused()) { renderPending = true; return; }
  render();
}
function render() {
  renderPending = false;
  const animate = animateNext && !reducedMotion();
  animateNext = false;
  const before = animate ? cardRects() : null;
  if (CAPTURE) { if (!engine) return; $('#view').replaceChildren(...captureView().filter(Boolean)); return; }
  const ch = challengeOf(engine.state());
  $('[data-tab=translate]').hidden = !ch.on;
  document.documentElement.classList.toggle('tabs5', ch.on);
  if (tab === 'translate' && !ch.on) tab = 'today';
  document.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  const view = { today: () => renderList(CURRENT), prepared: () => renderList(PREPARED), check: renderCheck, archive: renderArchive, translate: renderChallenge, settings: renderSettings }[tab] || (() => renderList(CURRENT));
  $('#view').replaceChildren(...[view()].flat().filter(Boolean));
  if (animate) playMoves(before);
  if (timer) timer.refresh();   // timer settings may have changed (here or synced)
  if (focusRecall) {
    const t = document.querySelector('.recall textarea[data-rid="' + focusRecall + '"]');
    focusRecall = null;
    if (t) { t.focus(); t.scrollIntoView({ block: 'nearest' }); }
  }
  // Red dots: cards to check today / Prepared low. Blinking tab: a section of Prepared is empty.
  $('#checkBadge').hidden = !dueToday(today());
  $('#challengeBadge').hidden = !(ch.on && !findCard(engine.doc(CHALLENGE), challengeId(today())));
  const short = preparedShortage(engine.doc(PREPARED), targetsOf(engine.state()));
  $('#preparedBadge').hidden = !short.length;
  // The Preparation tab: the shortest coverage over the areas ("1d" when Armenian has 6 days and English 1)
  const least = minCoverage(engine.doc(PREPARED), targetsOf(engine.state())), days = $('#prepDays');
  days.hidden = !least;
  if (least) {
    days.textContent = least.days + 'd';
    days.classList.toggle('low', least.days < 1);
    days.title = 'Preparation lasts at least ' + daysText(least.days) + ' (' + least.section + ')';
  }
  $('[data-tab=prepared]').classList.toggle('blink', short.some(x => x.have === 0));
}

// Timer Start: the cursor goes to the first empty typing box (Recall on Today, or the weekly check); the
// last box if none is empty. Called inside the tap or key press, so the iPhone opens the keyboard.
function focusFirstBox() {
  const boxes = [...document.querySelectorAll('.recall textarea, .check-typed textarea')];
  const t = boxes.find(b => !b.value.trim()) || boxes[boxes.length - 1];
  if (!t) return;
  t.focus({ preventScroll: true });
  t.setSelectionRange(t.value.length, t.value.length);
  t.scrollIntoView({ block: 'nearest' });
}
/* ============ Start ============ */
function wire() {
  if (!CAPTURE) wirePictureSwipe();
  if (!CAPTURE) timer = mountTimer({ button: $('#timerBtn'), panel: $('#timerPanel'), store, settings: () => timerSettings(engine.state()), onStart: focusFirstBox });
  // Settings → Timer → Change: the next key combination becomes the shortcut (before any other key handling)
  window.addEventListener('keydown', ev => {
    if (!recordingShortcut) return;
    ev.preventDefault(); ev.stopPropagation();
    if (ev.key === 'Escape') { recordingShortcut = null; render(); return; }
    const sc = shortcutOf(ev);
    if (sc === null) return;   // only a modifier so far
    if (!sc) { toast('Hold Ctrl, Alt or Win/Cmd with the key, or use an F key.'); return; }
    const kind = recordingShortcut, other = Object.keys(SHORTCUTS).find(o => o !== kind && SHORTCUTS[o].current() === sc);
    if (other) { toast(shortcutLabel(sc) + ' is already the ' + SHORTCUTS[other].name + ' shortcut.'); return; }
    recordingShortcut = null;
    SHORTCUTS[kind].save(sc, SHORTCUTS[kind].name + ': ' + shortcutLabel(sc) + '.');
  }, true);
  // Copy for AI check from the keyboard: Today's lists, from any tab
  document.addEventListener('keydown', ev => {
    if (CAPTURE || !matchesShortcut(ev, copyShortcutOf(engine.state()))) return;
    ev.preventDefault();
    copyCheck('today');
  });
  document.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));
  $('#loginRedirect').addEventListener('click', () => dbx.startLogin(true).catch(handleErr));
  $('#loginCode').addEventListener('click', () => dbx.startLogin(false).catch(handleErr));
  $('#codeSubmit').addEventListener('click', async () => {
    try { await dbx.exchange($('#codeInput').value); if (CAPTURE) location.reload(); else start(); } catch (e) { toast(e.message, { error: true }); }
  });
  if (navigator.standalone) $('#codeBox').open = true;
  let hiddenAt = 0;
  document.addEventListener('visibilitychange', () => {
    L('visibility', { state: document.visibilityState });
    if (document.visibilityState === 'visible') {
      // Back after a long break (say, from morning to midday): Today's list is hidden again for recall
      if (hiddenAt && Date.now() - hiddenAt > LIST_HIDE_AFTER) hideList('today');
      backgroundRender(); sync();
    } else { hiddenAt = Date.now(); autoSave(); flush(); syncLog(true); }
  });
  // A click anywhere outside the open editor saves it first; the click then does what it was for
  // (its handlers still run, even though the page was redrawn).
  document.addEventListener('click', ev => {
    if (!ev.isTrusted) return;   // not a real tap (a script click)
    if (editing && !(ev.target.closest && ev.target.closest('.editor, .keep-edit button, .keep-edit input, .keep-edit label'))) autoSave();
  }, true);
  document.addEventListener('paste', ev => {
    if (CAPTURE || tab !== 'today') return;
    const f = firstImage(ev.clipboardData && ev.clipboardData.files);
    if (f) { ev.preventDefault(); savePicture(f); }
  });
  window.addEventListener('online', sync);
  window.addEventListener('offline', () => updateStatus());
  let day = today();
  setInterval(() => { if (today() !== day) { day = today(); backgroundRender(); } }, 60000);
}
function start() {
  L('start', { v: APP_VERSION, device: deviceName(), online: navigator.onLine, pending: engine.pending(), today: docBrief(engine.doc(CURRENT)) });
  loadPicture().then(() => { if (pic) backgroundRender(); });
  if (editingIn('today')) setListShown('today', true);   // a card was being edited: keep the list open
  show('app');
  render();
  if (editing) focusEditor();
  sync();
}
(async function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  wire();
  const code = new URLSearchParams(location.search).get('code');
  if (code) {
    try { await dbx.exchange(code); } catch (e) { toast(e.message, { error: true }); }
    history.replaceState(null, '', REDIRECT_URI);
  }
  if (CAPTURE) { startCapture(); return; }
  if (dbx.connected()) start(); else show('login');
})();
