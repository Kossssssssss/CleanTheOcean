import '@fontsource-variable/nunito';
import './style.css';
import * as THREE from 'three';
import {
  WORLD,
  UPGRADES,
  ANCHORS,
  NETS,
  SPECIES,
  CLEANERS,
  netBonus,
  BAND_COUNT,
  SPAWN_Z,
  bandOf,
  cleanlinessAt,
  cleanerCost,
  milestoneBonus,
  oxygenDrain,
  speciesBonus,
  statsFor,
  HAND,
  AD_UPGRADE,
  DOLPHIN,
  SALVAGE,
  LAMP,
  upgradeCost,
  type SpeciesDef,
  type SpeciesId,
  REGION,
  REGIONS,
  REGION_IDS,
  gearCap,
  useRegion,
  type Animal,
  type RegionId,
  type UpgradeId,
  clamp,
} from './config';
import { L, fmt, loadLang, pickLang } from './i18n';
import { platform } from './platform';
import { audio } from './audio';
import { clearSave, defaultSave, loadSave, regionSave, writeSave } from './save';
import { createWorld, glowTexture, heightAt, mulberry32, STATION_RADIUS } from './world';
import { BODY, DIVER_STENCIL, Diver } from './diver';
import { Input } from './input';
import { TrashField, type TrashItem } from './trash';
import { Life } from './life';
import { Helpers, type HelperOut } from './helpers';
import { Nets } from './nets';
import { Jellies } from './jelly';
import { Hud, type Card, type SeaEntry, type ShopTab, type ZoneMark } from './hud';
import { loadModels } from './assets';
import { WATER, setWaterQuality } from './water';
import { Bubbles } from './bubbles';
import { Fx } from './fx';
import { Salvage } from './salvage';
import { clearOf, collide, inWreck } from './wreck';
import { collideRocks, resetRocks, rockTop } from './rocks';
import { updateView, view } from './view';
import { cullInstances, lightInView, resetCull, uncullAll, warmups } from './cull';
import { Lamp, darknessAt } from './dark';
import { Coach, ICON, key, keyName } from './coach';
import { tutorialSteps } from './tutorial';
import { Radar } from './radar';
import { telemetry } from './telemetry';
import { firstMin } from './firstmin';
import { initSentry, reportError } from './sentry';

/** Для тестів на телефоні: з ?debug усі моря на карті відкриті одразу. */
const OPEN_ALL_SEAS = new URLSearchParams(location.search).has('debug');

// Запис відео-прев'ю для CrazyGames (у консолі: trailer.record(1920, 1080)) — лише dev, у збірку не потрапляє
if (import.meta.env.DEV) void import('./trailer').then((m) => m.installTrailer());

/**
 * Кроки завантаження, мс (додаються до ready): js — від відкриття сторінки до запуску бандла гри, sdk — скільки чекали SDK,
 * lang і model — мова й моделі (вантажаться паралельно після SDK).
 */
const bootMs = { js: Math.round(performance.now()), sdk: 0, lang: 0, model: 0 };
const msSince = (t: number): number => Math.round(performance.now() - t);
const sdkAt = performance.now();

void platform
  .init()
  .catch(() => undefined)
  .then(() => {
    bootMs.sdk = msSince(sdkAt);
    telemetry.init({ plat: platform.env, removeItem: (k) => platform.removeItem(k) });
    platform.onPortalMute((m) => audio.setPortalMuted(m));
    initSentry({ env: platform.env, tags: () => ({ region: telemetry.region() }) });
    platform.loadingStart();
    // Мова: ?lang= (для тестів) → мова гравця на CrazyGames → мова браузера → англійська
    const code = pickLang(new URLSearchParams(location.search).get('lang'), platform.locale(), ...navigator.languages);
    const at = performance.now();
    return Promise.all([
      loadLang(code).then(() => void (bootMs.lang = msSince(at))),
      loadModels().then(() => void (bootMs.model = msSince(at))),
    ]);
  })
  .then(start)
  .catch((e: unknown) => bootFailed(e, 'boot_fail'));

function bootFailed(e: unknown, ev: string): void {
  console.error(e);
  reportError(e);
  telemetry.track(ev, { msg: String(e).slice(0, 200) });
  telemetry.flush();
  const el = document.getElementById('loading');
  if (el) {
    el.classList.remove('off');
    el.textContent = 'Failed to load the game. Please reload.';
  }
}

/** Екран завантаження з index.html: на старті й під час переходу між морями. */
function showLoading(on: boolean): void {
  document.getElementById('loading')?.classList.toggle('off', !on);
}

/** Один WebGL-контекст на всю сесію: між морями перебудовується лише сцена. */
let gl: THREE.WebGLRenderer | null = null;
/** Прибрати поточну гру (сцену, слухачів, HUD) перед перебудовою для іншого моря. */
let stopGame: (() => void) | null = null;
/** Коли почався перехід в інше море (0 — перший запуск сторінки). */
let travelAt = 0;

/** Перепливти в інше море без перезавантаження сторінки: прибрати старий світ і зібрати новий. */
function rebuild(): void {
  travelAt = performance.now();
  stopGame?.();
  stopGame = null;
  resetCull();
  resetRocks();
  audio.switchMusic();
  start();
}

/** Звільнити GPU-ресурси всього, що є в сцені (спільні геометрії моделей завантажаться знову за потреби). */
function disposeScene(scene: THREE.Scene): void {
  const mats = new Set<THREE.Material>();
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose();
    if (m.material) for (const mat of Array.isArray(m.material) ? m.material : [m.material]) mats.add(mat);
    (o as { dispose?: () => void }).dispose?.(); // InstancedMesh, світло з тінню
  });
  for (const mat of mats) {
    for (const v of Object.values(mat)) if (v instanceof THREE.Texture) v.dispose();
    mat.dispose();
  }
  scene.clear();
}

function start(): void {
  const app = document.getElementById('app')!;
  const isTouch = matchMedia('(pointer: coarse)').matches;
  setWaterQuality(isTouch);
  updateView(app);
  /** Слухачі цієї гри: знімаються всі разом, коли перепливаємо в інше море. */
  const ctl = new AbortController();
  const on = { signal: ctl.signal };
  const travelled = travelAt > 0;

  // Найвища роздільність; якщо кадри не встигають, adaptResolution() її знижує (див. нижче)
  const PR_MAX = Math.min(devicePixelRatio, isTouch ? 1.5 : 2);
  if (!gl) {
    // stencil — щоб стрілка-компас не малювалась поверх водолаза (DIVER_STENCIL)
    gl = new THREE.WebGLRenderer({ antialias: !isTouch, powerPreference: 'high-performance', stencil: true });
    // Перевірка помилок шейдерів (getProgramInfoLog) змушує чекати на компіляцію в момент першого використання —
    // ривок, коли щось уперше з'являється в кадрі. Потрібна лише під час розробки
    gl.debug.checkShaderErrors = import.meta.env.DEV;
    gl.setPixelRatio(PR_MAX);
    gl.domElement.addEventListener('webglcontextlost', () => telemetry.track('gl_lost'));
    app.appendChild(gl.domElement);
  }
  const renderer = gl;
  renderer.setSize(view.w, view.h);

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x41604a, 0.05);
  scene.background = new THREE.Color(0x41604a);
  const camera = new THREE.PerspectiveCamera(60, view.w / view.h, 0.1, 170);

  // Регіон треба вибрати до створення світу: від нього залежать рельєф, сміття, якорі й види
  const S = loadSave() ?? defaultSave();
  useRegion(S.region);
  const RS = regionSave(S, S.region);

  // Порядок створення важливий: від нього залежить seed і, отже, id сміття у збереженнях
  const rand = mulberry32(REGION.seed);
  const world = createWorld(scene, rand);
  const trash = new TrashField(scene, rand);
  const life = new Life(scene, rand);
  const jellies = new Jellies(scene, rand);
  const nets = new Nets(scene);
  const helpers = new Helpers(scene);
  const diver = new Diver(scene);
  const bubbles = new Bubbles(scene);
  const fx = new Fx(scene);
  // Де лежало сміття — іскри чистого піску; корал ожив — іскри його кольору
  trash.onLeave = (it) => fx.sparkle(it.pos, it.special ? 18 : 12, undefined, it.special ? 1.6 : 0.6);
  life.onBloom = (p, color) => fx.sparkle(p, 8, color, 0.9);
  const salvage = new Salvage(scene, trash, bubbles);
  // Западина: ліхтар водолаза (у морях без темряви його немає взагалі — і зайвих світел у шейдерах теж)
  const lamp = REGION.dark ? new Lamp(scene) : null;
  const input = new Input(renderer.domElement, app, ctl.signal);
  input.setLabel(L.padMove);
  const hud = new Hud(app);
  const radar = new Radar(hud.radarEl);

  // Стрілка-компас: шеврон із темним контуром ходить по колу навколо водолаза, пульсує й показує на ціль
  // (саме коло не малюємо — воно плутається з кільцем автосітки)
  const chevron = (s: number) =>
    new THREE.ShapeGeometry(
      new THREE.Shape([
        new THREE.Vector2(0, 0.42 * s),
        new THREE.Vector2(0.4 * s, -0.2 * s),
        new THREE.Vector2(0, -0.02 * s),
        new THREE.Vector2(-0.4 * s, -0.2 * s),
      ]),
    ).rotateX(Math.PI / 2); // лежить горизонтально, вістрям уздовж +z
  /** Поверх усього (без перевірки глибини), щоб стрілку не ховали дно й водолаз. */
  const overlay = (geo: THREE.BufferGeometry, color: number, order: number) => {
    const m = new THREE.Mesh(
      geo,
      // Поверх дна й каміння (depthTest: false), але під водолазом: де він уже намальований, стенсил = DIVER_STENCIL
      new THREE.MeshBasicMaterial({
        color, transparent: true, opacity: 0, depthTest: false, depthWrite: false, fog: false, side: THREE.DoubleSide,
        stencilWrite: true, stencilRef: DIVER_STENCIL, stencilFunc: THREE.NotEqualStencilFunc,
      }),
    );
    m.renderOrder = order;
    return m;
  };
  const arrowEdge = overlay(chevron(1.35), 0x04202e, 11);
  const arrowFill = overlay(chevron(1), 0xffe066, 12);
  const arrowTip = new THREE.Group().add(arrowEdge, arrowFill);
  const arrow = new THREE.Group().add(arrowTip);
  arrow.visible = false;
  scene.add(arrow);
  let arrowAlpha = 0;

  // ---------- стан ----------
  const fresh = S.time === 0 && S.delivered === 0;
  telemetry.context(() => ({ region: REGION.id, gt: S.time }));
  // Перехід між морями — та сама сесія, не новий старт
  if (!travelled) telemetry.track('start', {
    new: fresh,
    lang: document.documentElement.lang || null,
    touch: isTouch,
    w: innerWidth,
    h: innerHeight,
    coins: S.coins,
    seas: REGION_IDS.filter((id) => S.regions[id]).length,
  });
  const species = new Set<SpeciesId>(RS.species);
  /** Скільки видів поточного регіону вже знайдено. */
  const foundHere = () => SPECIES.filter((sp) => species.has(sp.id)).length;
  /** Вид знайдено хоч у якомусь регіоні (риби-прибиральники повертаються в Бухті). */
  const foundAnywhere = (id: SpeciesId) => species.has(id) || Object.values(S.regions).some((r) => r?.species.includes(id));
  /** Індекс поточного моря: від нього залежать найвищі рівні спорядження (у кожному морі прокачка своя). */
  const gearTier = () => REGION_IDS.indexOf(REGION.id);
  const firstVisit = RS.zoneTime.every((t) => t === 0) && S.time > 0;
  let stats = statsFor(RS.levels);
  let oxygen = stats.oxygen;
  const cargo: TrashItem[] = [];
  let lostHaul: TrashItem[] = [];
  let faint = 0;
  let teleported = false;
  /** Кисню лишилось лише на дорогу до човна: великий напис, стрілка на човен, смужка блимає, серцебиття. */
  let o2Alarm = false;
  let heartT = 0;
  /** Надувних мішків лишилось на це пірнання (поповнюються біля станції). */
  let bags = RS.levels.lift;
  let inOil = false;
  /** Пауза між підказками «бракує мішків / розпилювача». */
  let hintCd = 0;
  let wreckHinted = false;
  /** Скільки секунд водолаз упирається в стінку, пливучи до цілі. */
  let stuck = 0;
  /** Западина: заряд ліхтаря (с), темрява 0…1 і як далеко від водолаза видно сміття (м). */
  let battery = stats.lamp;
  let dark = 0;
  let lampLit = false;
  let lampWarned = false;
  let sight = Infinity;
  let whaleHinted = false;
  let modal: 'log' | 'settings' | 'faint' | 'win' | null = null;
  let adPlaying = false;
  let resetArmed = false;
  let resetting = false;
  let dirty = false;
  let sinceSave = 0;
  let progressDirty = true;
  let bands = trash.cleanliness();
  let base = world.setBase(ANCHORS[RS.anchor].z);
  const out: HelperOut = { toDiver: [], delivered: [] };

  trash.markGone(RS.gone);
  bands = trash.cleanliness();
  // Світ оживає вже тоді, коли сміття зрушили з дна (а не лише коли здали)
  trash.onClean = () => (progressDirty = true);
  RS.rescued.forEach((r, i) => r && nets.setRescued(i));
  // Врятовані тварини лишаються в тому морі, де їх урятували
  RS.rescued.forEach((r, i) => {
    if (!r) return;
    const p = base.clone().add(new THREE.Vector3((Math.random() - 0.5) * 6, 0.5, (Math.random() - 0.5) * 6));
    const a = NETS[i].animal;
    if (a === 'turtle') helpers.addTurtle(p);
    else if (a === 'seal') helpers.addSeal(p);
    else if (a === 'dolphin') helpers.addDolphin(p);
  });
  diver.place(0, ANCHORS[RS.anchor].z + SPAWN_Z);
  helpers.setCleaners(RS.cleaners, diver.pos);
  audio.setMuted(S.muted);
  audio.setVolumes(S.music, S.sfx);
  hud.setMuted(S.muted);
  hud.onSetting = (k, v) => {
    S[k] = v;
    if (k !== 'sens') audio.setVolumes(S.music, S.sfx);
    markDirty();
  };

  /** Запас на дорогу до човна: час дороги × O2_SPARE + O2_MARGIN секунд. */
  const O2_SPARE = 1.3;
  const O2_MARGIN = 3;
  function setO2Alarm(on: boolean): void {
    if (on === o2Alarm) return;
    o2Alarm = on;
    heartT = 0;
    if (on) hud.banner(L.o2Back, L.o2BackSub, 'warn');
    else hud.banner(null);
  }

  const cargoUsed = () => cargo.reduce((s, it) => s + it.slots, 0);
  const zoneName = (b: number) => L.zones[REGION.id][b];
  const markDirty = () => {
    dirty = true;
  };
  function save(): void {
    if (resetting) return;
    RS.gone = trash.goneIds();
    RS.species = [...species];
    writeSave(S);
    dirty = false;
    sinceSave = 0;
  }

  // ---------- регіони ----------
  /** Середня чистота регіону: поточного — наживо, інших — із збереження. */
  function regionClean(id: RegionId): number {
    if (id === REGION.id) return bands.reduce((a, b) => a + b, 0) / bands.length;
    return S.regions[id]?.clean ?? 0;
  }
  /** Регіон відкритий: умова виконана або гравець там уже був. */
  function regionOpen(id: RegionId): boolean {
    const u = REGIONS[id].unlock;
    return OPEN_ALL_SEAS || !u || !!S.regions[id] || regionClean(u.region) >= u.clean;
  }
  /** У якій зоні цього моря сітка з твариною. null — усіх уже врятовано (тварини в кожному морі свої). */
  function netWhere(a: Animal): string | null {
    const i = NETS.findIndex((n, k) => n.animal === a && !RS.rescued[k]);
    if (i < 0) return null;
    return L.zones[REGION.id][Math.min(BAND_COUNT - 1, Math.floor(NETS[i].z / (REGION.maxZ / BAND_COUNT)))];
  }
  /** Наступне море після цього (відкривається за чистотою поточного). */
  const nextSea = REGION_IDS.find((id) => REGIONS[id].unlock?.region === REGION.id) ?? null;
  /**
   * Нагороди на смужці чистоти зони: монети на кожних 25%, якір — коли човен зможе плисти далі,
   * нове море — на скільки треба очистити цю зону, щоб воно відкрилось (якщо інші зони лишаться як є).
   */
  function zoneMarks(band: number): ZoneMark[] {
    const marks: ZoneMark[] = [];
    const ai = ANCHORS.findIndex((a) => a.needBand === band);
    const anchorAt = ai > 0 && RS.anchorsOwned < ai ? ANCHORS[ai].needClean : -1;
    for (let m = 1; m <= 4; m++) {
      if (Math.abs(m * 0.25 - anchorAt) < 1e-6) continue; // там якір — він важливіший
      marks.push({ pct: m * 0.25, icon: 'coin', got: RS.milestones[band] >= m });
    }
    if (anchorAt >= 0) marks.push({ pct: anchorAt, icon: 'anchor', got: false });
    if (nextSea && !regionOpen(nextSea)) {
      const u = REGIONS[nextSea].unlock!;
      const need = u.clean * BAND_COUNT - (bands.reduce((a, b) => a + b, 0) - bands[band]);
      if (need > bands[band] && need <= 1) marks.push({ pct: need, icon: 'map', got: false });
    }
    return marks;
  }
  /** Перепливти в інше море: зберегти прогрес і зібрати світ нового регіону (сторінка не перезавантажується). */
  function travel(id: RegionId): void {
    if (id === REGION.id || !regionOpen(id) || modal) return audio.play('deny');
    deliverCargo();
    telemetry.track('travel', { to: id, first: !S.regions[id] });
    S.region = id;
    regionSave(S, id);
    save();
    resetting = true; // далі нічого не пишемо — регіон уже інший
    modal = 'win'; // ставимо гру на паузу до перебудови
    hud.showShop(false);
    audio.play('buy');
    showLoading(true);
    // Екран завантаження має встигнути проявитись (0.4 с) і намалюватись, перш ніж збірка світу займе потік
    const shown = new Promise((r) => setTimeout(r, 450));
    void Promise.all([platform.midgame('travel').catch(() => undefined), shown]).then(() => {
      telemetry.flush();
      platform.loadingStart();
      requestAnimationFrame(() =>
        setTimeout(() => {
          try {
            rebuild();
          } catch (e) {
            bootFailed(e, 'travel_fail');
          }
        }),
      );
    });
  }

  // ---------- магазин ----------
  /** Скільки секунд до наступного рівня за рекламу. */
  let adUpgradeWait = 0;
  /** Замість ціни, на яку бракує монет, — рівень за рекламу (після першої здачі сміття, не частіше за AD_UPGRADE.cooldown). */
  const adOffer = () => platform.rewardedAvailable && adUpgradeWait <= 0 && S.tutorial >= 2 && !adPlaying;
  /** Картка покупки: є монети — купити; бракує — реклама, якщо можна. */
  const priced = (act: string, cost: number): Pick<Card, 'act' | 'price' | 'state' | 'coin'> =>
    S.coins >= cost
      ? { act, price: String(cost), coin: true, state: 'buy' }
      : adOffer()
        ? { act: `ad:${act}`, price: L.adFree, state: 'ad' }
        : { act, price: String(cost), coin: true, state: 'off' };

  hud.shopCards = (tab: ShopTab): Card[] => {
    if (tab === 'gear') {
      // Спорядження, яке ще не відкрилось (гідрокостюм до холодного моря), не показуємо
      return UPGRADES.filter((u) => RS.levels[u.id] > 0 || gearCap(u, gearTier()) > 0).map((u): Card => {
        const lvl = RS.levels[u.id];
        const cap = Math.max(lvl, gearCap(u, gearTier()));
        const max = lvl >= cap;
        const [name, desc] = L.upgrades[u.id];
        return {
          title: name,
          icon: `up-${u.id}`,
          desc,
          ...(max ? { act: `buy:${u.id}`, price: L.max, state: 'done' } : priced(`buy:${u.id}`, upgradeCost(u, lvl))),
          pips: [lvl, cap],
        };
      });
    }
    if (tab === 'helpers') {
      const turtles = NETS.filter((t) => t.animal === 'turtle').length;
      const seals = NETS.filter((t) => t.animal === 'seal').length;
      const cleanerOk = foundAnywhere('cleaner');
      const cMax = RS.cleaners >= CLEANERS.max;
      const netZone = (a: Animal) => netWhere(a) ?? '';
      const cards: Card[] = [
        {
          title: `${RS.cleaners}/${CLEANERS.max}`,
          icon: 'cleaner',
          desc: L.species.cleaner[0],
          ...(!cleanerOk
            ? { act: 'cleaner', price: L.cleanerLocked, state: 'locked' }
            : cMax
              ? { act: 'cleaner', price: L.max, state: 'done' }
              : priced('cleaner', cleanerCost(RS.cleaners))),
        },
        {
          act: 'turtle',
          title: `${helpers.turtleCount}/${turtles}`,
          icon: 'turtle',
          desc: L.turtleDesc,
          price: helpers.turtleCount >= turtles || !netWhere('turtle') ? L.max : fmt(L.netLocked, { zone: netZone('turtle') }),
          state: helpers.turtleCount > 0 ? 'done' : 'locked',
        },
        {
          act: 'dolphin',
          title: L.species.dolphin[0],
          icon: 'dolphin',
          desc: L.dolphinDesc,
          price: helpers.hasDolphin ? L.owned : fmt(L.netLocked, { zone: netZone('dolphin') }),
          state: helpers.hasDolphin ? 'done' : 'locked',
        },
      ];
      // Тюлені — лише в морях, де є їхні сітки
      if (seals)
        cards.splice(2, 0, {
          act: 'seal',
          title: `${helpers.sealCount}/${seals}`,
          icon: 'sp-seal',
          desc: L.sealDesc,
          price: helpers.sealCount >= seals || !netWhere('seal') ? L.max : fmt(L.netLocked, { zone: netZone('seal') }),
          state: helpers.sealCount > 0 ? 'done' : 'locked',
        });
      return cards;
    }
    if (tab === 'map') {
      return REGION_IDS.map((id): Card => {
        const title = L.regions[id];
        const desc = S.regions[id] ? fmt(L.regionClean, { pct: Math.round(regionClean(id) * 100) }) : L.regionNew;
        if (id === REGION.id) return { act: `region:${id}`, title, desc, price: L.anchorHere, state: 'done' };
        if (regionOpen(id)) return { act: `region:${id}`, title, desc, price: L.anchorGo, state: 'buy' };
        const u = REGIONS[id].unlock!;
        const need = fmt(L.anchorNeed, { zone: L.regions[u.region], pct: Math.round(u.clean * 100) });
        return { act: `region:${id}`, title, desc, price: need, state: 'locked' };
      }).map((c) => ({ ...c, icon: 'map' }));
    }
    return ANCHORS.map((a, i): Card => {
      const title = zoneName(bandOf(a.z));
      const desc = fmt(L.depth, { n: a.z });
      if (i === RS.anchor) return { act: `anchor:${i}`, title, desc, price: L.anchorHere, state: 'done' };
      if (i <= RS.anchorsOwned) return { act: `anchor:${i}`, title, desc, price: L.anchorGo, state: 'buy' };
      const ready = i === RS.anchorsOwned + 1 && bands[a.needBand] >= a.needClean;
      if (!ready) {
        const need = fmt(L.anchorNeed, { zone: zoneName(a.needBand), pct: Math.round(a.needClean * 100) });
        return { act: `anchor:${i}`, title, desc, price: need, state: 'locked' };
      }
      return { act: `anchor:${i}`, title, desc, price: String(a.cost), coin: true, state: S.coins >= a.cost ? 'buy' : 'off' };
    }).map((c) => ({ ...c, icon: 'anchor' }));
  };

  /** Чи купував гравець щось бодай раз (зі збереження — для «першої покупки» в аналітиці). */
  const boughtAny = (): boolean =>
    Object.values(S.regions).some((r) => r && (r.cleaners > 0 || Object.values(r.levels).some((v) => v > 0)));

  function buyUpgrade(id: UpgradeId, free = false): void {
    const def = UPGRADES.find((u) => u.id === id)!;
    const cost = free ? 0 : upgradeCost(def, RS.levels[id]);
    if (RS.levels[id] >= gearCap(def, gearTier()) || S.coins < cost) return audio.play('deny');
    const first = !boughtAny();
    S.coins -= cost;
    RS.levels[id]++;
    stats = statsFor(RS.levels);
    oxygen = stats.oxygen;
    battery = stats.lamp;
    bags = RS.levels.lift;
    audio.play('buy');
    telemetry.track('buy', { item: id, lvl: RS.levels[id], cost, ad: free, first });
    markDirty();
  }

  function buyCleaner(free = false): void {
    const cost = free ? 0 : cleanerCost(RS.cleaners);
    if (!foundAnywhere('cleaner') || RS.cleaners >= CLEANERS.max || S.coins < cost) return audio.play('deny');
    const first = !boughtAny();
    S.coins -= cost;
    RS.cleaners++;
    helpers.setCleaners(RS.cleaners, diver.pos);
    audio.play('buy');
    telemetry.track('buy', { item: 'cleaner', lvl: RS.cleaners, cost, ad: free, first });
    markDirty();
  }

  /** Рівень за перегляд реклами; `act` — те саме, що на звичайній покупці. */
  function adUpgrade(act: string): void {
    if (!adOffer()) return audio.play('deny');
    adUpgradeWait = AD_UPGRADE.cooldown; // кнопки реклами ховаються одразу — двічі не натиснеш
    void platform.rewarded('upgrade').then((ok) => {
      if (!ok) {
        adUpgradeWait = 15;
        hud.toast(L.adFail, 2.5, 'warn');
      } else if (act === 'cleaner') buyCleaner(true);
      else buyUpgrade(act.slice(4) as UpgradeId, true);
      hud.refreshShop();
    });
  }

  function anchorAction(i: number): void {
    const a = ANCHORS[i];
    if (i === RS.anchor) return;
    if (i > RS.anchorsOwned) {
      if (i !== RS.anchorsOwned + 1 || bands[a.needBand] < a.needClean || S.coins < a.cost) return audio.play('deny');
      S.coins -= a.cost;
      RS.anchorsOwned = i;
      audio.play('buy');
      telemetry.track('anchor_buy', { i, cost: a.cost });
    }
    RS.anchor = i;
    deliverCargo();
    base = world.setBase(a.z);
    diver.place(0, a.z + SPAWN_Z);
    camYaw = 0;
    oxygen = stats.oxygen;
    battery = stats.lamp;
    helpers.teleport(trash, diver.pos, base);
    placeCamera(-1);
    hud.setFade(1);
    fadeIn = 0.6;
    hud.toast(fmt(L.boatMoved, { zone: zoneName(bandOf(a.z)) }), 2.5);
    save();
    void platform.midgame('anchor');
  }

  // ---------- журнал ----------
  function openLog(): void {
    modal = 'log';
    resetArmed = false;
    renderLog();
  }
  function renderLog(): void {
    const entries = SPECIES.map((sp) => {
      const found = species.has(sp.id);
      const [name, desc] = L.species[sp.id];
      const hint =
        sp.at === null
          ? fmt(L.logHintNet, { zone: zoneName(sp.band) })
          : fmt(L.logHintClean, { zone: zoneName(sp.band), pct: Math.round(sp.at * 100) });
      return {
        id: sp.id,
        name: found ? name : L.unknown,
        desc: found ? desc : hint,
        found,
        color: `#${sp.color.toString(16).padStart(6, '0')}`,
        zone: zoneName(sp.band),
      };
    });
    const zones = bands.map((c, i) => ({ name: zoneName(i), clean: c }));
    // Усі моря: де човен, які відкриті (чистота), які ще закриті (умова)
    const seas = REGION_IDS.map((id): SeaEntry => {
      const open = regionOpen(id);
      const u = REGIONS[id].unlock;
      const info = open
        ? S.regions[id]
          ? fmt(L.regionClean, { pct: Math.round(regionClean(id) * 100) })
          : L.regionNew
        : fmt(L.anchorNeed, { zone: L.regions[u!.region], pct: Math.round(u!.clean * 100) });
      return { name: L.regions[id], here: id === REGION.id, open, info };
    });
    hud.showLog(true, entries, zones, fmt(L.logFound, { a: foundHere(), b: SPECIES.length }), resetArmed ? L.resetConfirm : L.reset, seas);
  }
  function closeModal(): void {
    if (modal === 'log') hud.showLog(false);
    else if (modal === 'settings') hud.showSettings(false);
    else hud.showDialog(false);
    modal = null;
  }

  // ---------- кнопки ----------
  hud.onAction = (act) => {
    audio.unlock();
    if (act.startsWith('buy:')) buyUpgrade(act.slice(4) as UpgradeId);
    else if (act === 'cleaner') buyCleaner();
    else if (act.startsWith('ad:')) adUpgrade(act.slice(3));
    else if (act.startsWith('anchor:')) anchorAction(Number(act.slice(7)));
    else if (act.startsWith('region:')) travel(act.slice(7) as RegionId);
    else if (act === 'log') {
      if (modal === 'log') closeModal();
      else if (!modal) openLog();
    } else if (act === 'settings') {
      if (modal === 'settings') closeModal();
      else if (!modal) {
        modal = 'settings';
        hud.showSettings(true, { music: S.music, sfx: S.sfx, sens: S.sens }, isTouch, keyName);
      }
    } else if (act === 'close') closeModal();
    else if (act === 'mute') toggleMute();
    else if (act === 'tow') tryTow();
    else if (act === 'reset') {
      if (!resetArmed) {
        resetArmed = true;
        renderLog();
      } else {
        resetting = true;
        telemetry.track('reset');
        telemetry.flush();
        clearSave();
        location.reload();
      }
    } else if (act === 'faint:keep') {
      hud.showDialog(false);
      void platform.rewarded('faint').then((ok) => {
        if (ok) {
          const gain = deliverItems(lostHaul);
          hud.toast(fmt(L.delivered, { n: gain }), 2.5, 'good');
          audio.play('deliver');
        } else trash.restore(lostHaul);
        lostHaul = [];
        modal = null;
      });
    } else if (act === 'faint:ok') {
      trash.restore(lostHaul);
      lostHaul = [];
      closeModal();
    } else if (act === 'win:ok') closeModal();
    if (act.startsWith('tab:')) audio.play('click');
    hud.refreshShop();
  };

  function toggleMute(): void {
    S.muted = !S.muted;
    audio.setMuted(S.muted);
    hud.setMuted(S.muted);
    markDirty();
  }

  function tryTow(): void {
    // Усередині корабля буксир упирався б у стінки
    if (modal || faint > 0 || atBase || !helpers.canTow() || inWreck(diver.pos.x, diver.pos.z)) return;
    helpers.startTow();
    tows++;
    audio.play('click');
  }

  /** Літерна гаряча клавіша: за фізичною клавішею (QWERTY, кирилиця) або за буквою (AZERTY). */
  const hot = (e: KeyboardEvent, letter: string) => e.code === `Key${letter.toUpperCase()}` || e.key?.toLowerCase() === letter;
  const SHOP_TABS: ShopTab[] = ['gear', 'helpers', 'boat', 'map'];

  addEventListener('keydown', (e) => {
    audio.unlock();
    hud.pressKey(e.code, true);
    // Магазин біля кошика: 1–9 — картка, Tab — наступна вкладка (Shift+Tab — попередня)
    const shop = !isTouch && atBase && !modal && !adPlaying && faint <= 0;
    const digit = /^(Digit|Numpad)([1-9])$/.exec(e.code);
    if (e.code === 'Space') {
      e.preventDefault();
      tryTow();
    } else if (e.code === 'KeyE' || e.code === 'KeyF') grabNearest();
    else if (e.repeat) return; // кнопки інтерфейсу — по одному натисканню, без повторів при затиснутій клавіші
    else if (e.code === 'Tab') {
      e.preventDefault();
      if (!shop) return;
      const i = SHOP_TABS.indexOf(hud.tab);
      const next = SHOP_TABS[(i + (e.shiftKey ? SHOP_TABS.length - 1 : 1)) % SHOP_TABS.length];
      document.querySelector<HTMLButtonElement>(`.shop .tabs [data-act="tab:${next}"]`)?.click();
    } else if (digit && shop) {
      document.querySelectorAll<HTMLButtonElement>('.shop .card')[Number(digit[2]) - 1]?.click();
    } else if (hot(e, 'l')) hud.onAction('log');
    else if (hot(e, 'p')) hud.onAction('settings');
    else if (hot(e, 'm')) toggleMute();
  }, on);
  addEventListener('keyup', (e) => hud.pressKey(e.code, false), on);
  addEventListener('blur', () => hud.pressKey(null, false), on);
  // Огляд мишкою: курсор захоплено або тягнуть правою кнопкою
  if (!isTouch) addEventListener('mousemove', (e) => (document.pointerLockElement || e.buttons & 2) && hud.lookPulse(), on);
  addEventListener('pointerdown', () => audio.unlock(), on);

  platform.onAdPause((p) => {
    adPlaying = p;
    audio.setAdPause(p);
  });

  // ---------- прогрес ----------
  /** `suck`: 'diver' — сміття летить від водолаза в горловину станції, 'self' — від того, хто приніс. */
  function deliverItems(items: TrashItem[], suck: 'diver' | 'self' | null = null): number {
    if (!items.length) return 0;
    const gain = items.reduce((s, it) => s + it.value, 0);
    S.coins += gain;
    S.delivered += items.length;
    if (suck) trash.suck(items, world.intake, suck === 'diver' ? diver.pos : undefined);
    else trash.deliver(items);
    progressDirty = true;
    markDirty();
    return gain;
  }

  function deliverCargo(): void {
    if (!cargo.length) return;
    const n = cargo.length;
    const gain = deliverItems(cargo, 'diver');
    cargo.length = 0;
    hud.toast(fmt(L.delivered, { n: gain }), 2.2, 'good');
    const at = onScreen(world.intake, 0.5) ?? { x: view.w / 2, y: view.h * 0.6 };
    // Монети нараховуються саме тут, при здачі: «+N» над кошиком і монетки летять у лічильник
    hud.popAt(at.x, at.y, `+${gain} <i class="gi gi-coin"></i>`);
    hud.flyCoins(at.x, at.y, gain);
    audio.play('suck');
    audio.play('deliver');
    bubbles.emit(world.intake, 14, 0.8);
    deliveries++;
    telemetry.track('deliver', { n, coins: gain, total: S.delivered });
    firstMin.once('fm_deliver', { n });
    if (S.tutorial < 2) S.tutorial = 2;
  }

  function discover(sp: SpeciesDef, from?: THREE.Vector3): void {
    if (species.has(sp.id)) return;
    species.add(sp.id);
    telemetry.track('species', { id: sp.id });
    life.reveal(sp.id, diver.pos, from);
    const bonus = speciesBonus(sp.band);
    S.coins += bonus;
    hud.toast(fmt(L.newSpecies, { name: L.species[sp.id][0], n: bonus }), 3.2, 'good');
    audio.play('discover');
    markDirty();
  }

  function checkProgress(): void {
    progressDirty = false;
    bands = trash.cleanliness();
    let bloom = false;
    bands.forEach((b, i) => {
      const q = Math.floor(b * 4 + 1e-6);
      if (RS.milestones[i] < q) {
        // Від водолаза розходиться хвиля: корали й трава зони оживають, коли вона до них дійде
        life.wave(i, diver.pos);
        bloom = true;
      }
      while (RS.milestones[i] < q) {
        const m = ++RS.milestones[i];
        const bonus = milestoneBonus(i, m);
        telemetry.track('milestone', { zone: i, pct: m * 25 });
        S.coins += bonus;
        hud.toast(fmt(L.milestone, { zone: zoneName(i), pct: m * 25, text: L.milestoneText[m], n: bonus }), 3);
        if (m === 4) {
          RS.zoneDoneAt[i] = S.time;
          platform.happytime();
          life.parade(i, diver.pos); // зону очищено — усі її мешканці пропливають повз водолаза
        }
        markDirty();
      }
    });
    if (bloom) {
      bubbles.emit(diver.pos, 26, 1.4, 1.3);
      audio.play('bloom');
    }
    for (const sp of SPECIES) if (sp.at !== null && bands[sp.band] >= sp.at) discover(sp);
    const clean = regionClean(REGION.id);
    if (Math.abs(clean - RS.clean) > 1e-4) {
      RS.clean = clean;
      markDirty();
    }
    // Відкрилось нове море (підказку з вкладкою «Карта» показує туторіал)
    for (const id of REGION_IDS) {
      if (S.regions[id] || S.mapNotified.includes(id) || !regionOpen(id)) continue;
      S.mapNotified.push(id);
      audio.play('discover');
      markDirty();
    }
    if (!RS.won && bands.every((b) => b >= 1)) {
      RS.won = true;
      telemetry.track('win', { delivered: S.delivered });
      save();
      platform.happytime();
      audio.play('rescue');
      const m = Math.floor(S.time / 60);
      const time = `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
      modal = 'win';
      hud.showDialog(true, fmt(L.winTitle, { region: L.regions[REGION.id] }), fmt(L.winText, { n: S.delivered, s: foundHere(), t: SPECIES.length, time }), [
        { act: 'win:ok', label: L.winGo, primary: true },
      ], 'party');
    }
    hud.refreshShop();
  }

  function rescue(i: number): void {
    RS.rescued[i] = true;
    const p = nets.animalWorldPos(i, new THREE.Vector3());
    nets.setRescued(i);
    S.coins += netBonus();
    const animal = NETS[i].animal;
    telemetry.track('rescue', { animal });
    if (animal === 'turtle') {
      helpers.addTurtle(p);
      hud.toast(L.rescuedTurtle, 4, 'good');
    } else if (animal === 'dolphin') {
      helpers.addDolphin(p);
      hud.toast(L.rescuedDolphin, 4, 'good');
    } else if (animal === 'seal') {
      helpers.addSeal(p);
      hud.toast(L.rescuedSeal, 4, 'good');
    }
    discover(SPECIES.find((s) => s.id === animal)!, animal === 'whale' ? p : undefined); // кит без помічника — пливе далі просто з сітки
    audio.play('rescue');
    platform.happytime();
    save();
    hud.refreshShop();
    // Фінал западини: кит вільний
    if (animal === 'whale' && !modal) {
      modal = 'win';
      hud.showDialog(true, L.whaleTitle, L.whaleText, [{ act: 'win:ok', label: L.winGo, primary: true }], 'sp-whale');
    }
  }

  // ---------- камера ----------
  // Камера дивиться на водолаза згори під кутом і сама НЕ крутиться: «вгору» на джойстику завжди = вгору на екрані,
  // без «каруселі», коли тримаєш джойстик убік. Згори добре видно дно, над яким пливемо.
  // Повернути/нахилити: на ПК — мишкою (курсор захоплено) або Q·R, на телефоні — другим пальцем; колесо — відстань.
  // camPitch — нахил камери: 0.72 (~41°) звично, 1.25 (~72°) майже згори.
  // Нижче за CAM_LOOK_FLOOR камера опускається за спину водолаза й задирає погляд угору — на воду й поверхню.
  const CAM_PITCH_MIN = -0.25;
  const CAM_PITCH_MAX = 1.25;
  const CAM_LOOK_FLOOR = 0.3; // до цього нахилу приціл ще дивиться на дно
  const CAM_ORBIT_MIN = 0.12; // нижче камера вже не опускається, лише дивиться вгору
  const CAM_MIN_PITCH = 0.64; // на мілині над головою мало води — нижче не опускаємо, а підсуваємо ближче
  const CAM_CEIL = -0.4; // не виринати над водою
  const HULL_PAD = 0.6; // скільки тримаємось від корпусу човна
  // Палець проходить небагато пікселів, тож на телефоні чутливість залежить від розміру екрана
  // (провести через усю праву половину ≈ 230°), а інерція менша — камера одразу йде за пальцем
  const CAM_TURN = isTouch ? 22 : 8;
  const CAM_FOLLOW = isTouch ? 24 : 14;
  let camYaw = 0; // куди повернув гравець
  let camYawShown = 0; // плавно доганяє camYaw
  let camAutoHold = 0; // гравець сам крутив камеру — стільки секунд не повертаємо її за водолазом
  let camPitch = 0.72;
  let camPitchShown = 0.72; // плавно доганяє camPitch
  let camDist = 9;
  const camFocus = new THREE.Vector3();
  const camAhead = new THREE.Vector3();
  const camWanted = new THREE.Vector3();
  const camLook = new THREE.Vector3();
  const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

  function placeCamera(dt: number): void {
    const snap = dt < 0;
    const ease = (rate: number) => (snap ? 1 : 1 - Math.exp(-dt * rate));
    // Поворот і нахил з інерцією: ривки миші й клавіш Q/R згладжуються
    camYawShown = wrapAngle(camYawShown + wrapAngle(camYaw - camYawShown) * ease(CAM_TURN));
    camPitchShown += (camPitch - camPitchShown) * ease(CAM_TURN);
    const pitch = camPitchShown;
    // Трохи наперед по ходу руху — видно, куди пливеш
    if (snap) camAhead.set(0, 0, 0);
    camAhead.x += (clamp(diver.vel.x * 0.25, -1.6, 1.6) - camAhead.x) * ease(2.5);
    camAhead.z += (clamp(diver.vel.z * 0.25, -1.6, 1.6) - camAhead.z) * ease(2.5);
    camFocus.x += (diver.pos.x + camAhead.x - camFocus.x) * ease(9);
    camFocus.z += (diver.pos.z + camAhead.z - camFocus.z) * ease(9);
    camFocus.y += (diver.pos.y - camFocus.y) * ease(2.5); // горбки дна не трусять камеру

    const fx = Math.sin(camYawShown);
    const fz = Math.cos(camYawShown);
    // Дивимось угору (0…1): камера трохи ближче, як у грі, коли вона притискається до землі
    const lookUp = clamp((CAM_LOOK_FLOOR - pitch) / (CAM_LOOK_FLOOR - CAM_PITCH_MIN), 0, 1);
    const orbit = Math.max(pitch, CAM_ORBIT_MIN);
    const dist = camDist * (1 - 0.3 * lookUp);
    const up = Math.min(dist * Math.sin(orbit), Math.max(0.6, CAM_CEIL - camFocus.y));
    const back = Math.max(2.5, Math.min(dist * Math.cos(orbit), up / Math.tan(Math.min(orbit, CAM_MIN_PITCH))));
    camWanted.set(camFocus.x - fx * back, camFocus.y + up, camFocus.z - fz * back);
    // Біля берега й стінок дно виходить із води — підсуваємо камеру ближче, щоб вона лишалась під водою
    // Каміння для камери — те саме дно: над ним вона піднімається, а не заходить усередину
    const ground = (x: number, z: number) => Math.max(heightAt(x, z), rockTop(x, z, 0.4));
    for (let i = 0; i < 14 && ground(camWanted.x, camWanted.z) + 0.8 > CAM_CEIL; i++) {
      camWanted.x += fx * 0.5;
      camWanted.z += fz * 0.5;
    }
    [camWanted.x, camWanted.z] = clearOf(camWanted.x, camWanted.z, 0.6, false); // не всередині палі причалу
    camWanted.y = Math.min(camWanted.y, CAM_CEIL);
    camWanted.y = Math.max(camWanted.y, ground(camWanted.x, camWanted.z) + 0.8);
    // Корпус човна не перекриває кадр: камера опускається під днище, а якщо там уже дно — підсувається до водолаза
    const H = world.hull;
    const inHull = () =>
      camWanted.x > H.min.x - HULL_PAD && camWanted.x < H.max.x + HULL_PAD && camWanted.z > H.min.z - HULL_PAD && camWanted.z < H.max.z + HULL_PAD;
    if (inHull() && camWanted.y > H.min.y - HULL_PAD) {
      const under = H.min.y - HULL_PAD;
      if (under >= ground(camWanted.x, camWanted.z) + 0.8) camWanted.y = under;
      else {
        for (let i = 0; i < 14 && inHull(); i++) {
          camWanted.x += fx * 0.5;
          camWanted.z += fz * 0.5;
        }
        camWanted.y = Math.max(Math.min(camWanted.y, CAM_CEIL), ground(camWanted.x, camWanted.z) + 0.8);
      }
    }
    camera.position.lerp(camWanted, ease(CAM_FOLLOW));
    // Центр екрана (приціл) — точка на дні попереду водолаза; що нижче камера, то далі. Водолаз — трохи нижче центру.
    const aim = 1.2 + 2.2 / Math.tan(Math.max(pitch, CAM_LOOK_FLOOR));
    camLook.set(camFocus.x + fx * aim, camFocus.y - 0.9, camFocus.z + fz * aim);
    if (pitch < CAM_LOOK_FLOOR) {
      // Задираємо погляд: кут донизу зменшується й переходить у кут угору (до ~22°)
      const h = Math.hypot(camLook.x - camera.position.x, camLook.z - camera.position.z);
      const down = Math.atan2(camera.position.y - camLook.y, h) - (CAM_LOOK_FLOOR - pitch) * 0.9;
      camLook.y = camera.position.y - Math.tan(down) * h;
    }
    camera.lookAt(camLook);
  }

  /** Напрям руху у світі відносно камери: «вгору» на джойстику = вгору на екрані. */
  function worldMove(v: { x: number; y: number }): { x: number; z: number } {
    const fx = Math.sin(camYawShown);
    const fz = Math.cos(camYawShown);
    return { x: -fz * v.x + fx * v.y, z: fx * v.x + fz * v.y };
  }
  placeCamera(-1);

  function resize(): void {
    updateView(app);
    input.layout();
    camera.aspect = view.w / view.h;
    camera.updateProjectionMatrix();
    renderer.setSize(view.w, view.h);
    trash.setViewport(view.h * renderer.getPixelRatio(), camera.fov);
    bubbles.setViewport(view.h * renderer.getPixelRatio(), camera.fov);
    fx.setViewport(view.h * renderer.getPixelRatio(), camera.fov);
    hud.refreshShop(true); // скільки карток магазину влазить у ряд
  }
  addEventListener('resize', resize, on);
  resize();

  addEventListener('visibilitychange', () => {
    if (document.hidden) save();
  }, on);
  addEventListener('pagehide', () => save(), on);

  /** Ціна першого рівня автосітки за монети. */
  const AUTONET_COST = upgradeCost(UPGRADES.find((u) => u.id === 'magnet')!, 0);

  // ---------- туторіал: одна підказка за раз (src/tutorial.ts) ----------
  /** Скільки метрів водолаз проплив сам, на скільки радіан повертали камеру, скільки разів здавали сміття. */
  let swum = 0;
  let looked = 0;
  let deliveries = 0;
  let tows = 0;
  /** Поруч є сміття, яке можна підібрати просто зараз (рахуємо, лише поки на екрані крок «підбери сміття»). */
  const coach = new Coach(hud.coachEl, S.tips, ctl.signal);
  // Після першої покупки — коротке «навчання завершено» (з паузою, щоб гравець побачив галочку й покупку)
  let tutDoneIn = 0;
  /** Наступна віха чистоти зони, де водолаз: «очисти Мілину на 25% — +N монет». */
  function celebrateTutorial(): void {
    const here = bandOf(diver.pos.z);
    const band = RS.milestones[here] < 4 ? here : RS.milestones.findIndex((m) => m < 4);
    const m = band >= 0 ? RS.milestones[band] + 1 : 0;
    const next = m ? fmt(L.tutDoneText, { zone: zoneName(band), pct: m * 25, n: milestoneBonus(band, m) }) : '';
    hud.banner(L.tutDoneTitle, next, 'party', 5);
    hud.confetti();
    audio.play('rescue');
  }
  coach.onDone = (id) => {
    if (id === 'buy') tutDoneIn = 1.2;
    telemetry.track('tut', { step: id });
    S.tips = [...coach.done];
    markDirty();
  };
  const tutorial = tutorialSteps({
    touch: isTouch,
    locked: () => input.locked,
    lockAvailable: () => input.lockAvailable,
    swum: () => swum,
    looked: () => looked,
    picked: () => S.delivered + cargo.length,
    deliveries: () => deliveries,
    cargo: () => cargoUsed() / stats.cargo,
    oxygen: () => oxygen / stats.oxygen,
    coins: () => S.coins,
    cheapest: () =>
      Math.min(...UPGRADES.filter((u) => RS.levels[u.id] < gearCap(u, gearTier())).map((u) => upgradeCost(u, RS.levels[u.id]))),
    bought: () => Object.values(RS.levels).reduce((a, b) => a + b, 0) + RS.cleaners,
    atBase: () => atBase,
    tab: () => hud.tab,
    autonet: () => (RS.levels.magnet > 0 ? null : AUTONET_COST),
    cleanersBack: () => foundAnywhere('cleaner'),
    cleaners: () => RS.cleaners,
    region: REGION.id,
    anchors: ANCHORS.length,
    anchorReady: (i) => i === RS.anchorsOwned + 1 && bands[ANCHORS[i].needBand] >= ANCHORS[i].needClean,
    anchorOwned: (i) => RS.anchorsOwned >= i,
    seaNew: (id) => id !== REGION.id && !S.regions[id] && regionOpen(id),
    towReady: () => !atBase && faint <= 0 && helpers.canTow() && !inWreck(diver.pos.x, diver.pos.z),
    tows: () => tows,
  });
  coach.add(...tutorial);
  // Гравці зі старих збережень (до туторіалу) уже вміють плавати й купувати — вступ пропускаємо
  if (S.tutorial >= 2 && !S.tips.length) for (const s of tutorial) if (s.core) coach.done.add(s.id);
  S.tips = [...coach.done];
  if (fresh) S.tutorial = 1;
  // Перший запуск: гра йде одразу, без паузи й кнопки — лише короткий напис, навіщо збирати сміття (туторіал — після нього)
  if (fresh) hud.banner(L.introBanner, L.introBannerSub, '', 2);
  if (firstVisit) {
    const T = L.tut;
    coach.tip(ICON.waves, fmt(T.welcome, { region: L.regions[REGION.id] }), 4.5, fmt(T.welcomeSub, { mul: REGION.valueMul }));
    if (REGION.cold > 0) coach.tip(ICON.cold, T.cold, 6, T.coldSub);
    if (salvage.any) coach.tip(ICON.balloon, T.harbor, 6, T.harborSub);
    if (lamp) coach.tip(ICON.lamp, T.dark, 7, T.darkSub);
  }

  // ---------- стрілка ----------
  let arrowTarget: THREE.Vector3 | null = null;
  let arrowThink = 0;
  let arrowIsBase = false;
  /** Туторіал «підбери сміття»: найближчий предмет обведено кільцем, до далекого веде стрілка. */
  let tutorTrash: TrashItem | null = null;
  /** Сміття, на яке показує стрілка (останнє в зоні) — на ньому теж світне кільце. */
  let arrowItem: TrashItem | null = null;
  const nearestTmp = new THREE.Vector3();
  function updateArrow(dt: number, full: boolean): void {
    arrowThink -= dt;
    if (arrowThink <= 0) {
      arrowThink = 0.4;
      arrowTarget = null;
      arrowItem = null;
      const tut = coach.active?.arrow?.() ?? null;
      tutorTrash = tut === 'trash' && faint <= 0 ? trash.nearestIdle(diver.pos, 40, freeSlots()) : null;
      if (o2Alarm && !atBase && faint <= 0) {
        // Кисню лишилось лише на дорогу — стрілка сама перемикається на човен
        arrowTarget = base;
        arrowIsBase = true;
      } else if (tutorTrash && Math.hypot(tutorTrash.pos.x - diver.pos.x, tutorTrash.pos.z - diver.pos.z) > HAND.reach + 0.5) {
        arrowTarget = nearestTmp.copy(tutorTrash.pos);
        arrowIsBase = false;
      } else if (!atBase && faint <= 0) {
        if (full || (lampLit && battery < stats.lamp * 0.2) || tut === 'base') {
          arrowTarget = base;
          arrowIsBase = true;
        } else if (!tutorTrash) {
          // Наприкінці зони допомагаємо знайти останнє сміття
          const b = bandOf(diver.pos.z);
          if (bands[b] >= 0.85) {
            const it = trash.nearestIdle(diver.pos, 90, 99, undefined, Infinity, b, true);
            if (it && it.pos.distanceTo(diver.pos) > HAND.reach + 1) {
              arrowTarget = nearestTmp.copy(it.pos);
              arrowItem = it;
              arrowIsBase = false;
            }
          }
        }
      }
    }
    const want = arrowTarget && !modal ? 1 : 0;
    arrowAlpha += (want - arrowAlpha) * Math.min(1, dt * 6);
    arrow.visible = arrowAlpha > 0.02;
    if (!arrowTarget || !arrow.visible) return;
    const color = arrowIsBase ? 0xffe066 : 0x7ff0ff;
    const pulse = Math.sin(T * 5);
    (arrowFill.material as THREE.MeshBasicMaterial).color.set(color);
    (arrowFill.material as THREE.MeshBasicMaterial).opacity = arrowAlpha;
    (arrowEdge.material as THREE.MeshBasicMaterial).opacity = arrowAlpha * 0.7;
    // На рівні пояса водолаза: шеврон їздить по колу навколо нього в бік цілі й легко «дихає» назовні
    arrow.position.set(diver.pos.x, diver.pos.y - 0.3, diver.pos.z);
    const dx = arrowTarget.x - diver.pos.x;
    const dz = arrowTarget.z - diver.pos.z;
    const yaw = Math.atan2(dx, dz);
    const r = 1.78 + 0.1 * pulse;
    arrowTip.position.set(Math.sin(yaw) * r, 0, Math.cos(yaw) * r);
    arrowTip.rotation.y = yaw;
    arrowTip.scale.setScalar(1 + 0.08 * pulse);
  }

  // ---------- збирання рукою ----------
  let goTo: TrashItem | null = null;
  let hovered: TrashItem | null = null;
  let hoverX = -1;
  let hoverY = -1;
  let hoverThink = 0;
  /** Скільки секунд курсор тримають на тому самому смітті поруч, нічого не роблячи; після HINT_AFTER — підказка «клацни або E». */
  let hoverFor = 0;
  let hoverPrev: TrashItem | null = null;
  /** Сміття, над яким підказку вже показали (на тому самому вдруге не показуємо), і скільки їй ще світитися. */
  let hinted: TrashItem | null = null;
  let hintLeft = 0;
  const HINT_AFTER = 1.5;
  const HINT_SHOW = 2.5;
  /** Скільки сміття треба здати за всю гру, щоб підказку «клацни або E» більше не показувати. */
  const GRAB_HINT_UNTIL = 8;
  const proj = new THREE.Vector3();
  const marker = new THREE.Mesh(
    new THREE.RingGeometry(0.42, 0.52, 32),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthTest: false, fog: false, side: THREE.DoubleSide }),
  );
  marker.renderOrder = 9;
  marker.visible = false;
  scene.add(marker);
  const markerMat = marker.material;
  // М'яке світіння під кільцем цілі: видно здалеку й крізь каламуть
  const markerGlowMat = new THREE.SpriteMaterial({
    map: glowTexture(),
    transparent: true,
    depthTest: false,
    depthWrite: false,
    fog: false,
    blending: THREE.AdditiveBlending,
  });
  const markerGlow = new THREE.Sprite(markerGlowMat);
  markerGlow.renderOrder = 8;
  markerGlow.visible = false;
  scene.add(markerGlow);

  /** Найближче до точки екрана сміття (з запасом, щоб легко влучати пальцем); ok — лише таке. */
  function pick(x: number, y: number, ok?: (it: TrashItem) => boolean): TrashItem | null {
    const focal = view.h / (2 * Math.tan((camera.fov * Math.PI) / 360));
    let best: TrashItem | null = null;
    let bestScore = Infinity;
    for (const it of trash.items) {
      if (it.state !== 'idle' || (ok && !ok(it))) continue;
      const dist = it.pos.distanceTo(camera.position);
      if (dist > 34) continue;
      // У темряві клацнути можна лише по тому, що видно
      if (Math.hypot(it.pos.x - diver.pos.x, it.pos.z - diver.pos.z) > sight) continue;
      proj.copy(it.pos).setY(it.pos.y + it.height / 2).project(camera);
      if (proj.z > 1 || proj.z < -1) continue;
      const sx = ((proj.x + 1) / 2) * view.w;
      const sy = ((1 - proj.y) / 2) * view.h;
      const tol = Math.max(isTouch ? 44 : 30, (it.radius * focal) / dist);
      const d = Math.hypot(sx - x, sy - y);
      if (d > tol) continue;
      const score = d / tol + dist * 0.01;
      if (score < bestScore) {
        bestScore = score;
        best = it;
      }
    }
    return best;
  }

  function inReach(it: TrashItem): boolean {
    if (it.special) return salvage.near(it, diver.pos, RS.levels.sprayer);
    return (
      Math.hypot(it.pos.x - diver.pos.x, it.pos.z - diver.pos.z) <= HAND.reach &&
      Math.abs(it.pos.y - diver.pos.y) <= HAND.vertical
    );
  }

  const freeSlots = () => stats.cargo - cargoUsed() - trash.reserved;
  /** Можна підібрати рукою просто зараз: поруч і є місце в мішку (авто й контейнер піднімаються самі). */
  const canGrab = (it: TrashItem) => !it.special && it.state === 'idle' && inReach(it) && freeSlots() >= it.slots;

  /** Точка світу → координати гри на екрані (null — позаду камери чи за краєм). */
  const popPt = new THREE.Vector3();
  function onScreen(p: THREE.Vector3, dy = 0): { x: number; y: number } | null {
    camera.updateMatrixWorld();
    popPt.copy(p).setY(p.y + dy).project(camera);
    if (popPt.z > 1 || Math.abs(popPt.x) > 1 || Math.abs(popPt.y) > 1) return null;
    return { x: ((popPt.x + 1) / 2) * view.w, y: ((1 - popPt.y) / 2) * view.h };
  }

  function collect(it: TrashItem): boolean {
    if (freeSlots() < it.slots) {
      // Повний мішок і так видно великим написом угорі — тост лише тоді, коли його немає (місце зайняте тим, що летить)
      if (!hud.bagFullOn) hud.toast(L.bagFull, 2);
      audio.play('deny');
      return false;
    }
    if (!trash.grab(it)) return false;
    audio.play('click');
    bubbles.emit(it.pos, 6, 0.4, 0.9);
    return true;
  }

  function grabNearest(): void {
    if (modal || adPlaying || faint > 0) return;
    let best: TrashItem | null = null;
    let bd = Infinity;
    for (const it of trash.items) {
      if (it.state !== 'idle' || it.special || !inReach(it)) continue;
      const d = it.pos.distanceToSquared(diver.pos);
      if (d < bd) {
        bd = d;
        best = it;
      }
    }
    if (best && collect(best)) firstMin.pick('key');
  }

  input.onTap = (x, y) => {
    audio.unlock();
    if (modal || adPlaying || faint > 0 || helpers.towing) return;
    const it = pick(x, y);
    if (it) firstMin.once('fm_click', { how: inReach(it) ? 'near' : 'far' });
    // Клік підбирає лише те, що поруч: до сміття гравець підпливає сам, водолаз сам не пливе.
    // Авто, контейнер чи нафта — мішок чи розпилювач спрацюють самі, щойно підпливеш
    if (!it || it.special || !inReach(it)) return;
    if (collect(it)) firstMin.pick('click');
  };
  input.onUiClick = (x, y) => {
    const b = document.elementFromPoint(x, y)?.closest<HTMLButtonElement>('.hud button');
    if (!b) return false;
    b.click();
    return true;
  };
  input.onHover = (x, y) => {
    hoverX = x;
    hoverY = y;
  };

  // ---------- цикл ----------
  let T = 0;
  let atBase = true;
  /** Чи вже пірнали за цю сесію (для «першого пірнання» в аналітиці). */
  let dived = false;
  const headPt = new THREE.Vector3();
  /** Сумка на поясі водолаза: туди летить підібране сміття. */
  const bagPt = new THREE.Vector3();
  let fadeIn = 0;

  let breath = 2;
  let exhale = 0;
  const mouth = new THREE.Vector3();

  /** Де дельфін, коли водолаз у нього на спині. */
  const seat = { pos: new THREE.Vector3(), quat: new THREE.Quaternion() };
  function frame(dt: number): void {
    T += dt;
    WATER.time.value = T;
    const paused = modal !== null || adPlaying;
    if (!paused) {
      S.time += dt;
      RS.zoneTime[bandOf(diver.pos.z)] += dt;
    }
    platform.gameplay(!paused);

    const towing = helpers.towing;
    input.enabled = !paused && faint <= 0 && !towing;
    const yaw0 = camYaw;
    const pitch0 = camPitch;
    const look = input.takeLook();
    if (look.x) camYaw = wrapAngle(camYaw - look.x * S.sens * (isTouch ? 4.8 / view.w : 0.0018));
    // Мишку вперед — дивимось вище, аж до поверхні води; на себе — згори на дно
    if (look.y) camPitch = clamp(camPitch + look.y * S.sens * (isTouch ? 1.8 / view.h : 0.00144), CAM_PITCH_MIN, CAM_PITCH_MAX);
    const turn = input.turn;
    if (turn && !paused) camYaw = wrapAngle(camYaw - turn * dt * 2);
    looked += Math.abs(wrapAngle(camYaw - yaw0)) + Math.abs(camPitch - pitch0);
    const zoom = input.takeZoom();
    if (zoom) camDist = Math.min(14, Math.max(5, camDist + zoom * 0.005));
    const iv = input.vector;
    const moving = !!(iv.x || iv.y);
    const looking = !!(look.x || look.y || turn);
    if (moving) firstMin.once('fm_move', { how: input.stickOn ? 'stick' : 'keys' });
    if (looking) firstMin.once('fm_look', { how: !look.x && !look.y ? 'keys' : isTouch ? 'touch' : input.locked ? 'lock' : 'mouse' });
    if (goTo && (goTo.state !== 'idle' || towing || paused || faint > 0)) goTo = null;
    if (goTo && (iv.x || iv.y)) {
      // Рух у бік цілі (зазвичай «уперед») автопідпливання не скасовує — лише рух кудись інде
      const m = worldMove(iv);
      const dx = goTo.pos.x - diver.pos.x;
      const dz = goTo.pos.z - diver.pos.z;
      const cos = (m.x * dx + m.z * dz) / ((Math.hypot(m.x, m.z) || 1) * (Math.hypot(dx, dz) || 1));
      if (cos < 0.3) {
        goTo = null;
        firstMin.once('fm_goto_cancel', { how: 'keys' });
      }
    }
    if (adUpgradeWait > 0 && (adUpgradeWait -= dt) <= 0) hud.refreshShop();
    if (tutDoneIn > 0 && (tutDoneIn -= dt) <= 0) {
      // Кінець туторіалу: святковий напис із конфеті без паузи + конкретна наступна ціль
      if (modal === null && !hud.bannerOn) celebrateTutorial();
      else tutDoneIn = 0.5;
    }
    const magnet = stats.magnet;
    const autoTarget = towing ? base : goTo ? goTo.pos : null;
    const px = diver.pos.x;
    const pz = diver.pos.z;
    // У нафтовій плямі пливемо повільніше
    const swim = stats.speed * (inOil ? SALVAGE.oilSlow : 1);
    diver.update(dt, worldMove(iv), swim, magnet, autoTarget, towing ? DOLPHIN.towSpeed : swim, towing);
    // ПК без захопленого курсора (біля кошика з магазином, після Esc) мишка камерою не крутить —
    // тоді камера сама плавно розвертається туди, куди пливе водолаз. Назад (S) не розвертаємо,
    // убік (A/D) — повертаємо поступово, як кермом. Крутить сам (права кнопка, Q/R) — не заважаємо.
    camAutoHold = look.x || turn ? 1.5 : Math.max(0, camAutoHold - dt);
    if (!isTouch && !input.locked && !paused && camAutoHold === 0) {
      const sp = Math.hypot(diver.vel.x, diver.vel.z);
      if (sp > 0.3) {
        const off = Math.sin(wrapAngle(Math.atan2(diver.vel.x, diver.vel.z) - camYaw));
        camYaw = wrapAngle(camYaw + off * Math.min(1, sp / swim) * 1.2 * dt);
      }
    }
    // Крізь станцію не пропливаємо
    const scz = ANCHORS[RS.anchor].z;
    const sod = Math.hypot(diver.pos.x, diver.pos.z - scz);
    if (sod < STATION_RADIUS && sod > 1e-3) {
      diver.pos.x *= STATION_RADIUS / sod;
      diver.pos.z = scz + (diver.pos.z - scz) * (STATION_RADIUS / sod);
    }
    // І крізь стінки корабля, палі причалу й каміння; якщо довго впираємось, пливучи до цілі, — кидаємо ціль
    const walled = collide(px, pz, diver.pos, diver.vel, BODY.r);
    const rocked = collideRocks(diver.pos, diver.vel, BODY.r, diver.pos.y - BODY.below, diver.pos.y + BODY.above);
    stuck = (walled || rocked) && goTo ? stuck + dt : 0;
    if (stuck > 1.2) {
      goTo = null;
      firstMin.once('fm_goto_cancel', { how: 'stuck' });
    }
    const depth = Math.max(0, Math.round(-diver.pos.y));
    const wasBase = atBase;
    atBase = Math.hypot(diver.pos.x - base.x, diver.pos.z - base.z) < WORLD.baseRadius;
    if (wasBase && !atBase && !paused) {
      // Перше пірнання: ще жодної здачі сміття (зі збереження), раз за сесію
      telemetry.track('dive', { first: !dived && S.delivered === 0 });
      dived = true;
    }
    if (towing && atBase) helpers.endTow();
    audio.setTow(helpers.towing && !paused);
    const live = !paused && faint <= 0;
    if (live && (iv.x || iv.y)) swum += Math.hypot(diver.pos.x - px, diver.pos.z - pz);
    // Тихі гребки, коли водолаз пливе сам (клавішами чи до цілі), а не тягне дельфін
    audio.swimming(dt, live && !towing && Math.hypot(diver.vel.x, diver.vel.z) > 0.6);

    // Рука і автосітка водолаза
    if (goTo && live && inReach(goTo)) {
      if (!goTo.special && collect(goTo)) firstMin.pick('goto');
      goTo = null;
    }
    const netBefore = trash.netPicked;
    const got = trash.update(dt, diver.pos, diver.vel, live ? magnet : 0, stats.cargo - cargoUsed(), diver.bagPos(bagPt));
    if (trash.netPicked > netBefore) firstMin.pick('net', trash.netPicked - netBefore);
    if (got.length) {
      cargo.push(...got);
      audio.play('pickup');
      bubbles.emit(diver.pos, 4 * got.length, 0.5, 0.8);
    }

    // Помічники
    if (!paused) {
      out.toDiver.length = 0;
      out.delivered.length = 0;
      diver.seatOf(seat.pos, seat.quat);
      helpers.update(dt, { diver: diver.pos, diverVel: diver.vel, base, free: stats.cargo - cargoUsed() - trash.reserved, active: live && !atBase, trash, seat }, out);
      if (out.toDiver.length) {
        cargo.push(...out.toDiver);
        audio.play('pickup');
      }
      if (out.delivered.length) {
        deliverItems(out.delivered, 'self');
        audio.play('coin');
      }
    }

    const used = cargoUsed();
    const full = used >= stats.cargo;
    diver.setBag(RS.levels.cargo, used / stats.cargo);
    // Мішок повний — великий напис угорі висить і пульсує, доки не здаси улов
    hud.setBagFull(full && !atBase && live ? L.bagFull : null);
    if (full && live) firstMin.once('fm_full');

    // Сітки з тваринами
    const nr = nets.update(dt, diver.pos, camera.position, live);
    if (nr.freed >= 0) {
      bubbles.emit(nets.animalWorldPos(nr.freed, mouth), 40, 2.5, 1.3);
      rescue(nr.freed);
    }

    // Важке сміття й нафта: мішки чіпляються й розпилювач працює самі, коли водолаз поруч
    const sv = salvage.update(dt, diver.pos, { live, bags, lift: RS.levels.lift, spray: RS.levels.sprayer });
    if (nr.cutting >= 0) hud.setAction(L.cutting, nr.progress);
    else if (sv.action) hud.setAction(sv.action === 'attach' ? L.attaching : L.spraying, sv.progress);
    else hud.setAction(null);
    if (sv.used) {
      bags -= sv.used;
      audio.play('buy');
    }
    for (const it of sv.done) {
      const gain = deliverItems([it]);
      hud.toast(fmt(it.special === 'oil' ? L.oilCleaned : L.lifted, { n: gain }), 3, 'good');
      audio.play('deliver');
    }
    hintCd = Math.max(0, hintCd - dt);
    if (sv.need && hintCd <= 0) {
      hintCd = 6;
      hud.toast(sv.need === 'lift' ? L.needLift : sv.need === 'bags' ? L.needBags : L.needSprayer, 3.5, 'warn');
    }
    if (sv.inOil && !inOil && hintCd <= 0) {
      hintCd = 4;
      hud.toast(L.inOil, 2, 'warn');
    }
    inOil = sv.inOil;
    if (!wreckHinted && live && inWreck(diver.pos.x, diver.pos.z)) {
      wreckHinted = true;
      coach.tip(ICON.wreck, L.tut.wreck, 5, L.tut.wreckSub);
    }

    // Медузи
    const st = jellies.update(dt, bands, diver.pos, live && !atBase && !towing);
    if (st.hit) {
      oxygen = Math.max(0.01, oxygen - stats.oxygen * 0.18);
      diver.push(st.dx * 7, st.dz * 7);
      hud.flash();
      hud.toast(L.sting, 1.8, 'warn');
      audio.play('sting');
    }

    // База і кисень
    if (live && atBase) {
      // Заправка повітрям: бульбашки з клапанів балонів станції
      if (oxygen < stats.oxygen && Math.random() < dt * 25) bubbles.emit(world.vent, 1, 0.4, 1.2);
      oxygen = Math.min(stats.oxygen, oxygen + dt * stats.oxygen * 0.8);
      setO2Alarm(false);
      bags = RS.levels.lift;
      deliverCargo();
    } else if (live) {
      // На дельфіні кисень так само тратиться — просто до кошика він довозить швидше
      const drain = Math.max(1e-3, oxygenDrain(depth, RS.levels.suit, RS.levels.deep));
      oxygen -= dt * drain;
      // Чи встигнемо до човна: дорога з запасом (обхід каміння, повороти) проти секунд повітря, що лишились.
      // Спрацювало — тримається, доки не доплив до кошика (інакше блимало б, щойно повернув до човна)
      if (!o2Alarm) {
        const way = Math.max(0, Math.hypot(diver.pos.x - base.x, diver.pos.z - base.z) - WORLD.baseRadius);
        if (oxygen / drain <= (way / swim) * O2_SPARE + O2_MARGIN) {
          setO2Alarm(true);
          firstMin.once('fm_o2', { dist: Math.round(way), bag: cargoUsed() });
        }
      }
      if (o2Alarm && (heartT -= dt) <= 0) {
        audio.play('heart');
        heartT = 0.55 + 0.5 * clamp(oxygen / stats.oxygen / 0.3, 0, 1); // що менше повітря, то частіше
      }
      if (oxygen <= 0) {
        oxygen = 0;
        faint = 1.6;
        setO2Alarm(false);
        teleported = false;
        helpers.endTow();
        lostHaul = cargo.splice(0);
        telemetry.track('faint', { items: lostHaul.length, depth });
        trash.cancelFlying();
        helpers.dropCleaners(trash);
        audio.play('faint');
      }
    }

    // Темрява й ліхтар: світить сам, коли темно; біля кошика заряджається
    dark += (darknessAt(depth) - dark) * (1 - Math.exp(-dt * 1.5));
    lampLit = !!lamp && live && !atBase && dark > LAMP.minDark && battery > 0;
    if (lamp && live && atBase) {
      battery = Math.min(stats.lamp, battery + dt * stats.lamp * LAMP.recharge);
      lampWarned = false;
    } else if (lampLit && !towing) {
      battery = Math.max(0, battery - dt);
      if (battery < stats.lamp * 0.25 && !lampWarned) {
        lampWarned = true;
        hud.toast(L.lampLow, 2.5, 'warn');
      }
      if (battery <= 0) {
        hud.toast(L.lampEmpty, 3.5, 'warn');
        audio.play('deny');
      }
    }
    sight = dark < 0.02 ? Infinity : 60 + ((lampLit ? stats.lampRange : LAMP.offSight) - 60) * dark;
    trash.setSight(diver.pos, sight);
    if (!whaleHinted && lamp && live && bandOf(diver.pos.z) >= 2 && NETS.some((n, i) => n.animal === 'whale' && !RS.rescued[i])) {
      whaleHinted = true;
      coach.tip(ICON.down, L.tut.whale, 6, L.tut.whaleSub);
    }

    // Непритомність: затемнення → телепорт до кошика → світлішання
    if (faint > 0) {
      faint -= dt;
      if (faint <= 0.8 && !teleported) {
        teleported = true;
        diver.place(0, ANCHORS[RS.anchor].z + SPAWN_Z);
        camYaw = 0;
        oxygen = stats.oxygen;
        battery = stats.lamp;
        placeCamera(-1);
        const value = lostHaul.reduce((s, it) => s + it.value, 0);
        const lost = lostHaul.length;
        if (lost > 0 && !S.faints) {
          // Перша непритомність за всю гру — урок, а не покарання: улов лишається (водолаз біля кошика, мішок здасться сам)
          S.faints = 1;
          cargo.push(...lostHaul);
          lostHaul = [];
          hud.banner(L.faintFirst, L.faintFirstSub, 'warn', 5.5);
          markDirty();
        } else if (value > 0 && platform.rewardedAvailable) {
          modal = 'faint';
          hud.showDialog(true, L.faintTitle, fmt(L.faintText, { n: value }), [
            { act: 'faint:keep', label: L.faintKeep, primary: true },
            { act: 'faint:ok', label: L.ok },
          ], 'up-oxygen');
        } else {
          // Сміття не зникає — падає назад на дно, його можна підібрати знову; кажемо, скільки
          trash.restore(lostHaul);
          lostHaul = [];
          hud.toast(lost ? fmt(L.faintLost, { n: lost }) : L.faintTitle, lost ? 4 : 2.5, 'warn');
        }
      }
      hud.setFade(faint > 0.8 ? (1.6 - faint) / 0.8 : Math.max(0, faint) / 0.8);
    } else if (fadeIn > 0) {
      fadeIn -= dt;
      hud.setFade(Math.max(0, fadeIn) / 0.6);
    }

    if (progressDirty) checkProgress();

    // Дихання: видих бульбашками кожні кілька секунд
    breath -= dt;
    if (breath <= 0) {
      breath = 2.8 + Math.random() * 1.2;
      exhale = 0.5;
    }
    if (exhale > 0 && faint <= 0) {
      exhale -= dt;
      if (Math.random() < dt * 30) bubbles.emit(diver.mouth(mouth), 1, 0.05);
    }
    bubbles.update(dt);

    const c = cleanlinessAt(diver.pos.z, bands);
    life.update(dt, bands, (id) => species.has(id));
    world.update(dt, camera, c, depth, dark);
    fx.update(dt, (scene.fog as THREE.FogExp2).density);
    placeCamera(dt);
    world.fadeBoat(dt, camera.position, diver.pos);
    lamp?.update(dt, { head: mouth.copy(diver.pos).setY(diver.pos.y + 0.35), yaw: camYawShown, vel: diver.vel, dark, on: lampLit, charge: battery / stats.lamp, range: stats.lampRange });
    // Відеокарті — лише видимі екземпляри; далі за ~2.4/густину туман ховає все
    const fogFar = Math.min(camera.far, 2.4 / (scene.fog as THREE.FogExp2).density);
    cullInstances(camera, fogFar);
    // Маяк станції рахується в кожному пікселі всього, що освітлене. Його куля дії поза кадром — вимикаємо
    // (з запасом, щоб не перемикати щокадру на межі); обидва варіанти шейдерів уже скомпільовано (див. warmUp)
    if (beaconGate) world.beacon.visible = lightInView(world.beacon, camera.position, fogFar, world.beacon.visible ? 4 : 1);
    updateArrow(dt, full);

    hud.showShop(atBase && live);
    // ПК: курсор захоплений усю гру (вимога CrazyGames), і біля кошика теж — там мишка водить намальований
    // курсор по магазину. Відпускаємо лише в діалогах і на паузі; закрив діалог — захоплюємо знову самі,
    // без зайвого кліку (якщо гравець не відпустив його сам через Esc)
    input.canLock = live;
    input.uiMode = !isTouch && atBase && live;
    if (!live) input.unlock();
    else input.relock();
    input.setLockHint(!isTouch && input.lockAvailable && live && !atBase && !input.locked && !input.relocking ? L.clickToLook : null);
    // Кисень і над головою водолаза; біля кошика з повним балоном він не потрібен. Мішок повний — там же іконка мішка
    const o2 = oxygen / stats.oxygen;
    hud.setOxygen(o2, o2Alarm);
    camera.updateMatrixWorld();
    headPt.copy(diver.pos).setY(diver.pos.y + 0.7).project(camera);
    const headOn = live && (!atBase || o2 < 0.995) && headPt.z < 1 && Math.abs(headPt.x) < 1 && Math.abs(headPt.y) < 1;
    hud.setOxygenHead(o2, headOn ? { x: ((headPt.x + 1) / 2) * view.w, y: ((1 - headPt.y) / 2) * view.h - 6 } : null, o2Alarm, full && !atBase);
    hud.setStats(S.coins, used, stats.cargo, fmt(L.depth, { n: depth }));
    hud.setLift(salvage.any ? bags : null, RS.levels.lift);
    hud.setLamp(lamp ? battery / stats.lamp : null);
    const band = bandOf(diver.pos.z);
    hud.setZone(fmt(L.zoneClean, { zone: zoneName(band), i: band + 1, n: BAND_COUNT, pct: Math.round(bands[band] * 100) }), bands[band], zoneMarks(band));
    hud.setTow(helpers.hasDolphin ? (helpers.towing ? -1 : helpers.towCooldown) : null, L.towReady);
    hud.setKeyHelp(!isTouch, helpers.hasDolphin);
    radar.draw({
      diver: diver.pos,
      heading: diver.group.rotation.y,
      yaw: camYawShown,
      base,
      trash: trash.items,
      nets: NETS,
      rescued: RS.rescued,
      halfWidth: WORLD.halfWidth,
      maxZ: WORLD.maxZ,
      urgent: (o2Alarm || full) && !atBase,
    });

    // Підсвітка сміття під курсором і цілі, до якої пливемо
    hoverThink -= dt;
    if (input.locked) {
      hoverX = view.w / 2; // курсор захоплено — підсвічуємо сміття під прицілом
      hoverY = view.h / 2;
    }
    if (hoverThink <= 0 && hoverX >= 0) {
      hoverThink = 0.08;
      // Підсвічуємо лише те, що справді можна підібрати зараз (клік по дальньому сміттю й далі веде водолаза до нього)
      hovered = live ? pick(hoverX, hoverY, canGrab) : null;
    }
    if (hovered && !canGrab(hovered)) hovered = null;
    renderer.domElement.style.cursor = hovered ? 'pointer' : '';
    // Курсор довго на смітті поруч, а гравець не підбирає — підказати, як (ПК; на телефоні тапають одразу).
    // Хто вже кілька разів здавав сміття, той знає — не показуємо
    hoverFor = hovered && hovered === hoverPrev && !isTouch && S.delivered < GRAB_HINT_UNTIL ? hoverFor + dt : 0;
    hoverPrev = hovered;
    if (hovered && hoverFor >= HINT_AFTER && hinted !== hovered) {
      hinted = hovered;
      hintLeft = HINT_SHOW;
      firstMin.once('fm_hint');
    }
    hintLeft -= dt;
    const hintAt = hintLeft > 0 && hovered && hovered === hinted ? onScreen(hovered.pos, hovered.height + 0.5) : null;
    hud.setGrabHint(hintAt ? fmt(L.grabHint, { key: key('KeyE') }) : null, hintAt);
    if (tutorTrash && tutorTrash.state !== 'idle') tutorTrash = null;
    if (arrowItem && arrowItem.state !== 'idle') arrowItem = null;
    // Кільце: ціль, до якої пливемо (жовте, весь час, поки пливемо), сміття під курсором (зелене),
    // сміття, на яке показує стрілка (бірюзове, зі світінням — видно, до чого пливти)
    const mk = goTo ?? hovered ?? tutorTrash ?? arrowItem;
    marker.visible = !!mk && live;
    markerGlow.visible = marker.visible && !hovered;
    if (mk) {
      marker.position.copy(mk.pos).setY(mk.pos.y + mk.height / 2);
      marker.quaternion.copy(camera.quaternion);
      // Кільце охоплює весь предмет: для авто й контейнера воно більше
      const size = (mk.special ? mk.radius * mk.scale * 1.8 : 1) * (goTo ? 1.2 : 1);
      marker.scale.setScalar(size * (1 + Math.sin(T * 6) * 0.08));
      const color = goTo ? 0xffd166 : mk === hovered && inReach(mk) ? 0x8ff5a8 : 0x7ff0ff;
      markerMat.color.set(color);
      markerGlow.position.copy(marker.position);
      markerGlow.scale.setScalar(size * 1.9 * (1 + Math.sin(T * 3) * 0.08));
      markerGlowMat.color.set(color);
      // Ледь помітне: яскраве додавальне світіння засліплює й ховає саме сміття
      markerGlowMat.opacity = 0.2 + Math.sin(T * 3) * 0.06;
    }
    hud.update(dt);
    // Поки великий напис на екрані — туторіал чекає (не перекривають одне одного)
    coach.update(dt, atBase, paused || faint > 0 || hud.bannerOn);

    firstMin.frame(moving || looking, gameSnap);

    sinceSave += dt;
    if (dirty && sinceSave > 2) save();
  }

  // ---------- плавність: якщо кадри не встигають, знижуємо роздільність ----------
  // Середній FPS міряємо за ~1.5 с. Нижче 50 — зменшуємо pixelRatio на крок. Якщо легше не стало (впираємось
  // не в пікселі, а в процесор чи ліміт екрана), повертаємо як було й нижче не йдемо. Після 20 с плавної гри
  // пробуємо крок угору (сцени бувають легші); почало гальмувати — повертаємо й вище не пробуємо.
  // Телефон: різкість важливіша за 60 FPS — роздільність не знижуємо (на 0.7 картинка помітно пікселізується)
  const PR_MIN = isTouch ? PR_MAX : Math.min(PR_MAX, 0.8);
  let prFloor = PR_MIN;
  let prFloorAt = 0; // коли підняли «підлогу»: через 30 с знову дозволяємо знижувати (сцена могла змінитись — каміння, туторіал)
  let prCeil = PR_MAX;
  let perfT = 0;
  let perfN = 0;
  let perfSkip = 3; // перші секунди — компіляція шейдерів і завантаження, не міряємо
  let smoothFor = 0;
  let tried: { from: number; fps: number } | null = null;
  const setPixelRatio = (p: number) => {
    renderer.setPixelRatio(p);
    resize();
    perfSkip = 0.5;
    perfT = perfN = 0;
  };
  function adaptResolution(raw: number): void {
    if (raw > 0.25) {
      perfT = perfN = 0; // вкладка спала чи довгий ривок — не рахуємо
      return;
    }
    if (perfSkip > 0) {
      perfSkip -= raw;
      return;
    }
    perfT += raw;
    perfN++;
    if (perfT < 1.5) return;
    const fps = perfN / perfT;
    perfT = perfN = 0;
    const pr = renderer.getPixelRatio();
    if (prFloor > PR_MIN && performance.now() - prFloorAt > 30000) prFloor = PR_MIN;
    if (tried) {
      const t = tried;
      tried = null;
      if (pr < t.from && fps < t.fps * 1.08) {
        prFloor = t.from;
        prFloorAt = performance.now();
        return setPixelRatio(t.from);
      }
      if (pr > t.from && fps < 50) {
        prCeil = t.from;
        return setPixelRatio(t.from);
      }
    }
    if (fps < 50 && pr > prFloor) {
      tried = { from: pr, fps };
      smoothFor = 0;
      setPixelRatio(Math.max(prFloor, pr * 0.8));
    } else if (fps >= 57) {
      smoothFor += 1.5;
      if (smoothFor >= 20 && pr < prCeil) {
        tried = { from: pr, fps };
        smoothFor = 0;
        setPixelRatio(Math.min(prCeil, pr / 0.8));
      }
    } else smoothFor = 0;
  }

  // Прогрів, ще під заставкою: один кадр, де видно все — усі екземпляри, сховані об'єкти (дельфін, сітки, хвилі),
  // те, що з'являється лише посеред гри (мішки підйому), — без відсікання камерою. Так відеокарта заздалегідь
  // компілює всі шейдери й отримує всі буфери. Інакше це ставалось посеред гри, коли щось уперше потрапляло
  // в кадр (здебільшого під час повороту камери), — ривок на десятки-сотні мс, на телефоні — до 30 FPS.
  // Друге коло — без маяка станції: варіант шейдерів для beaconGate компілюється у фоні.
  let beaconGate = false;
  function warmUp(): void {
    for (const o of warmups) scene.add(o);
    const saved: [THREE.Object3D, boolean, boolean][] = [];
    scene.traverse((o) => {
      if ((o as THREE.Light).isLight) return;
      saved.push([o, o.visible, o.frustumCulled]);
      o.visible = true;
      o.frustumCulled = false;
    });
    uncullAll();
    renderer.render(scene, camera);
    world.beacon.visible = false;
    const ready = renderer.compileAsync(scene, camera);
    world.beacon.visible = true;
    for (const [o, v, f] of saved) {
      o.visible = v;
      o.frustumCulled = f;
    }
    for (const o of warmups) scene.remove(o);
    ready.then(() => (beaconGate = true)).catch(() => {});
  }

  /** Стан гри для аналітики: зрізи першої хвилини (fm_tick) і exit. tut — підказка туторіалу на екрані (tip — разова порада). */
  function gameSnap(): Record<string, string | number | null> {
    const step = coach.active;
    return {
      tut: step ? (step.temp ? 'tip' : step.id) : null,
      o2: Math.round((Math.max(0, oxygen) / stats.oxygen) * 100),
      bag: cargoUsed(),
      dist: Math.round(Math.hypot(diver.pos.x - base.x, diver.pos.z - base.z)),
    };
  }
  telemetry.onExit(() => ({ ...firstMin.exit(), ...gameSnap() }));

  const clock = new THREE.Timer();
  let first = true;
  renderer.setAnimationLoop(() => {
    clock.update();
    const raw = clock.getDelta();
    const dt = Math.min(raw, 0.05);
    adaptResolution(raw);
    frame(dt);
    if (first) {
      warmUp();
      cullInstances(camera, Math.min(camera.far, 2.4 / (scene.fog as THREE.FogExp2).density));
    }
    renderer.render(scene, camera);
    if (first) {
      first = false;
      platform.loadingStop();
      showLoading(false);
      if (travelled) telemetry.track('travel_ready', { ms: Math.round(performance.now() - travelAt) });
      else {
        telemetry.track('ready', { ms: Math.round(performance.now()), pr: renderer.getPixelRatio(), touch: isTouch, new: fresh, ...bootMs });
        firstMin.begin(fresh);
      }
    }
  });

  stopGame = () => {
    renderer.setAnimationLoop(null);
    ctl.abort();
    audio.setTow(false);
    disposeScene(scene);
    renderer.renderLists.dispose();
    // HUD, джойстик, приціл — усе, крім полотна WebGL, яке лишається для нового моря
    for (const el of [...app.children]) if (el !== renderer.domElement) el.remove();
  };

  // Доступ із консолі для налагодження (лише в dev)
  if (import.meta.env.DEV) {
    Object.assign(window, {
      game: {
        S,
        diver,
        trash,
        helpers,
        jellies,
        life,
        fx,
        get bands() {
          return bands;
        },
        get oxygen() {
          return oxygen;
        },
        get dark() {
          return dark;
        },
        get battery() {
          return battery;
        },
        set battery(v: number) {
          battery = v;
        },
        nets,
        world,
        get modal() {
          return modal;
        },
        cargo,
        /** Прогнати n кадрів без rAF (працює й у фоновій вкладці). */
        tick(n = 60, dt = 1 / 60) {
          for (let i = 0; i < n; i++) frame(dt);
          renderer.render(scene, camera);
        },
        // Для запису трейлера (scripts/trailer): покадрово, без rAF, з власною камерою
        renderer,
        scene,
        camera,
        step: (dt: number) => frame(dt),
        render: () => renderer.render(scene, camera),
        stopLoop: () => renderer.setAnimationLoop(null),
        get pitch() {
          return camPitch;
        },
        set pitch(v: number) {
          camPitch = v;
        },
        get dist() {
          return camDist;
        },
        set dist(v: number) {
          camDist = v;
        },
        snapCamera: () => placeCamera(-1),
        /** Більше не писати збереження (трейлер підміняє його своїм і потім повертає справжнє). */
        freezeSave: () => (resetting = true),
        rebuild,
        rescue,
        RS,
        /** Поставити ціль, як після кліку по сміттю (водолаз пливе й підбирає). */
        setGoTo(it: TrashItem | null) {
          goTo = it;
        },
        teleport(x: number, z: number) {
          diver.place(x, z);
          placeCamera(-1);
        },
        coins(n: number) {
          S.coins = n;
          hud.refreshShop();
        },
        action: (a: string) => hud.onAction(a),
        get goTo() {
          return goTo;
        },
        get yaw() {
          return camYaw;
        },
        set yaw(v: number) {
          camYaw = v;
          placeCamera(-1);
        },
        /** Клацнути по предмету так, як це зробив би гравець. */
        tapItem(it: TrashItem) {
          proj.copy(it.pos).project(camera);
          input.onTap(((proj.x + 1) / 2) * view.w, ((1 - proj.y) / 2) * view.h);
        },
        grabNearest,
        /** Зібрати все сміття поясу (для перевірки прогресії). */
        cleanBand(b: number, frac = 1) {
          const list = trash.items.filter((it) => it.band === b && it.state === 'idle');
          deliverItems(list.slice(0, Math.ceil(list.length * frac)));
        },
      },
    });
  }
}
