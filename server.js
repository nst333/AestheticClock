import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { createTimeSource, pollMs } from './ntp.js';

const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/clock.js', ['clock.js', 'text/javascript; charset=utf-8']],
  ['/bodoni-numerals.woff2', ['bodoni-numerals.woff2', 'font/woff2']],
]);

export function makeServer(time) {
  return createServer(async (req, res) => {
    const arrival = performance.now();
    const path = req.url.split('?')[0];
    if (req.method !== 'GET') {
      res.writeHead(405, { Allow: 'GET' }).end();
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (path === '/api/time') {
      const sendAt = performance.now();
      const sample = time.read(sendAt);
      res.writeHead(sample ? 200 : 503, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(sample ? {
        receiveMs: sample.utcMs - (sendAt - arrival),
        transmitMs: sample.utcMs,
        source: sample.source,
        ageMs: sample.ageMs,
        estimated: sample.estimated,
      } : { error: 'time-unavailable' }));
      return;
    }

    const asset = assets.get(path);
    if (!asset) {
      res.writeHead(404).end();
      return;
    }
    try {
      const content = await readFile(new URL(`./public/${asset[0]}`, import.meta.url));
      res.writeHead(200, { 'Content-Type': asset[1], 'Cache-Control': 'no-cache' }).end(content);
    } catch {
      res.writeHead(500).end();
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const time = createTimeSource();
  const server = makeServer(time);
  const host = process.env.CLOCK_HOST || '127.0.0.1';
  const port = Number(process.env.CLOCK_PORT ?? 3000);

  async function synchronize() {
    const available = await time.refresh();
    setTimeout(synchronize, available ? pollMs : 10_000).unref();
  }

  server.listen(port, host, () => {
    console.log(`현지 시각 · http://${host}:${server.address().port}`);
    void synchronize();
  });
}
