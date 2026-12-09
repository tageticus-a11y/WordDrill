// The recall timer on the page (browser only): a small ring in the header that opens a panel with the big
// ring, the cycle count and Start/Pause/Reset, like the CountDown page. A keyboard shortcut (Alt+B unless
// changed in Settings) starts or pauses it.
// Sounds are made with Web Audio (a ding at the end of each cycle, two pitches in turn, ticks in the coloured
// cycles, falling notes and a long low chord at the end),
// plus vibration where the device can (Vibrate, on by default; not on iPhone, see vibrate()).

import { timerState, timerView, startTimer, pauseTimer, resetTimer, setTotal, cycleEnds, milestonesPassed, milestoneCycles, partOf, ticksPassed, elapsedOf, matchesShortcut, shortcutLabel } from './timer.js';

const SVG = 'http://www.w3.org/2000/svg';
// Traffic lights: the three parts of a run (split by the milestones) are green, yellow, red. In each part the
// cycles take turns: one in the part's colour, one neutral (then only the background shows the timer runs).
const PART_COLORS = ['var(--ok)', 'var(--warn)', 'var(--alert)'], NEUTRAL = 'var(--muted)';

function el(tag, attrs = {}, ...kids) {
  const e = tag.startsWith('svg:') ? document.createElementNS(SVG, tag.slice(4)) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  e.append(...kids);
  return e;
}
// A ring: track + progress arc, started at 12 o'clock
function ring(size, width) {
  const r = (size - width) / 2, len = 2 * Math.PI * r;
  const arc = el('svg:circle', { cx: size / 2, cy: size / 2, r, fill: 'none', 'stroke-width': width, 'stroke-linecap': 'round',
    'stroke-dasharray': len, 'stroke-dashoffset': len, transform: `rotate(-90 ${size / 2} ${size / 2})` });
  const svg = el('svg:svg', { viewBox: `0 0 ${size} ${size}`, width: size, height: size, 'aria-hidden': 'true' },
    el('svg:circle', { cx: size / 2, cy: size / 2, r, fill: 'none', 'stroke-width': width, class: 'track' }), arc);
  return { svg, set(progress, color) { arc.setAttribute('stroke-dashoffset', len * (1 - progress)); arc.style.stroke = color; arc.style.opacity = progress > 0 ? 1 : 0; } };
}

// ---- Sounds ----
let audio = null;
function audioCtx() {   // created and resumed inside a tap or key press (browsers allow sound only after one)
  const C = window.AudioContext || window.webkitAudioContext;
  if (!C) return null;
  if (audio && audio.state === 'closed') audio = null;
  if (!audio) audio = new C();
  // 'suspended', or on iOS 'interrupted' after the app was in the background or another app took the sound
  if (audio.state !== 'running') audio.resume().catch(() => {});
  return audio;
}
// On Start (a tap or key press): an audio context that isn't running is replaced by a new one, and a silent
// sound unlocks the output. iOS can leave the old context mute after the app was in the background.
function wakeAudio() {
  if (audio && audio.state !== 'running') { try { audio.close(); } catch (e) {} audio = null; }
  const c = audioCtx();
  if (!c) return;
  try { const s = c.createBufferSource(); s.buffer = c.createBuffer(1, 1, 22050); s.connect(c.destination); s.start(0); } catch (e) {}
}
function tone(c, freq, at, dur, type = 'sine', vol = 0.25) {
  const o = c.createOscillator(), g = c.createGain(), t = c.currentTime + at;
  o.type = type; o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(c.destination);
  o.start(t); o.stop(t + dur + 0.05);
}
const bell = (c, freq, at) => { tone(c, freq, at, 1.1); tone(c, freq * 2, at, 0.45, 'sine', 0.06); };
const SOUNDS = {
  odd: c => { tone(c, 880, 0, 1.3); tone(c, 1760, 0, 0.5, 'sine', 0.06); },
  even: c => { tone(c, 660, 0, 1.3); tone(c, 1320, 0, 0.5, 'sine', 0.06); },
  // Milestones (about 2/5 and 4/5 of the run, on a cycle end): the same soft bell, but rising notes: two for the
  // first, three for the second. They replace that cycle's ding.
  milestone1: c => { bell(c, 660, 0); bell(c, 990, 0.2); },
  milestone2: c => { bell(c, 660, 0); bell(c, 990, 0.2); bell(c, 1320, 0.4); },
  // The end of the run: unlike anything before it — falling notes, then a long low chord that fades slowly
  final: c => {
    [1568, 1319, 1047, 784].forEach((f, i) => tone(c, f, i * 0.15, 0.4, 'triangle', 0.26));
    tone(c, 392, 0.62, 3, 'sine', 0.34); tone(c, 523, 0.62, 2.6, 'sine', 0.2); tone(c, 784, 0.62, 2.2, 'sine', 0.1);
  },
  // Ticks in the coloured cycles, twice a second: one, two or three short clicks for part 1, 2, 3 (higher each part)
  tick1: c => click(c, 1200, 1),
  tick2: c => click(c, 1500, 2),
  tick3: c => click(c, 1800, 3)
};
function click(c, freq, n) { for (let i = 0; i < n; i++) tone(c, freq, i * 0.06, 0.035, 'triangle', 0.12); }
function play(name) {
  const c = audioCtx();
  if (!c) return;
  const go = () => { try { SOUNDS[name](c); } catch (e) {} };
  if (c.state === 'running') go(); else c.resume().then(go, () => {});   // not into a context that is still waking up
}

// ---- Vibration ----
// The Vibration API where there is one (Android Chrome). iPhones have none: the old haptic trick (a script
// click on an <input switch>) was closed in iOS 26.5, so Vibrate isn't offered there. Pulses: 1 / 2 / 3.
// Desktop Chrome has navigator.vibrate too (with nothing to vibrate): touch devices only
const CAN_VIBRATE = typeof navigator.vibrate === 'function' && matchMedia('(pointer: coarse)').matches;
const PULSES = { odd: 1, even: 2, final: 3, milestone1: 2, milestone2: 3 };
function vibrate(name) {
  if (!CAN_VIBRATE) return;
  const n = PULSES[name] || 1;
  navigator.vibrate(name === 'final' ? [250, 120, 250, 120, 500] : Array.from({ length: n * 2 - 1 }, (_, i) => (i % 2 ? 90 : 120)));
}

// settings(): { cycles, shortcut } from Settings (state.json). Returns { refresh } to call when they change.
export function mountTimer({ button, panel, store, settings, onStart }) {
  let s = timerState(store.get('wd.timer'), settings().cycles);
  let open = store.get('wd.timerOpen') !== false;   // open unless closed with ✕
  let last = elapsedOf(s, Date.now());
  let loop = null;
  let shownCycle = null, flashTimer = null;   // to flash the page when a new cycle starts
  const save = () => store.set('wd.timer', s);
  let buzz = store.get('wd.timerVibrate') !== false;   // on unless turned off (this device only)
  const signal = name => { play(name); if (buzz) vibrate(name); };
  let ticks = store.get('wd.timerTicks') !== false;   // ticking in the coloured cycles: on unless turned off (this device)

  // Header button: a small ring with the cycles left (a stopwatch when the timer is idle)
  const mini = ring(28, 3.5);
  const miniText = el('span', { class: 'timer-mini-text' });
  button.append(mini.svg, miniText);

  // Panel
  const big = ring(56, 6);
  const secs = el('span', { class: 'timer-secs' });
  const cycleText = el('div', { class: 'timer-cycle' });
  const total = el('input', { type: 'number', min: '1', max: '999', inputmode: 'numeric', 'aria-label': 'Number of cycles' });
  total.addEventListener('change', () => { s = setTotal(s, total.value, Date.now()); last = elapsedOf(s, Date.now()); save(); draw(); });
  const vib = el('input', { type: 'checkbox' });
  vib.checked = buzz;
  vib.addEventListener('change', () => { buzz = vib.checked; store.set('wd.timerVibrate', buzz); if (buzz) vibrate('odd'); });
  const tk = el('input', { type: 'checkbox' });
  tk.checked = ticks;
  tk.addEventListener('change', () => { ticks = tk.checked; store.set('wd.timerTicks', ticks); if (ticks) { wakeAudio(); play('tick1'); } });
  const startBtn = el('button', { type: 'button', class: 'primary', onclick: () => toggle() });
  const resetBtn = el('button', { type: 'button', text: 'Reset', onclick: () => { s = resetTimer(s, settings().cycles); last = 0; save(); stopLoop(); draw(); } });
  panel.append(
    el('div', { class: 'timer-ring' }, big.svg, secs),
    el('div', { class: 'timer-side' },
      cycleText,
      el('label', { class: 'timer-total' }, el('span', { text: 'Cycles' }), total),
      el('label', { class: 'timer-vibrate', title: 'Clicks every second of a coloured cycle: one in the green part, two in the yellow, three in the red' }, tk, el('span', { text: 'Ticks' })),
      CAN_VIBRATE ? el('label', { class: 'timer-vibrate' }, vib, el('span', { text: 'Vibrate' })) : '',
      el('div', { class: 'timer-buttons' }, startBtn, resetBtn)),
    el('button', { type: 'button', class: 'icon timer-close', title: 'Close', 'aria-label': 'Close timer', text: '✕', onclick: () => setOpen(false) }));

  function setOpen(v) { open = v; store.set('wd.timerOpen', v); draw(); }
  function startLoop() { if (!loop) loop = setInterval(tick, 100); }
  function stopLoop() { clearInterval(loop); loop = null; }
  function toggle() {
    const now = Date.now();
    if (timerView(s, now).running) { s = pauseTimer(s, now); stopLoop(); }
    else { wakeAudio(); s = startTimer(s, now); signal('even'); startLoop(); if (onStart) onStart(); }   // onStart: inside the tap (iOS opens the keyboard only then)
    last = elapsedOf(s, now);
    save(); draw();
  }
  function tick() {
    const now = Date.now(), e = elapsedOf(s, now);
    if (s.startAt != null) {
      const ends = cycleEnds(s, last, e), end = ends[ends.length - 1];
      // A milestone passed has its own chime (instead of the ding when both come at once); the final beeps win.
      // Nothing older than 2 s: not a pile of old dings after the app was in the background.
      const ms = milestonesPassed(s, last, e), mile = ms[ms.length - 1];
      if (end && end.sound === 'final' && e - end.at < 2000) signal('final');
      else if (mile && e - mile.at < 2000) signal('milestone' + mile.k);
      else if (end && e - end.at < 2000) signal(end.sound);
      // the ticks: only a fresh one (not a pile after the app was in the background)
      const tk1 = ticks ? ticksPassed(s, last, e).pop() : null;
      if (tk1 && e - tk1.at < 300) play('tick' + tk1.part);
      if (timerView(s, now).done) { s = resetTimer(s, settings().cycles); save(); stopLoop(); last = 0; draw(); return; }
    }
    last = e;
    draw();
  }
  function draw() {
    const v = timerView(s, Date.now());
    const idle = !v.running && s.elapsed === 0;
    const part = partOf(v.total, v.cycle), partColor = PART_COLORS[part.part - 1];
    const color = part.colored ? partColor : NEUTRAL;
    mini.set(idle ? 0 : v.progress, color);
    miniText.textContent = idle ? '⏱' : String(v.cyclesLeft);
    button.classList.toggle('running', v.running);
    // The whole page shows the timer, so there's no need to look up at the ring (on a phone the eyes are on the
    // keyboard): a tint of the cycle colour (phones), three flashes when a new cycle starts, --timer-progress (0…1,
    // this cycle) for the left-to-right fill of the Recall boxes, --timer-total (0…1, the whole run) for the line
    // under the header
    const root = document.documentElement;
    root.classList.toggle('timer-running', v.running);
    if (v.running) {
      root.style.setProperty('--timer-color', color);          // this cycle: the part's colour or neutral
      root.style.setProperty('--timer-part', partColor);       // the part's colour (background, line, flash)
      const ms = milestoneCycles(v.total);                     // where the ticks on the line are
      root.style.setProperty('--timer-m1', ms[0] ? (ms[0] / v.total * 100).toFixed(2) + '%' : '-10px');
      root.style.setProperty('--timer-m2', ms[1] ? (ms[1] / v.total * 100).toFixed(2) + '%' : '-10px');
      root.style.setProperty('--timer-progress', v.progress.toFixed(4));
      root.style.setProperty('--timer-total', ((v.cycle - 1 + v.progress) / v.total).toFixed(4));   // the whole run
      if (shownCycle != null && shownCycle !== v.cycle) {
        root.classList.remove('timer-flash'); void root.offsetWidth;   // restart the animation if still on
        root.classList.add('timer-flash');
        clearTimeout(flashTimer);
        flashTimer = setTimeout(() => root.classList.remove('timer-flash'), 1300);   // three pulses of 0.4 s
      }
      shownCycle = v.cycle;
    } else shownCycle = null;
    button.classList.toggle('on', open);
    const key = settings().shortcut ? shortcutLabel(settings().shortcut) : '';
    button.title = v.running
      ? 'Timer: cycle ' + v.cycle + ' of ' + v.total + (key ? ' (' + key + ' pauses)' : '')
      : 'Timer' + (key ? ' (' + key + ' starts)' : '');
    panel.hidden = !open;
    if (!open) return;
    big.set(v.progress, color);
    secs.textContent = String(v.timeLeft || 10);
    secs.style.color = idle ? '' : color;
    cycleText.textContent = 'Cycle ' + v.cycle + ' / ' + v.total;
    if (document.activeElement !== total) total.value = String(s.total);
    startBtn.textContent = v.running ? 'Pause' : s.elapsed > 0 ? 'Resume' : 'Start';
    startBtn.title = key ? startBtn.textContent + ' (' + key + ')' : '';
  }

  button.addEventListener('click', () => setOpen(!open));
  document.addEventListener('keydown', ev => {
    if (matchesShortcut(ev, settings().shortcut)) { ev.preventDefault(); toggle(); }
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') tick(); });
  if (timerView(s, Date.now()).running) startLoop(); else if (s.startAt != null) tick();   // finished while closed
  draw();
  return {
    // Settings changed (here or on another device): an idle timer takes the new number of cycles
    refresh() {
      const cycles = settings().cycles;
      if (s.startAt == null && s.elapsed === 0 && s.total !== cycles) { s = resetTimer(s, cycles); save(); }
      draw();
    }
  };
}
