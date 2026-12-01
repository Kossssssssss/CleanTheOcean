import { defineConfig } from 'vite';
import { execSync } from 'node:child_process';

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
});
