import { L } from './i18n';

export type ShopTab = 'gear' | 'helpers' | 'boat' | 'map';

export interface Card {
  act: string;
  title: string;
  desc: string;
  price: string;
  /** buy — можна натиснути; ad — монет бракує, але можна за рекламу; off — бракує монет; done — інформаційна; locked — ще закрито. */
  state: 'buy' | 'ad' | 'off' | 'done' | 'locked';
  pips?: [number, number];
}

export interface LogEntry {
  name: string;
  desc: string;
  found: boolean;
  color: string;
  zone: string;
}

export interface DialogButton {
  act: string;
  label: string;
  primary?: boolean;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** HTML-інтерфейс поверх canvas. Пише в DOM лише коли значення змінилось. */
export class Hud {
  /** Усі натискання кнопок приходять сюди як рядок `data-act`. */
  onAction: (act: string) => void = () => {};
  /** Картки для вкладки магазину. */
  shopCards: (tab: ShopTab) => Card[] = () => [];
  tab: ShopTab = 'gear';

  private readonly el: Record<string, HTMLElement> = {};
  private readonly cache = new Map<HTMLElement, string>();
  private readonly toasts: { el: HTMLElement; time: number }[] = [];
  private lastCoins = -1;
  private shopOn = false;

  constructor(root: HTMLElement) {
    root.insertAdjacentHTML(
      'beforeend',
      `<div class="hud">
        <div class="top">
          <div class="o2"><div class="o2-fill"></div><span>O₂</span></div>
          <div class="stats"><span class="coins"></span><span class="cargo"></span><span class="lift"></span><span class="lamp"></span><span class="depth"></span></div>
          <div class="tools">
            <button class="icon" data-act="log" aria-label="log">📖</button>
            <button class="icon mute" data-act="mute" aria-label="sound">🔊</button>
          </div>
        </div>
        <div class="zone"><span class="zone-name"></span><div class="bar"><div class="zone-fill"></div></div></div>
        <div class="toasts"></div>
        <div class="action"><span class="action-label"></span><div class="bar"><div class="action-fill"></div></div></div>
        <button class="tow" data-act="tow"><span>🐬</span><small class="tow-label"></small></button>
        <button class="adnet" data-act="adnet"><span>🧲</span><b class="adnet-title"></b><small class="adnet-label"></small></button>
        <div class="shop">
          <div class="tabs">
            <button data-act="tab:gear">${L.tabs.gear}</button>
            <button data-act="tab:helpers">${L.tabs.helpers}</button>
            <button data-act="tab:boat">${L.tabs.boat}</button>
            <button data-act="tab:map">${L.tabs.map}</button>
          </div>
          <div class="cards"></div>
        </div>
        <div class="modal log-modal"><div class="panel log-panel"></div></div>
        <div class="modal dialog-modal"><div class="panel dialog-panel"></div></div>
        <div class="flash"></div>
        <div class="fade"></div>
        <div class="fps"></div>
        <div class="debug"></div>
      </div>`,
    );
    const hud = root.querySelector<HTMLElement>('.hud')!;
    for (const k of [
      'o2', 'o2-fill', 'coins', 'cargo', 'lift', 'lamp', 'depth', 'mute', 'zone-name', 'zone-fill', 'toasts', 'action', 'action-label',
      'action-fill', 'tow', 'tow-label', 'adnet', 'adnet-title', 'adnet-label', 'shop', 'tabs', 'cards', 'log-modal', 'log-panel', 'dialog-modal', 'dialog-panel',
      'flash', 'fade', 'fps', 'debug',
    ]) {
      this.el[k] = hud.querySelector<HTMLElement>(`.${k}`)!;
    }
    hud.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
      if (!b || (b as HTMLButtonElement).disabled) return;
      const act = b.dataset.act!;
      if (act.startsWith('tab:')) {
        this.tab = act.slice(4) as ShopTab;
        this.refreshShop();
      }
      this.onAction(act);
    });
    // Кнопки не повинні запускати джойстик
    hud.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('button, .panel, .shop')) e.stopPropagation();
    });
  }

  private text(el: HTMLElement, s: string): void {
    if (this.cache.get(el) === s) return;
    this.cache.set(el, s);
    el.textContent = s;
  }

  private html(el: HTMLElement, s: string): boolean {
    if (this.cache.get(el) === s) return false;
    this.cache.set(el, s);
    el.innerHTML = s;
    return true;
  }

  setOxygen(frac: number): void {
    this.el['o2-fill'].style.transform = `scaleX(${Math.max(0, frac).toFixed(3)})`;
    this.el.o2.classList.toggle('low', frac < 0.25);
  }

  setStats(coins: number, used: number, cap: number, depth: string): void {
    if (coins > this.lastCoins && this.lastCoins >= 0) {
      const c = this.el.coins;
      c.classList.remove('bump');
      void c.offsetWidth;
      c.classList.add('bump');
    }
    this.lastCoins = coins;
    this.text(this.el.coins, `💰 ${coins}`);
    this.text(this.el.cargo, `🎒 ${used}/${cap}`);
    this.el.cargo.classList.toggle('full', used >= cap);
    this.text(this.el.depth, depth);
  }

  /** Надувні мішки: скільки лишилось на це пірнання; null — сховати (у регіоні немає важкого сміття). */
  setLift(left: number | null, max = 0): void {
    const el = this.el.lift;
    el.hidden = left === null;
    if (left === null) return;
    this.text(el, `🎈 ${left}/${max}`);
    el.classList.toggle('full', max > 0 && left === 0);
  }

  /** Заряд ліхтаря 0…1; null — сховати (у морі немає темряви). */
  setLamp(charge: number | null): void {
    const el = this.el.lamp;
    el.hidden = charge === null;
    if (charge === null) return;
    this.text(el, `🔦 ${Math.ceil(charge * 100)}%`);
    el.classList.toggle('low', charge < 0.25);
  }

  setZone(label: string, clean: number): void {
    this.text(this.el['zone-name'], label);
    this.el['zone-fill'].style.transform = `scaleX(${clean.toFixed(3)})`;
  }

  setMuted(m: boolean): void {
    this.text(this.el.mute, m ? '🔇' : '🔊');
  }

  toast(msg: string, sec = 2.4, kind = ''): void {
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = msg;
    this.el.toasts.appendChild(el);
    requestAnimationFrame(() => el.classList.add('on'));
    this.toasts.push({ el, time: sec });
    while (this.toasts.length > 3) this.toasts.shift()!.el.remove();
  }

  /** Прогрес дії (різання сітки); label=null — сховати. */
  setAction(label: string | null, progress = 0): void {
    this.el.action.classList.toggle('on', label !== null);
    if (label === null) return;
    this.text(this.el['action-label'], label);
    this.el['action-fill'].style.transform = `scaleX(${progress.toFixed(3)})`;
  }

  /** null — дельфіна немає; 0 — готовий; >0 — секунд до готовності; −1 — буксирує. */
  setTow(state: number | null, hint: string): void {
    const b = this.el.tow as HTMLButtonElement;
    b.classList.toggle('on', state !== null);
    if (state === null) return;
    b.disabled = state !== 0;
    b.classList.toggle('active', state < 0);
    this.text(this.el['tow-label'], state > 0 ? `${Math.ceil(state)}` : state === 0 ? hint : '');
  }

  /** null — сховати; 0 — можна подивитись рекламу; >0 — секунд дії автосітки. */
  setAdNet(state: number | null, title: string, ready: string): void {
    const b = this.el.adnet as HTMLButtonElement;
    b.classList.toggle('on', state !== null);
    if (state === null) return;
    b.disabled = state > 0;
    b.classList.toggle('active', state > 0);
    this.text(this.el['adnet-title'], title);
    this.text(this.el['adnet-label'], state > 0 ? `${Math.ceil(state)} с` : ready);
  }

  showShop(on: boolean): void {
    if (on && !this.shopOn) this.refreshShop();
    this.shopOn = on;
    this.el.shop.classList.toggle('on', on);
  }

  refreshShop(): void {
    for (const b of this.el.tabs.querySelectorAll<HTMLButtonElement>('button')) {
      b.classList.toggle('sel', b.dataset.act === `tab:${this.tab}`);
    }
    const cards = this.shopCards(this.tab);
    this.html(
      this.el.cards,
      cards
        .map((c) => {
          const pips = c.pips
            ? `<span class="pips">${'<i class="f"></i>'.repeat(c.pips[0])}${'<i></i>'.repeat(c.pips[1] - c.pips[0])}</span>`
            : '';
          return `<button class="card ${c.state}" data-act="${c.act}" ${c.state === 'buy' || c.state === 'ad' ? '' : 'disabled'}>
            <b>${esc(c.title)}</b>${pips}<small>${esc(c.desc)}</small><em>${esc(c.price)}</em></button>`;
        })
        .join(''),
    );
  }

  showLog(open: boolean, entries: LogEntry[] = [], zones: { name: string; clean: number }[] = [], found = '', resetLabel = ''): void {
    this.el['log-modal'].classList.toggle('on', open);
    if (!open) return;
    const z = zones
      .map(
        (zz) =>
          `<div class="lz"><span>${esc(zz.name)}</span><div class="bar"><div style="transform:scaleX(${zz.clean.toFixed(3)})"></div></div><b>${Math.round(zz.clean * 100)}%</b></div>`,
      )
      .join('');
    const g = entries
      .map(
        (e) =>
          `<div class="entry ${e.found ? 'found' : ''}"><i style="background:${e.found ? e.color : '#2a3c48'}"></i><div><b>${esc(e.name)}</b><small>${esc(e.desc)}</small><span>${esc(e.zone)}</span></div></div>`,
      )
      .join('');
    this.html(
      this.el['log-panel'],
      `<div class="head"><h2>${esc(L.logTitle)}</h2><button class="icon" data-act="close">✕</button></div>
       <div class="log-zones">${z}</div>
       <div class="log-grid">${g}</div>
       <div class="foot"><span>${esc(found)}</span><button class="danger" data-act="reset">${esc(resetLabel)}</button></div>`,
    );
  }

  showDialog(open: boolean, title = '', text = '', buttons: DialogButton[] = []): void {
    this.el['dialog-modal'].classList.toggle('on', open);
    if (!open) return;
    this.html(
      this.el['dialog-panel'],
      `<h2>${esc(title)}</h2><p>${esc(text)}</p><div class="btns">${buttons
        .map((b) => `<button class="${b.primary ? 'primary' : ''}" data-act="${b.act}">${esc(b.label)}</button>`)
        .join('')}</div>`,
    );
  }

  flash(): void {
    const f = this.el.flash;
    f.classList.remove('on');
    void f.offsetWidth;
    f.classList.add('on');
  }

  setFps(s: string): void {
    this.text(this.el.fps, s);
  }

  /** Debug-оверлей (dev або ?debug): кілька рядків моноширинного тексту. */
  setDebug(s: string): void {
    this.text(this.el.debug, s);
  }

  setFade(a: number): void {
    this.el.fade.style.opacity = a.toFixed(3);
  }

  update(dt: number): void {
    for (let i = this.toasts.length - 1; i >= 0; i--) {
      const t = this.toasts[i];
      t.time -= dt;
      if (t.time <= 0) {
        t.el.classList.remove('on');
        const el = t.el;
        setTimeout(() => el.remove(), 300);
        this.toasts.splice(i, 1);
      }
    }
  }
}
