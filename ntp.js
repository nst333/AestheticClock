import { randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { performance } from 'node:perf_hooks';
import { setTimeout as pause } from 'node:timers/promises';

const eraSeconds = 2 ** 32;
const ntpEpoch = 2_208_988_800;
const eraPivot = 3_786_825_600; // 2020-01-01, independent of the host clock.
export const maxAgeMs = 15 * 60_000;
export const pollMs = 120_000;

const cloudflare = { name: 'Cloudflare NTP', host: 'time.cloudflare.com' };
const nist = { name: 'NIST (UTC)', host: 'time.nist.gov' };

function timestamp(packet, offset) {
  const seconds = packet.readUInt32BE(offset);
  const fraction = packet.readUInt32BE(offset + 4);
  if (seconds === 0 && fraction === 0) throw new Error('Missing NTP timestamp');
  const unfolded = seconds < eraPivot ? seconds + eraSeconds : seconds;
  return (unfolded - ntpEpoch) * 1000 + fraction * (1000 / eraSeconds);
}

export function parseReply(packet, nonce, sentAt, receivedAt) {
  if (packet.length < 48 || !packet.subarray(24, 32).equals(nonce)) {
    throw new Error('Invalid NTP reply');
  }
  const flags = packet[0];
  const version = (flags >> 3) & 7;
  const stratum = packet[1];
  if (flags >> 6 === 3 || (version !== 3 && version !== 4) ||
      (flags & 7) !== 4 || stratum < 1 || stratum > 15) {
    throw new Error('Time source is unavailable');
  }

  const receiveMs = timestamp(packet, 32);
  const transmitMs = timestamp(packet, 40);
  const processingMs = transmitMs - receiveMs;
  const roundTripMs = receivedAt - sentAt - processingMs;
  if (processingMs < 0 || roundTripMs < -1 || roundTripMs > 1500) {
    throw new Error('Inconsistent NTP timestamps');
  }
  const latencyMs = Math.max(0, roundTripMs);
  return { utcMs: transmitMs + latencyMs / 2, at: receivedAt, latencyMs };
}

export function queryNtp({ host, port = 123, family = 'udp4' }) {
  const request = Buffer.alloc(48);
  const nonce = randomBytes(8);
  request[0] = 0x23;
  nonce.copy(request, 40);

  return new Promise((resolve, reject) => {
    const socket = createSocket(family);
    let sentAt;
    let finished = false;
    const timeout = setTimeout(() => finish(new Error('NTP request timed out')), 1500);
    function finish(error, reply) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      socket.close();
      if (error) reject(error);
      else resolve(reply);
    }
    socket.on('error', finish);
    socket.once('message', (packet) => {
      const receivedAt = performance.now();
      try {
        finish(null, parseReply(packet, nonce, sentAt, receivedAt));
      } catch (error) {
        finish(error);
      }
    });
    socket.connect(port, host, (error) => {
      if (finished || error) {
        if (error) finish(error);
        return;
      }
      sentAt = performance.now();
      socket.send(request, (sendError) => {
        if (sendError) finish(sendError);
      });
    });
  });
}

export function createTimeSource({ query = queryNtp, now = () => performance.now(), wait = pause } = {}) {
  let anchor;
  let lastNistAt = -Infinity;
  let degraded = false;
  let pending;

  async function sample(provider) {
    try {
      return { ...await query(provider), source: provider.name };
    } catch {
      return null;
    }
  }

  async function refresh() {
    let best = await sample(cloudflare);
    if (best) {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await wait(300);
        const candidate = await sample(cloudflare);
        if (candidate && candidate.latencyMs < best.latencyMs) best = candidate;
      }
    } else if (now() - lastNistAt >= 4000) {
      lastNistAt = now();
      best = await sample(nist);
    }
    degraded = !best;
    if (best) anchor = best;
    return Boolean(best);
  }

  return {
    refresh() {
      pending ??= refresh().finally(() => { pending = undefined; });
      return pending;
    },
    read(at = now()) {
      if (!anchor) return null;
      const ageMs = Math.max(0, at - anchor.at);
      if (ageMs >= maxAgeMs) return null;
      return {
        utcMs: anchor.utcMs + at - anchor.at,
        ageMs,
        source: anchor.source,
        estimated: degraded || ageMs >= pollMs + 5000,
      };
    },
  };
}
