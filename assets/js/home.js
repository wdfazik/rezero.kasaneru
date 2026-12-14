import {
  $, loadCatalog, getProgress, setChapterDone, resetProgress, getLast,
  getBookmarks, removeBookmark, minutesFor, minutesLabel, plural,
  escapeHTML, formatTitleHTML, formatJapaneseHTML, initSettings, initMenu,
  reducedMotion, showToast,
} from './common.js';

initMenu();
initSettings();
initHighlight();

let catalogData = null;
let activeFilter = 'all'; // 'all' | 'unread' | 'bookmarks'
let newestFirst = false;
let searchQuery = '';
let openMenuChapterId = null;

loadCatalog()
  .then((catalog) => {
    catalogData = catalog;
    renderAll();
  })
  .catch(() => {
    $('#toc').innerHTML = '<p class="toc__empty">Не удалось загрузить оглавление. Обновите страницу или проверьте, что сайт открыт через локальный сервер.</p>';
  });

document.addEventListener('bookmarks:change', () => {
  if (catalogData) renderTocAndControls();
});

document.addEventListener('click', (e) => {
  if (openMenuChapterId && !e.target.closest('.toc-menu-wrap')) {
    openMenuChapterId = null;
    if (catalogData) renderToc();
  }
});

const pad = (n) => String(n).padStart(2, '0');
const BM_ICON_SVG = '<svg class="bm-svg" viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M17 3H7a2 2 0 0 0-2 2v16l7-3 7 3V5a2 2 0 0 0-2-2Z"/></svg>';
const chapterUrl = (id, pIdx = -1) =>
  `chapter.html?id=${encodeURIComponent(id)}` + (pIdx >= 0 ? `&p=${pIdx}` : '');

function renderAll() {
  renderFacts(catalogData);
  renderContinue(catalogData);
  renderTocAndControls();
}

function renderTocAndControls() {
  renderControls();
  renderToc();
}

function renderFacts({ chapters }) {
  const prologues = chapters.filter((c) => c.kind === 'prologue').length;
  const mainChapters = chapters.filter((c) => c.kind === 'chapter' || c.kind === 'special').length;
  const interludes = chapters.filter((c) => c.kind === 'interlude').length;
  const afterwords = chapters.filter((c) => c.kind === 'afterword').length;
  const words = chapters.reduce((s, c) => s + (c.words || 0), 0);
  const latest = chapters[chapters.length - 1];
  const facts = $('#hero-facts');

  const countParts = [];
  if (prologues) countParts.push(`${prologues} ${plural(prologues, 'пролог', 'пролога', 'прологов')}`);
  if (mainChapters) countParts.push(`${mainChapters} ${plural(mainChapters, 'глава', 'главы', 'глав')}`);
  if (interludes) countParts.push(`${interludes} ${plural(interludes, 'интерлюдия', 'интерлюдии', 'интерлюдий')}`);
  if (afterwords) countParts.push(`${afterwords} ${plural(afterwords, 'послесловие', 'послесловия', 'послесловий')}`);
  const countText = countParts.length > 2
    ? `${chapters.length} ${plural(chapters.length, 'часть', 'части', 'частей')}`
    : (countParts.join(' и ') || '0 глав');

  facts.querySelector('[data-fact="chapters"]').textContent = countText;
  facts.querySelector('[data-fact="minutes"]').textContent = words > 0 ? `≈ ${minutesLabel(minutesFor(words))}` : '—';
  const latestEl = facts.querySelector('[data-fact="latest"]');
  if (latest) latestEl.innerHTML = formatTitleHTML(latest.title);
  else latestEl.textContent = '—';

  $('#contents-meta').textContent = words > 0
    ? `${countText} · ≈ ${minutesLabel(minutesFor(words))} чтения. Прогресс и закладки сохраняются в этом браузере.`
    : 'Главы по порядку. Прогресс и закладки сохраняются в этом браузере.';
}

function renderContinue({ chapters }) {
  const progress = getProgress();
  const last = chapters.find((c) => c.id === getLast());
  const btn = $('#hero-start');
  const label = $('#hero-start-label');
  if (!chapters.length) {
    btn.href = '#contents';
    label.textContent = 'Открыть оглавление';
    return;
  }

  if (last && progress[last.id]) {
    const p = progress[last.id];
    if (p.done || p.pct >= 0.98) {
      const next = chapters[last.index + 1];
      if (next) {
        btn.href = chapterUrl(next.id);
        label.textContent = `Дальше: «${next.title}»`;
        return;
      }
      btn.href = chapterUrl(last.id);
      label.textContent = 'Перечитать последнюю главу';
      return;
    }
    if (p.pct > 0.02) {
      btn.href = chapterUrl(last.id);
      label.textContent = `Продолжить «${last.title}» · ${Math.round(p.pct * 100)}%`;
      return;
    }
  }
  btn.href = chapterUrl(chapters[0].id);
  label.textContent = 'Начать чтение';
}

function statusOf(p) {
  if (!p) return { cls: 'new', text: 'Не начата', pct: 0, done: false };
  if (p.done || p.pct >= 0.98) return { cls: 'done', text: 'Прочитана', pct: 1, done: true };
  if (p.pct > 0.02) return { cls: 'reading', text: `Прочитано ${Math.round(p.pct * 100)}%`, pct: p.pct, done: false };
  return { cls: 'new', text: 'Не начата', pct: 0, done: false };
}

function numMarkupFor(ch) {
  if (ch.kind === 'prologue') {
    return '<span class="toc-row__num toc-row__num--prologue" aria-label="Пролог">◇</span>';
  }
  if (ch.kind === 'interlude') {
    return '<span class="toc-row__num toc-row__num--interlude" aria-label="Интерлюдия">◈</span>';
  }
  if (ch.kind === 'special') {
    return '<span class="toc-row__num toc-row__num--special" aria-label="Особая глава">■</span>';
  }
  if (ch.kind === 'afterword') {
    return '<span class="toc-row__num toc-row__num--afterword" aria-label="Послесловие">❖</span>';
  }
  return `<span class="toc-row__num">${pad(ch.number)}</span>`;
}

function renderControls() {
  const el = $('#toc-controls');
  if (!el || !catalogData) return;
  const bmCount = getBookmarks().length;
  const chaptersCount = catalogData.chapters.length;

  el.innerHTML = `
    <div class="toc-chips" role="tablist" aria-label="Фильтр оглавления">
      <button class="chip${activeFilter === 'all' ? ' is-active' : ''}" type="button" data-filter="all">Все</button>
      <button class="chip${activeFilter === 'unread' ? ' is-active' : ''}" type="button" data-filter="unread">Непрочитанные</button>
      <button class="chip${activeFilter === 'bookmarks' ? ' is-active' : ''}" type="button" data-filter="bookmarks">Закладки${bmCount ? ` (${bmCount})` : ''}</button>
      ${activeFilter !== 'bookmarks' && chaptersCount > 1
        ? `<button class="chip chip--sort" type="button" data-sort title="Изменить порядок глав">${newestFirst ? '↓ Сначала новые' : '↑ По порядку'}</button>`
        : ''}
    </div>
    <label class="toc-search">
      <span class="sr-only">Поиск по главам и закладкам</span>
      <input type="search" id="toc-search-input" placeholder="Поиск по главам и закладкам…" value="${escapeHTML(searchQuery)}">
    </label>`;

  el.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeFilter = btn.dataset.filter;
      openMenuChapterId = null;
      renderTocAndControls();
    });
  });

  el.querySelector('[data-sort]')?.addEventListener('click', () => {
    newestFirst = !newestFirst;
    renderTocAndControls();
  });

  const input = $('#toc-search-input', el);
  input?.addEventListener('input', (e) => {
    searchQuery = e.target.value;
    renderToc();
  });
}

function renderToc() {
  if (!catalogData) return;
  const { chapters, upcoming } = catalogData;
  const progress = getProgress();
  const bookmarks = getBookmarks();
  const q = searchQuery.trim().toLowerCase();

  if (activeFilter === 'bookmarks') {
    const filtered = q
      ? bookmarks.filter((b) =>
        b.snippet.toLowerCase().includes(q) || b.chapterTitle.toLowerCase().includes(q))
      : bookmarks;

    if (!filtered.length) {
      $('#toc').innerHTML = `<p class="toc__empty">${q
        ? `По запросу «${escapeHTML(searchQuery.trim())}» закладок не найдено.`
        : 'Закладок пока нет. В любой главе сделайте двойной клик (или долгое нажатие) по абзацу — он выделится и появится здесь.'}</p>`;
      return;
    }

    $('#toc').innerHTML = `<ol class="bm-list">${filtered.map((b) => `
      <li class="bm-card">
        <div class="bm-card__head">
          <a class="bm-card__link" href="${chapterUrl(b.chapterId, b.paragraphIndex)}">
            <span class="bm-card__tag">${BM_ICON_SVG}<span>${escapeHTML(b.chapterTitle)} · абз. ${b.paragraphIndex + 1}</span></span>
          </a>
          <div class="bm-card__actions">
            <button class="bm-icon-btn" type="button" data-copy-bm title="Скопировать цитату" aria-label="Скопировать цитату">Копировать</button>
            <button class="bm-icon-btn" type="button" data-del-bm data-ch="${escapeHTML(b.chapterId)}" data-p="${b.paragraphIndex}" title="Удалить закладку" aria-label="Удалить закладку">×</button>
          </div>
        </div>
        <a class="bm-card__quote" href="${chapterUrl(b.chapterId, b.paragraphIndex)}">${escapeHTML(b.snippet)}</a>
      </li>`).join('')}</ol>`;

    $('#toc').querySelectorAll('[data-copy-bm]').forEach((btn, i) => {
      btn.addEventListener('click', () => {
        navigator.clipboard?.writeText(filtered[i].snippet);
        showToast('Цитата скопирована');
      });
    });
    $('#toc').querySelectorAll('[data-del-bm]').forEach((btn) => {
      btn.addEventListener('click', () => {
        removeBookmark(btn.dataset.ch, Number(btn.dataset.p));
        showToast('Закладка удалена');
      });
    });
    return;
  }

  if (!chapters.length) {
    $('#toc').innerHTML = `<p class="toc__empty">${escapeHTML(upcoming || 'Главы скоро появятся.')}</p>`;
    return;
  }

  const bmCountByChapter = new Map();
  for (const b of bookmarks) {
    bmCountByChapter.set(b.chapterId, (bmCountByChapter.get(b.chapterId) || 0) + 1);
  }

  let list = chapters.filter((ch) => {
    const st = statusOf(progress[ch.id]);
    if (activeFilter === 'unread' && st.done) return false;
    if (q) {
      const hay = `${ch.title} ${ch.label || ''} ${ch.japanese || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  if (newestFirst) list = [...list].reverse();

  if (!list.length) {
    $('#toc').innerHTML = `<p class="toc__empty">${q
      ? `По запросу «${escapeHTML(searchQuery.trim())}» глав не найдено.`
      : 'Все доступные главы уже прочитаны.'}</p>`;
    return;
  }

  const numberedCount = chapters.filter((c) => c.kind === 'chapter').length;
  const rows = list.map((ch) => {
    const st = statusOf(progress[ch.id]);
    const bmCount = bmCountByChapter.get(ch.id) || 0;
    const isMenuOpen = openMenuChapterId === ch.id;
    return `<li class="toc-item">
      <a class="toc-row toc-row--${st.cls} toc-row--${escapeHTML(ch.kind)}" href="${chapterUrl(ch.id)}">
        ${numMarkupFor(ch)}
        <span class="toc-row__main">
          <span class="toc-row__label">${formatTitleHTML(ch.label || '')}</span>
          <span class="toc-row__title">${formatTitleHTML(ch.title)}</span>
          ${ch.japanese ? `<span class="toc-row__jp" lang="ja">${formatJapaneseHTML(ch.japanese)}</span>` : ''}
        </span>
        <span class="toc-row__meta">
          <span>${minutesLabel(minutesFor(ch.words || 0))}</span>
          <span class="toc-row__status">${st.text}${bmCount ? ` · ${BM_ICON_SVG} ${bmCount}` : ''}</span>
        </span>
        <svg class="arrow" viewBox="0 0 20 20" aria-hidden="true"><path d="M4 10h11m-4-4 4 4-4 4"/></svg>
        <span class="toc-row__bar" style="--p:${!st.done && st.pct > 0.02 ? st.pct : 0}" aria-hidden="true"></span>
      </a>
      <div class="toc-menu-wrap">
        <button class="toc-more-btn" type="button" data-more="${escapeHTML(ch.id)}" aria-label="Действия с главой «${escapeHTML(ch.title)}»" aria-expanded="${isMenuOpen}">⋮</button>
        ${isMenuOpen ? `<div class="toc-popover" role="menu">
          <button type="button" role="menuitem" data-act="toggle-done" data-ch="${escapeHTML(ch.id)}">${st.done ? 'Снять отметку «Прочитана»' : 'Отметить прочитанной'}</button>
          ${st.pct > 0 || st.done ? `<button type="button" role="menuitem" data-act="reset" data-ch="${escapeHTML(ch.id)}">Сбросить прогресс</button>` : ''}
        </div>` : ''}
      </div>
    </li>`;
  }).join('');

  const soon = upcoming && !q && activeFilter === 'all'
    ? `<li class="toc-row toc-row--soon" aria-label="${escapeHTML(upcoming)}">
        <span class="toc-row__num">${pad(numberedCount + 1)}</span>
        <span class="toc-row__main"><span class="toc-row__label">Скоро</span><span class="toc-row__title">${escapeHTML(upcoming)}</span></span>
      </li>`
    : '';

  $('#toc').innerHTML = `<ol class="toc__list">${rows}${soon}</ol>`;

  $('#toc').querySelectorAll('[data-more]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.dataset.more;
      openMenuChapterId = openMenuChapterId === id ? null : id;
      renderToc();
    });
  });

  $('#toc').querySelectorAll('[data-act]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.dataset.ch;
      const act = btn.dataset.act;
      const st = statusOf(getProgress()[id]);
      if (act === 'toggle-done') {
        setChapterDone(id, !st.done);
        showToast(!st.done ? 'Глава отмечена прочитанной' : 'Отметка «Прочитана» снята');
      } else if (act === 'reset') {
        resetProgress(id, true);
        showToast('Прогресс главы сброшен');
      }
      openMenuChapterId = null;
      renderContinue(catalogData);
      renderToc();
    });
  });
}

/* The page's one scroll moment: the statement in "О проекте" lights up word by
   word, scrubbed to the scrollbar inside its own pinned section. */
function initHighlight() {
  const section = $('[data-moment="word-highlight"]');
  const target = section && $('[data-highlight]', section);
  if (!target || reducedMotion()) return;

  const words = target.textContent.trim().split(/\s+/);
  target.setAttribute('aria-label', target.textContent.trim());
  target.innerHTML = words.map((w) => `<span class="hl" aria-hidden="true">${escapeHTML(w)}</span>`).join(' ');
  const spans = [...target.children];
  const isCompact = () => matchMedia('(max-width: 820px)').matches;
  const syncLive = () => section.classList.toggle('is-live', !isCompact());
  syncLive();

  let ticking = false;
  const update = () => {
    ticking = false;
    const r = section.getBoundingClientRect();
    let p;
    if (isCompact()) {
      const start = innerHeight * 0.85;
      const end = innerHeight * 0.2;
      p = Math.min(1, Math.max(0, (start - r.top) / (start - end)));
    } else {
      const span = r.height - innerHeight;
      p = span > 0 ? Math.min(1, Math.max(0, -r.top / (span * 0.82))) : 1;
    }
    const lit = p * spans.length;
    spans.forEach((s, i) => s.style.setProperty('--lit', Math.min(1, Math.max(0, lit - i))));
  };
  const onScroll = () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } };
  const onResize = () => { syncLive(); onScroll(); };
  addEventListener('scroll', onScroll, { passive: true });
  addEventListener('resize', onResize);
  update();
}
