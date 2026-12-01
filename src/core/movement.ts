import type { Dir, GameMap, Pos, Ship, WindState } from './types';
import { DIRS } from './types';
import { CAPACITY, spec } from './constants';

/** Минимальный контекст, нужный для расчёта движения (без циклических импортов). */
export interface MoveCtx {
  map: GameMap;
  ships: Ship[];
}

export function cellAt(map: GameMap, x: number, y: number) {
  return map.cells[y * map.w + x];
}

export function inMap(map: GameMap, x: number, y: number): boolean {
  return x >= 0 && x < map.w && y >= 0 && y < map.h;
}

export function shipsAt(ctx: MoveCtx, x: number, y: number, includeSunk = false): Ship[] {
  return ctx.ships.filter((s) => !s.sunk && (includeSunk || true) && s.pos.x === x && s.pos.y === y);
}

export function portIdAt(map: GameMap, x: number, y: number): number | null {
  return cellAt(map, x, y).portId;
}

/** Число секторов между направлениями (0..4). */
export function angularSteps(a: Dir, b: Dir): number {
  const d = Math.abs(a - b);
  return Math.min(d, 8 - d);
}

/**
 * Дальность при свежем ветре: max − шаги секторов, где «против ветра» = −4.
 * Примеры из правил: бриг 5/4/3/2/1; фрегат 6/5/4/3/2; монитор 3/2/1/0/0.
 */
export function freshDistance(freshMax: number, windDir: Dir, moveDir: Dir): number {
  return Math.max(0, freshMax - Math.min(angularSteps(windDir, moveDir), 4));
}

export function canEnterKind(map: GameMap, x: number, y: number): boolean {
  if (!inMap(map, x, y)) return false;
  // Ходить можно только по чисто морским клеткам (и портам): прибрежные
  // клетки с песком считаются сушей и прохода не дают.
  return cellAt(map, x, y).kind === 'sea';
}

/** Максимальная ёмкость клетки с учётом типов. */
export function capacityOf(map: GameMap, x: number, y: number): number {
  const c = cellAt(map, x, y);
  if (c.portId !== null) return CAPACITY.port;
  if (c.kind === 'sea') return CAPACITY.sea;
  if (c.kind === 'coast') return CAPACITY.coast;
  return 0;
}

export function isFull(ctx: MoveCtx, x: number, y: number, excludeShip?: Ship): boolean {
  const occ = shipsAt(ctx, x, y).filter((s) => s !== excludeShip);
  return occ.length >= capacityOf(ctx.map, x, y);
}

/**
 * Угол между направлением ветра и смещением к клетке в «секторах» по 45°:
 * 0 — попутный ветер, 4 — противный.
 */
function windSector(windDir: Dir, dx: number, dy: number): number {
  const w = DIRS[windDir];
  const windAng = Math.atan2(w.dy, w.dx);
  const moveAng = Math.atan2(dy, dx);
  let diff = Math.abs(moveAng - windAng);
  if (diff > Math.PI) diff = 2 * Math.PI - diff;
  return Math.min(4, Math.round(diff / (Math.PI / 4)));
}

/**
 * Дальность до клетки с учётом ветра: сплошной эллипс, вытянутый по ветру
 * (попутный — максимум, противный — минимум), как в таблице правил:
 * попутный = fresh, соседние сектора −1, боковой −2, задне-боковые −3, против −4.
 */
export function moveDistance(wind: WindState, dx: number, dy: number, freshMax: number, calm: number): number {
  if (wind.weather === 'calm') return calm;
  if (wind.weather === 'storm') return 0;
  const sector = windSector(wind.dir, dx, dy);
  return Math.max(0, freshMax - Math.min(sector, 4));
}

/** Отрезок между клетками проходит только по чистому морю (не задевает сушу и рифы). */
export function lineOfSea(map: GameMap, from: Pos, to: Pos): boolean {
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y)) * 3));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const x = Math.round(from.x + (to.x - from.x) * t);
    const y = Math.round(from.y + (to.y - from.y) * t);
    if (cellAt(map, x, y).kind !== 'sea') return false;
  }
  return true;
}

/**
 * Все клетки, куда корабль может сходить за ход: сплошная зона
 * (эллипс, вытянутый по ветру, при свежем ветре; круг при штиле),
 * ограниченная чистым морем и проходами между островами.
 */
export function moveTargets(ctx: MoveCtx, ship: Ship, wind: WindState): Map<string, Pos> {
  const s = spec(ship.type);
  const result = new Map<string, Pos>();
  const key = (p: Pos) => `${p.x},${p.y}`;
  if (wind.weather === 'storm') return result;

  const maxR = wind.weather === 'calm' ? s.calm : s.fresh;
  if (maxR <= 0) return result;
  const R = Math.ceil(maxR) + 1;
  for (let dy = -R; dy <= R; dy++) {
    for (let dx = -R; dx <= R; dx++) {
      if (dx === 0 && dy === 0) continue;
      const x = ship.pos.x + dx;
      const y = ship.pos.y + dy;
      if (!canEnterKind(ctx.map, x, y)) continue;
      if (isFull(ctx, x, y, ship)) continue;
      const eu = Math.hypot(dx, dy);
      if (eu > maxR + 0.5) continue;
      const dist = moveDistance(wind, dx, dy, s.fresh, s.calm);
      if (eu > dist + 0.5) continue;
      if (!lineOfSea(ctx.map, ship.pos, { x, y })) continue;
      result.set(key({ x, y }), { x, y });
    }
  }
  return result;
}

/** Проверка, что путь по прямой до цели свободен. */
export function pathClear(ctx: MoveCtx, ship: Ship, from: Pos, to: Pos): boolean {
  const dx = Math.sign(to.x - from.x);
  const dy = Math.sign(to.y - from.y);
  if (dx !== 0 && dy !== 0 && Math.abs(to.x - from.x) !== Math.abs(to.y - from.y)) return false;
  const dist = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y));
  const d = DIRS.find((dd) => dd.dx === dx && dd.dy === dy);
  if (!d) return false;
  for (let step = 1; step <= dist; step++) {
    const x = from.x + d.dx * step;
    const y = from.y + d.dy * step;
    if (!canEnterKind(ctx.map, x, y)) return false;
    if (isFull(ctx, x, y, ship) && step <= dist) {
      // последняя клетка: встать можно, если не полная (excludeShip уже учтён)
      return false;
    }
  }
  return true;
}

export interface DriftResult {
  pos: Pos;
  sunkOnReef: boolean;
  stoppedByObstacle: boolean;
}

/**
 * Буря: корабль сносится на s.drift клеток по ветру.
 * Риф — гибель; берег/полная клетка — остановка перед ней (якорь).
 */
export function stormDrift(ctx: MoveCtx, ship: Ship, wind: WindState): DriftResult {
  const s = spec(ship.type);
  const d = DIRS[wind.dir];
  const diagonal = d.dx !== 0 && d.dy !== 0;
  let { x, y } = ship.pos;
  for (let step = 0; step < s.drift; step++) {
    const nx = x + d.dx;
    const ny = y + d.dy;
    if (!inMap(ctx.map, nx, ny)) break; // край карты — якорь
    if (diagonal && (cellAt(ctx.map, nx, y).kind === 'land' || cellAt(ctx.map, x, ny).kind === 'land')) break;
    const kind = cellAt(ctx.map, nx, ny).kind;
    if (kind === 'reef') return { pos: { x, y }, sunkOnReef: true, stoppedByObstacle: false };
    if (kind === 'land' || kind === 'coast') break; // прижат к берегу — якорь
    if (isFull(ctx, nx, ny, ship)) return { pos: { x, y }, sunkOnReef: false, stoppedByObstacle: true };
    x = nx;
    y = ny;
  }
  return { pos: { x, y }, sunkOnReef: false, stoppedByObstacle: false };
}

/** Чебышёво расстояние (движение в 8 направлениях). */
export function chebDist(a: Pos, b: Pos): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}
