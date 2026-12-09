// The activity log (pure; storage injected): what the user did on this device and what Dropbox answered, kept
// for a few days, to find out later what happened at a given time. Each entry: { t: local time, k: kind, ... }.
// Saved in localStorage (debounced) and uploaded by the app to Dropbox as log/<device>.jsonl (one JSON per line).

export const LOG_DAYS = 3;
export const LOG_MAX = 5000;
export const LOG_DIR = 'log/';

const pad = (n, w = 2) => String(n).padStart(w, '0');
/** Local time with milliseconds: '2026-12-09 22:15:03.120' (the user names times as their clock shows them) */
export function localTime(ms) {
  const d = new Date(ms);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
    pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) + '.' + pad(d.getMilliseconds(), 3);
}

/** Drops entries older than days and keeps at most max (the newest) */
export function trimLog(entries, nowMs, days = LOG_DAYS, max = LOG_MAX) {
  const from = localTime(nowMs - days * 86400000);
  const kept = entries.filter(e => e && typeof e.t === 'string' && e.t >= from);
  return kept.length > max ? kept.slice(kept.length - max) : kept;
}

/** A card in short: id, its first line (60 characters) and its dates */
export function cardBrief(card) {
  if (!card) return undefined;
  const line = String(card.body || '').split('\n').find(l => l.trim()) || '';
  const b = { id: card.id, text: line.length > 60 ? line.slice(0, 60) + '…' : line };
  const meta = { ...(card.meta || {}) };
  delete meta.id;
  if (Object.keys(meta).length) b.meta = meta;
  return b;
}

/** An op in short: its type, files, section, card and place (never the whole text) */
export function opBrief(op) {
  if (!op || typeof op !== 'object') return op;
  const b = { type: op.type };
  for (const k of ['path', 'from', 'to', 'section', 'id', 'index', 'key']) if (op[k] != null) b[k] = op[k];
  if (op.paths) b.paths = op.paths;
  if (op.ids) b.ids = op.ids;
  if (op.card) b.card = cardBrief(op.card);
  if (op.type === 'edit') b.text = cardBrief({ body: op.body }).text;
  if (op.type === 'state') b.value = typeof op.value === 'string' && op.value.length > 60 ? op.value.slice(0, 60) + '…' : op.value;
  return b;
}

/** Cards in a file in short, by section: { Armenian: ['id first line', …] } (for "what did the device see") */
export function docBrief(doc) {
  const out = {};
  for (const s of (doc && doc.sections) || []) if (s.cards.length) out[s.name] = s.cards.map(c => c.id + ' ' + cardBrief(c).text);
  return out;
}

/**
 * store: { get(k), set(k, v) }; key: the localStorage key. Returns { add(kind, data), entries(), text(), dirty, flush() }.
 * Writes to storage at most once a second.
 */
export function createLog(store, key, now = () => Date.now()) {
  let list = trimLog(Array.isArray(store.get(key)) ? store.get(key) : [], now());
  let timer = null, changed = 0;
  const save = () => { timer = null; try { store.set(key, list); } catch (e) { list = list.slice(Math.floor(list.length / 2)); try { store.set(key, list); } catch (e2) {} } };
  return {
    add(kind, data) {
      list.push({ t: localTime(now()), k: kind, ...(data || {}) });
      if (list.length > LOG_MAX + 200) list = trimLog(list, now());
      changed++;
      if (!timer) timer = setTimeout(save, 1000);
    },
    entries: () => list,
    text: () => trimLog(list, now()).map(e => JSON.stringify(e)).join('\n') + '\n',
    changes: () => changed,
    flush() { if (timer) { clearTimeout(timer); save(); } }
  };
}
