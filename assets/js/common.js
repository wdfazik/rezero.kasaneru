// Shared helpers: catalog, saved progress, reading preferences, settings dialog, menu.

export const WPM = 200; // reading speed for Russian fiction, words per minute
const PREFS_KEY = 'kasaneru:prefs';
const PROGRESS_KEY = 'kasaneru:progress';
const LAST_KEY = 'kasaneru:last';

export const DEFAULT_PREFS = { theme: 'night', font: 'serif', size: 19, width: 680, leading: 1.72 };

export const $ = (sel, root = document) => root.querySelector(sel);

function readJSON(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function writeJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode: keep going */ }
}

/* ---------- words ---------- */

export function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}
export const minutesFor = (words) => Math.max(1, Math.round(words / WPM));
export const minutesLabel = (min) => `${min} ${plural(min, 'минута', 'минуты', 'минут')}`;
export const formatNumber = (n) => n.toLocaleString('ru-RU');

/* ---------- catalog ---------- */

export function isPrologue(ch) {
  return ch?.kind === 'prologue' || /^prologue/i.test(ch?.id || '') || /^пролог/i.test(ch?.label || '');
}

let catalogPromise;
export function loadCatalog() {
  catalogPromise ??= fetch('data/chapters/index.json', { cache: 'no-cache' })
    .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then((data) => {
      let num = 0;
      (data.chapters || []).forEach((ch, i) => {
        ch.index = i;
        ch.isPrologue = isPrologue(ch);
        if (ch.isPrologue) {
          ch.number = null;
        } else {
          num += 1;
          ch.number = ch.number || num;
        }
      });
      return data;
    });
  return catalogPromise;
}

/* ---------- progress ---------- */

export const getProgress = () => readJSON(PROGRESS_KEY, {});
export function saveProgress(id, pct) {
  const all = getProgress();
  const prev = all[id] || {};
  all[id] = { pct: Math.round(pct * 1000) / 1000, done: prev.done || pct >= 0.98, at: Date.now() };
  writeJSON(PROGRESS_KEY, all);
  try { localStorage.setItem(LAST_KEY, id); } catch {}
}
export function resetProgress(id) {
  const all = getProgress();
  if (all[id]) { all[id].pct = 0; all[id].at = Date.now(); writeJSON(PROGRESS_KEY, all); }
}
export const getLast = () => { try { return localStorage.getItem(LAST_KEY); } catch { return null; } };

/* ---------- preferences ---------- */

export function getPrefs() {
  return { ...DEFAULT_PREFS, ...readJSON(PREFS_KEY, {}) };
}
export function applyPrefs(p) {
  const root = document.documentElement;
  root.dataset.theme = p.theme;
  root.dataset.font = p.font;
  root.style.setProperty('--read-size', p.size + 'px');
  root.style.setProperty('--read-width', p.width + 'px');
  root.style.setProperty('--read-leading', p.leading);
  const colors = { night: '#0b0e0d', paper: '#f4f0e6', sepia: '#ebdfc6' };
  $('meta[name="theme-color"]')?.setAttribute('content', colors[p.theme] || colors.night);
}
export function setPrefs(patch) {
  const next = { ...getPrefs(), ...patch };
  writeJSON(PREFS_KEY, next);
  try { localStorage.removeItem('kasaneru-size'); localStorage.removeItem('kasaneru-width'); } catch {}
  applyPrefs(next);
  document.dispatchEvent(new CustomEvent('prefs:change', { detail: next }));
  return next;
}

/* ---------- settings dialog ---------- */

const THEMES = [['night', 'Ночь'], ['paper', 'Бумага'], ['sepia', 'Сепия']];
const FONTS = [['serif', 'С засечками'], ['sans', 'Без засечек']];

function segmented(name, label, options, current) {
  return `<fieldset class="seg"><legend>${label}</legend><div class="seg__row">${options
    .map(([v, t]) => `<label class="seg__opt"><input type="radio" name="${name}" value="${v}"${v === current ? ' checked' : ''}><span>${t}</span></label>`)
    .join('')}</div></fieldset>`;
}
function range(id, label, min, max, step, value, unit) {
  return `<div class="range"><label for="${id}">${label}</label><output for="${id}" id="${id}-out">${value}${unit}</output>
    <input type="range" id="${id}" name="${id}" min="${min}" max="${max}" step="${step}" value="${value}"></div>`;
}

export function initSettings() {
  const dialog = $('#settings-dialog');
  if (!dialog) return;
  const p = getPrefs();
  dialog.innerHTML = `
    <form method="dialog" class="settings__form">
      <div class="settings__head">
        <h2 id="settings-title">Настройки чтения</h2>
        <button class="icon-btn" value="close" aria-label="Закрыть настройки"><span aria-hidden="true">×</span></button>
      </div>
      ${segmented('theme', 'Тема', THEMES, p.theme)}
      ${segmented('font', 'Шрифт текста', FONTS, p.font)}
      ${range('size', 'Размер текста', 15, 26, 1, p.size, ' px')}
      ${range('leading', 'Межстрочный интервал', 1.5, 2.2, 0.05, p.leading, '')}
      ${range('width', 'Ширина колонки', 520, 860, 20, p.width, ' px')}
      <p class="settings__sample">— Тц! Заткнись! Пасть закрой!</p>
      <div class="settings__foot">
        <button class="btn btn--ghost btn--sm" type="button" data-reset>Сбросить</button>
        <button class="btn btn--primary btn--sm" value="close">Готово</button>
      </div>
    </form>`;

  const sync = (prefs) => {
    for (const k of ['size', 'leading', 'width']) {
      const input = dialog.querySelector(`#${k}`);
      input.value = prefs[k];
      dialog.querySelector(`#${k}-out`).textContent = prefs[k] + (k === 'leading' ? '' : ' px');
    }
    for (const k of ['theme', 'font']) {
      dialog.querySelectorAll(`input[name="${k}"]`).forEach((r) => { r.checked = r.value === prefs[k]; });
    }
  };

  dialog.addEventListener('input', (e) => {
    const t = e.target;
    if (!t.name) return;
    const value = t.type === 'range' ? Number(t.value) : t.value;
    sync(setPrefs({ [t.name]: value }));
  });
  dialog.querySelector('[data-reset]').addEventListener('click', () => sync(setPrefs({ ...DEFAULT_PREFS })));
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });

  document.querySelectorAll('[data-open-settings]').forEach((btn) =>
    btn.addEventListener('click', () => { closeMenu(); dialog.showModal(); }));
}

/* ---------- mobile menu ---------- */

function closeMenu() {
  const toggle = $('.menu-toggle');
  if (!toggle) return;
  toggle.setAttribute('aria-expanded', 'false');
  document.documentElement.classList.remove('menu-open');
}
export function initMenu() {
  const toggle = $('.menu-toggle');
  if (!toggle) return;
  toggle.addEventListener('click', () => {
    const open = toggle.getAttribute('aria-expanded') !== 'true';
    toggle.setAttribute('aria-expanded', String(open));
    document.documentElement.classList.toggle('menu-open', open);
  });
  $('#site-nav')?.addEventListener('click', (e) => { if (e.target.closest('a')) closeMenu(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
  matchMedia('(min-width: 721px)').addEventListener('change', closeMenu);
}

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function escapeHTML(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const FRACTURE_RE = /(?:([А-ЯЁа-яё]{2,})((?:\s+[А-ЯЁа-яё]){2,}|\s+[ьъ])|(?<![А-ЯЁа-яё])([А-ЯЁа-яё](?:\s+[А-ЯЁа-яё]){2,}))(?=\s|$|[.,!?;:»"])/g;
const KATAKANA_RE = /([\u30A0-\u30FF]+)/g;

/**
 * Formats chapter titles where words intentionally erode into spaced phonetic letters
 * (mirroring the Greed IF Japanese katakana degradation 重ねル -> カサネル).
 */
export function formatTitleHTML(title) {
  const src = String(title || '');
  let out = '';
  let last = 0;
  for (const m of src.matchAll(FRACTURE_RE)) {
    if (m.index > last) out += escapeHTML(src.slice(last, m.index));
    const stem = m[1] || '';
    const tailRaw = m[2] || m[3] || '';
    const letters = tailRaw.trim().split(/\s+/).filter(Boolean);
    const spoken = stem + letters.join('');
    const glyphs = letters
      .map((ch, i) => {
        const dy = ((i % 2 === 0 ? -1 : 1) * (0.025 + (i % 3) * 0.01)).toFixed(3);
        return `<span class="tf-glyph" style="--i:${i};--dy:${dy}em">${escapeHTML(ch)}</span>`;
      })
      .join('');
    out += `<span class="tf-word" aria-label="${escapeHTML(spoken)}">`
      + (stem ? `<span class="tf-stem">${escapeHTML(stem)}</span>` : '')
      + `<span class="tf-tail" aria-hidden="true">${glyphs}</span></span>`;
    last = m.index + m[0].length;
  }
  if (last < src.length) out += escapeHTML(src.slice(last));
  return out;
}

/** Highlights katakana degradation inside Japanese chapter titles (e.g. ル in 重ねル). */
export function formatJapaneseHTML(jp) {
  return escapeHTML(jp || '').replace(KATAKANA_RE, '<span class="jp-kana">$1</span>');
}
