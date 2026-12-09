import assert from 'node:assert/strict';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import test from 'node:test';
import { createTimeSource, maxAgeMs, parseReply, queryNtp } from '../ntp.js';
import { createFormatters, measureHttpsTime, measurePagesDate, measureTime, readTime, skyColors, timeParts } from '../public/clock.js';
import { makeServer } from '../server.js';

const utc = Date.UTC(2026, 11, 9, 3);

function writeTimestamp(buffer, offset, ms) {
  const seconds = Math.floor(ms / 1000);
  buffer.writeUInt32BE((seconds + 2_208_988_800) % 2 ** 32, offset);
  buffer.writeUInt32BE(Math.round((ms - seconds * 1000) * 2 ** 32 / 1000), offset + 4);
}

function reply(nonce, time = utc) {
  const packet = Buffer.alloc(48);
  packet[0] = 0x24;
  packet[1] = 1;
  nonce.copy(packet, 24);
  writeTimestamp(packet, 32, time);
  writeTimestamp(packet, 40, time + 5);
  return packet;
}

test('NTP compensates for network delay and unfolds the 2036 era', () => {
  const nonce = Buffer.from('12345678');
  for (const time of [utc, Date.UTC(2040, 1, 8)]) {
    const sample = parseReply(reply(nonce, time), nonce, 100, 145);
    assert.deepEqual(sample, { utcMs: time + 25, at: 145, latencyMs: 40 });
  }
});

test('rejects invalid, unsynchronized, rate-limited and mismatched replies', () => {
  const nonce = Buffer.from('12345678');
  const packet = reply(nonce);
  assert.throws(() => parseReply(packet.subarray(0, 20), nonce, 0, 20));
  assert.throws(() => parseReply(packet, Buffer.alloc(8), 0, 20));
  assert.throws(() => parseReply(packet, nonce, 0, 1));
  packet[1] = 0;
  assert.throws(() => parseReply(packet, nonce, 0, 20));
  packet[0] = 0xe4;
  packet[1] = 1;
  assert.throws(() => parseReply(packet, nonce, 0, 20));
});

test('reads an actual UDP reply using a loopback NTP server', async (context) => {
  const fake = createSocket('udp4');
  fake.bind(0, '127.0.0.1');
  await once(fake, 'listening');
  context.after(() => fake.close());
  fake.on('message', (message, peer) => {
    const packet = reply(message.subarray(40, 48));
    writeTimestamp(packet, 40, utc);
    fake.send(packet, peer.port, peer.address);
  });
  const sample = await queryNtp({ host: '127.0.0.1', port: fake.address().port });
  assert.ok(sample.utcMs >= utc && sample.utcMs < utc + 750);
});

test('selects the lowest latency sample, limits fallback requests, expires and recovers', async (context) => {
  let at = 0;
  let primaryAvailable = true;
  let fallbackAvailable = true;
  const delays = [50, 10, 20];
  const calls = [];
  const time = createTimeSource({
    now: () => at,
    wait: async () => {},
    query: async ({ host }) => {
      calls.push(host);
      const primary = host === 'time.cloudflare.com';
      if (!(primary ? primaryAvailable : fallbackAvailable)) throw new Error('Network down');
      return { utcMs: utc + at + (delays[calls.length - 1] ?? 0), at, latencyMs: delays[calls.length - 1] ?? 0 };
    },
  });
  assert.equal(time.read(), null);
  const pending = time.refresh();
  assert.equal(time.refresh(), pending);
  assert.equal(await pending, true);
  assert.equal(time.read().utcMs, utc + 10);
  context.mock.method(Date, 'now', () => utc + 10_000_000);
  at = 12_000;
  assert.equal(time.read().utcMs, utc + 12_010);

  primaryAvailable = false;
  await time.refresh();
  assert.equal(time.read().source, 'NIST (UTC)');
  fallbackAvailable = false;
  await time.refresh();
  assert.equal(calls.filter((host) => host === 'time.nist.gov').length, 1);
  assert.equal(time.read().estimated, true);
  at += maxAgeMs;
  assert.equal(time.read(), null);
  assert.equal(await time.refresh(), false);
  primaryAvailable = true;
  assert.equal(await time.refresh(), true);
  assert.equal(time.read().estimated, false);
});

test('the HTTP time endpoint returns no-store samples and uses 503 before sync', async (context) => {
  let sample;
  const server = makeServer({ read: () => sample });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(`${url}/api/time`)).status, 503);
  sample = { utcMs: utc, ageMs: 15, source: 'Test', estimated: false };
  const response = await fetch(`${url}/api/time`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const body = await response.json();
  assert.ok(body.receiveMs <= utc);
  assert.equal(body.transmitMs, utc);
  assert.equal((await fetch(url)).status, 200);
});

test('browser corrects transit time and enforces sample expiry', () => {
  const anchor = measureTime({ receiveMs: utc, transmitMs: utc + 10, source: 'Test', ageMs: 100, estimated: false }, 30, 60);
  assert.equal(readTime(anchor, 80), utc + 40);
  assert.notEqual(readTime(anchor, 60 + maxAgeMs - 111), null);
  assert.equal(readTime(anchor, 60 + maxAgeMs - 110), null);
  assert.equal(measureTime({ receiveMs: 'invalid' }, 30, 60), null);
});

test('Seoul crosses midnight and New York skips an hour at DST', () => {
  const seoul = createFormatters('Asia/Seoul');
  const midnight = Date.UTC(2026, 11, 9, 15);
  assert.equal(timeParts(midnight - 1000, seoul.time).hour, '23');
  assert.equal(timeParts(midnight, seoul.time).hour, '00');
  assert.notEqual(seoul.date.format(midnight - 1000), seoul.date.format(midnight));
  const ny = createFormatters('America/New_York');
  const transition = Date.UTC(2026, 2, 8, 7);
  assert.deepEqual(timeParts(transition - 1000, ny.time),
    { hour: '01', minute: '59', second: '59', offset: 'UTC-05:00' });
  assert.deepEqual(timeParts(transition, ny.time),
    { hour: '03', minute: '00', second: '00', offset: 'UTC-04:00' });
  assert.notDeepEqual(skyColors(13), skyColors(1));
});

test('the two themes have distinct palettes that follow the local hour', () => {
  assert.deepEqual(skyColors(13), skyColors(13, 'pink'));
  assert.notDeepEqual(skyColors(13, 'pink'), skyColors(13, 'original'));
  assert.notDeepEqual(skyColors(13, 'original'), skyColors(1, 'original'));
});

test('the Pages clock reads the HTTPS provider timestamp as UTC', () => {
  const sample = { dateTime: '2026-12-09T03:00:00.1234567', timeZone: 'Etc/UTC' };
  const anchor = measureHttpsTime(sample, 100, 120);
  assert.equal(readTime(anchor, 140), utc + 153);
  assert.equal(measureHttpsTime({ ...sample, timeZone: 'Asia/Seoul' }, 100, 120), null);
  assert.equal(measureHttpsTime({ ...sample, dateTime: '2026-12-09' }, 100, 120), null);
});

test('the Pages HTTP Date fallback is marked as estimated and rejects a missing timestamp', () => {
  const anchor = measurePagesDate('Wed, 09 Dec 2026 03:00:00 GMT', 100, 120);
  assert.equal(readTime(anchor, 140), utc + 530);
  assert.equal(anchor.estimated, true);
  assert.equal(measurePagesDate(null, 100, 120), null);
});
