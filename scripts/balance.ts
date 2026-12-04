// Перевірка балансу: дохід і витрати по морях + грубий симулятор гравця (коли що купується).
// Запуск після кожної зміни цін:   node scripts/balance.ts
// З рекламою (безкоштовний рівень за перегляд, щойно мине AD_UPGRADE.cooldown):   node scripts/balance.ts --ads
// Симулятор умовний: гравець чистить сміття від берега вглиб і щоразу купує найдешевше, що може.
// Час відкалібровано під реальний замір бухти (~17 хв); важливі пропорції, а не секунди.
import {
  AD_UPGRADE,
  BAND_COUNT,
  CLEANERS,
  REGIONS,
  REGION_IDS,
  TRASH_EXTRA,
  TRASH_STATS,
  UPGRADES,
  cleanerCost,
  gearCap,
  milestoneBonus,
  netBonus,
  oxygenDrain,
  speciesBonus,
  statsFor,
  trashValue,
  trashWeight,
  upgradeCost,
  useRegion,
  type Levels,
  type RegionId,
} from '../src/config.ts';

const ADS = process.argv.includes('--ads');

// Орієнтовна глибина кожного поясу, м (рельєф — у world.ts)
const DEPTH: Record<RegionId, number[]> = {
  bay: [4, 11, 21, 31],
  reef: [3, 8, 18, 32],
  kelp: [5, 13, 22, 32],
  harbor: [5, 11, 18, 27],
  trench: [8, 20, 34, 48],
};
const HAND = 3.2; // с, щоб помітити й підібрати предмет рукою
const HAND_NET = 1.8; // с, коли працює автосітка
const OVERHEAD = 5; // с між пірнаннями: здача, магазин
const CLEANER_RATE = 0.035; // предметів за секунду від однієї риби-прибиральника
const TURTLE_RATE = 0.02; // предметів за секунду від однієї черепахи (возить сама)
const SEAL_RATE = 0.03; // тюлень швидший (SEAL.speed / TURTLE.speed ≈ 1.5)

interface Item {
  z: number;
  value: number;
  slots: number;
  big: boolean;
  clean: number;
  band: number;
  special?: 'lift' | 'oil';
  bags: number;
}

function rng(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Те саме розподілення, що й у TrashField (trash.ts). */
function makeTrash(id: RegionId): Item[] {
  const R = REGIONS[id];
  const rand0 = rng(R.seed);
  const bandLen = R.maxZ / BAND_COUNT;
  const bandOf = (z: number) => Math.min(BAND_COUNT - 1, Math.max(0, Math.floor(z / bandLen)));
  const items: Item[] = [];
  const push = (model: string, z: number) => {
    const k = TRASH_STATS[model];
    items.push({ z, value: trashValue(k.value), slots: k.slots, big: !!k.big, clean: k.clean ?? 1, band: bandOf(z), special: k.special, bags: k.bags ?? 0 });
  };
  // Основне розкидане сміття, далі TRASH_EXTRA — зі своїм генератором (як у trash.ts)
  const r2 = rng(R.seed ^ 0x2f6a1c3b);
  const total = R.trashCount + Math.round(R.trashCount * TRASH_EXTRA);
  for (let i = 0; i < total; i++) {
    const rand = i < R.trashCount ? rand0 : r2;
    const z = 5 + Math.pow(rand(), 1.1) * (R.maxZ - 8);
    const ok = R.trash.filter((t) => t.minZ <= z);
    const w = (t: (typeof ok)[number]) => trashWeight(t.weight, TRASH_STATS[t.model].value, z, R.maxZ);
    let r = rand() * ok.reduce((s, t) => s + w(t), 0);
    const t = ok.find((t) => (r -= w(t)) <= 0) ?? ok[0];
    push(t.model, z);
  }
  for (const s of R.salvage ?? []) push(s.model, s.z);
  return items.sort((a, b) => a.z - b.z);
}

const fmtT = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const pad = (s: string | number, n: number) => String(s).padStart(n);

// ---------- стан гравця, спільний для всіх морів (спорядження, прибиральники й тварини — у кожному морі свої) ----------
let levels: Levels;
let coins = 0;
let cleaners = 0;
let cleanerFound = false;
let turtles = 0;
let seals = 0;
let clock = 0;
let lastAd = -Infinity;
let adsTotal = 0;
const simRand = rng(1);

for (const [tier, id] of REGION_IDS.entries()) {
  useRegion(id);
  const R = REGIONS[id];
  levels = { oxygen: 0, cargo: 0, speed: 0, magnet: 0, suit: 0, lift: 0, sprayer: 0, lamp: 0, deep: 0 };
  cleaners = 0;
  turtles = 0;
  seals = 0;
  const items = makeTrash(id);

  // ---------- статичний підсумок ----------
  const incTrash = items.reduce((s, it) => s + it.value, 0);
  let incMile = 0;
  for (let b = 0; b < BAND_COUNT; b++) for (let q = 1; q <= 4; q++) incMile += milestoneBonus(b, q);
  const incSpecies = R.species.reduce((s, sp) => s + speciesBonus(sp.band), 0);
  const incNets = R.nets.length * netBonus();
  const income = incTrash + incMile + incSpecies + incNets;
  let costGear = 0;
  for (const u of UPGRADES) {
    for (let l = 0; l < gearCap(u, tier); l++) costGear += upgradeCost(u, l);
  }
  let costCleaners = 0;
  for (let n = 0; n < CLEANERS.max; n++) costCleaners += cleanerCost(n);
  const costAnchors = R.anchors.reduce((s, a) => s + a.cost, 0);
  const cost = costGear + costCleaners + costAnchors;
  const avgItem = incTrash / items.length;

  // ---------- симуляція ----------
  const start = clock;
  const coinsIn = coins;
  const left = items.slice();
  const bandTotal = new Array(BAND_COUNT).fill(0);
  // Як у грі: пояс чистішає, щойно сміття зрушили з дна, а не коли його здали
  const bandTaken = new Array(BAND_COUNT).fill(0);
  for (const it of items) bandTotal[it.band] += it.clean;
  const bandLeft = bandTotal.map((_, b) => items.filter((it) => it.band === b).length);
  const clean = (b: number) => bandTaken[b] / bandTotal[b];
  const miles = new Array(BAND_COUNT).fill(0);
  const found = new Set<string>();
  const rescued = R.nets.map(() => false);
  let anchorsOwned = 0;
  const buys: { t: number; what: string; cost: number }[] = [];
  let dives = 0;
  let allBoughtAt = -1;
  let ads = 0;

  const bandArea = (2 * (R.halfWidth - 7) * R.maxZ) / BAND_COUNT;

  function progress(): void {
    for (let b = 0; b < BAND_COUNT; b++) {
      const q = Math.floor(clean(b) * 4 + 1e-6);
      while (miles[b] < q) coins += milestoneBonus(b, ++miles[b]);
    }
    for (const sp of R.species) {
      if (found.has(sp.id) || sp.at === null || clean(sp.band) < sp.at) continue;
      found.add(sp.id);
      coins += speciesBonus(sp.band);
      if (sp.id === 'cleaner') cleanerFound = true;
    }
    // Сітку ріжуть, коли пояс із нею вже почали чистити
    R.nets.forEach((n, i) => {
      const b = Math.min(BAND_COUNT - 1, Math.floor(n.z / (R.maxZ / BAND_COUNT)));
      if (rescued[i] || clean(b) < 0.3) return;
      rescued[i] = true;
      coins += netBonus();
      const sp = R.species.find((s) => s.id === n.animal);
      if (sp && !found.has(sp.id)) {
        found.add(sp.id);
        coins += speciesBonus(sp.band);
      }
      if (n.animal === 'turtle') turtles++;
      else if (n.animal === 'seal') seals++;
    });
  }

  /** Предмет зрушили з дна: пояс одразу чистішає, віхи й види відкриваються під час пірнання. */
  function take(it: (typeof items)[number]): void {
    bandTaken[it.band] += it.clean;
    bandLeft[it.band]--;
    progress();
  }

  /** Що можна купити зараз: [назва, ціна, купити]. */
  function shopList(): [string, number, () => void][] {
    const list: [string, number, () => void][] = [];
    for (const u of UPGRADES) {
      if (levels[u.id] < gearCap(u, tier)) list.push([`${u.id}${levels[u.id] + 1}`, upgradeCost(u, levels[u.id]), () => levels[u.id]++]);
    }
    if (cleanerFound && cleaners < CLEANERS.max) list.push([`cleaner${cleaners + 1}`, cleanerCost(cleaners), () => cleaners++]);
    const next = R.anchors[anchorsOwned + 1];
    if (next && clean(next.needBand) >= next.needClean) list.push([`anchor${anchorsOwned + 1}`, next.cost, () => anchorsOwned++]);
    return list;
  }

  function shop(): void {
    for (;;) {
      const list = shopList().sort((a, b) => a[1] - b[1]);
      // Якір — першим: гравець хоче ближче до нового поясу
      const anchor = list.find((x) => x[0].startsWith('anchor') && x[1] <= coins);
      const pick = anchor ?? list.find((x) => x[1] <= coins);
      if (!pick) break;
      coins -= pick[1];
      pick[2]();
      buys.push({ t: clock - start, what: pick[0], cost: pick[1] });
    }
    // Реклама: безкоштовний рівень найдешевшого, на що бракує монет
    if (ADS && clock - lastAd >= AD_UPGRADE.cooldown) {
      const pick = shopList()
        .filter((x) => !x[0].startsWith('anchor'))
        .sort((a, b) => a[1] - b[1])[0];
      if (pick) {
        pick[2]();
        lastAd = clock;
        ads++;
        buys.push({ t: clock - start, what: `${pick[0]}▶`, cost: 0 });
      }
    }
    if (allBoughtAt < 0 && !shopList().some((x) => !x[0].startsWith('anchor'))) allBoughtAt = clock - start;
  }

  while (left.length) {
    const st = statsFor(levels);
    const anchorZ = R.anchors[anchorsOwned].z;
    let pos = anchorZ;
    let slots = st.cargo;
    let bags = levels.lift;
    let t = 0;
    let haul = 0;
    const net = st.magnet;
    const helperRate = cleaners * CLEANER_RATE;
    for (let i = 0; i < left.length; ) {
      const it = left[i];
      if ((it.special === 'lift' && bags < it.bags) || (it.special === 'oil' && levels.sprayer < 1) || it.slots > slots) {
        i++;
        continue;
      }
      const drain = oxygenDrain(DEPTH[id][it.band], levels.suit, levels.deep);
      const step = Math.max(0.5, Math.sqrt(bandArea / Math.max(1, bandLeft[it.band])) - net) + Math.abs(it.z - pos) * 0.3;
      const work = it.special === 'lift' ? 1.5 + 3 : it.special === 'oil' ? 1 / (0.25 + 0.12 * levels.sprayer) : net ? HAND_NET : HAND;
      const dt = step / st.speed + work;
      const back = (Math.abs(it.z - anchorZ) + 6) / st.speed;
      if ((t + dt + back) * drain > st.oxygen) break;
      t += dt;
      pos = it.z;
      haul += it.value;
      if (!it.special) slots -= it.slots;
      else if (it.special === 'lift') bags -= it.bags;
      take(it);
      left.splice(i, 1);
      // Риби-прибиральники підносять дрібне сміття, поки водолаз працює
      let extra = Math.floor(dt * helperRate + simRand());
      for (let j = 0; extra > 0 && j < left.length && slots > 0; j++) {
        const e = left[j];
        if (e.special || e.big) continue;
        haul += e.value;
        slots--;
        take(e);
        left.splice(j--, 1);
        extra--;
      }
      if (slots <= 0) break;
    }
    if (t === 0) t = 20; // нічого не влізло — гравець марно пірнув
    // Черепахи й тюлені самі возять сміття на станцію
    const turtleN = Math.min(left.filter((e) => !e.special).length, Math.floor((t + OVERHEAD) * (turtles * TURTLE_RATE + seals * SEAL_RATE)));
    for (let k = 0; k < turtleN; k++) {
      const j = left.findIndex((e) => !e.special);
      const e = left[j];
      haul += e.value;
      take(e);
      left.splice(j, 1);
    }
    const ret = (Math.abs(pos - anchorZ) + 6) / st.speed;
    clock += t + ret + OVERHEAD;
    coins += haul;
    dives++;
    progress();
    shop();
    if (dives > 2000) throw new Error(`${id}: гравець застряг (немає потрібного спорядження?)`);
  }
  const dur = clock - start;
  adsTotal += ads;

  // ---------- звіт ----------
  const gaps = buys.map((b, i) => b.t - (i ? buys[i - 1].t : 0));
  const first = buys[0]?.t ?? 0;
  const in3 = buys.filter((b) => b.t <= 180).length;
  console.log(
    `\n${id.toUpperCase()} ×${R.valueMul}   середній предмет ${avgItem.toFixed(1)} 💰` +
      `\n  дохід   ${pad(income, 6)} = сміття ${incTrash} + віхи ${incMile} + види ${incSpecies} + сітки ${incNets}` +
      `\n  витрати ${pad(cost, 6)} = спорядження ${costGear}${costCleaners ? ` + риби ${costCleaners}` : ''} + якорі ${costAnchors}` +
      `   → ${income - cost >= 0 ? '+' : ''}${income - cost}  (з попереднього моря ${coinsIn})` +
      `\n  сим: ${fmtT(dur)} хв, пірнань ${dives}, покупок ${buys.length}${ADS ? ` (за рекламу ${ads})` : ''};` +
      ` перша ${fmtT(first)}, за перші 3 хв — ${in3}; у середньому раз на ${fmtT(dur / Math.max(1, buys.length))}, найдовша пауза ${fmtT(Math.max(0, ...gaps))}` +
      `\n       усе спорядження ${allBoughtAt < 0 ? 'НЕ куплено' : `куплено на ${fmtT(allBoughtAt)} (${Math.round((allBoughtAt / dur) * 100)}% часу моря)`}, лишилось ${coins} 💰`,
  );
  console.log(`  ${buys.map((b) => `${fmtT(b.t)} ${b.what}${b.cost ? ` ${b.cost}` : ''}`).join(' · ')}`);
}
console.log(`\nУсього: ${fmtT(clock)} хв${ADS ? `, реклам за рівні: ${adsTotal}` : ''}`);
