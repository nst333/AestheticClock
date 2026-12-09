export const maxAgeMs = 15 * 60_000;

export function measureTime(sample, sentAt, receivedAt) {
  const { receiveMs, transmitMs, source, ageMs, estimated } = sample;
  const delay = receivedAt - sentAt - (transmitMs - receiveMs);
  if (![receiveMs, transmitMs, ageMs, delay].every(Number.isFinite) ||
      transmitMs < receiveMs || ageMs < 0 || delay < -1 || delay > 2500 ||
      typeof source !== 'string' || typeof estimated !== 'boolean') return null;

  const oneWay = Math.max(0, delay) / 2;
  return { utcMs: transmitMs + oneWay, at: receivedAt, ageMs: ageMs + oneWay, delay, estimated };
}

export function readTime(anchor, now) {
  if (!anchor || anchor.ageMs + now - anchor.at >= maxAgeMs) return null;
  return anchor.utcMs + now - anchor.at;
}

export function measureHttpsTime(sample, sentAt, receivedAt) {
  if (sample.timeZone !== 'Etc/UTC' || typeof sample.dateTime !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?$/.test(sample.dateTime)) return null;
  const utcMs = Date.parse(`${sample.dateTime}Z`);
  return measureTime({
    receiveMs: utcMs, transmitMs: utcMs, source: 'TimeAPI.io', ageMs: 0, estimated: false,
  }, sentAt, receivedAt);
}

export function measurePagesDate(header, sentAt, receivedAt) {
  const utcMs = Date.parse(header);
  return measureTime({
    // The HTTP Date header has one-second resolution. Use the middle of that second.
    receiveMs: utcMs + 500, transmitMs: utcMs + 500, source: 'GitHub Pages', ageMs: 0, estimated: true,
  }, sentAt, receivedAt);
}

export function createFormatters(timeZone) {
  return {
    time: new Intl.DateTimeFormat('en-GB', {
      timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
      timeZoneName: 'longOffset',
    }),
    date: new Intl.DateTimeFormat('ko-KR', {
      timeZone, year: 'numeric', month: 'long', day: 'numeric', weekday: 'long',
    }),
  };
}

export function timeParts(utcMs, formatter) {
  const parts = Object.fromEntries(formatter.formatToParts(utcMs).map(({ type, value }) => [type, value]));
  return {
    hour: parts.hour,
    minute: parts.minute,
    second: parts.second,
    offset: parts.timeZoneName === 'GMT' ? 'UTC+00:00' : parts.timeZoneName.replace('GMT', 'UTC'),
  };
}

// Zenith, upper air, haze, reflected light, and water.
const pinkSky = [
  [0,  'cdb9d3', 'dec8df', 'edccdf', 'fff0f3', 'd9b6cf'],
  [4,  'd3c0d9', 'e5c9e1', 'f1cfe3', 'fff3f7', 'e2bcd4'],
  [6,  'e8ccde', 'f5cede', 'ffd2dc', 'fff0e6', 'efb9d1'],
  [10, 'f1d3e0', 'f8dbe6', 'facbdc', 'fff5ee', 'ebb9cf'],
  [14, 'eed1df', 'f7d5e2', 'f8c6d8', 'fff3ed', 'e8b6cd'],
  [18, 'd9bcda', 'e8c0d9', 'f6bdce', 'ffe6e1', 'dbaec9'],
  [21, 'd2bdd9', 'ddc1df', 'edc5dd', 'ffedf3', 'd5b3ce'],
  [24, 'cdb9d3', 'dec8df', 'edccdf', 'fff0f3', 'd9b6cf'],
];

const originalSky = [
  [0,  '070b16', '111c33', '3b4865', 'c0ccd9', '0b1222'],
  [4,  '0a101f', '192840', '58617b', 'c7bfcb', '0f1626'],
  [6,  '1b263d', '46546b', '865c51', 'ffc890', '1e2434'],
  [10, '263b52', '577084', '817663', 'ffe4af', '263b49'],
  [14, '293c52', '547082', '837562', 'ffdfa6', '233749'],
  [18, '1d2036', '3d415d', '865146', 'ffc18b', '222337'],
  [21, '0a0d1a', '20253d', '655775', 'dfb3bc', '111625'],
  [24, '070b16', '111c33', '3b4865', 'c0ccd9', '0b1222'],
];

export function skyColors(hour, theme = 'pink') {
  const skyStops = theme === 'original' ? originalSky : pinkSky;
  const next = skyStops.findIndex(([time]) => time > hour);
  const [start, ...from] = skyStops[next - 1];
  const [end, ...to] = skyStops[next];
  const ratio = (hour - start) / (end - start);
  return from.map((hex, index) => [0, 2, 4].map((startChannel) => {
    const a = parseInt(hex.slice(startChannel, startChannel + 2), 16);
    const b = parseInt(to[index].slice(startChannel, startChannel + 2), 16);
    return Math.round(a + (b - a) * ratio);
  }).join(' '));
}
