// Shared helpers: catalog, progress, bookmarks, reading preferences, settings dialog, menu.

export const WPM = 200;
const PREFS_KEY = 'reif:prefs';
const LEGACY_PREFS_KEYS = ['kasaneru:prefs', 'ayamatsu:prefs'];
const PROGRESS_KEY = 'kasaneru:progress';
const BOOKMARKS_KEY = 'kasaneru:bookmarks';
const LAST_KEY = 'kasaneru:last';

export const DEFAULT_PREFS = {
  theme: 'night',
  sepiaAccent: 'route',
  font: 'serif',
  size: 19,
  width: 680,
  leading: 1.60,
  paraGap: 1.25,
  justify: false,
  indent: false,
};

export const $ = (sel, root = document) => root.querySelector(sel);

function readJSON(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function writeJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ }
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
  const clamped = Math.min(1, Math.max(0, pct));
  all[id] = {
    pct: Math.round(clamped * 1000) / 1000,
    done: prev.done || clamped >= 0.98,
    at: Date.now(),
  };
  writeJSON(PROGRESS_KEY, all);
  try { localStorage.setItem(LAST_KEY, id); } catch {}
}

export function setChapterDone(id, done) {
  const all = getProgress();
  all[id] = { pct: done ? 1 : 0, done: Boolean(done), at: Date.now() };
  writeJSON(PROGRESS_KEY, all);
}

export function resetProgress(id, clearDone = false) {
  const all = getProgress();
  if (clearDone) {
    delete all[id];
  } else if (all[id]) {
    all[id].pct = 0;
    all[id].at = Date.now();
  }
  writeJSON(PROGRESS_KEY, all);
}

export const getLast = () => { try { return localStorage.getItem(LAST_KEY); } catch { return null; } };

/* ---------- paragraph bookmarks ---------- */

export const getBookmarks = () => {
  const raw = readJSON(BOOKMARKS_KEY, []);
  return Array.isArray(raw) ? raw : [];
};

export function toggleBookmark(chapterId, chapterTitle, paragraphIndex, paragraphText) {
  const list = getBookmarks();
  const idx = list.findIndex((b) => b.chapterId === chapterId && b.paragraphIndex === paragraphIndex);
  let added = false;
  if (idx !== -1) {
    list.splice(idx, 1);
  } else {
    const clean = String(paragraphText || '').replace(/\*{1,3}([^*]+)\*{1,3}/g, '$1').trim();
    const snippet = clean.length > 220 ? clean.slice(0, 217).trimEnd() + '…' : clean;
    list.unshift({
      chapterId,
      chapterTitle,
      paragraphIndex,
      snippet,
      at: Date.now(),
    });
    added = true;
  }
  writeJSON(BOOKMARKS_KEY, list);
  document.dispatchEvent(new CustomEvent('bookmarks:change', { detail: list }));
  return added;
}

export function removeBookmark(chapterId, paragraphIndex) {
  const list = getBookmarks().filter(
    (b) => !(b.chapterId === chapterId && b.paragraphIndex === paragraphIndex),
  );
  writeJSON(BOOKMARKS_KEY, list);
  document.dispatchEvent(new CustomEvent('bookmarks:change', { detail: list }));
  return list;
}

/* ---------- preferences ---------- */

export function getPrefs() {
  const shared = readJSON(PREFS_KEY, null);
  if (shared && typeof shared === 'object') {
    return { ...DEFAULT_PREFS, ...shared };
  }
  for (const key of LEGACY_PREFS_KEYS) {
    const legacy = readJSON(key, null);
    if (legacy && typeof legacy === 'object') {
      writeJSON(PREFS_KEY, legacy);
      return { ...DEFAULT_PREFS, ...legacy };
    }
  }
  return { ...DEFAULT_PREFS };
}

function resolveTheme(themePref) {
  if (themePref === 'system') {
    return matchMedia('(prefers-color-scheme: light)').matches ? 'paper' : 'night';
  }
  return themePref || 'night';
}

export function applyPrefs(p) {
  const root = document.documentElement;
  const resolved = resolveTheme(p.theme);
  root.dataset.themePref = p.theme;
  root.dataset.theme = resolved;
  root.dataset.sepiaAccent = p.sepiaAccent === 'brown' ? 'brown' : 'route';
  root.dataset.font = p.font;
  if (p.justify) root.dataset.align = 'justify';
  else delete root.dataset.align;
  if (p.indent) root.dataset.indent = 'on';
  else delete root.dataset.indent;

  root.style.setProperty('--read-size', p.size + 'px');
  root.style.setProperty('--read-width', p.width + 'px');
  root.style.setProperty('--read-leading', p.leading);
  root.style.setProperty('--read-para-gap', p.paraGap + 'em');

  const colors = { night: '#0b0e0d', oled: '#000000', paper: '#f4f0e6', sepia: '#ebdfc6' };
  $('meta[name="theme-color"]')?.setAttribute('content', colors[resolved] || colors.night);
}

export function setPrefs(patch) {
  const next = { ...getPrefs(), ...patch };
  writeJSON(PREFS_KEY, next);
  try { localStorage.removeItem('kasaneru-size'); localStorage.removeItem('kasaneru-width'); } catch {}
  applyPrefs(next);
  document.dispatchEvent(new CustomEvent('prefs:change', { detail: next }));
  return next;
}

// Keep "system" theme reactive if OS appearance changes while the page is open.
matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
  const p = getPrefs();
  if (p.theme === 'system') applyPrefs(p);
});

// Sync reading preferences across open Re:IF tabs (Kasaneru <-> Ayamatsu) in real time.
addEventListener('storage', (e) => {
  if (e.key === PREFS_KEY) {
    const next = getPrefs();
    applyPrefs(next);
    document.dispatchEvent(new CustomEvent('prefs:change', { detail: next }));
  }
});

/* ---------- settings dialog ---------- */

const THEMES = [
  ['system', 'Авто'],
  ['night', 'Ночь'],
  ['oled', 'OLED'],
  ['paper', 'Бумага'],
  ['sepia', 'Сепия'],
];
const SEPIA_ACCENTS = [
  ['route', 'Зелёный'],
  ['brown', 'Коричневый'],
];
const FONTS = [['serif', 'С засечками'], ['sans', 'Без засечек']];
const ALIGNS = [['left', 'По левому'], ['justify', 'По ширине']];

function segmented(name, label, options, current, extraAttr = '') {
  return `<fieldset class="seg"${extraAttr}><legend>${label}</legend><div class="seg__row">${options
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
  applyPrefs(p);
  dialog.innerHTML = `
    <form method="dialog" class="settings__form">
      <div class="settings__head">
        <h2 id="settings-title">Настройки чтения</h2>
        <button class="icon-btn" value="close" aria-label="Закрыть настройки"><span aria-hidden="true">×</span></button>
      </div>
      ${segmented('theme', 'Тема', THEMES, p.theme)}
      ${segmented('sepiaAccent', 'Акцент в «Сепии»', SEPIA_ACCENTS, p.sepiaAccent === 'brown' ? 'brown' : 'route', p.theme === 'sepia' ? ' data-sepia-accent-group' : ' data-sepia-accent-group hidden')}
      ${segmented('font', 'Шрифт текста', FONTS, p.font)}
      ${segmented('align', 'Выравнивание', ALIGNS, p.justify ? 'justify' : 'left')}
      ${range('size', 'Размер текста', 15, 26, 1, p.size, ' px')}
      ${range('leading', 'Межстрочный интервал', 1.35, 2.05, 0.05, p.leading, '×')}
      ${range('paraGap', 'Отступ между абзацами', 0.6, 2.0, 0.05, p.paraGap, '×')}
      ${range('width', 'Ширина колонки', 520, 860, 20, p.width, ' px')}
      <label class="toggle-row">
        <span>
          <strong>Красная строка</strong>
          <small>Отступ первой строки каждого абзаца</small>
        </span>
        <input type="checkbox" name="indent" id="indent"${p.indent ? ' checked' : ''}>
      </label>
      <div class="settings__sample">
        <p>Спиной он ловил тяжёлый взгляд, но бой с белой стаей в ночном лесу не утихал ни на секунду.</p>
        <p class="dialogue">— Тц! Заткнись! Пасть закрой!</p>
      </div>
      <div class="settings__foot">
        <button class="btn btn--ghost btn--sm" type="button" data-reset>Сбросить стиль</button>
        <button class="btn btn--primary btn--sm" value="close">Готово</button>
      </div>
    </form>`;

  const sync = (prefs) => {
    const units = { size: ' px', leading: '×', paraGap: '×', width: ' px' };
    for (const k of ['size', 'leading', 'paraGap', 'width']) {
      const input = dialog.querySelector(`#${k}`);
      if (!input) continue;
      input.value = prefs[k];
      const val = (k === 'leading' || k === 'paraGap') ? Number(prefs[k]).toFixed(2) : prefs[k];
      dialog.querySelector(`#${k}-out`).textContent = val + units[k];
    }
    for (const k of ['theme', 'font']) {
      dialog.querySelectorAll(`input[name="${k}"]`).forEach((r) => { r.checked = r.value === prefs[k]; });
    }
    const sepiaAccentVal = prefs.sepiaAccent === 'brown' ? 'brown' : 'route';
    dialog.querySelectorAll('input[name="sepiaAccent"]').forEach((r) => { r.checked = r.value === sepiaAccentVal; });
    const sepiaGroup = dialog.querySelector('[data-sepia-accent-group]');
    if (sepiaGroup) sepiaGroup.hidden = prefs.theme !== 'sepia';
    const alignVal = prefs.justify ? 'justify' : 'left';
    dialog.querySelectorAll('input[name="align"]').forEach((r) => { r.checked = r.value === alignVal; });
    const indentEl = dialog.querySelector('#indent');
    if (indentEl) indentEl.checked = Boolean(prefs.indent);
  };
  sync(p);

  dialog.addEventListener('input', (e) => {
    const t = e.target;
    if (!t.name) return;
    if (t.name === 'align') {
      sync(setPrefs({ justify: t.value === 'justify' }));
    } else if (t.name === 'indent') {
      sync(setPrefs({ indent: t.checked }));
    } else {
      const value = t.type === 'range' ? Number(t.value) : t.value;
      sync(setPrefs({ [t.name]: value }));
    }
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

// Matches space-separated fracture letters ("Повторя т ь", "Повто р я т ь", "Пов т о р я т ь",
// "П о в т о р я т ь") and uppercase fracture runs ("ПовторяТЬ".."ПОВТОРЯТЬ").
const FRACTURE_RE = /(?:([А-ЯЁа-яё]{2,})((?:\s+[А-ЯЁа-яё]){2,}|\s+[ьъ])|(?<![А-ЯЁа-яё])([А-ЯЁа-яё](?:\s+[А-ЯЁа-яё]){2,})|(?<![А-ЯЁа-яё])([А-ЯЁ]?[а-яё]+)([А-ЯЁ]+)|(?<![А-ЯЁа-яё])([А-ЯЁ]{3,}))(?=\s|$|[.,!?;:»"—–-])/g;
const KATAKANA_RE = /([\u30A0-\u30FF]+)/g;

function applyKatakanaFallback(src, japanese) {
  if (!japanese || FRACTURE_RE.test(src)) {
    FRACTURE_RE.lastIndex = 0;
    return src;
  }
  FRACTURE_RE.lastIndex = 0;
  const kanaCount = (String(japanese).match(/[\u30A0-\u30FF]/g) || []).length;
  if (!kanaCount) return src;
  const tailLen = kanaCount >= 4 ? 9 : kanaCount * 2;
  return src.replace(/(?<![А-ЯЁа-яё])Повторять(?=\s|$|[.,!?;:»"—–-])/, (word) => {
    const cut = Math.max(0, word.length - tailLen);
    const stem = word.slice(0, cut);
    const tail = [...word.slice(cut)].join(' ');
    return stem ? `${stem} ${tail}` : tail;
  });
}

export function formatTitleHTML(title, japanese = '') {
  const src = applyKatakanaFallback(String(title || ''), japanese);
  let out = '';
  let last = 0;
  for (const m of src.matchAll(FRACTURE_RE)) {
    if (m.index > last) out += escapeHTML(src.slice(last, m.index));
    const stem = m[1] || m[4] || '';
    const letters = (m[2] || m[3])
      ? (m[2] || m[3]).trim().split(/\s+/).filter(Boolean)
      : [...(m[5] || m[6] || '')];
    const spoken = stem + letters.join('');
    const glyphs = letters
      .map((ch, i) => {
        const dy = ((i % 2 === 0 ? -1 : 1) * (0.010 + (i % 3) * 0.004)).toFixed(3);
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

export function formatJapaneseHTML(jp) {
  return escapeHTML(jp || '').replace(KATAKANA_RE, '<span class="jp-kana">$1</span>');
}

export function showToast(message, { actionLabel, onAction, duration = 3500 } = {}) {
  let toast = $('#site-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'site-toast';
    toast.className = 'toast';
    toast.setAttribute('role', 'status');
    toast.hidden = true;
    document.body.append(toast);
  }
  clearTimeout(toast._timer);
  toast.innerHTML = `<span>${escapeHTML(message)}</span>`
    + (actionLabel ? `<button class="toast__btn" type="button" data-toast-act>${escapeHTML(actionLabel)}</button>` : '')
    + '<button class="toast__close" type="button" aria-label="Скрыть">×</button>';
  toast.hidden = false;
  const hide = () => { toast.hidden = true; };
  toast.querySelector('.toast__close').onclick = () => { clearTimeout(toast._timer); hide(); };
  if (actionLabel && onAction) {
    toast.querySelector('[data-toast-act]').onclick = () => { clearTimeout(toast._timer); hide(); onAction(); };
  }
  toast._timer = setTimeout(hide, duration);
}
