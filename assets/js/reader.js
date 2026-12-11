import {
  $, loadCatalog, getProgress, saveProgress, resetProgress, minutesFor, minutesLabel,
  formatNumber, plural, escapeHTML, formatTitleHTML, formatJapaneseHTML, initSettings,
} from './common.js';

initSettings();

const params = new URLSearchParams(location.search);
const article = $('#chapter');
const body = $('#chapter-body');
const bar = $('#progress-bar');
let current = null;

const chapterUrl = (id) => `chapter.html?id=${encodeURIComponent(id)}`;
const isBreak = (line) => /^(?:[×x*✳•·~]\s*){3,}$/i.test(line);
const isSectionNum = (line) => /^(?:\*{1,3})?(\d{1,3})(?:\*{1,3})?$/.test(line);
const sectionNumText = (line) => line.replace(/\*/g, '').trim();

loadCatalog()
  .then(async (catalog) => {
    const id = params.get('id') || catalog.chapters[0]?.id;
    const meta = catalog.chapters.find((c) => c.id === id);
    if (!meta) return notFound(id);
    const res = await fetch(`data/chapters/${meta.file || meta.id + '.json'}`);
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    current = { ...meta, ...data, index: meta.index };
    render(current, catalog);
  })
  .catch(() => fail());

/* ---------- rendering ---------- */

function extractLines(ch) {
  if (Array.isArray(ch.paragraphs)) {
    return ch.paragraphs.map((s) => String(s).trim()).filter(Boolean);
  }
  let lines = String(ch.text || '').split(/\r?\n/).map((s) => s.trim());
  // Legacy text format may repeat the chapter heading before the first "× × ×".
  const firstBreak = lines.findIndex(isBreak);
  if (firstBreak > -1 && firstBreak <= 5 && lines.slice(0, firstBreak).every((l) => l.length < 80)) {
    lines = lines.slice(firstBreak + 1);
  }
  return lines.filter(Boolean);
}

function countWords(lines) {
  return lines.reduce(
    (sum, line) => (isBreak(line) || isSectionNum(line)
      ? sum
      : sum + line.replace(/\*{1,3}([^*]+)\*{1,3}/g, '$1').split(/\s+/).filter(Boolean).length),
    0,
  );
}

function render(ch, catalog) {
  const lines = extractLines(ch);
  const words = ch.words || countWords(lines);
  const min = minutesFor(words);

  document.title = `${ch.title} — Kasaneru`;
  $('meta[name="description"]').setAttribute('content', `${ch.label || ''} «${ch.title}» — Kasaneru, альтернативная история Жадности по Re:Zero.`);
  $('meta[property="og:title"]').setAttribute('content', `«${ch.title}» — Kasaneru`);

  const label = ch.label || ch.subtitle || (ch.isPrologue ? 'Пролог' : `Глава ${ch.number}`);
  $('#chapter-eyebrow').textContent = label;
  const titleEl = $('#chapter-title');
  titleEl.innerHTML = formatTitleHTML(ch.title);
  titleEl.classList.toggle('chapter__title--long', (ch.title || '').length > 26);
  $('#chapter-jp').innerHTML = formatJapaneseHTML(ch.japanese || '');

  const kindPrefix = ch.isPrologue ? 'Пролог' : `Глава ${ch.number}`;
  $('#chapter-meta').textContent =
    `${kindPrefix} · ${minutesLabel(min)} · ${formatNumber(words)} ${plural(words, 'слово', 'слова', 'слов')}`;
  $('#bar-title').innerHTML = formatTitleHTML(ch.title);

  body.replaceChildren(renderLines(lines));
  renderPager(ch, catalog);
  $('#chapter-end').hidden = false;
  article.setAttribute('aria-busy', 'false');

  initProgress(ch);
  initBarTitle();
  initKeys(ch, catalog);
}

const INLINE_RE = /\*\*\*([^*\s][^*]*?[^*\s]|[^*\s])\*\*\*|\*\*([^*\s][^*]*?[^*\s]|[^*\s])\*\*|\*([^*\s][^*]*?[^*\s]|[^*\s])\*/g;

function appendFormatted(parent, text) {
  let last = 0;
  for (const m of text.matchAll(INLINE_RE)) {
    if (m.index > last) parent.append(text.slice(last, m.index));
    if (m[1]) {
      const strong = document.createElement('strong');
      const em = document.createElement('em');
      em.textContent = m[1];
      strong.append(em);
      parent.append(strong);
    } else if (m[2]) {
      const strong = document.createElement('strong');
      strong.textContent = m[2];
      parent.append(strong);
    } else if (m[3]) {
      const em = document.createElement('em');
      em.textContent = m[3];
      parent.append(em);
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) parent.append(text.slice(last));
}

function renderLines(lines) {
  const frag = document.createDocumentFragment();
  let lastWasBreak = true;
  let dropCapApplied = false;
  for (const line of lines) {
    if (!line) continue;
    if (isBreak(line)) {
      if (lastWasBreak) continue;
      const hr = document.createElement('hr');
      hr.className = 'scene-break';
      frag.append(hr);
      lastWasBreak = true;
      continue;
    }
    if (isSectionNum(line)) {
      const num = sectionNumText(line);
      const h2 = document.createElement('h2');
      h2.className = 'section-num';
      h2.setAttribute('aria-label', `Раздел ${num}`);
      const span = document.createElement('span');
      span.textContent = num;
      h2.append(span);
      frag.append(h2);
      lastWasBreak = true;
      continue;
    }
    const p = document.createElement('p');
    const dialogue = /^[—–-]\s/.test(line) || /^—/.test(line);
    if (dialogue) {
      p.className = 'dialogue';
    } else if (!dropCapApplied) {
      p.className = 'is-opening';
      dropCapApplied = true;
    }
    appendFormatted(p, line);
    frag.append(p);
    lastWasBreak = false;
  }
  if (frag.lastChild?.nodeName === 'HR') frag.lastChild.remove();
  return frag;
}

function pagerCard(ch, dir) {
  const label = dir === 'prev' ? 'Предыдущая' : 'Следующая';
  const sub = ch.isPrologue ? `${label} · Пролог` : `${label} · Глава ${ch.number}`;
  return `<a class="pager__card pager__card--${dir}" href="${chapterUrl(ch.id)}" rel="${dir}">
    <span class="pager__dir">${sub}</span>
    <span class="pager__title">${formatTitleHTML(ch.title)}</span>
    <svg class="arrow${dir === 'prev' ? ' arrow--back' : ''}" viewBox="0 0 20 20" aria-hidden="true"><path d="${dir === 'prev' ? 'M16 10H5m4-4-4 4 4 4' : 'M4 10h11m-4-4 4 4-4 4'}"/></svg>
  </a>`;
}

function renderPager(ch, { chapters, upcoming }) {
  const prev = chapters[ch.index - 1];
  const next = chapters[ch.index + 1];
  const parts = [];
  parts.push(prev ? pagerCard(prev, 'prev')
    : `<a class="pager__card pager__card--prev" href="./#contents">
        <span class="pager__dir">Вернуться</span><span class="pager__title">К оглавлению</span>
        <svg class="arrow arrow--back" viewBox="0 0 20 20" aria-hidden="true"><path d="M16 10H5m4-4-4 4 4 4"/></svg>
      </a>`);
  parts.push(next ? pagerCard(next, 'next')
    : `<div class="pager__card pager__card--soon">
        <span class="pager__dir">Следующая глава</span>
        <span class="pager__title">${escapeHTML(upcoming || 'Скоро')}</span>
      </div>`);
  $('#pager').innerHTML = parts.join('');
}

/* ---------- progress ---------- */

function chapterProgress() {
  const r = body.getBoundingClientRect();
  const total = r.height - innerHeight * 0.6;
  if (total <= 0) return 1;
  return Math.min(1, Math.max(0, (innerHeight * 0.4 - r.top) / total));
}

function scrollToProgress(pct) {
  const r = body.getBoundingClientRect();
  const total = r.height - innerHeight * 0.6;
  const y = scrollY + r.top - innerHeight * 0.4 + pct * total;
  scrollTo({ top: Math.max(0, y), behavior: 'instant' });
}

function initProgress(ch) {
  let ticking = false;
  let saveTimer = 0;
  const update = () => {
    ticking = false;
    const p = chapterProgress();
    bar.style.transform = `scaleX(${p})`;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveProgress(ch.id, p), 300);
  };
  const onScroll = () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } };

  const saved = getProgress()[ch.id];
  const restore = saved && saved.pct > 0.02 && saved.pct < 0.98 ? saved.pct : 0;

  const start = () => {
    if (restore) {
      scrollToProgress(restore);
      showResume(ch, restore);
    }
    bar.style.transform = `scaleX(${chapterProgress()})`;
    addEventListener('scroll', onScroll, { passive: true });
    addEventListener('resize', onScroll);
    addEventListener('pagehide', () => saveProgress(ch.id, chapterProgress()));
  };
  // Wait for web fonts so the restored position lands on the same paragraph.
  (document.fonts?.ready || Promise.resolve()).then(() => requestAnimationFrame(start));

  document.addEventListener('prefs:change', () => {
    const p = getProgress()[ch.id]?.pct || 0;
    requestAnimationFrame(() => { if (p > 0.02) scrollToProgress(p); onScroll(); });
  });
}

function showResume(ch, pct) {
  const toast = $('#resume-toast');
  $('#resume-text').textContent = `Продолжаем с ${Math.round(pct * 100)}% — там, где вы остановились.`;
  toast.hidden = false;
  const hide = () => { toast.hidden = true; };
  const timer = setTimeout(hide, 8000);
  $('#resume-close').onclick = () => { clearTimeout(timer); hide(); };
  $('#resume-restart').onclick = () => {
    clearTimeout(timer);
    hide();
    resetProgress(ch.id);
    scrollTo({ top: 0, behavior: 'instant' });
    body.focus({ preventScroll: true });
  };
}

function initBarTitle() {
  const head = $('.chapter__head');
  const header = $('.site-header');
  new IntersectionObserver(([e]) => header.classList.toggle('is-scrolled', !e.isIntersecting), {
    rootMargin: '-64px 0px 0px 0px',
  }).observe(head);
}

function initKeys(ch, { chapters }) {
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.target.closest('input, textarea, select, dialog')) return;
    const target = e.key === 'ArrowLeft' ? chapters[ch.index - 1] : e.key === 'ArrowRight' ? chapters[ch.index + 1] : null;
    if (target) location.href = chapterUrl(target.id);
  });
}

/* ---------- errors ---------- */

function notFound(id) {
  document.title = 'Глава не найдена — Kasaneru';
  $('#chapter-eyebrow').textContent = 'Ошибка 404';
  $('#chapter-title').textContent = 'Такой главы нет';
  $('#chapter-meta').textContent = id ? `Адрес ссылается на «${id}», но в оглавлении её нет.` : '';
  body.innerHTML = '<p><a class="btn btn--primary" href="./#contents">Открыть оглавление</a></p>';
  article.setAttribute('aria-busy', 'false');
}

function fail() {
  $('#chapter-eyebrow').textContent = 'Ошибка загрузки';
  $('#chapter-title').textContent = 'Не удалось загрузить главу';
  body.innerHTML = '<p>Проверьте соединение и обновите страницу. Если вы открыли файл напрямую с диска, запустите локальный сервер — см. README.</p><p><a class="btn btn--ghost" href="./#contents">К оглавлению</a></p>';
  article.setAttribute('aria-busy', 'false');
}
