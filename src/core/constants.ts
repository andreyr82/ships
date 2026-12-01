import type { ShipSpec, ShipTypeId, Ship, Fort, Side } from './types';

/**
 * Таблицы характеристик. Сверены с plans/ships-distance.png и
 * plans/ships-fire.png (см. plans/plan.md, раздел 0). Значения из правил:
 * бриг — ход 5 при попутном, огонь с 3 клеток, 1 выстрел, тонет с 3 пробоин;
 * линейный — огонь с 6 клеток, 3 выстрела, тонет с 7 пробоин;
 * монитор — ход 3/2/1 (попутный/полубоковой/боковой), дальше не идёт;
 * фрегат — ход 6/5/4/3/2.
 */
export const SHIP_SPECS: Record<ShipTypeId, ShipSpec> = {
  brig: { id: 'brig', name: 'Бриг', count: 6, fresh: 5, calm: 1, drift: 2, range: 3, shots: 1, hull: 3 },
  galley: { id: 'galley', name: 'Галера', count: 6, fresh: 4, calm: 2, drift: 2, range: 2, shots: 1, hull: 3 },
  corvette: { id: 'corvette', name: 'Корвет', count: 4, fresh: 5, calm: 1, drift: 3, range: 4, shots: 2, hull: 4 },
  frigate: { id: 'frigate', name: 'Фрегат', count: 4, fresh: 6, calm: 0, drift: 3, range: 5, shots: 2, hull: 5 },
  steamFrigate: { id: 'steamFrigate', name: 'Паровой фрегат', count: 3, fresh: 5, calm: 2, drift: 3, range: 5, shots: 2, hull: 5 },
  paddleSteamer: { id: 'paddleSteamer', name: 'Пароход', count: 2, fresh: 4, calm: 2, drift: 3, range: 4, shots: 1, hull: 4 },
  shipOfLine: { id: 'shipOfLine', name: 'Стопушечный линейный', count: 2, fresh: 4, calm: 0, drift: 4, range: 6, shots: 3, hull: 7 },
  monitor: { id: 'monitor', name: 'Монитор', count: 1, fresh: 3, calm: 1, drift: 3, range: 5, shots: 2, hull: 5 },
};

export const ALL_SHIP_TYPES: ShipTypeId[] = [
  'brig', 'galley', 'corvette', 'frigate', 'steamFrigate', 'paddleSteamer', 'shipOfLine', 'monitor',
];

/** Раскладка флота по портам, как в оригинале: 4/4/4 в первую линию, 5/5/6 во вторую. */
export const PORT_SHIP_COUNTS: Record<1 | 2, number[]> = {
  1: [4, 4, 4],
  2: [5, 5, 6],
};

export const FORT_SPECS = {
  1: { name: 'Форт первой линии', range: 6, shots: 2, hull: 6 },
  2: { name: 'Форт второй линии', range: 4, shots: 1, hull: 4 },
} as const;

/** Вместимости клеток. */
export const CAPACITY = {
  sea: 2, // чисто морская клетка
  coast: 1, // море занимает половину или больше, но не всё
  port: 2, // клетка порта
} as const;

/** Порт вмещает не более 6 кораблей (чинящиеся не считаются). */
export const PORT_CAPACITY = 6;

/** Ремонт форта: 3 корабля, по 2 пробоины за ход. */
export const FORT_REPAIR_SHIPS = 3;
export const FORT_REPAIR_RATE = 2;

/** Королевский порт: 3 полных хода оккупации — победа. */
export const ROYAL_CAPTURE_TURNS = 3;

/**
 * Вероятность попадания при выстреле: 2 зелёные дуги на краю вертушки.
 * Поле вертушки — 24 части (8 секторов × 3 цвета) + 2 дуги => 2/26 ≈ 0.077
 * слишком мало для игры; в оригинале дуги длинные. Принято 1/3 (настраивается).
 */
export const HIT_CHANCE = 1 / 3;

export function spec(type: ShipTypeId): ShipSpec {
  return SHIP_SPECS[type];
}

export function hullOf(ship: Ship): number {
  return SHIP_SPECS[ship.type].hull;
}

/** Порог очевидного перевеса для условия победы «А». */
export const ADVANTAGE_SHIP_RATIO = 3;
export const ADVANTAGE_MIN_SHIPS = 12;

export function sideName(side: Side): string {
  return side === 0 ? 'Жёлтый флот' : 'Зелёный флот';
}

export function makeFort(portId: number, side: Side, line: 1 | 2): Fort {
  return { portId, side, line, holes: 0, destroyed: false, repairing: false, shotsLeft: 0 };
}
