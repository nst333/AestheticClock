import { createFormatters, measureHttpsTime, measurePagesDate, measureTime, readTime, skyColors, timeParts } from './clock.js';

const byId = (id) => document.getElementById(id);
const clock = byId('clock');
const hours = byId('hours');
const minutes = byId('minutes');
const date = byId('date');
const offset = byId('offset');
const marker = byId('second-marker');
const secondsReading = byId('seconds-reading');
const sync = byId('sync');
const status = byId('status');
const landscape = document.querySelector('.landscape');
const themeSelect = byId('theme');
const themeColor = document.querySelector('meta[name="theme-color"]');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const githubPages = location.hostname.endsWith('.github.io');
const timeEndpoint = githubPages ? 'https://timeapi.io/api/Time/current/zone?timeZone=Etc%2FUTC' : './api/time';

const cities = new Map([
  ['Asia/Seoul', '서울'], ['Asia/Tokyo', '도쿄'], ['Asia/Shanghai', '상하이'],
  ['Asia/Singapore', '싱가포르'], ['Europe/Paris', '파리'], ['Europe/London', '런던'],
  ['America/New_York', '뉴욕'], ['America/Los_Angeles', '로스앤젤레스'],
  ['Australia/Sydney', '시드니'], ['UTC', '협정 세계시'],
]);
const availableZones = [...new Set([...cities.keys(), ...(Intl.supportedValuesOf?.('timeZone') ?? [])])];
const zoneSearch = byId('zone-search');
const zonePicker = byId('zone-picker');
const results = byId('zone-results');
const zoneLabel = (id) => cities.get(id) ?? id.split('/').at(-1).replaceAll('_', ' ');

let selectedZone = 'auto';
try {
  const saved = localStorage.getItem('clock-time-zone');
  if (availableZones.includes(saved)) selectedZone = saved;
  if (localStorage.getItem('clock-theme') === 'original') themeSelect.value = 'original';
} catch {
  // The clock also works with storage disabled.
}

let formatters;
let shownSecond;
let shownMinute;
let anchor;
let lastAttemptFailed = false;
let pending;
let retryTimer;
let frame;
let started = false;

function applyTheme() {
  const theme = themeSelect.value;
  document.documentElement.dataset.theme = theme;
  themeColor.content = theme === 'original' ? '#0a0f1b' : '#eed1df';
  shownSecond = undefined;
  shownMinute = undefined;
  landscape.removeAttribute('style');
}

themeSelect.addEventListener('change', () => {
  applyTheme();
  render(performance.now());
  try {
    localStorage.setItem('clock-theme', themeSelect.value);
  } catch {
    // The theme remains active for this visit.
  }
});
applyTheme();

byId('ticks').replaceChildren(...Array.from({ length: 61 }, () => document.createElement('i')));

function applyZone() {
  const zone = selectedZone === 'auto'
    ? Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
    : selectedZone;
  formatters = createFormatters(zone);
  byId('zone-toggle-text').textContent = zoneLabel(zone);
  shownSecond = undefined;
  shownMinute = undefined;
}

function renderZones() {
  const search = zoneSearch.value.trim().toLowerCase().replaceAll('_', ' ');
  const options = search
    ? availableZones.filter((id) => `${zoneLabel(id)} ${id.replaceAll('_', ' ')}`.toLowerCase().includes(search))
    : ['auto', ...cities.keys()];
  if (search && '내 시간대 자동 감지'.includes(search)) options.unshift('auto');

  const rows = options.map((id) => {
    const li = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = id === 'auto' ? '내 시간대 자동 감지' : zoneLabel(id);
    if (id !== 'auto' && !cities.has(id)) button.textContent = id.replaceAll('_', ' ');
    button.setAttribute('aria-pressed', String(id === selectedZone));
    button.addEventListener('click', () => {
      selectedZone = id;
      try {
        localStorage.setItem('clock-time-zone', id);
      } catch {
        // The setting remains active for this visit.
      }
      applyZone();
      zonePicker.hidePopover();
    });
    li.append(button);
    return li;
  });
  if (rows.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'no-results';
    empty.textContent = '일치하는 시간대가 없습니다.';
    rows.push(empty);
  }
  results.replaceChildren(...rows);
}

zoneSearch.addEventListener('input', renderZones);
zonePicker.addEventListener('beforetoggle', (event) => {
  if (event.newState === 'open') {
    zoneSearch.value = '';
    renderZones();
  }
});
applyZone();

const fullscreen = byId('fullscreen');
if (document.fullscreenEnabled) {
  fullscreen.hidden = false;
  fullscreen.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      byId('message').textContent = '이 환경에서는 전체 화면을 열 수 없습니다.';
    }
  });
  document.addEventListener('fullscreenchange', () => {
    const label = document.fullscreenElement ? '전체 화면 종료' : '전체 화면';
    fullscreen.setAttribute('aria-label', label);
    fullscreen.title = label;
  });
}

function setStatus(state) {
  if (state !== sync.dataset.state) {
    sync.dataset.state = state;
    status.textContent = {
      loading: '시각 동기화 중',
      live: '외부 시각 동기화됨',
      estimated: '추정 시각',
      unavailable: '동기화 대기',
    }[state];
    sync.setAttribute('aria-label', `${status.textContent}. 시각 다시 동기화`);
    byId('sync-announcement').textContent = status.textContent;
  }
}

function render(now) {
  const utcMs = readTime(anchor, now);
  if (utcMs === null) {
    if (!marker.hidden) {
      marker.hidden = true;
      hours.textContent = '––';
      minutes.textContent = '––';
      secondsReading.textContent = '';
      date.textContent = '';
      offset.textContent = '';
      clock.removeAttribute('datetime');
      shownSecond = undefined;
      shownMinute = undefined;
    }
    const waiting = started && (!pending || lastAttemptFailed || anchor);
    const state = waiting ? 'unavailable' : 'loading';
    if (state !== sync.dataset.state) clock.setAttribute('aria-label', waiting ? '동기화 대기' : '시각 동기화 중');
    setStatus(state);
    return;
  }

  const second = Math.floor(utcMs / 1000);
  if (second !== shownSecond) {
    shownSecond = second;
    const parts = timeParts(utcMs, formatters.time);
    if (hours.textContent !== parts.hour) hours.textContent = parts.hour;
    if (minutes.textContent !== parts.minute) minutes.textContent = parts.minute;
    secondsReading.textContent = `${parts.second}초`;
    clock.setAttribute('aria-label', `${parts.hour}시 ${parts.minute}분 ${parts.second}초`);
    clock.setAttribute('datetime', new Date(utcMs).toISOString());

    const minute = Math.floor(utcMs / 60_000);
    if (minute !== shownMinute) {
      shownMinute = minute;
      date.textContent = formatters.date.format(utcMs);
      offset.textContent = parts.offset;
      const colors = skyColors(Number(parts.hour) + Number(parts.minute) / 60, themeSelect.value);
      ['--zenith', '--sky', '--haze', '--light', '--water'].forEach((name, index) => {
        landscape.style.setProperty(name, colors[index]);
      });
    }
  }

  const position = reducedMotion.matches ? second % 60 : (utcMs / 1000) % 60;
  marker.style.setProperty('--second', `${position / .6}%`);
  marker.hidden = false;
  setStatus(anchor.estimated || lastAttemptFailed || now - anchor.at > 125_000 ? 'estimated' : 'live');
}

function tick() {
  render(performance.now());
  frame = requestAnimationFrame(tick);
}

async function requestTime() {
  const sentAt = performance.now();
  try {
    const response = await fetch(timeEndpoint, { cache: 'no-store', signal: AbortSignal.timeout(2800) });
    if (!response.ok) return null;
    const body = await response.text();
    const receivedAt = performance.now();
    const measure = githubPages ? measureHttpsTime : measureTime;
    return measure(JSON.parse(body), sentAt, receivedAt);
  } catch {
    return null;
  }
}

async function requestPagesDate() {
  const url = new URL(location.pathname, location.origin);
  url.searchParams.set('clock', crypto.randomUUID());
  const sentAt = performance.now();
  try {
    const response = await fetch(url, {
      method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(2800),
    });
    if (!response.ok) return null;
    return measurePagesDate(response.headers.get('Date'), sentAt, performance.now());
  } catch {
    return null;
  }
}

async function collectSamples() {
  let best = await requestTime();
  if (best) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const candidate = await requestTime();
      if (candidate && candidate.delay < best.delay) best = candidate;
    }
  }
  return best ?? (githubPages ? await requestPagesDate() : null);
}

function synchronize() {
  if (pending) return pending;
  clearTimeout(retryTimer);
  started = true;
  sync.setAttribute('aria-busy', 'true');
  pending = collectSamples().then((sample) => {
    lastAttemptFailed = !sample || sample.estimated;
    // Keep a fresh high-resolution anchor when Pages can only supply whole seconds.
    const keepAnchor = githubPages && sample?.estimated && !anchor?.estimated &&
      readTime(anchor, performance.now()) !== null;
    if (sample && !keepAnchor) anchor = sample;
    const retryIn = sample && !sample.estimated ? 120_000 : 8000;
    retryTimer = setTimeout(synchronize, githubPages && sample?.estimated ? 30_000 : retryIn);
  }).finally(() => {
    pending = undefined;
    sync.removeAttribute('aria-busy');
    render(performance.now());
  });
  return pending;
}

sync.addEventListener('click', () => { void synchronize(); });
document.addEventListener('visibilitychange', () => {
  cancelAnimationFrame(frame);
  if (!document.hidden) {
    if (selectedZone === 'auto') applyZone();
    void synchronize();
    tick();
  }
});
window.addEventListener('online', synchronize);
window.addEventListener('pageshow', (event) => {
  if (event.persisted) void synchronize();
});
void synchronize();
tick();
