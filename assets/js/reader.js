import {
  $, loadCatalog, getProgress, saveProgress, resetProgress,
  getBookmarks, toggleBookmark, removeBookmark,
  minutesFor, minutesLabel, formatNumber, plural, escapeHTML,
  formatTitleHTML, formatJapaneseHTML, initSettings, showToast,
} from './common.js?v=6';
import { initOstUI, bindChapterOst } from './ost.js?v=6';

initSettings();
initOstUI();

const params = new URLSearchParams(location.search);
const jumpParam = params.has('p') ? Number(params.get('p')) : -1;
const article = $('#chapter');
const body = $('#chapter-body');
const bar = $('#progress-bar');
let current = null;
let totalWords = 0;
let sectionEls = [];
let sectionMarks = []; // [{ num, pct, el }]
let preJumpY = null;
let dockVisible = false;
let isScrubbing = false;
let dockHovering = false;
let manualOpen = false;
let programmaticUntil = 0;
let idleTimer = 0;

const chapterUrl = (id) => `chapter.html?id=${encodeURIComponent(id)}`;
const BM_ICON_SVG = '<svg class="bm-svg" viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M17 3H7a2 2 0 0 0-2 2v16l7-3 7 3V5a2 2 0 0 0-2-2Z"/></svg>';
const isBreak = (line) => /^(?:[×x*✳•·~]\s*){3,}$/i.test(line);
const isSectionNum = (line) => /^(?:\*{1,3})?(\d{1,3})(?:\*{1,3})?$/.test(line);
const sectionNumText = (line) => line.replace(/\*/g, '').trim();
const isEndingMarker = (line) => /^(?:\*{1,3})?КОНЕЦ(?:\*{1,3})?$/.test(line.trim());
const IMAGE_LINE_RE = /^!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)$/;
const parseImageLine = (line) => {
  const m = line.trim().match(IMAGE_LINE_RE);
  return m ? { alt: m[1].trim(), url: m[2].trim() } : null;
};

loadCatalog()
  .then(async (catalog) => {
    const id = params.get('id') || catalog.chapters[0]?.id;
    const meta = catalog.chapters.find((c) => c.id === id);
    if (!meta) return notFound(id);
    const res = await fetch(`data/chapters/${meta.file || meta.id + '.json'}`, { cache: 'no-cache' });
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
    (sum, line) => (isBreak(line) || isSectionNum(line) || isEndingMarker(line) || parseImageLine(line)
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
  titleEl.innerHTML = formatTitleHTML(ch.title, ch.japanese);
  titleEl.classList.toggle('chapter__title--long', (ch.title || '').length > 26);
  const jpEl = $('#chapter-jp');
  jpEl.innerHTML = formatJapaneseHTML(ch.japanese || '');

  // Trigger calm monotonic convergence on chapter open, handing off seamlessly to header breath.
  if (titleEl.querySelector('.tf-glyph') || jpEl.querySelector('.jp-kana')) {
    titleEl.classList.remove('is-entering');
    jpEl.classList.remove('is-entering');
    void titleEl.offsetWidth;
    titleEl.classList.add('is-entering');
    jpEl.classList.add('is-entering');
  }

  const kindPrefix = ch.isPrologue ? 'Пролог' : `Глава ${ch.number}`;
  $('#chapter-meta').textContent =
    `${kindPrefix} · ${minutesLabel(min)} · ${formatNumber(totalWords)} ${plural(totalWords, 'слово', 'слова', 'слов')}`;
  $('#bar-title').innerHTML = formatTitleHTML(ch.title, ch.japanese);

  body.replaceChildren(renderLines(lines));
  sectionEls = [...body.querySelectorAll('.section-num')];

  renderPager(ch, catalog);
  $('#chapter-end').hidden = false;
  article.setAttribute('aria-busy', 'false');

  initParagraphBookmarks(ch);
  initBookmarksDialog(ch);
  initImageLightbox();
  initSectionDock();
  initProgress(ch);
  initBarTitle();
  initKeys(ch, catalog);
  bindChapterOst(ch.id, body);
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
    if (isEndingMarker(line)) {
      const endWrap = document.createElement('div');
      endWrap.className = 'chapter__ending';
      endWrap.setAttribute('role', 'heading');
      endWrap.setAttribute('aria-level', '2');
      endWrap.innerHTML =
        '<span class="chapter__ending-line" aria-hidden="true"></span>'
        + '<span class="chapter__ending-pip" aria-hidden="true"></span>'
        + '<span class="chapter__ending-word">КОНЕЦ</span>'
        + '<span class="chapter__ending-pip" aria-hidden="true"></span>'
        + '<span class="chapter__ending-line chapter__ending-line--right" aria-hidden="true"></span>';
      frag.append(endWrap);
      lastWasBreak = true;
      return;
    }
    const image = parseImageLine(line);
    if (image) {
      const altText = image.alt || 'Иллюстрация';
      const figure = document.createElement('figure');
      figure.className = 'chapter__figure';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chapter__figure-btn';
      btn.dataset.lightboxSrc = image.url;
      btn.dataset.lightboxAlt = altText;
      btn.setAttribute('aria-label', `Открыть иллюстрацию «${altText}» на весь экран`);
      const img = document.createElement('img');
      img.src = image.url;
      img.alt = altText;
      img.loading = 'lazy';
      img.decoding = 'async';
      const hint = document.createElement('span');
      hint.className = 'chapter__figure-hint';
      hint.setAttribute('aria-hidden', 'true');
      hint.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5M11 8v6M8 11h6"/></svg><span>Увеличить</span>';
      btn.append(img, hint);
      figure.append(btn);
      frag.append(figure);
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
          const far = Math.abs(target.getBoundingClientRect().top) > innerHeight * 2.2;
          markProgrammaticScroll(far ? 250 : 1200);
          target.scrollIntoView({ behavior: far ? 'instant' : 'smooth', block: 'center' });
          revealDockBriefly();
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

/* ---------- floating HUD, proportional scrubber & progress ---------- */

function markProgrammaticScroll(ms = 800) {
  programmaticUntil = performance.now() + ms;
}

function setDockVisible(next) {
  const dock = $('#reader-dock');
  const centerBtn = $('#bar-center');
  if (!dock) return;
  if (dockVisible === next) {
    if (next) scheduleIdleHide();
    return;
  }
  dockVisible = next;
  dock.classList.toggle('is-visible', next);
  dock.inert = !next;
  document.body.classList.toggle('has-dock-open', next);
  if (centerBtn) centerBtn.setAttribute('aria-expanded', String(next));
  if (next) scheduleIdleHide();
  else clearTimeout(idleTimer);
}

function scheduleIdleHide(delay = 4800) {
  clearTimeout(idleTimer);
  if (!dockVisible) return;
  idleTimer = setTimeout(() => {
    const dock = $('#reader-dock');
    const hasFocus = dock && dock.contains(document.activeElement);
    if (!dockHovering && !isScrubbing && !hasFocus) {
      manualOpen = false;
      setDockVisible(false);
    }
  }, delay);
}

function revealDockBriefly() {
  setDockVisible(true);
  scheduleIdleHide(4200);
}

function isInCoverOrEnd() {
  const head = $('.chapter__head');
  const end = $('#chapter-end');
  const inCover = head ? head.getBoundingClientRect().bottom > 84 : false;
  const inEnd = (end && !end.hidden) ? end.getBoundingClientRect().top < innerHeight * 0.68 : false;
  return { inCover, inEnd };
}

function rememberPreJump() {
  if (preJumpY === null) {
    preJumpY = scrollY;
    const ret = $('#dock-return');
    if (ret) ret.hidden = false;
  }
}

function measureSections() {
  if (!sectionEls.length) {
    sectionMarks = [];
    return;
  }
  const bodyRect = body.getBoundingClientRect();
  const total = Math.max(1, bodyRect.height - innerHeight * 0.6);
  sectionMarks = sectionEls.map((el, idx) => {
    const offset = el.getBoundingClientRect().top - bodyRect.top;
    const pct = idx === 0 ? 0 : Math.min(0.985, Math.max(0, offset / total));
    return { num: el.dataset.section, pct, el };
  });

  const ticksEl = $('#hud-ticks');
  if (ticksEl) {
    ticksEl.innerHTML = sectionMarks
      .map((m) => `<span class="hud__tick" data-tick-sec="${escapeHTML(m.num)}" style="left:${(m.pct * 100).toFixed(2)}%"></span>`)
      .join('');
  }
}

function sectionForPct(p) {
  if (!sectionMarks.length) return null;
  let active = sectionMarks[0].num;
  for (const m of sectionMarks) {
    if (p + 0.004 >= m.pct) active = m.num;
    else break;
  }
  return active;
}

function formatRemStatus(p) {
  const pct = Math.round(p * 100);
  const remWords = Math.max(0, Math.round((1 - p) * totalWords));
  const remMin = remWords < 40 ? 0 : Math.max(1, Math.round(remWords / 200));
  return (pct >= 99 || remMin === 0)
    ? `${pct}% · конец`
    : `${pct}% · ≈ ${remMin} мин`;
}

function initSectionDock() {
  const dock = $('#reader-dock');
  const secRow = $('#hud-sections-row');
  const container = $('#dock-sections');
  const topBtn = $('#dock-top');
  const retBtn = $('#dock-return');
  const scrubber = $('#hud-scrubber');
  const ghost = $('#hud-ghost');
  const centerBtn = $('#bar-center');
  if (!dock || !container) return;

  dock.hidden = false;
  dock.inert = true;

  if (sectionEls.length > 0) {
    secRow.hidden = false;
    container.innerHTML = sectionEls
      .map((el) => `<button class="hud__sec" type="button" data-sec="${escapeHTML(el.dataset.section)}">${escapeHTML(el.dataset.section)}</button>`)
      .join('');

    container.querySelectorAll('[data-sec]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = sectionEls.find((el) => el.dataset.section === btn.dataset.sec);
        if (target) {
          rememberPreJump();
          const far = Math.abs(target.getBoundingClientRect().top) > innerHeight * 2.2;
          markProgrammaticScroll(far ? 250 : 1200);
          target.scrollIntoView({ behavior: far ? 'instant' : 'smooth', block: 'start' });
          revealDockBriefly();
        }
      });
      btn.addEventListener('pointerenter', () => {
        $('#hud-ticks')?.querySelector(`[data-tick-sec="${btn.dataset.sec}"]`)?.classList.add('is-hover');
      });
      btn.addEventListener('pointerleave', () => {
        $('#hud-ticks')?.querySelector(`[data-tick-sec="${btn.dataset.sec}"]`)?.classList.remove('is-hover');
      });
    });
  } else {
    secRow.hidden = true;
    container.innerHTML = '';
  }

  measureSections();

  // Hover / focus pause for auto-hide
  dock.addEventListener('pointerenter', () => {
    dockHovering = true;
    clearTimeout(idleTimer);
  });
  dock.addEventListener('pointerleave', () => {
    dockHovering = false;
    if (!isScrubbing) scheduleIdleHide(2400);
  });
  dock.addEventListener('focusin', () => clearTimeout(idleTimer));
  dock.addEventListener('focusout', () => {
    if (!dockHovering && !isScrubbing) scheduleIdleHide(2600);
  });

  // Top running header toggles the floating HUD
  centerBtn?.addEventListener('click', () => {
    if (dockVisible) {
      manualOpen = false;
      setDockVisible(false);
    } else {
      manualOpen = true;
      setDockVisible(true);
    }
  });

  // Desktop bottom-edge hover reveal
  if (matchMedia('(hover: hover) and (pointer: fine)').matches) {
    document.addEventListener('pointermove', (e) => {
      if (dockVisible || isScrubbing) return;
      const nearBottom = innerHeight - e.clientY <= 22;
      const nearCenter = Math.abs(e.clientX - innerWidth / 2) <= 300;
      if (nearBottom && nearCenter && !isInCoverOrEnd().inCover) {
        setDockVisible(true);
      }
    }, { passive: true });
  }

  // Interactive proportional timeline scrubber (pointer + keyboard)
  if (scrubber) {
    const pctFromEvent = (e) => {
      const r = scrubber.getBoundingClientRect();
      return Math.min(1, Math.max(0, (e.clientX - r.left) / Math.max(1, r.width)));
    };

    const showPreviewAt = (q) => {
      if (ghost) {
        ghost.style.left = `${(q * 100).toFixed(2)}%`;
        ghost.hidden = false;
      }
      const whereEl = $('#hud-where');
      const statusEl = $('#dock-status');
      const sec = sectionForPct(q);
      if (whereEl) {
        whereEl.classList.add('is-preview');
        whereEl.innerHTML = sec
          ? `→ Раздел <strong>${escapeHTML(sec)}</strong> <span>из ${sectionEls.length}</span>`
          : '→ Переход по главе';
      }
      if (statusEl) {
        statusEl.classList.add('is-preview');
        statusEl.textContent = formatRemStatus(q);
      }
    };

    const clearPreview = () => {
      if (ghost) ghost.hidden = true;
      $('#hud-where')?.classList.remove('is-preview');
      $('#dock-status')?.classList.remove('is-preview');
      const p = chapterProgress();
      updateActiveSection();
      updateDockStatus(p);
    };

    scrubber.addEventListener('pointermove', (e) => {
      const q = pctFromEvent(e);
      if (isScrubbing) {
        markProgrammaticScroll(250);
        scrollToProgress(q);
      }
      showPreviewAt(q);
    });

    scrubber.addEventListener('pointerleave', () => {
      if (!isScrubbing) clearPreview();
    });

    scrubber.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      isScrubbing = true;
      clearTimeout(idleTimer);
      rememberPreJump();
      scrubber.setPointerCapture(e.pointerId);
      const q = pctFromEvent(e);
      markProgrammaticScroll(300);
      scrollToProgress(q);
      showPreviewAt(q);
    });

    const endScrub = (e) => {
      if (!isScrubbing) return;
      isScrubbing = false;
      if (e?.pointerId != null && scrubber.hasPointerCapture?.(e.pointerId)) {
        scrubber.releasePointerCapture(e.pointerId);
      }
      if (!scrubber.matches(':hover')) clearPreview();
      if (current) saveProgress(current.id, chapterProgress());
      scheduleIdleHide(3600);
    };
    scrubber.addEventListener('pointerup', endScrub);
    scrubber.addEventListener('pointercancel', endScrub);

    scrubber.addEventListener('keydown', (e) => {
      let next = null;
      const cur = chapterProgress();
      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = Math.min(1, cur + 0.05);
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = Math.max(0, cur - 0.05);
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = 1;
      if (next !== null) {
        e.preventDefault();
        rememberPreJump();
        markProgrammaticScroll(300);
        scrollToProgress(next);
        scheduleIdleHide(4200);
      }
    });
  }

  topBtn?.addEventListener('click', () => {
    rememberPreJump();
    markProgrammaticScroll(900);
    scrollTo({ top: 0, behavior: 'smooth' });
  });

  retBtn?.addEventListener('click', () => {
    if (preJumpY !== null) {
      const y = preJumpY;
      preJumpY = null;
      retBtn.hidden = true;
      markProgrammaticScroll(900);
      scrollTo({ top: y, behavior: 'smooth' });
      scheduleIdleHide(3200);
    }
  });
}

function getActiveSectionNum() {
  if (!sectionEls.length) return null;
  const triggerY = Math.max(180, innerHeight * 0.28);
  let active = sectionEls[0].dataset.section;
  for (const el of sectionEls) {
    if (el.getBoundingClientRect().top <= triggerY) {
      active = el.dataset.section;
    } else {
      break;
    }
  }
  return active;
}

function updateActiveSection() {
  const active = getActiveSectionNum();
  const whereEl = $('#hud-where');
  if (!sectionEls.length) {
    if (whereEl) whereEl.textContent = current?.isPrologue ? 'Пролог' : 'Чтение главы';
    return;
  }

  let passed = true;
  $('#dock-sections')?.querySelectorAll('[data-sec]').forEach((btn) => {
    const isAct = btn.dataset.sec === active;
    btn.classList.toggle('is-active', isAct);
    if (isAct) btn.setAttribute('aria-current', 'true');
    else btn.removeAttribute('aria-current');
  });

  $('#hud-ticks')?.querySelectorAll('[data-tick-sec]').forEach((tick) => {
    const isAct = tick.dataset.tickSec === active;
    tick.classList.toggle('is-active', isAct);
    tick.classList.toggle('is-passed', passed);
    if (isAct) passed = false;
  });

  if (whereEl && active) {
    whereEl.innerHTML = `Раздел <strong>${escapeHTML(active)}</strong> <span>из ${sectionEls.length}</span>`;
  }
}

function pagerCard(ch, dir) {
  const label = dir === 'prev' ? 'Предыдущая' : 'Следующая';
  const sub = ch.isPrologue ? `${label} · Пролог` : `${label} · Глава ${ch.number}`;
  return `<a class="pager__card pager__card--${dir}" href="${chapterUrl(ch.id)}" rel="${dir}">
    <span class="pager__dir">${sub}</span>
    <span class="pager__title">${formatTitleHTML(ch.title, ch.japanese)}</span>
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
  $('#pager').querySelector('.pager__card--next')?.addEventListener('click', () => {
    saveProgress(ch.id, 1);
  });
}

function chapterProgress() {
  const r = body.getBoundingClientRect();
  const total = r.height - innerHeight * 0.6;
  if (total <= 0) return scrollY > 40 ? 1 : 0;
  if (scrollY <= 4) return 0;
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
  const thumb = $('#hud-thumb');
  if (thumb) thumb.style.left = `${(p * 100).toFixed(2)}%`;
  const scrubber = $('#hud-scrubber');
  if (scrubber) scrubber.setAttribute('aria-valuenow', String(Math.round(p * 100)));

  const statusText = formatRemStatus(p);
  const statusEl = $('#dock-status');
  if (statusEl) statusEl.textContent = statusText;

  const subEl = $('#bar-sub');
  if (subEl) {
    const sec = getActiveSectionNum();
    subEl.textContent = sec ? `Раздел ${sec} · ${statusText}` : statusText;
  }
}

function initProgress(ch) {
  let ticking = false;
  let saveTimer = 0;
  let lastY = scrollY;
  let upAccum = 0;
  let downAccum = 0;
  let hasUserScrolled = false;

  const update = () => {
    ticking = false;
    const nowY = scrollY;
    const dy = nowY - lastY;
    lastY = nowY;
    if (Math.abs(dy) > 2 && performance.now() > programmaticUntil) {
      hasUserScrolled = true;
    }

    const p = chapterProgress();
    updateActiveSection();
    updateDockStatus(p);

    if (!isScrubbing) {
      if (performance.now() <= programmaticUntil) {
        upAccum = 0;
        downAccum = 0;
      } else {
        const { inCover, inEnd } = isInCoverOrEnd();
        if ((inCover || (inEnd && preJumpY === null)) && !manualOpen) {
          upAccum = 0;
          downAccum = 0;
          if (dockVisible) setDockVisible(false);
        } else if (dy > 0) {
          downAccum += dy;
          upAccum = 0;
          if (downAccum > 26 && dockVisible && !dockHovering) {
            manualOpen = false;
            setDockVisible(false);
          }
        } else if (dy < 0) {
          upAccum += -dy;
          downAccum = 0;
          if (upAccum > 18 && !inCover && !inEnd) {
            setDockVisible(true);
          }
        }
      }
    }

    clearTimeout(saveTimer);
    if (hasUserScrolled || isScrubbing) {
      saveTimer = setTimeout(() => saveProgress(ch.id, p), 300);
    }
  };
  const onScroll = () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } };
  const onResize = () => { measureSections(); onScroll(); };

  const saved = getProgress()[ch.id];
  const restore = saved && saved.pct > 0.02 && saved.pct < 0.98 ? saved.pct : 0;

  const start = () => {
    measureSections();
    if (jumpParam >= 0) {
      const target = body.querySelector(`.p-block[data-p-idx="${jumpParam}"]`);
      if (target) {
        markProgrammaticScroll(400);
        target.scrollIntoView({ behavior: 'instant', block: 'center' });
      }
    } else if (restore) {
      markProgrammaticScroll(400);
      scrollToProgress(restore);
      showToast(`Продолжаем с ${Math.round(restore * 100)}%`, {
        actionLabel: 'С начала',
        duration: 7000,
        onAction: () => {
          resetProgress(ch.id);
          markProgrammaticScroll(400);
          scrollTo({ top: 0, behavior: 'instant' });
          body.focus({ preventScroll: true });
        },
      });
    }
    lastY = scrollY;
    const nowP = chapterProgress();
    updateActiveSection();
    updateDockStatus(nowP);
    addEventListener('scroll', onScroll, { passive: true });
    addEventListener('scrollend', () => {
      if (performance.now() <= programmaticUntil) {
        programmaticUntil = 0;
        upAccum = 0;
        downAccum = 0;
        lastY = scrollY;
      }
    }, { passive: true });
    addEventListener('resize', onResize);
    addEventListener('pagehide', () => {
      if (hasUserScrolled || isScrubbing) {
        saveProgress(ch.id, chapterProgress());
      } else if (!getProgress()[ch.id]) {
        saveProgress(ch.id, 0);
      }
    });
  };
  (document.fonts?.ready || Promise.resolve()).then(() => requestAnimationFrame(start));

  document.addEventListener('prefs:change', () => {
    const p = getProgress()[ch.id]?.pct || 0;
    requestAnimationFrame(() => {
      measureSections();
      if (p > 0.02) {
        markProgrammaticScroll(300);
        scrollToProgress(p);
      }
      onScroll();
    });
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
    if (document.querySelector('dialog[open]')) return;
    const target = e.key === 'ArrowLeft' ? chapters[ch.index - 1] : e.key === 'ArrowRight' ? chapters[ch.index + 1] : null;
    if (target) location.href = chapterUrl(target.id);
  });
}

/* ---------- image lightbox (zoom & pan) ---------- */

function initImageLightbox() {
  if (!body.querySelector('.chapter__figure-btn')) return;

  let dlg = $('#lightbox-dialog');
  if (!dlg) {
    dlg = document.createElement('dialog');
    dlg.id = 'lightbox-dialog';
    dlg.className = 'lightbox';
    dlg.setAttribute('aria-label', 'Просмотр иллюстрации');
    dlg.innerHTML = `
      <div class="lightbox__bar">
        <span class="lightbox__caption" id="lb-caption"></span>
        <div class="lightbox__controls">
          <button class="lightbox__btn" type="button" data-lb-zoom="-1" aria-label="Уменьшить" title="Уменьшить (−)">−</button>
          <button class="lightbox__btn lightbox__btn--pct" type="button" data-lb-reset aria-label="Сбросить масштаб" title="Сбросить масштаб (0)">100%</button>
          <button class="lightbox__btn" type="button" data-lb-zoom="1" aria-label="Увеличить" title="Увеличить (+)">+</button>
          <a class="lightbox__btn" id="lb-open" href="#" target="_blank" rel="noopener" aria-label="Открыть оригинал в новой вкладке" title="Открыть в новой вкладке">↗</a>
          <button class="lightbox__btn lightbox__btn--close" type="button" data-lb-close aria-label="Закрыть просмотр" title="Закрыть (Esc)">×</button>
        </div>
      </div>
      <div class="lightbox__stage" id="lb-stage">
        <img class="lightbox__img" id="lb-img" alt="" draggable="false">
      </div>
      <p class="lightbox__hint" id="lb-hint">Колёсико или двойной клик — масштаб · перетаскивание — сдвиг</p>`;
    document.body.append(dlg);
  }

  const stage = dlg.querySelector('#lb-stage');
  const img = dlg.querySelector('#lb-img');
  const caption = dlg.querySelector('#lb-caption');
  const openLink = dlg.querySelector('#lb-open');
  const pctBtn = dlg.querySelector('[data-lb-reset]');
  const hint = dlg.querySelector('#lb-hint');

  const MIN_SCALE = 1;
  const MAX_SCALE = 5;
  let scale = 1;
  let tx = 0;
  let ty = 0;
  const pointers = new Map();
  let dragStart = null;
  let pinchStart = null;
  let dragged = false;
  let lastTapTime = 0;
  let lastTapX = 0;
  let lastTapY = 0;
  let swipeDismissY = 0;

  const isCoarse = matchMedia('(pointer: coarse)').matches;
  if (hint && isCoarse) {
    hint.textContent = 'Сведение пальцев или двойное нажатие — масштаб · смахните вниз, чтобы закрыть';
  }

  const clampPan = (nextScale, nextTx, nextTy) => {
    if (nextScale <= 1.005) return [0, 0];
    const sr = stage.getBoundingClientRect();
    const baseW = img.offsetWidth || sr.width;
    const baseH = img.offsetHeight || sr.height;
    const maxX = Math.max(0, (baseW * nextScale - sr.width) / 2);
    const maxY = Math.max(0, (baseH * nextScale - sr.height) / 2);
    return [
      Math.min(maxX, Math.max(-maxX, nextTx)),
      Math.min(maxY, Math.max(-maxY, nextTy)),
    ];
  };

  const applyTransform = (animate = false) => {
    img.classList.toggle('is-animating', animate);
    const [cx, cy] = clampPan(scale, tx, ty);
    tx = cx;
    ty = cy;
    const dispY = scale <= 1.005 ? swipeDismissY : ty;
    img.style.transform = `translate3d(${tx.toFixed(1)}px, ${dispY.toFixed(1)}px, 0) scale(${scale.toFixed(4)})`;
    stage.classList.toggle('is-zoomed', scale > 1.02);
    if (pctBtn) pctBtn.textContent = `${Math.round(scale * 100)}%`;
    if (hint) hint.classList.toggle('is-hidden', scale > 1.05);
  };

  const zoomAt = (targetScale, clientX, clientY, animate = false) => {
    const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, targetScale));
    if (next <= 1.005) {
      scale = 1;
      tx = 0;
      ty = 0;
      swipeDismissY = 0;
      applyTransform(animate);
      return;
    }
    const sr = stage.getBoundingClientRect();
    const ox = clientX - (sr.left + sr.width / 2);
    const oy = clientY - (sr.top + sr.height / 2);
    const ratio = next / scale;
    tx = ox - (ox - tx) * ratio;
    ty = oy - (oy - ty) * ratio;
    scale = next;
    swipeDismissY = 0;
    applyTransform(animate);
  };

  const resetZoom = (animate = true) => {
    scale = 1;
    tx = 0;
    ty = 0;
    swipeDismissY = 0;
    applyTransform(animate);
  };

  const openLightbox = (src, alt) => {
    img.src = src;
    img.alt = alt;
    if (caption) caption.textContent = alt;
    if (openLink) openLink.href = src;
    pointers.clear();
    dragStart = null;
    pinchStart = null;
    resetZoom(false);
    document.documentElement.classList.add('lightbox-open');
    if (!dlg.open) dlg.showModal();
  };

  const closeLightbox = () => {
    if (dlg.open) dlg.close();
  };

  dlg.addEventListener('close', () => {
    document.documentElement.classList.remove('lightbox-open');
    pointers.clear();
    dragStart = null;
    pinchStart = null;
    swipeDismissY = 0;
  });

  body.addEventListener('click', (e) => {
    const btn = e.target.closest('.chapter__figure-btn');
    if (!btn) return;
    e.preventDefault();
    openLightbox(btn.dataset.lightboxSrc, btn.dataset.lightboxAlt || 'Иллюстрация');
  });

  dlg.querySelector('[data-lb-close]')?.addEventListener('click', closeLightbox);
  pctBtn?.addEventListener('click', () => resetZoom(true));
  dlg.querySelectorAll('[data-lb-zoom]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const dir = Number(btn.dataset.lbZoom);
      const sr = stage.getBoundingClientRect();
      const next = dir > 0 ? Math.min(MAX_SCALE, scale * 1.45) : Math.max(MIN_SCALE, scale / 1.45);
      zoomAt(next, sr.left + sr.width / 2, sr.top + sr.height / 2, true);
    });
  });

  dlg.addEventListener('keydown', (e) => {
    if (!dlg.open) return;
    const sr = stage.getBoundingClientRect();
    const cx = sr.left + sr.width / 2;
    const cy = sr.top + sr.height / 2;
    if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      zoomAt(scale * 1.35, cx, cy, true);
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      zoomAt(scale / 1.35, cx, cy, true);
    } else if (e.key === '0') {
      e.preventDefault();
      resetZoom(true);
    }
  });

  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = Math.exp(-e.deltaY * 0.0022);
    zoomAt(scale * factor, e.clientX, e.clientY, false);
  }, { passive: false });

  stage.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    stage.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    dragged = false;

    if (pointers.size === 1) {
      pinchStart = null;
      dragStart = { x: e.clientX, y: e.clientY, tx, ty, pointerType: e.pointerType };
      stage.classList.add('is-dragging');
    } else if (pointers.size === 2) {
      dragStart = null;
      const [p1, p2] = [...pointers.values()];
      pinchStart = {
        dist: Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1,
        midX: (p1.x + p2.x) / 2,
        midY: (p1.y + p2.y) / 2,
        scale,
        tx,
        ty,
      };
      dragged = true;
    }
  });

  stage.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 2 && pinchStart) {
      const [p1, p2] = [...pointers.values()];
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1;
      const midX = (p1.x + p2.x) / 2;
      const midY = (p1.y + p2.y) / 2;
      const sr = stage.getBoundingClientRect();
      const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, pinchStart.scale * (dist / pinchStart.dist)));
      const ratio = next / pinchStart.scale;
      const ox = pinchStart.midX - (sr.left + sr.width / 2);
      const oy = pinchStart.midY - (sr.top + sr.height / 2);
      scale = next;
      tx = ox - (ox - pinchStart.tx) * ratio + (midX - pinchStart.midX);
      ty = oy - (oy - pinchStart.ty) * ratio + (midY - pinchStart.midY);
      applyTransform(false);
    } else if (pointers.size === 1 && dragStart) {
      const dx = e.clientX - dragStart.x;
      const dy = e.clientY - dragStart.y;
      if (Math.hypot(dx, dy) > 6) dragged = true;
      if (scale > 1.02) {
        tx = dragStart.tx + dx;
        ty = dragStart.ty + dy;
        applyTransform(false);
      } else if (dragStart.pointerType === 'touch' && dy > 0) {
        swipeDismissY = dy * 0.72;
        applyTransform(false);
      }
    }
  });

  const endPointer = (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (stage.hasPointerCapture?.(e.pointerId)) {
      stage.releasePointerCapture(e.pointerId);
    }

    if (pointers.size < 2) pinchStart = null;
    if (pointers.size === 1) {
      const [rem] = [...pointers.values()];
      dragStart = { x: rem.x, y: rem.y, tx, ty, pointerType: e.pointerType };
      return;
    }

    stage.classList.remove('is-dragging');
    const wasTap = !dragged && dragStart;
    dragStart = null;

    if (scale <= 1.02 && swipeDismissY > 90) {
      closeLightbox();
      return;
    }
    if (swipeDismissY !== 0) {
      swipeDismissY = 0;
      applyTransform(true);
    }

    if (wasTap) {
      const now = performance.now();
      const hitImg = e.target === img;
      const isDoubleTap = (now - lastTapTime) < 300 && Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) < 42;
      if (isDoubleTap && hitImg) {
        lastTapTime = 0;
        if (scale > 1.15) resetZoom(true);
        else zoomAt(2.5, e.clientX, e.clientY, true);
      } else if (!hitImg && scale <= 1.02) {
        closeLightbox();
      } else {
        lastTapTime = now;
        lastTapX = e.clientX;
        lastTapY = e.clientY;
      }
    }
  };

  stage.addEventListener('pointerup', endPointer);
  stage.addEventListener('pointercancel', endPointer);

  addEventListener('resize', () => {
    if (dlg.open) applyTransform(false);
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
