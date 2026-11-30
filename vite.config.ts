import { defineConfig } from 'vite';

export default defineConfig({
  // Відносні шляхи — збірку можна заливати на CrazyGames як є
  base: './',
  server: { host: true },
});
