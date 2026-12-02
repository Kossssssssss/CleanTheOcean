import { defineConfig, type Plugin } from 'vite';
import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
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

/** Збірка для аналітики й Sentry: хеш коміту, «-dirty», якщо є незакомічені зміни. */
function build(): string {
  try {
    const hash = execSync('git rev-parse --short HEAD').toString().trim();
    const dirty = execSync('git status --porcelain').toString().trim() ? '-dirty' : '';
    return hash + dirty;
  } catch {
    return 'unknown';
  }
}

export default defineConfig({
  // Відносні шляхи — збірку можна заливати на CrazyGames як є
  base: './',
  server: { host: true },
  define: { __BUILD__: JSON.stringify(build()) },
  plugins: [trailerSaver()],
});
