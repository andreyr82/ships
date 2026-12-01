import type {
  Fort,
  GameEvent,
  GameMap,
  PortDef,
  Pos,
  Ship,
  ShipTypeId,
  Side,
  WindState,
} from './types';
import { DIRS } from './types';
import {
  ADVANTAGE_MIN_SHIPS,
  ADVANTAGE_SHIP_RATIO,
  FORT_REPAIR_RATE,
  FORT_REPAIR_SHIPS,
  PORT_CAPACITY,
  ROYAL_CAPTURE_TURNS,
  SHIP_SPECS,
  ALL_SHIP_TYPES,
  hullOf,
  makeFort,
  sideName,
  spec,
} from './constants';
import { generateMap } from './mapgen';
import { fireRoll, spin, type WheelResult } from './wheel';
import {
  capacityOf,
  cellAt,
  moveTargets,
  stormDrift,
} from './movement';
import { fortHullOf, fortInRange, fortShotsOf, shipCanFire, shipInRange } from './combat';
import { mulberry32, shuffle, type Rng } from './rng';

const SHIP_NAMES = [
  'Голиаф', 'Бастинда', 'Аврора', 'Наутилус', 'Меридиан', 'Вихрь', 'Циклон', 'Аргус',
  'Пегас', 'Тритон', 'Комета', 'Сирена', 'Фортуна', 'Орион', 'Левиафан', 'Альбатрос',
  'Нептун', 'Посейдон', 'Кракен', 'Феникс', 'Тайфун', 'Дельфин', 'Кит', 'Гарпуна',
  'Заря', 'Вестник', 'Цитадель', 'Резолют', 'Дредноут', 'Минерва',
];

export type Phase = 'spin' | 'action' | 'gameOver';

export class Game {
  map: GameMap;
  ships: Ship[] = [];
  forts: Fort[] = [];
  turnSide: Side = 0;
  turn = 1;
  wind: WindState | null = null;
  phase: Phase = 'spin';
  gameOver: { winner: Side; reason: string } | null = null;
  /** Захват королевского порта: кто и сколько полных ходов стоит. */
  royalCapture: { side: Side; turns: number } | null = null;
  rng: Rng;

  private listeners: ((e: GameEvent) => void)[] = [];
  private nextShipId = 0;
  private nameIdx = 0;

  constructor(seed: number) {
    this.rng = mulberry32(seed ^ 0x9e3779b9);
    const { map, deployment } = generateMap(seed);
    this.map = map;
    this.forts = map.ports.filter((p) => !p.royal).map((p) => makeFort(p.id, p.side, p.line!));
    for (const side of [0, 1] as Side[]) {
      const cards: ShipTypeId[] = [];
      for (const t of ALL_SHIP_TYPES) {
        for (let i = 0; i < SHIP_SPECS[t].count; i++) cards.push(t);
      }
      const shuffled = shuffle(this.rng, cards);
      let ci = 0;
      for (const dep of deployment[side]) {
        for (let k = 0; k < dep.count; k++) {
          this.spawnShip(shuffled[ci++], side, dep.portId);
        }
      }
    }
    this.resetTurnFlags();
  }

  onEvent(cb: (e: GameEvent) => void): void {
    this.listeners.push(cb);
  }

  private emit(e: GameEvent): void {
    for (const l of this.listeners) l(e);
  }

  log(text: string, cls = ''): void {
    this.emit({ kind: 'log', text, cls, side: this.turnSide });
  }

  private spawnShip(type: ShipTypeId, side: Side, portId: number): void {
    const port = this.port(portId)!;
    const { w, h } = this.map;
    // BFS от клеток порта: корабли занимают ближайшие свободные морские клетки
    // (не более одной в клетке), оставаясь соединёнными с гаванью.
    const visited = new Int32Array(w * h).fill(-1);
    const order: Pos[] = [];
    const queue: number[] = [];
    for (const c of port.cells) {
      const i = c.y * w + c.x;
      if (visited[i] === -1) {
        visited[i] = 0;
        order.push({ x: c.x, y: c.y });
        queue.push(i);
      }
    }
    for (let qi = 0; qi < queue.length; qi++) {
      const i = queue[qi];
      const x = i % w;
      const y = Math.floor(i / w);
      for (const d of DIRS) {
        const nx = x + d.dx;
        const ny = y + d.dy;
        if (nx < 0 || nx >= w || ny < 0 || ny >= h) continue;
        const ni = ny * w + nx;
        if (visited[ni] !== -1) continue;
        // Корабли стоят только на море, связанном с гаванью: BFS идёт по воде.
        if (this.map.cells[ni].kind !== 'sea') continue;
        visited[ni] = visited[i] + 1;
        order.push({ x: nx, y: ny });
        queue.push(ni);
      }
    }
    for (const c of order) {
      if (this.shipsAt(c.x, c.y).length === 0) {
        this.ships.push({
          id: this.nextShipId++,
          type,
          side,
          pos: { x: c.x, y: c.y },
          holes: 0,
          shotsLeft: 0,
          moved: false,
          fired: false,
          repairing: false,
          inRepairCrew: false,
          sunk: false,
          name: SHIP_NAMES[this.nameIdx++ % SHIP_NAMES.length],
        });
        return;
      }
    }
    // Крайний случай — до 2 кораблей в клетке порта.
    for (const c of port.cells) {
      if (this.shipsAt(c.x, c.y).length < 2) {
        this.ships.push({
          id: this.nextShipId++,
          type,
          side,
          pos: { x: c.x, y: c.y },
          holes: 0,
          shotsLeft: 0,
          moved: false,
          fired: false,
          repairing: false,
          inRepairCrew: false,
          sunk: false,
          name: SHIP_NAMES[this.nameIdx++ % SHIP_NAMES.length],
        });
        return;
      }
    }
    throw new Error(`Не удалось разместить корабль у порта ${portId}`);
  }

  // ===== Запросы =====

  port(portId: number): PortDef | undefined {
    return this.map.ports.find((p) => p.id === portId);
  }

  fortOfPort(portId: number): Fort | undefined {
    return this.forts.find((f) => f.portId === portId);
  }

  ship(id: number): Ship | undefined {
    return this.ships.find((s) => s.id === id);
  }

  shipsAt(x: number, y: number): Ship[] {
    return this.ships.filter((s) => !s.sunk && s.pos.x === x && s.pos.y === y);
  }

  portAt(x: number, y: number): PortDef | undefined {
    const pid = cellAt(this.map, x, y).portId;
    return pid === null ? undefined : this.port(pid);
  }

  shipsInPort(portId: number): Ship[] {
    const port = this.port(portId)!;
    const cellSet = new Set(port.cells.map((c) => `${c.x},${c.y}`));
    return this.ships.filter((s) => !s.sunk && cellSet.has(`${s.pos.x},${s.pos.y}`));
  }

  activeShips(side: Side): Ship[] {
    return this.ships.filter((s) => !s.sunk && s.side === side);
  }

  isShipInOwnPort(ship: Ship): boolean {
    const p = this.portAt(ship.pos.x, ship.pos.y);
    return p !== undefined && p.side === ship.side;
  }

  /** Может ли корабль войти в клетку (ёмкость + правила портов). */
  canEnter(ship: Ship, x: number, y: number): boolean {
    const cell = cellAt(this.map, x, y);
    if (cell.kind !== 'sea') return false; // прибрежные клетки — суша, входа нет
    const port = this.portAt(x, y);
    if (port) {
      if (port.royal) {
        // Свои корабли не могут вставать на клетку Королевского порта.
        if (port.side === ship.side) return false;
        return this.shipsAt(x, y).filter((s) => s !== ship).length < 2;
      }
      const fort = this.fortOfPort(port.id);
      const fortIntact = fort && !fort.destroyed;
      if (port.side !== ship.side && fortIntact) return false; // осада: вход в защищённый порт закрыт
      // Вместимость порта: не более 6 активных нечинящихся кораблей.
      const occupants = this.shipsInPort(port.id).filter((s) => s !== ship && !s.repairing);
      if (occupants.length >= PORT_CAPACITY) return false;
    }
    const occ = this.shipsAt(x, y).filter((s) => s !== ship);
    return occ.length < capacityOf(this.map, x, y);
  }

  // ===== Действия =====

  /** Раскрутка вертушки. При буре — немедленный дрейф всех кораблей хода. */
  spinWheel(): WheelResult | null {
    if (this.phase !== 'spin') return null;
    const res = spin(this.rng);
    this.wind = { dir: res.dir, weather: res.weather };
    this.phase = 'action';
    this.log(`Вертушка: ${res.weather === 'fresh' ? 'свежий ветер' : res.weather === 'calm' ? 'штиль' : 'буря'} на ${['север','СВ','восток','ЮВ','юг','ЮЗ','запад','СЗ'][res.dir]}`, 'important');
    if (res.weather === 'storm') this.resolveStorm();
    return res;
  }

  private resolveStorm(): void {
    // Буря сносит только корабли активной стороны; корабли противника не двигаются.
    this.log(`Буря! Сносит корабли ${sideName(this.turnSide)}...`, 'bad');
    for (const ship of this.activeShips(this.turnSide)) {
      if (ship.repairing) continue;
      const port = this.portAt(ship.pos.x, ship.pos.y);
      if (port && port.side === ship.side) continue; // в своём порту укрыт
      const r = stormDrift(
        { map: this.map, ships: this.ships },
        ship,
        this.wind!,
      );
      if (r.sunkOnReef) {
        ship.sunk = true;
        this.log(`${this.shipLabel(ship)} разбился о рифы!`, 'bad');
        this.emit({ kind: 'sunk', shipId: ship.id, side: ship.side });
      } else {
        ship.pos = r.pos;
        if (r.stoppedByObstacle) {
          this.log(`${this.shipLabel(ship)} остановлен препятствием, стоит на якоре`);
        } else {
          this.log(`${this.shipLabel(ship)} снесло бурей`);
        }
        this.emit({ kind: 'move', shipId: ship.id, pos: ship.pos });
      }
      ship.moved = true;
    }
    this.checkAdvantageWin();
  }

  moveTargetsFor(shipId: number): Map<string, Pos> {
    const ship = this.ship(shipId);
    if (!ship || !this.wind || this.wind.weather === 'storm') return new Map();
    return moveTargets({ map: this.map, ships: this.ships }, ship, this.wind);
  }

  moveShip(shipId: number, x: number, y: number): boolean {
    const ship = this.ship(shipId);
    if (!ship || ship.sunk || ship.side !== this.turnSide) return false;
    if (this.phase !== 'action' || !this.wind || this.wind.weather === 'storm') return false;
    if (ship.repairing || ship.moved || ship.fired) return false;
    const targets = this.moveTargetsFor(shipId);
    if (!targets.has(`${x},${y}`)) return false;
    ship.pos = { x, y };
    ship.moved = true;
    this.emit({ kind: 'move', shipId, pos: ship.pos });
    this.log(`${this.shipLabel(ship)} перешёл в ${x},${y}`);
    return true;
  }

  /** Одиночный выстрел по кораблю. По своим — тоже можно (правило наказания). */
  fire(shipId: number, targetShipId: number): boolean {
    const shooter = this.ship(shipId);
    const target = this.ship(targetShipId);
    if (!shooter || !target || shooter.side !== this.turnSide) return false;
    if (this.phase !== 'action') return false;
    if (target.pos === undefined || target.sunk) return false;
    // Корабль на клетке Королевского порта неуязвим, оккупант не отвечает.
    const targetPort = this.portAt(target.pos.x, target.pos.y);
    if (targetPort?.royal) return false;
    if (shooter.repairing || !shipCanFire(shooter)) return false;
    if (!shipInRange(shooter, target.pos.x, target.pos.y)) return false;

    shooter.shotsLeft--;
    shooter.fired = true;
    const hit = fireRoll(this.rng);
    this.emit({ kind: 'shot', from: { ...shooter.pos }, pos: { ...target.pos }, hit });
    if (!hit) {
      this.log(`${this.shipLabel(shooter)} промахнулся по ${this.shipLabel(target)}`);
      return true;
    }
    if (target.side === shooter.side) {
      // Наказание за перепутанный выстрел: свой корабль теряется.
      target.sunk = true;
      this.log(`${this.shipLabel(shooter)} ПЕРЕПУТАЛ и потопил СВОЙ ${this.shipLabel(target)}!`, 'bad');
      this.emit({ kind: 'sunk', shipId: target.id, side: target.side });
    } else {
      target.holes++;
      this.log(`${this.shipLabel(shooter)} попал в ${this.shipLabel(target)} (${target.holes}/${hullOf(target)})`, 'important');
      this.emit({ kind: 'hole', shipId: target.id, side: target.side });
      if (target.holes >= hullOf(target)) {
        target.sunk = true;
        this.log(`${this.shipLabel(target)} потоплен!`, 'good');
        this.emit({ kind: 'sunk', shipId: target.id, side: target.side });
      }
    }
    this.checkAdvantageWin();
    return true;
  }

  /** Залп: несколько кораблей тратят по выстрелу; при попадании — holes += сумма. */
  salvo(shooterIds: number[], targetShipId: number): boolean {
    if (this.phase !== 'action') return false;
    const target = this.ship(targetShipId);
    if (!target || target.sunk) return false;
    if (this.portAt(target.pos.x, target.pos.y)?.royal) return false;
    const shooters = shooterIds.map((id) => this.ship(id)!).filter((s) => s && s.side === this.turnSide && shipCanFire(s));
    const total = shooters.reduce((sum, s) => sum + Math.min(1, s.shotsLeft), 0);
    if (total === 0) return false;
    if (!shooters.some((s) => shipInRange(s, target.pos.x, target.pos.y))) return false;
    let seq = 0;
    for (const s of shooters) {
      if (shipInRange(s, target.pos.x, target.pos.y)) {
        s.shotsLeft--;
        s.fired = true;
        seq++;
      }
    }
    const hit = fireRoll(this.rng);
    for (const s of shooters) {
      if (shipInRange(s, target.pos.x, target.pos.y) && !s.sunk) {
        this.emit({ kind: 'shot', from: { ...s.pos }, pos: { ...target.pos }, hit, seq: seq++ });
      }
    }
    const label = `${total} выстр.`;
    if (!hit) {
      this.log(`Залп (${label}) по ${this.shipLabel(target)} — промах!`);
      return true;
    }
    if (target.side === this.turnSide) {
      target.sunk = true;
      this.log(`Залп по СВОЕМУ ${this.shipLabel(target)} — корабль потерян!`, 'bad');
      this.emit({ kind: 'sunk', shipId: target.id, side: target.side });
    } else {
      target.holes += total;
      if (target.holes >= hullOf(target)) {
        this.log(`Залп (${label}) по ${this.shipLabel(target)} — ПОТОПЛЕН!`, 'good');
        target.sunk = true;
        this.emit({ kind: 'sunk', shipId: target.id, side: target.side });
      } else {
        this.log(`Залп (${label}) по ${this.shipLabel(target)}: пробоин ${target.holes}/${hullOf(target)}`, 'important');
        this.emit({ kind: 'hole', shipId: target.id, side: target.side });
      }
    }
    this.checkAdvantageWin();
    return true;
  }

  /** Выстрел корабля по форту. */
  fireAtFort(shipId: number, portId: number): boolean {
    const shooter = this.ship(shipId);
    const fort = this.fortOfPort(portId);
    const port = this.port(portId);
    if (!shooter || !fort || !port || fort.destroyed) return false;
    if (shooter.side !== this.turnSide || this.phase !== 'action') return false;
    if (shooter.repairing || !shipCanFire(shooter)) return false;
    if (!fortInRange(fort, port.fortPos.x, port.fortPos.y, shooter.pos.x, shooter.pos.y)) return false;
    shooter.shotsLeft--;
    shooter.fired = true;
    const hit = fireRoll(this.rng);
    if (!hit) {
      this.log(`${this.shipLabel(shooter)} промахнулся по форту`);
      return true;
    }
    fort.holes++;
    this.log(`${this.shipLabel(shooter)} попал в форт (${fort.holes}/${fortHullOf(fort)})`, 'important');
    this.emit({ kind: 'fortHole', portId, side: fort.side });
    if (fort.holes >= fortHullOf(fort)) this.destroyFort(fort);
    return true;
  }

  /** Выстрел форта по кораблю (форт стреляет как корабль). */
  fireFort(portId: number, targetShipId: number): boolean {
    const fort = this.fortOfPort(portId);
    const port = this.port(portId);
    const target = this.ship(targetShipId);
    if (!fort || !port || !target || fort.destroyed || target.sunk) return false;
    if (fort.side !== this.turnSide || this.phase !== 'action') return false;
    if (fort.shotsLeft <= 0) return false;
    if (target.side === fort.side) return false;
    if (this.portAt(target.pos.x, target.pos.y)?.royal) return false;
    if (!fortInRange(fort, port.fortPos.x, port.fortPos.y, target.pos.x, target.pos.y)) return false;
    fort.shotsLeft--;
    const hit = fireRoll(this.rng);
    this.emit({ kind: 'shot', from: { ...port.fortPos }, pos: { ...target.pos }, hit });
    this.emit({ kind: 'shot', from: { ...port.fortPos }, pos: { ...target.pos }, hit });
    if (!hit) {
      this.log(`Форт промахнулся по ${this.shipLabel(target)}`);
      return true;
    }
    target.holes++;
    this.log(`Форт порта №${portId} попал в ${this.shipLabel(target)} (${target.holes}/${hullOf(target)})`, 'important');
    this.emit({ kind: 'hole', shipId: target.id, side: target.side, portId, pos: { ...target.pos } });
    if (target.holes >= hullOf(target)) {
      target.sunk = true;
      this.log(`${this.shipLabel(target)} потоплен фортом!`, 'good');
      this.emit({ kind: 'sunk', shipId: target.id, side: target.side, pos: { ...target.pos } });
    }
    this.checkAdvantageWin();
    return true;
  }

  private destroyFort(fort: Fort): void {
    fort.destroyed = true;
    fort.repairing = false;
    this.log(`Форт порта №${fort.portId} РАЗРУШЕН! Порт беззащитен.`, 'important');
    this.emit({ kind: 'fortDestroyed', portId: fort.portId, side: fort.side });
    // Ремонтировавшиеся в порту корабли гибнут вместе с фортом.
    for (const s of this.shipsInPort(fort.portId)) {
      if (s.repairing || s.inRepairCrew) {
        s.sunk = true;
        this.log(`${this.shipLabel(s)} погиб вместе с фортом`, 'bad');
        this.emit({ kind: 'sunk', shipId: s.id, side: s.side });
      }
    }
    this.checkAdvantageWin();
  }

  /** Объявить починку корабля (нужен свой порт). */
  declareRepair(shipId: number): boolean {
    const ship = this.ship(shipId);
    if (!ship || ship.sunk || ship.side !== this.turnSide) return false;
    if (ship.holes === 0 || ship.repairing) return false;
    if (!this.isShipInOwnPort(ship)) return false;
    const port = this.portAt(ship.pos.x, ship.pos.y)!;
    const fort = this.fortOfPort(port.id);
    if (fort?.destroyed) return false;
    ship.repairing = true;
    this.log(`${this.shipLabel(ship)} встал в док: ${ship.holes} ход(ов) ремонта`);
    return true;
  }

  /** Ремонт форта: 3 корабля в порту объявляются ремонтниками. */
  startFortRepair(portId: number): boolean {
    const port = this.port(portId);
    const fort = this.fortOfPort(portId);
    if (!port || !fort || fort.destroyed || fort.holes === 0 || fort.repairing) return false;
    if (port.side !== this.turnSide) return false;
    // На клетках порта нет кораблей противника?
    const enemyInPort = this.shipsInPort(portId).some((s) => s.side !== this.turnSide);
    if (enemyInPort) return false;
    const candidates = this.shipsInPort(portId).filter(
      (s) => s.side === this.turnSide && !s.repairing && !s.inRepairCrew,
    );
    if (candidates.length < FORT_REPAIR_SHIPS) return false;
    for (let i = 0; i < FORT_REPAIR_SHIPS; i++) candidates[i].inRepairCrew = true;
    fort.repairing = true;
    this.log(`Начат ремонт форта №${portId} (${FORT_REPAIR_SHIPS} корабля в доках)`, 'important');
    return true;
  }

  /** Перестановка внутри своего порта без вертушки — тратит ход корабля. */
  repositionInPort(shipId: number, x: number, y: number): boolean {
    const ship = this.ship(shipId);
    if (!ship || ship.sunk || ship.side !== this.turnSide || this.phase !== 'action') return false;
    if (ship.moved || ship.fired || ship.repairing || ship.inRepairCrew) return false;
    const port = this.portAt(ship.pos.x, ship.pos.y);
    if (!port || port.side !== ship.side) return false;
    const target = this.portAt(x, y);
    if (!target || target.id !== port.id) return false;
    if (this.shipsAt(x, y).filter((s) => s !== ship).length >= capacityOf(this.map, x, y)) return false;
    ship.pos = { x, y };
    ship.moved = true;
    this.emit({ kind: 'move', shipId, pos: ship.pos });
    this.log(`${this.shipLabel(ship)} переставлен в порту`);
    return true;
  }

  /** Клетки порта, куда можно переставить корабль. */
  portMoveTargets(shipId: number): Pos[] {
    const ship = this.ship(shipId);
    if (!ship) return [];
    const port = this.portAt(ship.pos.x, ship.pos.y);
    if (!port || port.side !== ship.side) return [];
    return port.cells.filter(
      (c) => !(c.x === ship.pos.x && c.y === ship.pos.y) &&
        this.shipsAt(c.x, c.y).length < capacityOf(this.map, c.x, c.y),
    );
  }

  private isOver(): boolean {
    return (this.phase as Phase) === 'gameOver';
  }

  /** Завершение хода: ремонты, захват королевского порта, смена стороны. */
  endTurn(): void {
    if (this.isOver()) return;
    this.phase = 'spin';

    // Починка кораблей.
    for (const s of this.ships) {
      if (s.repairing && !s.sunk) {
        s.holes = Math.max(0, s.holes - 1);
        if (s.holes === 0) {
          s.repairing = false;
          this.log(`${this.shipLabel(s)} отремонтирован и спущен на воду`, 'good');
        }
      }
    }
    // Ремонт фортов: по 2 пробоины за ход.
    for (const f of this.forts) {
      if (f.repairing && !f.destroyed) {
        f.holes = Math.max(0, f.holes - FORT_REPAIR_RATE);
        if (f.holes === 0) {
          f.repairing = false;
          for (const s of this.shipsInPort(f.portId)) s.inRepairCrew = false;
          this.log(`Форт №${f.portId} полностью починен`, 'good');
        }
      }
    }
    // Захват Королевского порта.
    const royal = this.map.ports.find((p) => p.royal)!;
    const occupant = this.shipsAt(royal.cells[0].x, royal.cells[0].y).find((s) => s.side !== royal.side);
    if (occupant) {
      if (!this.royalCapture || this.royalCapture.side !== occupant.side) {
        this.royalCapture = { side: occupant.side, turns: 0 };
      }
      this.royalCapture.turns++;
      this.log(`Корабль противника держится в Королевском порту: ход ${this.royalCapture.turns}/${ROYAL_CAPTURE_TURNS}`, 'bad');
      if (this.royalCapture.turns >= ROYAL_CAPTURE_TURNS) {
        this.finishGame(occupant.side, 'Захват Королевского порта — полная капитуляция флота!');
        return;
      }
    } else if (this.royalCapture) {
      this.royalCapture = null;
      this.log('Королевский порт спасён — оккупант ушёл или потоплен', 'good');
    }

    this.checkAdvantageWin();
    if (this.isOver()) return;

    this.turnSide = (1 - this.turnSide) as Side;
    this.turn++;
    this.wind = null;
    this.resetTurnFlags();
  }

  private resetTurnFlags(): void {
    for (const s of this.ships) {
      if (s.sunk) continue;
      s.shotsLeft = spec(s.type).shots;
      s.moved = false;
      s.fired = false;
      if (s.inRepairCrew) {
        s.shotsLeft = 0;
        s.moved = true;
      }
    }
    for (const f of this.forts) {
      f.shotsLeft = fortShotsOf(f);
    }
  }

  /** Условие победы «А»: очевидный перевес. */
  private checkAdvantageWin(): void {
    if (this.phase === 'gameOver') return;
    const a = this.activeShips(0).length;
    const b = this.activeShips(1).length;
    if (a === 0 && b === 0) {
      this.finishGame(-1 as unknown as Side, 'Оба флота уничтожены — ничья');
      return;
    }
    if (a === 0) {
      this.finishGame(1, 'Жёлтый флот уничтожен полностью');
      return;
    }
    if (b === 0) {
      this.finishGame(0, 'Зелёный флот уничтожен полностью');
      return;
    }
    if (b >= ADVANTAGE_MIN_SHIPS && b >= ADVANTAGE_SHIP_RATIO * a) {
      this.finishGame(1, 'Очевидный перевес Зелёного флота');
      return;
    }
    if (a >= ADVANTAGE_MIN_SHIPS && a >= ADVANTAGE_SHIP_RATIO * b) {
      this.finishGame(0, 'Очевидный перевес Жёлтого флота');
    }
  }

  private finishGame(winner: Side, reason: string): void {
    this.phase = 'gameOver';
    this.gameOver = { winner, reason };
    this.log(`ИГРА ОКОНЧЕНА: ${reason}`, 'important');
    this.emit({ kind: 'gameOver', winner, text: reason });
  }

  shipLabel(s: Ship): string {
    return `${spec(s.type).name} «${s.name}»`;
  }

  fortCanShootTargets(portId: number): Ship[] {
    const fort = this.fortOfPort(portId);
    const port = this.port(portId);
    if (!fort || !port || fort.destroyed || fort.shotsLeft <= 0) return [];
    return this.ships.filter(
      (s) => !s.sunk && s.side !== fort.side &&
        !this.portAt(s.pos.x, s.pos.y)?.royal &&
        fortInRange(fort, port.fortPos.x, port.fortPos.y, s.pos.x, s.pos.y),
    );
  }
}
