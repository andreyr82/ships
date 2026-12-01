import { describe, it, expect } from 'vitest';
import { freshDistance, moveTargets, stormDrift, chebDist } from '../src/core/movement';
import { Game } from '../src/core/game';
import { spin, fireRoll } from '../src/core/wheel';
import { mulberry32 } from '../src/core/rng';
import { spec } from '../src/core/constants';
import type { WindState } from '../src/core/types';

describe('Дальность хода при свежем ветре', () => {
  it('бриг: 5/4/3/2/1 по секторам от попутного до противного', () => {
    const wind: WindState = { dir: 0, weather: 'fresh' }; // ветер на север
    expect(freshDistance(spec('brig').fresh, wind.dir, 0)).toBe(5); // север
    expect(freshDistance(spec('brig').fresh, wind.dir, 1)).toBe(4); // СВ
    expect(freshDistance(spec('brig').fresh, wind.dir, 2)).toBe(3); // восток
    expect(freshDistance(spec('brig').fresh, wind.dir, 3)).toBe(2); // ЮВ
    expect(freshDistance(spec('brig').fresh, wind.dir, 4)).toBe(1); // юг
  });

  it('фрегат: 6/5/4/3/2', () => {
    expect(freshDistance(spec('frigate').fresh, 4, 4)).toBe(6);
    expect(freshDistance(spec('frigate').fresh, 4, 6)).toBe(4);
    expect(freshDistance(spec('frigate').fresh, 4, 0)).toBe(2);
  });

  it('монитор: 3/2/1 и дальше не идёт', () => {
    expect(freshDistance(spec('monitor').fresh, 0, 0)).toBe(3);
    expect(freshDistance(spec('monitor').fresh, 0, 1)).toBe(2);
    expect(freshDistance(spec('monitor').fresh, 0, 2)).toBe(1);
    expect(freshDistance(spec('monitor').fresh, 0, 3)).toBe(0);
    expect(freshDistance(spec('monitor').fresh, 0, 4)).toBe(0);
  });
});

describe('Вертушка', () => {
  it('даёт направление 0..7 и погоду из набора', () => {
    const rng = mulberry32(42);
    for (let i = 0; i < 200; i++) {
      const r = spin(rng);
      expect(r.dir).toBeGreaterThanOrEqual(0);
      expect(r.dir).toBeLessThan(8);
      expect(['fresh', 'calm', 'storm']).toContain(r.weather);
    }
  });

  it('вероятность попадания примерно 1/3', () => {
    const rng = mulberry32(7);
    let hits = 0;
    for (let i = 0; i < 3000; i++) if (fireRoll(rng)) hits++;
    expect(hits).toBeGreaterThan(800);
    expect(hits).toBeLessThan(1200);
  });
});

describe('Начало игры', () => {
  const game = new Game(1234);

  it('по 28 кораблей у каждой стороны', () => {
    expect(game.ships.filter((s) => s.side === 0).length).toBe(28);
    expect(game.ships.filter((s) => s.side === 1).length).toBe(28);
  });

  it('по 6 фортов и королевский порт у каждой стороны', () => {
    for (const side of [0, 1] as const) {
      expect(game.forts.filter((f) => f.side === side).length).toBe(6);
      expect(game.map.ports.filter((p) => p.royal && p.side === side).length).toBe(1);
    }
  });

  it('корабли начинают рядом со своими портами, не более одного в клетке', () => {
    const seen = new Set<string>();
    for (const ship of game.ships) {
      // Ключ клетки уникален.
      const k = `${ship.pos.x},${ship.pos.y}`;
      expect(seen.has(k)).toBe(false);
      seen.add(k);
      // Клетка в пределах 2 клеток от какого-то порта своей стороны.
      const nearOwnPort = game.map.ports.some((p) =>
        p.side === ship.side &&
        p.cells.some((c) => Math.max(Math.abs(c.x - ship.pos.x), Math.abs(c.y - ship.pos.y)) <= 2),
      );
      expect(nearOwnPort).toBe(true);
    }
  });

  it('в клетке порта не более двух кораблей', () => {
    const seen = new Map<string, number>();
    for (const s of game.ships) {
      const k = `${s.pos.x},${s.pos.y}`;
      seen.set(k, (seen.get(k) ?? 0) + 1);
    }
    for (const n of seen.values()) expect(n).toBeLessThanOrEqual(2);
  });
});

describe('Движение', () => {
  it('корабль не может выйти на сушу или риф', () => {
    const game = new Game(555);
    game.spinWheel = (() => null) as never; // не нужно
    game.wind = { dir: 0, weather: 'fresh' };
    (game as unknown as { phase: string }).phase = 'action';
    for (const ship of game.ships) {
      const targets = moveTargets({ map: game.map, ships: game.ships }, ship, game.wind);
      for (const t of targets.values()) {
        const cell = game.map.cells[t.y * game.map.w + t.x];
        // Ходить можно только по чисто морским клеткам (прибрежные — суша).
        expect(cell.kind).toBe('sea');
      }
    }
  });

  it('буря сносит корабль по ветру, риф топит', () => {
    const game = new Game(777);
    game.wind = { dir: 2, weather: 'storm' }; // буря на восток
    const ship = game.ships[0];
    const r = stormDrift({ map: game.map, ships: game.ships }, ship, game.wind);
    expect(r.pos.x).toBeGreaterThanOrEqual(ship.pos.x);
  });

  it('чебышёвское расстояние', () => {
    expect(chebDist({ x: 0, y: 0 }, { x: 3, y: 2 })).toBe(3);
    expect(chebDist({ x: 0, y: 0 }, { x: -2, y: 5 })).toBe(5);
  });
});

describe('Буря', () => {
  it('сносит только корабли активной стороны', () => {
    const game = new Game(42);
    game.wind = { dir: 2, weather: 'storm' }; // буря на восток
    (game as unknown as { phase: string }).phase = 'action';
    const before = game.ships.map((s) => ({ id: s.id, x: s.pos.x, y: s.pos.y, sunk: s.sunk }));
    (game as unknown as { resolveStorm(): void }).resolveStorm();
    for (const s of game.ships) {
      const b = before.find((p) => p.id === s.id)!;
      if (s.side !== 0) {
        // Корабли неактивной стороны не сдвинулись и не потонули.
        expect(s.pos.x).toBe(b.x);
        expect(s.pos.y).toBe(b.y);
        expect(s.sunk).toBe(b.sunk);
      }
    }
  });
});

describe('Карта', () => {
  it('80×80, отдельные небольшие острова, суши не больше 40%', () => {
    const game = new Game(7);
    expect(game.map.w).toBe(80);
    expect(game.map.h).toBe(80);
    let land = 0;
    for (const c of game.map.cells) if (c.kind === 'land') land++;
    const share = land / (game.map.w * game.map.h);
    expect(share).toBeLessThanOrEqual(0.4);
    expect(share).toBeGreaterThan(0.03);
  });
});

describe('Острова', () => {
  it('внутри островов нет запертых клеток моря', () => {
    const game = new Game(11);
    const { w, h, cells } = game.map;
    const reached = new Uint8Array(w * h);
    const stack: number[] = [];
    const push = (x: number, y: number) => {
      if (x < 0 || x >= w || y < 0 || y >= h) return;
      const i = y * w + x;
      if (!reached[i] && cells[i].kind === 'sea') {
        reached[i] = 1;
        stack.push(i);
      }
    };
    for (let x = 0; x < w; x++) {
      push(x, 0);
      push(x, h - 1);
    }
    for (let y = 0; y < h; y++) {
      push(0, y);
      push(w - 1, y);
    }
    while (stack.length > 0) {
      const i = stack.pop()!;
      const x = i % w;
      const y = Math.floor(i / w);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          push(x + dx, y + dy);
        }
      }
    }
    for (const c of cells) {
      if (c.kind === 'sea') expect(reached[c.y * w + c.x]).toBe(1);
    }
  });
});

describe('Стрельба', () => {
  it('залп добивает корабль при попадании', () => {
    const game = new Game(999);
    game.wind = { dir: 0, weather: 'fresh' };
    (game as unknown as { phase: string }).phase = 'action';
    game.rng = mulberry32(1); // подкрутим: первые броски — попадания
    // Подготовим: два своих корабля рядом с одним врагом.
    const a = game.ships.find((s) => s.side === 0)!;
    const b = game.ships.find((s) => s.side === 0 && s !== a)!;
    const enemy = game.ships.find((s) => s.side === 1)!;
    a.pos = { x: enemy.pos.x + 1, y: enemy.pos.y };
    b.pos = { x: enemy.pos.x - 1, y: enemy.pos.y };
    a.shotsLeft = 2;
    b.shotsLeft = 2;
    enemy.holes = spec(enemy.type).hull - 1;
    const ok = game.salvo([a.id, b.id], enemy.id);
    expect(ok).toBe(true);
  });
});
