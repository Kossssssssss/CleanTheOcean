import { defineConfig, type Plugin } from 'vite';
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Лише dev: трейлер для CrazyGames (src/trailer.ts) пише сюди кадри-знімки (.shots/<name>.jpg)
 * і готові відео (art/crazygames/video-WxH.mp4).
 */
function trailerSaver(): Plugin {
  const saveTo = (route: string, ok: RegExp, file: (name: string) => string) => (server: { middlewares: { use: Function } }) =>
    server.middlewares.use(route, (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => {
      const name = new URL(req.url ?? '', 'http://x').searchParams.get('name') ?? '';
      if (req.method !== 'POST' || !ok.test(name)) {
        res.statusCode = 400;
        res.end('bad request');
        return;
      }
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const path = file(name);
        mkdirSync(resolve(path, '..'), { recursive: true });
        writeFileSync(path, Buffer.concat(chunks));
        res.end('ok');
      });
    });
  const root = import.meta.dirname;
  return {
    name: 'trailer-saver',
    apply: 'serve',
    configureServer(server) {
      saveTo('/__save-shot', /^[\w-]+$/, (n) => resolve(root, '.shots', n + '.jpg'))(server);
      saveTo('/__save-video', /^video-\d+x\d+$/, (n) => resolve(root, 'art/crazygames', n + '.mp4'))(server);
    },
  };
}

/**
 * Збірка для аналітики й Sentry: версія з package.json і хеш коміту (0.1.0-a2748df), «-dirty», якщо є незакомічені зміни.
 * Нова версія — підняти "version" у package.json: у звіті /report її видно окремим рядком.
 */
function build(): string {
  const { version } = JSON.parse(readFileSync(resolve(import.meta.dirname, 'package.json'), 'utf8')) as { version: string };
  try {
    const hash = execSync('git rev-parse --short HEAD').toString().trim();
    const dirty = execSync('git status --porcelain').toString().trim() ? '-dirty' : '';
    return `${version}-${hash}${dirty}`;
  } catch {
    return `${version}-unknown`;
  }
}

/** Куди йде аналітика (як у src/telemetry.ts). */
const ANALYTICS_URL = 'https://clean-the-ocean.kosmo-shrooms.workers.dev/api/e';

/**
 * Лише збірка: подія boot одразу при відкритті сторінки — ще до SDK CrazyGames і бандла гри, щоб бачити,
 * скільки відкрили гру проти скількох дійшли до першого кадру (ready). Той самий формат пачки, що в telemetry.ts;
 * платформу вгадуємо з домену (SDK ще немає). З ?debug / ?noanalytics нічого не відправляє.
 */
function bootBeacon(ver: string): Plugin {
  let url = ANALYTICS_URL;
  return {
    name: 'boot-beacon',
    apply: 'build',
    configResolved(c) {
      url = c.env.VITE_ANALYTICS_URL || url;
    },
    transformIndexHtml: () => [
      {
        tag: 'script',
        injectTo: 'head-prepend',
        children:
          `(function(){try{if(/[?&](debug|noanalytics)(=|&|$)/.test(location.search))return;` +
          `var u=${JSON.stringify(url)},c=navigator.connection,b=JSON.stringify({v:${JSON.stringify(ver)},` +
          `p:/crazygames/.test(location.hostname)?'crazygames':'web',d:matchMedia('(pointer: coarse)').matches?'touch':'pc',` +
          `e:[['boot',0,null,null,{w:innerWidth,h:innerHeight,net:c&&c.effectiveType||null}]]});` +
          `navigator.sendBeacon&&navigator.sendBeacon(u,new Blob([b],{type:'text/plain'}))||` +
          `fetch(u,{method:'POST',body:b,keepalive:true,headers:{'Content-Type':'text/plain'}}).catch(function(){})}catch(e){}})()`,
      },
    ],
  };
}

const BUILD = build();

export default defineConfig({
  // Відносні шляхи — збірку можна заливати на CrazyGames як є
  base: './',
  server: { host: true },
  define: { __BUILD__: JSON.stringify(BUILD) },
  plugins: [trailerSaver(), bootBeacon(BUILD)],
});
