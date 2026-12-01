// Обгортка над CrazyGames SDK v3. Без SDK (локально чи на іншому хостингу) усе працює через фолбеки.
import { telemetry } from './telemetry';

interface CrazySDK {
  init(): Promise<void>;
  environment: 'local' | 'crazygames' | 'disabled';
  game: {
    gameplayStart(): void;
    gameplayStop(): void;
    loadingStart(): void;
    loadingStop(): void;
    happytime(): void;
  };
  ad: {
    requestAd(
      type: 'midgame' | 'rewarded',
      cb: { adStarted?: () => void; adFinished?: () => void; adError?: (e: unknown) => void },
    ): void;
  };
  user?: {
    /** Мова гравця на CrazyGames, напр. "en-US". */
    systemInfo?: { locale?: string };
  };
  data?: {
    getItem(k: string): string | null;
    setItem(k: string, v: string): void;
    removeItem(k: string): void;
  };
}

declare global {
  interface Window {
    CrazyGames?: { SDK: CrazySDK };
  }
}

const MIDGAME_GAP = 150_000;

let sdk: CrazySDK | null = null;
let playing = false;
let adPause: (paused: boolean) => void = () => {};
let lastMidgame = performance.now();

function requestAd(type: 'midgame' | 'rewarded', place: string): Promise<boolean> {
  return showAd(type).then((ok) => {
    telemetry.track('ad', { type, place, ok });
    return ok;
  });
}

function showAd(type: 'midgame' | 'rewarded'): Promise<boolean> {
  if (!sdk) {
    // У dev імітуємо успішну рекламу, щоб перевіряти флоу
    if (type === 'rewarded' && import.meta.env.DEV) return new Promise((r) => setTimeout(() => r(true), 400));
    return Promise.resolve(false);
  }
  const s = sdk;
  return new Promise((resolve) => {
    const wasPlaying = playing;
    let done = false;
    const end = (ok: boolean) => {
      if (done) return;
      done = true;
      adPause(false);
      if (wasPlaying) platform.gameplay(true);
      resolve(ok);
    };
    try {
      s.ad.requestAd(type, {
        adStarted: () => {
          platform.gameplay(false);
          adPause(true);
        },
        adFinished: () => end(true),
        adError: () => end(false),
      });
    } catch {
      end(false);
    }
  });
}

export const platform = {
  async init(): Promise<void> {
    const s = window.CrazyGames?.SDK;
    if (!s) return;
    try {
      await Promise.race([s.init(), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 4000))]);
      if (s.environment !== 'disabled') sdk = s;
    } catch {
      sdk = null;
    }
  },

  /**
   * Мова гравця з CrazyGames (systemInfo.locale, напр. "pt-BR"); без SDK — null. Читати після init().
   * Лише на самому CrazyGames: локально (localhost) SDK віддає демо-дані з завжди "en-US" — тоді вирішує мова браузера.
   */
  locale(): string | null {
    if (sdk?.environment !== 'crazygames') return null;
    try {
      return sdk.user?.systemInfo?.locale ?? null;
    } catch {
      return null;
    }
  },

  /** Де запущено: crazygames (зокрема їхній QA/preview — local) чи будь-який інший хостинг. */
  get env(): string {
    return sdk ? (sdk.environment === 'crazygames' ? 'crazygames' : 'cg-local') : 'web';
  },

  onAdPause(fn: (paused: boolean) => void): void {
    adPause = fn;
  },

  loadingStart(): void {
    sdk?.game.loadingStart();
  },
  loadingStop(): void {
    sdk?.game.loadingStop();
  },

  gameplay(on: boolean): void {
    if (on === playing) return;
    playing = on;
    if (!sdk) return;
    if (on) sdk.game.gameplayStart();
    else sdk.game.gameplayStop();
  },

  happytime(): void {
    sdk?.game.happytime();
  },

  get rewardedAvailable(): boolean {
    return !!sdk || import.meta.env.DEV;
  },

  /** `place` — де показали (для аналітики): faint, upgrade… */
  rewarded(place: string): Promise<boolean> {
    return requestAd('rewarded', place);
  },

  /** Звичайна реклама в природних паузах, не частіше ніж раз на 2.5 хв. */
  midgame(place: string): Promise<void> {
    const now = performance.now();
    if (!sdk || now - lastMidgame < MIDGAME_GAP) return Promise.resolve();
    lastMidgame = now;
    return requestAd('midgame', place).then(() => undefined);
  },

  getItem(k: string): string | null {
    try {
      return sdk?.data ? sdk.data.getItem(k) : localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  setItem(k: string, v: string): void {
    try {
      if (sdk?.data) sdk.data.setItem(k, v);
      else localStorage.setItem(k, v);
    } catch {
      /* сховище недоступне — граємо без збережень */
    }
  },
  removeItem(k: string): void {
    try {
      if (sdk?.data) sdk.data.removeItem(k);
      else localStorage.removeItem(k);
    } catch {
      /* ignore */
    }
  },
};
