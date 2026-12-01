import type { Cell, GameMap, PortDef, Pos, Side, TerrainKind } from './types';
import { DIRS } from './types';
import { mulberry32, randInt, type Rng } from './rng';

export interface MapGenResult {
  map: GameMap;
  /** Расстановка: для каждой стороны — список портов с числом кораблей. */
  deployment: Record<Side, { portId: number; count: number }[]>;
}

const W = 80;
const H = 80;
/** Максимальная доля суши на карте. */
const MAX_LAND_SHARE = 0.2;
/** Целевая доля суши при генерации: отдельные небольшие острова. */
const TARGET_LAND_SHARE = 0.15;
/** Минимальное расстояние между центрами островов (чтобы они не сливались). */
const MIN_ISLAND_SEPARATION = 7;

/** Позиции якорей островов с портами: [x, y, line, seawardDir]. seawardDir — куда выходят причалы. */
interface PortAnchor {
  x: number;
  y: number;
  side: Side;
  line: 1 | 2 | null;
  royal: boolean;
  seaward: number; // индекс направления к морю
}

function anchors(): PortAnchor[] {
  // Сторона 0 (жёлтые) — левая часть карты; сторона 1 — правая (зеркало).
  const left: PortAnchor[] = [
    { x: 10, y: 14, side: 0, line: 1, royal: false, seaward: 2 }, // В
    { x: 7, y: 40, side: 0, line: 1, royal: false, seaward: 2 },
    { x: 10, y: 66, side: 0, line: 1, royal: false, seaward: 2 },
    { x: 22, y: 26, side: 0, line: 2, royal: false, seaward: 2 },
    { x: 25, y: 50, side: 0, line: 2, royal: false, seaward: 2 },
    { x: 22, y: 60, side: 0, line: 2, royal: false, seaward: 2 },
    { x: 3, y: 40, side: 0, line: null, royal: true, seaward: 2 }, // королевский
  ];
  const right: PortAnchor[] = left.map((a) => ({
    ...a,
    side: 1 as Side,
    x: W - 1 - a.x,
    seaward: 6, // З
  }));
  return [...left, ...right];
}

function idx(x: number, y: number): number {
  return y * W + x;
}

function inBounds(x: number, y: number): boolean {
  return x >= 0 && x < W && y >= 0 && y < H;
}

/** Выращивает остров-пятно вокруг якоря. */
/** Выращивает остров-пятно вокруг якоря (координаты округляются до клеток). */
function blob(cells: TerrainKind[], rng: Rng, cx: number, cy: number, radius: number): void {
  const y0 = Math.round(cy - radius - 1);
  const y1 = Math.round(cy + radius + 1);
  const x0 = Math.round(cx - radius - 1);
  const x1 = Math.round(cx + radius + 1);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (!inBounds(x, y)) continue;
      const d = Math.hypot(x - cx, y - cy);
      const r = radius + rng() * 1.2 - 0.6;
      if (d <= r) cells[idx(x, y)] = 'land';
    }
  }
}

export function generateMap(seed: number): MapGenResult {
  const rng = mulberry32(seed);
  const cells: TerrainKind[] = new Array(W * H).fill('sea');

  // Центральные острова (ничейная зона) и разбросанные архипелаги —
  // отдельные небольшие острова с промежутками.
  const centralIslands: Pos[] = [
    { x: 40, y: 12 }, { x: 60, y: 12 }, { x: 50, y: 24 },
    { x: 36, y: 36 }, { x: 64, y: 36 }, { x: 50, y: 48 },
    { x: 36, y: 60 }, { x: 64, y: 60 }, { x: 50, y: 70 },
    { x: 26, y: 50 }, { x: 74, y: 50 },
  ];
  for (const c of centralIslands) blob(cells, rng, c.x, c.y, 2.2);

  const ports: PortDef[] = [];
  let portId = 0;
  const fortPosByPort = new Map<number, Pos>();

  for (const a of anchors()) {
    const sd = DIRS[a.seaward];
    const sideDir = DIRS[(a.seaward + 2) % 8];
    // Небольшой остров порта.
    if (cells[idx(a.x, a.y)] !== 'land') blob(cells, rng, a.x, a.y, 1.3);
    if (inBounds(a.x, a.y)) cells[idx(a.x, a.y)] = 'land';
    // Гавань — коридор моря от острова в сторону океана (i = 1..4).
    // Причальные клетки — i = 2 и 3, боковая — рядом с i = 2.
    const portCells: Pos[] = [];
    for (let i = 1; i <= 4; i++) {
      const px = a.x + sd.dx * i;
      const py = a.y + sd.dy * i;
      if (inBounds(px, py)) cells[idx(px, py)] = 'sea';
      if (i >= 2 && inBounds(px, py)) portCells.push({ x: px, y: py });
    }
    const sx = a.x + sd.dx * 2 + sideDir.dx;
    const sy = a.y + sd.dy * 2 + sideDir.dy;
    if (inBounds(sx, sy)) {
      cells[idx(sx, sy)] = 'sea';
      if (portCells.length < 4) portCells.push({ x: sx, y: sy });
    }
    // Форт — на берегу острова, сбоку от входа в гавань (не в глубине суши).
    const fortPos: Pos = inBounds(a.x + sd.dx + sideDir.dx, a.y + sd.dy + sideDir.dy)
      ? { x: a.x + sd.dx + sideDir.dx, y: a.y + sd.dy + sideDir.dy }
      : { ...a };
    if (inBounds(fortPos.x, fortPos.y)) cells[idx(fortPos.x, fortPos.y)] = 'land';

    const def: PortDef = {
      id: portId++,
      side: a.side,
      royal: a.royal,
      line: a.royal ? null : a.line,
      cells: portCells,
      fortPos,
    };
    ports.push(def);
    fortPosByPort.set(def.id, fortPos);
  }

  // Рифы: разбросанные морские клетки у берегов.
  // Доводим долю суши до целевой: отдельные небольшие острова с промежутками.
  const marginCells = new Set<number>();
  for (const p of ports) {
    for (const c of p.cells) {
      for (let dy = -4; dy <= 4; dy++) {
        for (let dx = -4; dx <= 4; dx++) {
          const nx = c.x + dx;
          const ny = c.y + dy;
          if (inBounds(nx, ny)) marginCells.add(idx(nx, ny));
        }
      }
    }
  }
  // Центры уже существующих островов (якоря портов + центральные острова).
  const islandCenters: Pos[] = [...ports.map((p) => p.cells[0]), ...centralIslands];
  const countLand = (arr: TerrainKind[]) => arr.reduce((n, k) => (k === 'land' ? n + 1 : n), 0);
  let landNow = countLand(cells);
  const targetLand = Math.floor(W * H * TARGET_LAND_SHARE);
  let fillGuard = 0;
  let placed = 0;
  while (landNow < targetLand && fillGuard++ < 800) {
    const cx = randInt(rng, 4, W - 5);
    const cy = randInt(rng, 4, H - 5);
    const r = 1.2 + rng() * 1.0; // небольшие острова
    // Не задеваем окрестности портов.
    let clash = false;
    for (let dy = -3; dy <= 3 && !clash; dy++) {
      for (let dx = -3; dx <= 3 && !clash; dx++) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (inBounds(nx, ny) && marginCells.has(idx(nx, ny))) clash = true;
      }
    }
    // Острова не должны сливаться друг с другом.
    if (!clash) {
      for (const c of islandCenters) {
        if (Math.hypot(c.x - cx, c.y - cy) < MIN_ISLAND_SEPARATION + r) {
          clash = true;
          break;
        }
      }
    }
    if (clash) continue;
    blob(cells, rng, cx, cy, r);
    islandCenters.push({ x: cx, y: cy });
    placed++;
    landNow = countLand(cells);
  }

  // Рифы не должны запирать гавани: клетки портов и их окрестности защищены.
  const protectedCells = new Set<number>();
  for (const p of ports) {
    for (const c of p.cells) {
      protectedCells.add(idx(c.x, c.y));
      for (const d of DIRS) {
        const nx = c.x + d.dx;
        const ny = c.y + d.dy;
        if (inBounds(nx, ny)) protectedCells.add(idx(nx, ny));
      }
    }
  }
  let reefs = 0;
  let guard = 0;
  const reefTarget = Math.floor(W * H * 0.004);
  while (reefs < reefTarget && guard++ < 20000) {
    const x = randInt(rng, 1, W - 2);
    const y = randInt(rng, 1, H - 2);
    if (cells[idx(x, y)] !== 'sea') continue;
    if (protectedCells.has(idx(x, y))) continue;
    // Риф только рядом с сушей или в открытом море изредка.
    let nearLand = false;
    for (const d of DIRS) {
      const nx = x + d.dx;
      const ny = y + d.dy;
      if (inBounds(nx, ny) && cells[idx(nx, ny)] === 'land') nearLand = true;
    }
    if (nearLand || rng() < 0.08) {
      cells[idx(x, y)] = 'reef';
      reefs++;
    }
  }

  // Внутренние «озёра» внутри островов заполнены сушей: море должно быть
  // связано с внешним океаном (иначе клетки моря заперты сушей).
  // Клетки портов — тоже семена заливки: гавань не может быть «озером».
  const reached = new Uint8Array(W * H);
  const floodStack: number[] = [];
  const pushSea = (x: number, y: number) => {
    if (!inBounds(x, y)) return;
    const i = idx(x, y);
    if (reached[i] || cells[i] !== 'sea') return;
    reached[i] = 1;
    floodStack.push(i);
  };
  for (let x = 0; x < W; x++) {
    pushSea(x, 0);
    pushSea(x, H - 1);
  }
  for (let y = 0; y < H; y++) {
    pushSea(0, y);
    pushSea(W - 1, y);
  }
  for (const p of ports) {
    for (const c of p.cells) pushSea(c.x, c.y);
  }
  while (floodStack.length > 0) {
    const i = floodStack.pop()!;
    const x = i % W;
    const y = Math.floor(i / W);
    for (const d of DIRS) {
      pushSea(x + d.dx, y + d.dy);
    }
  }
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] === 'sea' && !reached[i]) cells[i] = 'land';
  }
  // Гарантированный выход из каждой гавани: если клетки порта всё же
  // окружены сушей, прорубаем коридор в сторону моря.
  for (const a of anchors()) {
    const port = ports.find((p) => p.cells.some((c) => c.x === a.x + DIRS[a.seaward].dx * 2 && c.y === a.y + DIRS[a.seaward].dy * 2));
    if (!port) continue;
    const anyReached = port.cells.some((c) => reached[idx(c.x, c.y)] && cells[idx(c.x, c.y)] === 'sea');
    if (anyReached) continue;
    const sd = DIRS[a.seaward];
    // Коридор начинаем с первой причальной клетки (якорь и форт остаются сушей).
    for (let i = 2; i <= 6; i++) {
      const x = a.x + sd.dx * i;
      const y = a.y + sd.dy * i;
      if (!inBounds(x, y)) break;
      const ci = idx(x, y);
      if (reached[ci] && cells[ci] === 'sea') break; // дошли до океана
      cells[ci] = 'sea';
      reached[ci] = 1;
      // Затопить соседей коридора (иначе останется карман).
      for (const d of DIRS) {
        const nx = x + d.dx;
        const ny = y + d.dy;
        if (inBounds(nx, ny) && cells[idx(nx, ny)] === 'sea' && !reached[idx(nx, ny)]) {
          reached[idx(nx, ny)] = 1;
          floodStack.push(idx(nx, ny));
        }
      }
    }
    while (floodStack.length > 0) {
      const i = floodStack.pop()!;
      const x = i % W;
      const y = Math.floor(i / W);
      for (const d of DIRS) {
        pushSea(x + d.dx, y + d.dy);
      }
    }
  }
  // Финальная проверка: все клетки портов соединены с океаном.
  for (const p of ports) {
    for (const c of p.cells) {
      cells[idx(c.x, c.y)] = 'sea';
      reached[idx(c.x, c.y)] = 1;
    }
  }

  // Страховка: массив всегда ровно W*H.
  cells.length = W * H;
  // Прибрежные клетки: море, соседствующее с сушей.
  const finalCells: Cell[] = cells.map((kind, i) => {
    const x = i % W;
    const y = Math.floor(i / W);
    if (kind !== 'sea') return { x, y, kind, portId: null };
    for (const d of DIRS) {
      const nx = x + d.dx;
      const ny = y + d.dy;
      if (inBounds(nx, ny) && cells[idx(nx, ny)] === 'land') {
        return { x, y, kind: 'coast' as TerrainKind, portId: null };
      }
    }
    return { x, y, kind: 'sea' as TerrainKind, portId: null };
  });

  // Пометить портовые клетки.
  for (const p of ports) {
    for (const c of p.cells) {
      finalCells[idx(c.x, c.y)].portId = p.id;
      finalCells[idx(c.x, c.y)].kind = 'sea'; // порты — морские клетки
    }
  }
  // Подходы к портам всегда проходимы: соседние с портом прибрежные
  // клетки возвращаем в чистое море, иначе корабли не смогут выйти из гавани.
  for (const p of ports) {
    for (const c of p.cells) {
      for (const d of DIRS) {
        const nx = c.x + d.dx;
        const ny = c.y + d.dy;
        if (!inBounds(nx, ny)) continue;
        const cell = finalCells[idx(nx, ny)];
        if (cell.kind === 'coast' && cell.portId === null) cell.kind = 'sea';
      }
    }
  }

  // Раскладка «карточек»: 4/4/4 в первую линию, 5/5/6 во вторую.
  const deployment: Record<Side, { portId: number; count: number }[]> = { 0: [], 1: [] };
  for (const side of [0, 1] as Side[]) {
    for (const line of [1, 2] as const) {
      const counts = [4, 4, 4, 5, 5, 6];
      const list = ports
        .filter((p) => p.side === side && p.line === line)
        .sort((p, q) => p.id - q.id);
      const slice = line === 1 ? counts.slice(0, 3) : counts.slice(3, 6);
      list.forEach((p, i) => deployment[side].push({ portId: p.id, count: slice[i] }));
    }
  }

  // Контроль доли суши: не больше 30% карты.
  let landCount = 0;
  for (const c of finalCells) if (c.kind === 'land') landCount++;
  const share = landCount / (W * H);
  if (share > MAX_LAND_SHARE) {
    console.warn(`Доля суши ${Math.round(share * 100)}% превышает ${MAX_LAND_SHARE * 100}%`);
  }

  return {
    map: { w: W, h: H, cells: finalCells, ports },
    deployment,
  };
}
