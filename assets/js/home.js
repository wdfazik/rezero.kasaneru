import {
  $, loadCatalog, getProgress, getLast, minutesFor, minutesLabel, plural,
  escapeHTML, initSettings, initMenu, reducedMotion,
} from './common.js';

initMenu();
initSettings();
initHighlight();

loadCatalog()
  .then((catalog) => {
    renderFacts(catalog);
    renderContinue(catalog);
    renderToc(catalog);
  })
  .catch(() => {
    $('#toc').innerHTML = `<p class="toc__empty">Не удалось загрузить оглавление. Обновите страницу —
      или откройте пролог напрямую: <a class="link" href="chapter.html?id=prologue-01">«Щит Святилища»</a>.</p>`;
  });

const pad = (n) => String(n).padStart(2, '0');
const chapterUrl = (id) => `chapter.html?id=${encodeURIComponent(id)}`;

function renderFacts({ chapters }) {
  const n = chapters.length;
  const words = chapters.reduce((s, c) => s + (c.words || 0), 0);
  const latest = chapters[n - 1];
  const facts = $('#hero-facts');
  facts.querySelector('[data-fact="chapters"]').textContent = `${n} ${plural(n, 'глава', 'главы', 'глав')}`;
  facts.querySelector('[data-fact="minutes"]').textContent = `≈ ${minutesLabel(minutesFor(words))}`;
  facts.querySelector('[data-fact="latest"]').textContent = latest ? latest.title : '—';
  $('#contents-meta').textContent =
    `${n} ${plural(n, 'глава', 'главы', 'глав')} · ≈ ${minutesLabel(minutesFor(words))} чтения. Прогресс сохраняется в этом браузере.`;
}

function renderContinue({ chapters }) {
  const progress = getProgress();
  const last = chapters.find((c) => c.id === getLast());
  const btn = $('#hero-start');
  const label = $('#hero-start-label');
  if (!chapters.length) return;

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
}

function statusOf(p) {
  if (!p) return { cls: 'new', text: 'Не начата', pct: 0 };
  if (p.done && p.pct < 0.02) return { cls: 'done', text: 'Прочитана', pct: 1 };
  if (p.done || p.pct >= 0.98) return { cls: 'done', text: 'Прочитана', pct: 1 };
  if (p.pct > 0.02) return { cls: 'reading', text: `Прочитано ${Math.round(p.pct * 100)}%`, pct: p.pct };
  return { cls: 'new', text: 'Не начата', pct: 0 };
}

function renderToc({ arcs, chapters, upcoming }) {
  const progress = getProgress();
  const arcMap = new Map(arcs.map((a) => [a.id, { ...a, items: [] }]));
  for (const ch of chapters) {
    if (!arcMap.has(ch.arc)) arcMap.set(ch.arc, { id: ch.arc, title: ch.arc, items: [] });
    arcMap.get(ch.arc).items.push(ch);
  }
  const groups = [...arcMap.values()].filter((g) => g.items.length);
  const lastGroup = groups[groups.length - 1];

  const html = groups.map((g) => {
    const n = g.items.length;
    const rows = g.items.map((ch) => {
      const st = statusOf(progress[ch.id]);
      return `<li>
        <a class="toc-row toc-row--${st.cls}" href="${chapterUrl(ch.id)}">
          <span class="toc-row__num">${pad(ch.index + 1)}</span>
          <span class="toc-row__main">
            <span class="toc-row__label">${escapeHTML(ch.label || '')}</span>
            <span class="toc-row__title">${escapeHTML(ch.title)}</span>
          </span>
          <span class="toc-row__jp" lang="ja">${escapeHTML(ch.japanese || '')}</span>
          <span class="toc-row__meta">
            <span>${minutesLabel(minutesFor(ch.words || 0))}</span>
            <span class="toc-row__status">${st.text}</span>
          </span>
          <svg class="arrow" viewBox="0 0 20 20" aria-hidden="true"><path d="M4 10h11m-4-4 4 4-4 4"/></svg>
          <span class="toc-row__bar" style="--p:${st.pct}" aria-hidden="true"></span>
        </a>
      </li>`;
    }).join('');
    const soon = g === lastGroup && upcoming
      ? `<li class="toc-row toc-row--soon" aria-label="${escapeHTML(upcoming)}">
          <span class="toc-row__num">${pad(chapters.length + 1)}</span>
          <span class="toc-row__main"><span class="toc-row__label">Скоро</span><span class="toc-row__title">${escapeHTML(upcoming)}</span></span>
        </li>`
      : '';
    return `<section class="toc__arc" aria-labelledby="arc-${g.id}">
      <div class="toc__arc-head">
        <h3 id="arc-${g.id}">${escapeHTML(g.title)}</h3>
        ${g.japanese ? `<span class="toc__arc-jp" lang="ja">${escapeHTML(g.japanese)}</span>` : ''}
        <span class="toc__arc-count">${n} ${plural(n, 'глава', 'главы', 'глав')}</span>
      </div>
      <ol class="toc__list">${rows}${soon}</ol>
    </section>`;
  }).join('');

  $('#toc').innerHTML = html || '<p class="toc__empty">Главы скоро появятся.</p>';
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
