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
    /** Налаштування порталу: muteAudio — гравець вимкнув звук на самому CrazyGames. */
    settings?: { muteAudio?: boolean };
    addSettingsChangeListener?(fn: (s: { muteAudio?: boolean }) => void): void;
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
/** Реклама вимкнена: на Basic Launch CrazyGames її не показує. Увімкнути — true (кнопки за рекламу з'являться самі). */
const ADS = false;
/** Скільки чекати init() SDK, перш ніж запускати гру без нього (далі SDK може підхопитись пізніше). */
const INIT_TIMEOUT = 10_000;
/** Реклама не почалась за цей час (ні adStarted, ні adError) — вважаємо, що її не буде, і йдемо далі. */
const AD_START_TIMEOUT = 8_000;

let sdk: CrazySDK | null = null;
/** Остання happytime() і мінімальна перерва між ними, мс (SDK пропускає частіші). */
let lastHappy = -1e9;
const HAPPY_GAP = 1_100;
/** Збереження в data-модулі SDK: лише якщо SDK готовий одразу на старті, інакше вся сесія — у localStorage. */
let useData = false;
/** Гра йде (за станом гри) / іде завантаження / що востаннє повідомили SDK. */
let playing = false;
let loading = false;
let sentPlaying = false;
let adPause: (paused: boolean) => void = () => {};
let muteCb: ((muted: boolean) => void) | null = null;

/** Передати поточне «звук вимкнено на порталі» й стежити за змінами. */
function watchMute(s: CrazySDK): void {
  if (!muteCb) return;
  const cb = muteCb;
  try {
    cb(!!s.game.settings?.muteAudio);
    s.game.addSettingsChangeListener?.((v) => cb(!!v.muteAudio));
  } catch {
    // Старий SDK без налаштувань — керує лише перемикач у грі
  }
}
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
    let resolved = false;
    let inAd = false;
    let wasPlaying = false;
    const settle = (ok: boolean) => {
      if (resolved) return;
      resolved = true;
      resolve(ok);
    };
    const end = (ok: boolean) => {
      clearTimeout(timer);
      if (inAd) {
        inAd = false;
        adPause(false);
        if (wasPlaying) platform.gameplay(true);
      }
      settle(ok);
    };
    // SDK не відповів зовсім — не чекаємо вічно (інакше, напр., переїзд між морями зависне на завантаженні)
    const timer = setTimeout(() => settle(false), AD_START_TIMEOUT);
    try {
      s.ad.requestAd(type, {
        adStarted: () => {
          // Може прийти й після таймауту — тоді все одно ставимо гру на паузу до кінця реклами
          clearTimeout(timer);
          if (inAd) return;
          inAd = true;
          wasPlaying = playing;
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

/** Повідомити SDK про гру: gameplayStart лише поза завантаженням (після loadingStop). */
function syncGameplay(): void {
  if (!sdk) return;
  const want = playing && !loading;
  if (want === sentPlaying) return;
  sentPlaying = want;
  if (want) sdk.game.gameplayStart();
  else sdk.game.gameplayStop();
}

export const platform = {
  async init(): Promise<void> {
    const s = window.CrazyGames?.SDK;
    if (!s) return;
    const ready = s.init().then(
      () => s.environment !== 'disabled',
      () => false,
    );
    const ok = await Promise.race([ready, new Promise<false>((r) => setTimeout(() => r(false), INIT_TIMEOUT))]);
    if (ok) {
      sdk = s;
      useData = true;
      watchMute(s);
      return;
    }
    // Не встиг: граємо без SDK, але реклама й події gameplay запрацюють, щойно він підніметься.
    // Збереження цієї сесії лишаються в localStorage — щоб не затерти справжній прогрес у data-модулі.
    void ready.then((late) => {
      if (!late || sdk) return;
      sdk = s;
      watchMute(s);
      if (loading) s.game.loadingStart();
      syncGameplay();
    });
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

  /** Звук вимкнено на самому CrazyGames (muteAudio) — має пріоритет над перемикачем у грі. */
  onPortalMute(fn: (muted: boolean) => void): void {
    muteCb = fn;
    if (sdk) watchMute(sdk);
  },

  loadingStart(): void {
    if (loading) return;
    loading = true;
    syncGameplay();
    sdk?.game.loadingStart();
  },
  loadingStop(): void {
    if (!loading) return;
    loading = false;
    sdk?.game.loadingStop();
    syncGameplay();
  },

  gameplay(on: boolean): void {
    playing = on;
    syncGameplay();
  },

  /** Радісна мить для CrazyGames. Кілька за раз (останню зону очищено й усе море — в одному кадрі) — одна:
   *  частіше ніж раз на секунду SDK їх відкидає з помилкою в консолі. */
  happytime(): void {
    const now = performance.now();
    if (now - lastHappy < HAPPY_GAP) return;
    lastHappy = now;
    sdk?.game.happytime();
  },

  get rewardedAvailable(): boolean {
    return ADS && (!!sdk || import.meta.env.DEV);
  },

  /** `place` — де показали (для аналітики): faint, upgrade… */
  rewarded(place: string): Promise<boolean> {
    return ADS ? requestAd('rewarded', place) : Promise.resolve(false);
  },

  /** Звичайна реклама в природних паузах, не частіше ніж раз на 2.5 хв. */
  midgame(place: string): Promise<void> {
    const now = performance.now();
    if (!ADS || !sdk || now - lastMidgame < MIDGAME_GAP) return Promise.resolve();
    lastMidgame = now;
    return requestAd('midgame', place).then(() => undefined);
  },

  getItem(k: string): string | null {
    try {
      // У data-модулі нічого нема — можливо, минула сесія писала в localStorage (SDK тоді не встиг)
      if (useData && sdk?.data) return sdk.data.getItem(k) ?? localStorage.getItem(k);
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  setItem(k: string, v: string): void {
    try {
      if (useData && sdk?.data) sdk.data.setItem(k, v);
      else localStorage.setItem(k, v);
    } catch {
      /* сховище недоступне — граємо без збережень */
    }
  },
  removeItem(k: string): void {
    try {
      // З обох місць: інакше getItem після скидання підхопить стару копію з localStorage
      if (useData && sdk?.data) sdk.data.removeItem(k);
      localStorage.removeItem(k);
    } catch {
      /* ignore */
    }
  },
};
