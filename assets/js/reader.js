import {
  $, loadCatalog, getProgress, saveProgress, resetProgress,
  getBookmarks, toggleBookmark, removeBookmark,
  minutesFor, minutesLabel, formatNumber, plural, escapeHTML,
  formatTitleHTML, formatJapaneseHTML, initSettings, showToast,
} from './common.js';

initSettings();

const params = new URLSearchParams(location.search);
const jumpParam = params.has('p') ? Number(params.get('p')) : -1;
const article = $('#chapter');
const body = $('#chapter-body');
const bar = $('#progress-bar');
let current = null;
let totalWords = 0;
let sectionEls = [];
let preJumpY = null;

const chapterUrl = (id) => `chapter.html?id=${encodeURIComponent(id)}`;
const BM_ICON_SVG = '<svg class="bm-svg" viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M17 3H7a2 2 0 0 0-2 2v16l7-3 7 3V5a2 2 0 0 0-2-2Z"/></svg>';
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
    current = { ...meta, ...data, index: meta.index, isPrologue: meta.isPrologue, number: meta.number };
    render(current, catalog);
  })
  .catch(() => fail());

/* ---------- rendering ---------- */

function extractLines(ch) {
  if (Array.isArray(ch.paragraphs)) {
    return ch.paragraphs.map((s) => String(s).trim()).filter(Boolean);
  }
  let lines = String(ch.text || '').split(/\r?\n/).map((s) => s.trim());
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
  totalWords = ch.words || countWords(lines);
  const min = minutesFor(totalWords);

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
    `${kindPrefix} · ${minutesLabel(min)} · ${formatNumber(totalWords)} ${plural(totalWords, 'слово', 'слова', 'слов')}`;
  $('#bar-title').innerHTML = formatTitleHTML(ch.title);

  body.replaceChildren(renderLines(lines));
  sectionEls = [...body.querySelectorAll('.section-num')];

  renderPager(ch, catalog);
  $('#chapter-end').hidden = false;
  article.setAttribute('aria-busy', 'false');

  initParagraphBookmarks(ch);
  initBookmarksDialog(ch);
  initSectionDock();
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
  lines.forEach((line, idx) => {
    if (!line) return;
    if (isBreak(line)) {
      if (lastWasBreak) return;
      const hr = document.createElement('hr');
      hr.className = 'scene-break';
      frag.append(hr);
      lastWasBreak = true;
      return;
    }
    if (isSectionNum(line)) {
      const num = sectionNumText(line);
      const h2 = document.createElement('h2');
      h2.className = 'section-num';
      h2.dataset.section = num;
      h2.id = `sec-${num}`;
      h2.setAttribute('aria-label', `Раздел ${num}`);
      const span = document.createElement('span');
      span.textContent = num;
      h2.append(span);
      frag.append(h2);
      lastWasBreak = true;
      return;
    }
    const wrap = document.createElement('div');
    wrap.className = 'p-block';
    wrap.dataset.pIdx = String(idx);
    wrap.dataset.raw = line;

    const badge = document.createElement('span');
    badge.className = 'p-bm-tag';
    badge.setAttribute('aria-hidden', 'true');
    badge.innerHTML = `${BM_ICON_SVG}<span>Закладка · абз. ${idx + 1}</span>`;
    wrap.append(badge);

    const p = document.createElement('p');
    const dialogue = /^[—–-]\s/.test(line) || /^—/.test(line);
    if (dialogue) {
      p.className = 'dialogue';
    } else if (!dropCapApplied) {
      p.className = 'is-opening';
      dropCapApplied = true;
    }
    appendFormatted(p, line);
    wrap.append(p);

    const bmBtn = document.createElement('button');
    bmBtn.type = 'button';
    bmBtn.className = 'p-bm-btn';
    bmBtn.setAttribute('aria-label', `Закладка на абзац ${idx + 1}`);
    bmBtn.title = 'Поставить или убрать закладку (или двойной клик по абзацу)';
    bmBtn.innerHTML = BM_ICON_SVG;
    wrap.append(bmBtn);

    frag.append(wrap);
    lastWasBreak = false;
  });
  if (frag.lastChild?.nodeName === 'HR') frag.lastChild.remove();
  return frag;
}

/* ---------- paragraph bookmarks ---------- */

function syncBookmarkHighlights(ch) {
  const chapterBms = getBookmarks().filter((b) => b.chapterId === ch.id);
  const set = new Set(chapterBms.map((b) => b.paragraphIndex));
  body.querySelectorAll('.p-block[data-p-idx]').forEach((block) => {
    const idx = Number(block.dataset.pIdx);
    const active = set.has(idx);
    block.classList.toggle('is-bookmarked', active);
  });
  const badge = $('#bm-badge');
  const openBtn = $('#open-bookmarks');
  if (badge && openBtn) {
    badge.hidden = chapterBms.length === 0;
    badge.textContent = String(chapterBms.length);
    openBtn.classList.toggle('has-items', chapterBms.length > 0);
  }
}

function handleToggleParagraph(ch, block) {
  const idx = Number(block.dataset.pIdx);
  const raw = block.dataset.raw || block.querySelector('p')?.textContent || '';
  const added = toggleBookmark(ch.id, ch.title, idx, raw);
  syncBookmarkHighlights(ch);
  showToast(added ? `Закладка на абзац ${idx + 1} добавлена` : 'Закладка удалена');
}

function initParagraphBookmarks(ch) {
  syncBookmarkHighlights(ch);

  // Click on hover bookmark button
  body.addEventListener('click', (e) => {
    const btn = e.target.closest('.p-bm-btn');
    if (!btn) return;
    e.stopPropagation();
    const block = btn.closest('.p-block[data-p-idx]');
    if (block) handleToggleParagraph(ch, block);
  });

  // Double click on paragraph (desktop quick bookmark)
  body.addEventListener('dblclick', (e) => {
    const block = e.target.closest('.p-block[data-p-idx]');
    if (!block || e.target.closest('.p-bm-btn')) return;
    handleToggleParagraph(ch, block);
  });

  // Long-press on touch devices (~480ms without scroll movement)
  let pressTimer = 0;
  let startX = 0;
  let startY = 0;
  body.addEventListener('touchstart', (e) => {
    const block = e.target.closest('.p-block[data-p-idx]');
    if (!block || e.touches.length !== 1) return;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    clearTimeout(pressTimer);
    pressTimer = setTimeout(() => {
      handleToggleParagraph(ch, block);
    }, 480);
  }, { passive: true });

  body.addEventListener('touchmove', (e) => {
    if (!pressTimer || !e.touches.length) return;
    if (Math.hypot(e.touches[0].clientX - startX, e.touches[0].clientY - startY) > 10) {
      clearTimeout(pressTimer);
      pressTimer = 0;
    }
  }, { passive: true });

  const cancelTouch = () => { clearTimeout(pressTimer); pressTimer = 0; };
  body.addEventListener('touchend', cancelTouch, { passive: true });
  body.addEventListener('touchcancel', cancelTouch, { passive: true });

  document.addEventListener('bookmarks:change', () => syncBookmarkHighlights(ch));
}

function initBookmarksDialog(ch) {
  const dialog = $('#bookmarks-dialog');
  const openBtn = $('#open-bookmarks');
  if (!dialog || !openBtn) return;

  const renderDialog = () => {
    const list = getBookmarks()
      .filter((b) => b.chapterId === ch.id)
      .sort((a, b) => a.paragraphIndex - b.paragraphIndex);

    dialog.innerHTML = `
      <div class="settings__form">
        <div class="settings__head">
          <h2 id="bookmarks-title">Закладки в главе</h2>
          <button class="icon-btn" type="button" data-close-bm aria-label="Закрыть"><span aria-hidden="true">×</span></button>
        </div>
        ${list.length ? `<ol class="bm-list bm-list--dialog">${list.map((b) => `
          <li class="bm-card">
            <div class="bm-card__head">
              <button class="bm-card__link" type="button" data-jump-p="${b.paragraphIndex}">
                <span class="bm-card__tag">${BM_ICON_SVG}<span>Абзац ${b.paragraphIndex + 1}</span></span>
              </button>
              <div class="bm-card__actions">
                <button class="bm-icon-btn" type="button" data-copy-q="${escapeHTML(b.snippet)}">Копировать</button>
                <button class="bm-icon-btn" type="button" data-del-p="${b.paragraphIndex}" aria-label="Удалить">×</button>
              </div>
            </div>
            <button class="bm-card__quote" type="button" data-jump-p="${b.paragraphIndex}">${escapeHTML(b.snippet)}</button>
          </li>`).join('')}</ol>`
        : '<p class="bm-empty">В этой главе пока нет закладок. Сделайте двойной клик (или долгое нажатие на телефоне) по любому абзацу, чтобы выделить его и сохранить здесь.</p>'}
      </div>`;

    dialog.querySelector('[data-close-bm]')?.addEventListener('click', () => dialog.close());
    dialog.querySelectorAll('[data-jump-p]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = body.querySelector(`.p-block[data-p-idx="${btn.dataset.jumpP}"]`);
        dialog.close();
        if (target) {
          rememberPreJump();
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      });
    });
    dialog.querySelectorAll('[data-copy-q]').forEach((btn) => {
      btn.addEventListener('click', () => {
        navigator.clipboard?.writeText(btn.dataset.copyQ);
        showToast('Цитата скопирована');
      });
    });
    dialog.querySelectorAll('[data-del-p]').forEach((btn) => {
      btn.addEventListener('click', () => {
        removeBookmark(ch.id, Number(btn.dataset.delP));
        renderDialog();
      });
    });
  };

  openBtn.addEventListener('click', () => {
    renderDialog();
    dialog.showModal();
  });
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
}

/* ---------- section dock & progress ---------- */

function rememberPreJump() {
  if (preJumpY === null) {
    preJumpY = scrollY;
    const ret = $('#dock-return');
    if (ret) ret.hidden = false;
  }
}

function initSectionDock() {
  const dock = $('#reader-dock');
  const container = $('#dock-sections');
  const topBtn = $('#dock-top');
  const retBtn = $('#dock-return');
  if (!dock || !container) return;

  dock.hidden = false;
  if (sectionEls.length > 0) {
    container.innerHTML = sectionEls
      .map((el) => `<button class="dock-sec" type="button" data-sec="${escapeHTML(el.dataset.section)}">${escapeHTML(el.dataset.section)}</button>`)
      .join('');
    container.querySelectorAll('[data-sec]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = sectionEls.find((el) => el.dataset.section === btn.dataset.sec);
        if (target) {
          rememberPreJump();
          target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    });
  } else {
    container.innerHTML = '';
  }

  topBtn?.addEventListener('click', () => {
    rememberPreJump();
    scrollTo({ top: 0, behavior: 'smooth' });
  });

  retBtn?.addEventListener('click', () => {
    if (preJumpY !== null) {
      const y = preJumpY;
      preJumpY = null;
      retBtn.hidden = true;
      scrollTo({ top: y, behavior: 'smooth' });
    }
  });
}

function updateActiveSection() {
  if (!sectionEls.length) return;
  const triggerY = 140;
  let active = sectionEls[0].dataset.section;
  for (const el of sectionEls) {
    if (el.getBoundingClientRect().top <= triggerY) {
      active = el.dataset.section;
    } else {
      break;
    }
  }
  $('#dock-sections')?.querySelectorAll('[data-sec]').forEach((btn) => {
    const isAct = btn.dataset.sec === active;
    btn.classList.toggle('is-active', isAct);
    if (isAct) btn.setAttribute('aria-current', 'true');
    else btn.removeAttribute('aria-current');
  });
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

function updateDockStatus(p) {
  bar.style.transform = `scaleX(${p})`;
  const statusEl = $('#dock-status');
  if (!statusEl) return;
  const pct = Math.round(p * 100);
  const remWords = Math.max(0, Math.round((1 - p) * totalWords));
  const remMin = remWords < 40 ? 0 : Math.max(1, Math.round(remWords / 200));
  statusEl.textContent = (pct >= 99 || remMin === 0)
    ? `${pct}% · конец`
    : `${pct}% · ≈ ${remMin} мин`;
}

function initProgress(ch) {
  let ticking = false;
  let saveTimer = 0;
  const update = () => {
    ticking = false;
    const p = chapterProgress();
    updateDockStatus(p);
    updateActiveSection();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveProgress(ch.id, p), 300);
  };
  const onScroll = () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } };

  const saved = getProgress()[ch.id];
  const restore = saved && saved.pct > 0.02 && saved.pct < 0.98 ? saved.pct : 0;

  const start = () => {
    if (jumpParam >= 0) {
      const target = body.querySelector(`.p-block[data-p-idx="${jumpParam}"]`);
      if (target) target.scrollIntoView({ behavior: 'instant', block: 'center' });
    } else if (restore) {
      scrollToProgress(restore);
      showToast(`Продолжаем с ${Math.round(restore * 100)}%`, {
        actionLabel: 'С начала',
        duration: 7000,
        onAction: () => {
          resetProgress(ch.id);
          scrollTo({ top: 0, behavior: 'instant' });
          body.focus({ preventScroll: true });
        },
      });
    }
    const nowP = chapterProgress();
    updateDockStatus(nowP);
    updateActiveSection();
    addEventListener('scroll', onScroll, { passive: true });
    addEventListener('resize', onScroll);
    addEventListener('pagehide', () => saveProgress(ch.id, chapterProgress()));
  };
  (document.fonts?.ready || Promise.resolve()).then(() => requestAnimationFrame(start));

  document.addEventListener('prefs:change', () => {
    const p = getProgress()[ch.id]?.pct || 0;
    requestAnimationFrame(() => { if (p > 0.02) scrollToProgress(p); onScroll(); });
  });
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
