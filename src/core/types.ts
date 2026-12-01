/** Сторона: 0 — жёлтые (лево), 1 — зелёные (право). */
export type Side = 0 | 1;

/**
 * Направления: 0=С(север), 1=СВ, 2=В, 3=ЮВ, 4=Ю, 5=ЮЗ, 6=З, 7=СЗ.
 * dx/dy в DIRS: север — уменьшение y.
 */
export type Dir = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

export const DIRS: ReadonlyArray<{ dx: number; dy: number; name: string }> = [
  { dx: 0, dy: -1, name: 'север' },
  { dx: 1, dy: -1, name: 'северо-восток' },
  { dx: 1, dy: 0, name: 'восток' },
  { dx: 1, dy: 1, name: 'юго-восток' },
  { dx: 0, dy: 1, name: 'юг' },
  { dx: -1, dy: 1, name: 'юго-запад' },
  { dx: -1, dy: 0, name: 'запад' },
  { dx: -1, dy: -1, name: 'северо-запад' },
];

export type Weather = 'fresh' | 'calm' | 'storm';

export const WEATHER_NAMES: Record<Weather, string> = {
  fresh: 'свежий ветер',
  calm: 'штиль',
  storm: 'буря',
};

export interface Pos {
  x: number;
  y: number;
}

export type TerrainKind = 'sea' | 'coast' | 'land' | 'reef';

export interface Cell {
  x: number;
  y: number;
  kind: TerrainKind;
  /** id порта, если клетка — порт (тёмно-синяя). */
  portId: number | null;
}

export interface GameMap {
  w: number;
  h: number;
  cells: Cell[]; // index = y * w + x
  ports: PortDef[];
}

/** Статическое описание порта (без состояния форта). */
export interface PortDef {
  id: number;
  side: Side;
  /** Королевский порт — одна клетка, условие победы. */
  royal: boolean;
  /** Линия форта: 1 — первая (сильная), 2 — вторая. Для королевского null. */
  line: 1 | 2 | null;
  cells: Pos[];
  fortPos: Pos;
}

export type ShipTypeId =
  | 'brig'
  | 'galley'
  | 'corvette'
  | 'frigate'
  | 'steamFrigate'
  | 'paddleSteamer'
  | 'shipOfLine'
  | 'monitor';

export interface ShipSpec {
  id: ShipTypeId;
  name: string;
  count: number;
  /** Максимальная дальность при свежем попутном ветре. */
  fresh: number;
  /** Дальность при штиле (0 — только под парусом). */
  calm: number;
  /** Снос бурей (клеток). */
  drift: number;
  /** Дальность артиллерии (в клетках, Чебышёв). */
  range: number;
  /** Число выстрелов за ход. */
  shots: number;
  /** Прочность: пробоин до потопления. */
  hull: number;
  /** Имя по-русски для UI. */
}

export interface Ship {
  id: number;
  type: ShipTypeId;
  side: Side;
  pos: Pos;
  holes: number;
  /** Осталось выстрелов в текущем ходу. */
  shotsLeft: number;
  /** Ходил ли в текущем ходу (включая перестановку в порту). */
  moved: boolean;
  /** Стрелял ли в текущем ходу — после выстрела сойти можно только в следующий ход. */
  fired: boolean;
  /** Заявлен в починке: пропускает ходы, лечится по 1 пробоине за ход. */
  repairing: boolean;
  /** Входит в тройку кораблей, чинящих форт. */
  inRepairCrew: boolean;
  sunk: boolean;
  name: string;
}

export interface Fort {
  portId: number;
  side: Side;
  /** Линия форта (у королевского порта форта нет — null). */
  line: 1 | 2 | null;
  holes: number;
  destroyed: boolean;
  /** Идёт ремонт (3 корабля в порту). */
  repairing: boolean;
  shotsLeft: number;
}

/** Событие для лога/рендера. */
export interface GameEvent {
  kind:
    | 'log'
    | 'move'
    | 'sunk'
    | 'hole'
    | 'fortHole'
    | 'fortDestroyed'
    | 'royalCaptured'
    | 'gameOver'
    | 'shot';
  /** Выстрел: откуда (стрелок) и куда (цель). */
  from?: Pos;
  /** Попадание при выстреле (для анимации взрыв/всплеск). */
  hit?: boolean;
  /** Порядковый номер выстрела в залпе (для задержки анимации). */
  seq?: number;
  /** CSS-класс записи лога. */
  cls?: string;
  side?: Side;
  text?: string;
  pos?: Pos;
  shipId?: number;
  portId?: number;
  /** Итоговое сообщение о победе. */
  winner?: Side;
}

export interface WindState {
  dir: Dir;
  weather: Weather;
}
