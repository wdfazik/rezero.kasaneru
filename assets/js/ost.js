// Kasaneru OST Engine: automatic scene-synced soundtrack, smooth crossfading, and dedicated OST settings UI.

import { $, escapeHTML, showToast } from './common.js?v=6';

const OST_PREFS_KEY = 'kasaneru:ost';

export const DEFAULT_OST_PREFS = {
  enabled: true,
  volume: 0.45,
  autoSwitch: true,
  crossfade: 2.5,
  loop: true,
  pauseOnHidden: true,
  notifyOnChange: true,
};

const CROSSFADES = [
  ['0', 'Выкл'],
  ['1.5', '1.5 с'],
  ['2.5', '2.5 с'],
  ['4.5', '4.5 с'],
];

const ICON_PLAY = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M8 5.14v13.72a1 1 0 0 0 1.53.85l10.8-6.86a1 1 0 0 0 0-1.7L9.53 4.29A1 1 0 0 0 8 5.14Z"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M7 5h3.5v14H7V5Zm6.5 0H17v14h-3.5V5Z"/></svg>';
const ICON_PREV = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M6 6h2v12H6V6Zm3.5 6 8.5 6V6l-8.5 6Z"/></svg>';
const ICON_NEXT = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M16 6h2v12h-2V6ZM6 18l8.5-6L6 6v12Z"/></svg>';
const ICON_VOL = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M11 5 6 9H2v6h4l5 4V5Zm4.54 3.46-1.41 1.41A3 3 0 0 1 15 12a3 3 0 0 1-.87 2.13l1.41 1.41A5 5 0 0 0 17 12a5 5 0 0 0-1.46-3.54Zm2.83-2.83-1.41 1.41A7 7 0 0 1 19 12a7 7 0 0 1-2.04 4.96l1.41 1.41A9 9 0 0 0 21 12a9 9 0 0 0-2.63-6.37Z"/></svg>';
const ICON_MUTE = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M11 5 6 9H2v6h4l5 4V5Zm5.59 7 2.7 2.7-1.41 1.41L15.17 13.4l-2.7 2.7-1.41-1.41L13.76 12l-2.7-2.7 1.41-1.41 2.7 2.7 2.71-2.7 1.41 1.41-2.7 2.7Z"/></svg>';

function readPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(OST_PREFS_KEY));
    if (raw && typeof raw === 'object') return { ...DEFAULT_OST_PREFS, ...raw };
  } catch { /* ignore */ }
  return { ...DEFAULT_OST_PREFS };
}

function writePrefs(p) {
  try { localStorage.setItem(OST_PREFS_KEY, JSON.stringify(p)); } catch { /* private mode */ }
}

function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const s = Math.floor(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/* ---------- engine state ---------- */

let ostData = null;
let loadPromise = null;
let prefs = readPrefs();

const slots = [new Audio(), new Audio()];
slots.forEach((a) => {
  a.preload = 'metadata';
  a.loop = prefs.loop;
});
let activeIdx = 0;
let activeTrackId = null;
let activeScene = '';
let desiredTrackId = null;
let desiredScene = '';
let isPlaying = false;
let userPaused = false;
let needsUnlock = false;
let manualOverride = false;
let pausedByVisibility = false;
let fadeRaf = 0;
let fadeState = null; // { outAudio, inAudio, start, duration }

let boundChapterId = null;
let boundBody = null;
let cueAnchors = []; // [{ p, track, scene, el }]
let scrollDebounce = 0;
let scrollTicking = false;

let dialogEl = null;
let dialogBuilt = false;
let timeRaf = 0;

const activeAudio = () => slots[activeIdx];
const inactiveAudio = () => slots[1 - activeIdx];

export function loadOstData() {
  loadPromise ??= fetch('data/ost.json', { cache: 'no-cache' })
    .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then((data) => {
      ostData = data;
      return data;
    });
  return loadPromise;
}

function trackById(id) {
  return ostData?.tracks?.find((t) => t.id === id) || null;
}

function trackIndexById(id) {
  return ostData?.tracks?.findIndex((t) => t.id === id) ?? -1;
}

export function getOstPrefs() {
  return { ...prefs };
}

export function setOstPrefs(patch) {
  const prev = prefs;
  prefs = { ...prefs, ...patch };
  writePrefs(prefs);

  slots.forEach((a) => { a.loop = Boolean(prefs.loop); });

  if (!fadeState) {
    activeAudio().volume = prefs.enabled ? prefs.volume : 0;
  }

  if (prev.enabled && !prefs.enabled) {
    stopAll();
  } else if (!prev.enabled && prefs.enabled) {
    userPaused = false;
    const targetId = desiredTrackId || activeTrackId || ostData?.homeTrack;
    if (targetId) {
      playTrack(targetId, { scene: desiredScene || activeScene, immediate: false, fromUser: true });
    }
  }

  if (patch.autoSwitch === true && manualOverride) {
    manualOverride = false;
    if (boundChapterId) syncChapterCue(true);
    else if (ostData?.homeTrack) {
      playTrack(ostData.homeTrack, { scene: 'Главная страница', fromUser: true });
    }
  }

  syncUI();
  return getOstPrefs();
}

/* ---------- audio playback & crossfade ---------- */

function cancelFade() {
  if (fadeRaf) {
    cancelAnimationFrame(fadeRaf);
    fadeRaf = 0;
  }
  if (fadeState) {
    fadeState.outAudio.pause();
    fadeState.outAudio.volume = 0;
    fadeState.inAudio.volume = prefs.enabled ? prefs.volume : 0;
    fadeState = null;
  }
}

function stopAll() {
  cancelFade();
  slots.forEach((a) => {
    a.pause();
    a.volume = 0;
  });
  isPlaying = false;
  needsUnlock = false;
  syncUI();
}

function attachUnlockListeners() {
  if (!needsUnlock) return;
  const unlock = () => {
    removeUnlockListeners();
    if (!prefs.enabled || userPaused || !needsUnlock) return;
    needsUnlock = false;
    const id = desiredTrackId || activeTrackId || ostData?.homeTrack;
    if (id) playTrack(id, { scene: desiredScene || activeScene, immediate: true, fromUser: true });
  };
  window._ostUnlock = unlock;
  document.addEventListener('pointerdown', unlock, { once: true, capture: true });
  document.addEventListener('keydown', unlock, { once: true, capture: true });
}

function removeUnlockListeners() {
  if (!window._ostUnlock) return;
  document.removeEventListener('pointerdown', window._ostUnlock, { capture: true });
  document.removeEventListener('keydown', window._ostUnlock, { capture: true });
  window._ostUnlock = null;
}

function updateMediaSession(track) {
  if (!('mediaSession' in navigator) || !track) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: `${track.num} — ${track.title}`,
      artist: 'Kasaneru · Re:Zero Greed IF OST',
      album: activeScene || track.subtitle || 'Kasaneru',
    });
    navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
  } catch { /* ignore */ }
}

function initMediaSessionHandlers() {
  if (!('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.setActionHandler('play', () => togglePlayPause(true));
    navigator.mediaSession.setActionHandler('pause', () => togglePlayPause(false));
    navigator.mediaSession.setActionHandler('previoustrack', () => stepTrack(-1));
    navigator.mediaSession.setActionHandler('nexttrack', () => stepTrack(1));
  } catch { /* ignore */ }
}

export async function playTrack(trackId, { scene = '', immediate = false, notify = false, fromUser = false, manual = false } = {}) {
  if (!ostData) await loadOstData().catch(() => null);
  const track = trackById(trackId);
  if (!track) return;

  desiredTrackId = track.id;
  desiredScene = scene || track.subtitle || '';
  if (manual) manualOverride = true;

  if (!prefs.enabled) {
    activeTrackId = track.id;
    activeScene = desiredScene;
    syncUI();
    return;
  }

  if (userPaused && !fromUser) {
    activeTrackId = track.id;
    activeScene = desiredScene;
    syncUI();
    return;
  }

  if (fromUser) userPaused = false;

  const cur = activeAudio();
  const sameTrack = activeTrackId === track.id && cur.src && cur.src.endsWith(track.file);

  if (sameTrack) {
    activeScene = desiredScene;
    if (cur.paused) {
      cur.volume = prefs.volume;
      try {
        await cur.play();
        isPlaying = true;
        needsUnlock = false;
        removeUnlockListeners();
      } catch {
        isPlaying = false;
        needsUnlock = true;
        attachUnlockListeners();
      }
    }
    updateMediaSession(track);
    syncUI();
    return;
  }

  const wasPlaying = isPlaying && !cur.paused;
  cancelFade();

  const nextSlotIdx = wasPlaying && prefs.crossfade > 0 && !immediate ? 1 - activeIdx : activeIdx;
  const outAudio = slots[activeIdx];
  const inAudio = slots[nextSlotIdx];

  inAudio.loop = Boolean(prefs.loop);
  if (!inAudio.src || !inAudio.src.endsWith(track.file)) {
    inAudio.src = track.file;
    inAudio.currentTime = 0;
  } else {
    inAudio.currentTime = 0;
  }

  const doCrossfade = wasPlaying && prefs.crossfade > 0 && !immediate && nextSlotIdx !== activeIdx;
  inAudio.volume = doCrossfade ? 0 : prefs.volume;

  try {
    await inAudio.play();
    activeIdx = nextSlotIdx;
    activeTrackId = track.id;
    activeScene = desiredScene;
    isPlaying = true;
    needsUnlock = false;
    removeUnlockListeners();

    if (doCrossfade) {
      const duration = prefs.crossfade * 1000;
      const start = performance.now();
      const startOutVol = outAudio.volume;
      fadeState = { outAudio, inAudio, start, duration };

      const step = (now) => {
        if (!fadeState) return;
        const t = Math.min(1, (now - start) / duration);
        // Smooth equal-power-ish curve
        const easeIn = Math.sin(t * Math.PI * 0.5);
        const easeOut = Math.cos(t * Math.PI * 0.5);
        inAudio.volume = Math.min(1, Math.max(0, prefs.volume * easeIn));
        outAudio.volume = Math.min(1, Math.max(0, Math.min(startOutVol, prefs.volume) * easeOut));
        if (t < 1) {
          fadeRaf = requestAnimationFrame(step);
        } else {
          outAudio.pause();
          outAudio.volume = 0;
          inAudio.volume = prefs.enabled ? prefs.volume : 0;
          fadeState = null;
          fadeRaf = 0;
        }
      };
      fadeRaf = requestAnimationFrame(step);
    } else if (outAudio !== inAudio) {
      outAudio.pause();
      outAudio.volume = 0;
    }

    updateMediaSession(track);
    if (notify && prefs.notifyOnChange) {
      showToast(`♪ ${track.num} · ${track.title}`, { duration: 3200 });
    }
  } catch {
    activeTrackId = track.id;
    activeScene = desiredScene;
    isPlaying = false;
    needsUnlock = true;
    attachUnlockListeners();
  }

  syncUI();
}

export function togglePlayPause(forcePlay) {
  if (!prefs.enabled) {
    if (forcePlay === false) return;
    setOstPrefs({ enabled: true });
    return;
  }
  const cur = activeAudio();
  const shouldPlay = typeof forcePlay === 'boolean' ? forcePlay : (cur.paused || !isPlaying);
  if (shouldPlay) {
    userPaused = false;
    const id = desiredTrackId || activeTrackId || ostData?.homeTrack;
    if (id) playTrack(id, { scene: desiredScene || activeScene, immediate: true, fromUser: true });
  } else {
    cancelFade();
    cur.pause();
    isPlaying = false;
    userPaused = true;
    needsUnlock = false;
    removeUnlockListeners();
    updateMediaSession(trackById(activeTrackId));
    syncUI();
  }
}

export function stepTrack(delta) {
  if (!ostData?.tracks?.length) return;
  const list = ostData.tracks;
  const idx = trackIndexById(activeTrackId);
  const nextIdx = idx < 0 ? 0 : (idx + delta + list.length) % list.length;
  const next = list[nextIdx];
  playTrack(next.id, { scene: next.subtitle, fromUser: true, manual: true });
}

// Handle sequential playback when loop is disabled
slots.forEach((audio, idx) => {
  audio.addEventListener('ended', () => {
    if (idx !== activeIdx || prefs.loop || !prefs.enabled) return;
    stepTrack(1);
  });
});

// Pause/resume on tab visibility change
document.addEventListener('visibilitychange', () => {
  if (!prefs.pauseOnHidden) return;
  if (document.hidden) {
    if (isPlaying && !activeAudio().paused) {
      pausedByVisibility = true;
      cancelFade();
      activeAudio().pause();
      isPlaying = false;
      syncUI();
    }
  } else if (pausedByVisibility) {
    pausedByVisibility = false;
    if (prefs.enabled && !userPaused) {
      activeAudio().volume = prefs.volume;
      activeAudio().play().then(() => {
        isPlaying = true;
        syncUI();
      }).catch(() => {
        needsUnlock = true;
        attachUnlockListeners();
        syncUI();
      });
    }
  }
});

// Cross-tab OST preference sync
addEventListener('storage', (e) => {
  if (e.key === OST_PREFS_KEY) {
    const next = readPrefs();
    prefs = next;
    slots.forEach((a) => { a.loop = Boolean(prefs.loop); });
    if (!prefs.enabled) stopAll();
    else if (!fadeState) activeAudio().volume = prefs.volume;
    syncUI();
  }
});

/* ---------- chapter scroll cue binding ---------- */

function resolveCueAnchors(chapterId, bodyEl) {
  const cues = ostData?.cues?.[chapterId] || [];
  if (!cues.length || !bodyEl) return [];
  const blocks = [...bodyEl.querySelectorAll('.p-block[data-p-idx]')];
  return cues.map((cue) => {
    const el = blocks.find((b) => Number(b.dataset.pIdx) >= cue.p) || bodyEl.firstElementChild;
    return { ...cue, el };
  }).filter((c) => c.el);
}

function getActiveCueForScroll() {
  if (!cueAnchors.length) return null;
  const triggerY = Math.max(180, innerHeight * 0.35);
  let active = cueAnchors[0];
  for (const c of cueAnchors) {
    if (c.el.getBoundingClientRect().top <= triggerY) {
      active = c;
    } else {
      break;
    }
  }
  return active;
}

function syncChapterCue(immediate = false) {
  if (!boundChapterId || !cueAnchors.length) return;
  const cue = getActiveCueForScroll();
  if (!cue) return;
  desiredTrackId = cue.track;
  desiredScene = cue.scene || '';

  if (!prefs.autoSwitch || manualOverride) {
    syncUI();
    return;
  }

  if (cue.track !== activeTrackId) {
    playTrack(cue.track, {
      scene: cue.scene,
      immediate,
      notify: !immediate && isPlaying,
    });
  } else if (cue.scene && cue.scene !== activeScene) {
    activeScene = cue.scene;
    syncUI();
  }
}

export async function bindChapterOst(chapterId, bodyEl) {
  await loadOstData().catch(() => null);
  if (!ostData) return;
  boundChapterId = chapterId;
  boundBody = bodyEl;
  manualOverride = false;
  cueAnchors = resolveCueAnchors(chapterId, bodyEl);

  const onScroll = () => {
    if (scrollTicking) return;
    scrollTicking = true;
    requestAnimationFrame(() => {
      scrollTicking = false;
      clearTimeout(scrollDebounce);
      scrollDebounce = setTimeout(() => syncChapterCue(false), 450);
    });
  };

  addEventListener('scroll', onScroll, { passive: true });
  document.addEventListener('prefs:change', () => {
    requestAnimationFrame(() => syncChapterCue(false));
  });

  // Initial cue after scroll restoration settles
  requestAnimationFrame(() => {
    setTimeout(() => {
      const cue = getActiveCueForScroll();
      if (cue) {
        playTrack(cue.track, { scene: cue.scene, immediate: true, notify: false });
      }
    }, 120);
  });
}

export async function bindHomeOst() {
  await loadOstData().catch(() => null);
  if (!ostData?.homeTrack) return;
  const track = trackById(ostData.homeTrack);
  if (track) {
    desiredTrackId = track.id;
    desiredScene = track.subtitle || 'Главная страница';
    if (prefs.enabled) {
      playTrack(track.id, { scene: desiredScene, immediate: true, notify: false });
    } else {
      activeTrackId = track.id;
      activeScene = desiredScene;
      syncUI();
    }
  }
}

/* ---------- UI: header button, dock strip & OST settings dialog ---------- */

function buildDialogMarkup() {
  const tracks = ostData?.tracks || [];
  const volPct = Math.round(prefs.volume * 100);
  return `
    <form method="dialog" class="settings__form ost-form">
      <div class="settings__head">
        <div class="ost-head-title">
          <h2 id="ost-title">Саундтрек · OST</h2>
          <span class="ost-pill" id="ost-mode-pill">Авто</span>
        </div>
        <button class="icon-btn" value="close" aria-label="Закрыть настройки саундтрека"><span aria-hidden="true">×</span></button>
      </div>

      <div class="ost-player" id="ost-player">
        <div class="ost-player__top">
          <div class="ost-eq" id="ost-dialog-eq" aria-hidden="true"><span></span><span></span><span></span></div>
          <div class="ost-player__info">
            <div class="ost-player__title" id="ost-now-title">—</div>
            <div class="ost-player__scene" id="ost-now-scene">Загрузка саундтрека…</div>
          </div>
        </div>

        <div class="ost-progress">
          <span class="ost-time" id="ost-cur-time">0:00</span>
          <input type="range" class="ost-seek" id="ost-seek" min="0" max="100" step="0.1" value="0" aria-label="Перемотка трека">
          <span class="ost-time" id="ost-dur-time">0:00</span>
        </div>

        <div class="ost-controls">
          <button class="ost-ctrl-btn" type="button" id="ost-prev" aria-label="Предыдущий трек" title="Предыдущий трек">${ICON_PREV}</button>
          <button class="ost-ctrl-btn ost-ctrl-btn--main" type="button" id="ost-play-btn" aria-label="Воспроизвести или поставить на паузу">${ICON_PLAY}</button>
          <button class="ost-ctrl-btn" type="button" id="ost-next" aria-label="Следующий трек" title="Следующий трек">${ICON_NEXT}</button>
          <button class="ost-auto-return" type="button" id="ost-return-auto" hidden>Вернуть автосмену</button>
        </div>

        <p class="ost-unlock-hint" id="ost-unlock-hint" hidden>Браузер ждёт нажатия — нажмите «Воспроизвести», чтобы включить музыку.</p>
      </div>

      <div class="ost-settings-group">
        <label class="toggle-row">
          <span>
            <strong>Включить саундтрек</strong>
            <small>Музыкальное сопровождение во время чтения</small>
          </span>
          <input type="checkbox" name="enabled" id="ost-enabled"${prefs.enabled ? ' checked' : ''}>
        </label>

        <div class="range ost-vol-range">
          <label for="ost-volume">
            <span class="ost-vol-icon" id="ost-vol-icon">${prefs.volume > 0 ? ICON_VOL : ICON_MUTE}</span>
            Громкость
          </label>
          <output for="ost-volume" id="ost-volume-out">${volPct}%</output>
          <input type="range" id="ost-volume" name="volume" min="0" max="100" step="1" value="${volPct}">
        </div>

        <fieldset class="seg">
          <legend>Плавный переход (кроссфейд)</legend>
          <div class="seg__row">
            ${CROSSFADES.map(([v, label]) => `
              <label class="seg__opt">
                <input type="radio" name="crossfade" value="${v}"${String(prefs.crossfade) === v ? ' checked' : ''}>
                <span>${label}</span>
              </label>`).join('')}
          </div>
        </fieldset>

        <label class="toggle-row">
          <span>
            <strong>Автосмена по сюжету</strong>
            <small>Подбирает нужный трек для каждой главы и сцены</small>
          </span>
          <input type="checkbox" name="autoSwitch" id="ost-auto"${prefs.autoSwitch ? ' checked' : ''}>
        </label>

        <label class="toggle-row">
          <span>
            <strong>Повтор трека сцены</strong>
            <small>Зацикливает текущий трек, пока вы читаете сцену</small>
          </span>
          <input type="checkbox" name="loop" id="ost-loop"${prefs.loop ? ' checked' : ''}>
        </label>

        <label class="toggle-row">
          <span>
            <strong>Пауза при сворачивании</strong>
            <small>Приостанавливает музыку при переключении вкладки</small>
          </span>
          <input type="checkbox" name="pauseOnHidden" id="ost-hidden-pause"${prefs.pauseOnHidden ? ' checked' : ''}>
        </label>

        <label class="toggle-row">
          <span>
            <strong>Уведомлять о смене трека</strong>
            <small>Короткая подсказка внизу при переходе к новой теме</small>
          </span>
          <input type="checkbox" name="notifyOnChange" id="ost-notify"${prefs.notifyOnChange ? ' checked' : ''}>
        </label>
      </div>

      <details class="ost-tracklist-wrap">
        <summary class="ost-tracklist-toggle">
          <span>Все треки саундтрека</span>
          <span class="ost-tracklist-count">${tracks.length}</span>
        </summary>
        <ol class="ost-tracklist" id="ost-tracklist">
          ${tracks.map((t) => `
            <li>
              <button class="ost-track" type="button" data-track-id="${escapeHTML(t.id)}">
                <span class="ost-track__num">${escapeHTML(t.num)}</span>
                <span class="ost-track__meta">
                  <span class="ost-track__name">${escapeHTML(t.title)}</span>
                  <span class="ost-track__sub">${escapeHTML(t.subtitle || '')}</span>
                </span>
                <span class="ost-track__dur">${formatTime(t.duration)}</span>
              </button>
            </li>`).join('')}
        </ol>
      </details>

      <div class="settings__foot">
        <button class="btn btn--ghost btn--sm" type="button" data-ost-reset>Сбросить</button>
        <button class="btn btn--primary btn--sm" value="close">Готово</button>
      </div>
    </form>`;
}

function wireDialogEvents() {
  if (!dialogEl) return;

  dialogEl.addEventListener('click', (e) => {
    if (e.target === dialogEl) { dialogEl.close(); return; }

    const trackBtn = e.target.closest('[data-track-id]');
    if (trackBtn) {
      const id = trackBtn.dataset.trackId;
      if (!prefs.enabled) setOstPrefs({ enabled: true });
      const t = trackById(id);
      playTrack(id, { scene: t?.subtitle || '', fromUser: true, manual: true });
      return;
    }

    if (e.target.closest('#ost-play-btn')) {
      togglePlayPause();
      return;
    }
    if (e.target.closest('#ost-prev')) {
      if (!prefs.enabled) setOstPrefs({ enabled: true });
      stepTrack(-1);
      return;
    }
    if (e.target.closest('#ost-next')) {
      if (!prefs.enabled) setOstPrefs({ enabled: true });
      stepTrack(1);
      return;
    }
    if (e.target.closest('#ost-return-auto')) {
      manualOverride = false;
      if (!prefs.autoSwitch) setOstPrefs({ autoSwitch: true });
      else if (boundChapterId) syncChapterCue(false);
      else if (ostData?.homeTrack) playTrack(ostData.homeTrack, { scene: 'Главная страница', fromUser: true });
      syncUI();
      return;
    }
    if (e.target.closest('[data-ost-reset]')) {
      manualOverride = false;
      setOstPrefs({ ...DEFAULT_OST_PREFS });
      return;
    }
  });

  dialogEl.addEventListener('input', (e) => {
    const t = e.target;
    if (t.id === 'ost-seek') {
      const cur = activeAudio();
      if (Number.isFinite(cur.duration) && cur.duration > 0) {
        cur.currentTime = (Number(t.value) / 100) * cur.duration;
      }
      return;
    }
    if (!t.name) return;
    if (t.name === 'volume') {
      setOstPrefs({ volume: Math.min(1, Math.max(0, Number(t.value) / 100)) });
    } else if (t.name === 'crossfade') {
      setOstPrefs({ crossfade: Number(t.value) });
    } else if (t.type === 'checkbox') {
      setOstPrefs({ [t.name]: t.checked });
    }
  });
}

function updateProgressLoop() {
  if (!dialogEl?.open) {
    timeRaf = 0;
    return;
  }
  const cur = activeAudio();
  const track = trackById(activeTrackId);
  const dur = Number.isFinite(cur.duration) && cur.duration > 0 ? cur.duration : (track?.duration || 0);
  const now = Number.isFinite(cur.currentTime) ? cur.currentTime : 0;

  const curEl = dialogEl.querySelector('#ost-cur-time');
  const durEl = dialogEl.querySelector('#ost-dur-time');
  const seekEl = dialogEl.querySelector('#ost-seek');
  if (curEl) curEl.textContent = formatTime(now);
  if (durEl) durEl.textContent = formatTime(dur);
  if (seekEl && !seekEl.matches(':active') && dur > 0) {
    seekEl.value = String(((now / dur) * 100).toFixed(2));
  }

  timeRaf = requestAnimationFrame(updateProgressLoop);
}

function syncUI() {
  const track = trackById(activeTrackId) || trackById(desiredTrackId) || ostData?.tracks?.[1] || null;

  // Update header & nav triggers
  document.querySelectorAll('[data-open-ost]').forEach((btn) => {
    btn.classList.toggle('is-playing', isPlaying && prefs.enabled);
    btn.classList.toggle('is-muted', !prefs.enabled);
    btn.classList.toggle('is-waiting', needsUnlock && prefs.enabled);
    const label = !prefs.enabled
      ? 'Саундтрек выключен'
      : isPlaying && track
        ? `Играет: ${track.title}`
        : needsUnlock
          ? 'Саундтрек готов (нажмите, чтобы включить)'
          : 'Саундтрек на паузе';
    btn.title = label;
    btn.setAttribute('aria-label', label);
  });

  // Update floating reader dock OST strip (if present)
  const hudTrack = $('#hud-ost-track');
  const hudToggle = $('#hud-ost-toggle');
  const hudStrip = $('#hud-ost');
  if (hudStrip && hudTrack && hudToggle) {
    hudStrip.classList.toggle('is-playing', isPlaying && prefs.enabled);
    hudStrip.classList.toggle('is-off', !prefs.enabled);
    hudTrack.textContent = track
      ? `${track.num} · ${track.title}`
      : 'Саундтрек';
    hudToggle.innerHTML = isPlaying && prefs.enabled ? ICON_PAUSE : ICON_PLAY;
    hudToggle.setAttribute('aria-label', isPlaying && prefs.enabled ? 'Пауза' : 'Воспроизвести');
  }

  if (!dialogEl || !dialogBuilt) return;

  const titleEl = dialogEl.querySelector('#ost-now-title');
  const sceneEl = dialogEl.querySelector('#ost-now-scene');
  const playBtn = dialogEl.querySelector('#ost-play-btn');
  const eqEl = dialogEl.querySelector('#ost-dialog-eq');
  const pillEl = dialogEl.querySelector('#ost-mode-pill');
  const retAutoBtn = dialogEl.querySelector('#ost-return-auto');
  const unlockHint = dialogEl.querySelector('#ost-unlock-hint');

  if (titleEl) titleEl.textContent = track ? `${track.num} — ${track.title}` : 'Трек не выбран';
  if (sceneEl) {
    sceneEl.textContent = !prefs.enabled
      ? 'Саундтрек выключен'
      : activeScene || track?.subtitle || 'Kasaneru · Greed IF';
  }
  if (playBtn) {
    playBtn.innerHTML = isPlaying && prefs.enabled ? ICON_PAUSE : ICON_PLAY;
    playBtn.classList.toggle('is-playing', isPlaying && prefs.enabled);
  }
  if (eqEl) eqEl.classList.toggle('is-playing', isPlaying && prefs.enabled);

  if (pillEl) {
    if (!prefs.enabled) pillEl.textContent = 'Выкл';
    else if (manualOverride) pillEl.textContent = 'Вручную';
    else if (prefs.autoSwitch) pillEl.textContent = 'Авто по сюжету';
    else pillEl.textContent = 'Ручной режим';
    pillEl.classList.toggle('is-active', prefs.enabled && prefs.autoSwitch && !manualOverride);
  }

  if (retAutoBtn) {
    retAutoBtn.hidden = !(manualOverride && prefs.enabled && boundChapterId);
  }
  if (unlockHint) {
    unlockHint.hidden = !(needsUnlock && prefs.enabled);
  }

  // Sync form controls
  const volPct = Math.round(prefs.volume * 100);
  const volInput = dialogEl.querySelector('#ost-volume');
  const volOut = dialogEl.querySelector('#ost-volume-out');
  const volIcon = dialogEl.querySelector('#ost-vol-icon');
  if (volInput) volInput.value = String(volPct);
  if (volOut) volOut.textContent = `${volPct}%`;
  if (volIcon) volIcon.innerHTML = volPct > 0 && prefs.enabled ? ICON_VOL : ICON_MUTE;

  const checks = [
    ['#ost-enabled', prefs.enabled],
    ['#ost-auto', prefs.autoSwitch],
    ['#ost-loop', prefs.loop],
    ['#ost-hidden-pause', prefs.pauseOnHidden],
    ['#ost-notify', prefs.notifyOnChange],
  ];
  for (const [sel, val] of checks) {
    const el = dialogEl.querySelector(sel);
    if (el) el.checked = Boolean(val);
  }
  dialogEl.querySelectorAll('input[name="crossfade"]').forEach((r) => {
    r.checked = Number(r.value) === Number(prefs.crossfade);
  });

  // Highlight active track in list
  dialogEl.querySelectorAll('.ost-track').forEach((btn) => {
    const active = btn.dataset.trackId === track?.id;
    btn.classList.toggle('is-active', active);
    btn.classList.toggle('is-playing', active && isPlaying && prefs.enabled);
  });
}

export async function initOstUI() {
  initMediaSessionHandlers();
  dialogEl = $('#ost-dialog');

  const openDialog = async () => {
    if (!ostData) await loadOstData().catch(() => null);
    if (dialogEl && !dialogBuilt) {
      dialogEl.innerHTML = buildDialogMarkup();
      wireDialogEvents();
      dialogBuilt = true;
    }
    syncUI();
    if (dialogEl && !dialogEl.open) {
      dialogEl.showModal();
      if (!timeRaf) timeRaf = requestAnimationFrame(updateProgressLoop);
    }
  };

  document.querySelectorAll('[data-open-ost]').forEach((btn) => {
    btn.addEventListener('click', () => {
      // Close mobile menu if open
      const toggle = $('.menu-toggle');
      if (toggle?.getAttribute('aria-expanded') === 'true') {
        toggle.setAttribute('aria-expanded', 'false');
        document.documentElement.classList.remove('menu-open');
      }
      openDialog();
    });
  });

  // Floating dock quick play/pause button
  $('#hud-ost-toggle')?.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePlayPause();
  });
  $('#hud-ost-open')?.addEventListener('click', (e) => {
    e.stopPropagation();
    openDialog();
  });

  // Keyboard shortcut: M to toggle OST play/pause
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.target.closest('input, textarea, select, dialog')) return;
    if (e.key === 'm' || e.key === 'M' || e.key === 'ь' || e.key === 'Ь') {
      e.preventDefault();
      togglePlayPause();
      showToast(isPlaying && prefs.enabled ? '♪ Саундтрек включён' : 'Саундтрек на паузе', { duration: 1800 });
    }
  });

  await loadOstData().catch(() => null);
  syncUI();
}
