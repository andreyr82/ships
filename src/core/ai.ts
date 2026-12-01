import type { Game } from './game';
import type { GameMap, Pos, Ship } from './types';
import { DIRS } from './types';
import { hullOf, spec } from './constants';
import { chebDist } from './movement';
import { shipCanFire, shipInRange } from './combat';

/**
 * BFS-поле расстояний по чисто морским клеткам от целевых клеток.
 * Позволяет ИИ обходить острова за несколько ходов, а не упираться в них.
 */
export function computeBfsField(map: GameMap, goals: Pos[]): Int32Array {
  const { w, h } = map;
  const dist = new Int32Array(w * h).fill(-1);
  const queue: number[] = [];
  for (const g of goals) {
    const i = g.y * w + g.x;
    if (map.cells[i].kind === 'sea' && dist[i] === -1) {
      dist[i] = 0;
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
      if (dist[ni] !== -1 || map.cells[ni].kind !== 'sea') continue;
      dist[ni] = dist[i] + 1;
      queue.push(ni);
    }
  }
  return dist;
}

/**
 * Простой ИИ с жадной эвристикой:
 * 1) стрелять/залпами по целям в зоне обстрела (приоритет — добить повреждённые);
 * 2) двигаться к ближайшему противнику; «рейдер» прорывается к Королевскому порту;
 * 3) чинить корабли и форт в своих портах;
 * 4) стрелять фортами по вражеским кораблям.
 */
export class AIController {
  constructor(private game: Game) {}

  /** Выполняет ход ИИ; onStep вызывается после каждого действия (для анимации). */
  async takeTurn(delayMs: number, onStep?: () => void): Promise<void> {
    const g = this.game;
    const step = async () => {
      onStep?.();
      await sleep(delayMs);
    };

    g.spinWheel();
    await step();
    const wind = g.wind!;
    if (wind.weather !== 'storm') {
      await this.combatPhase();
      await this.movementPhase();
      await this.combatPhase(); // второй заход: стрелять после сближения
    }
    this.fortPhase();
    await step();
    this.repairPhase();
    g.endTurn();
    onStep?.();
  }

  private combatPhase(): void {
    const g = this.game;
    const mine = g.activeShips(g.turnSide).filter((s) => shipCanFire(s) && !s.inRepairCrew && !s.repairing);
    for (const shooter of mine) {
      if (shooter.sunk || shooter.shotsLeft <= 0) continue;
      const targets = g.ships.filter(
        (t) => !t.sunk && t.side !== shooter.side &&
          shipInRange(shooter, t.pos.x, t.pos.y) &&
          !g.portAt(t.pos.x, t.pos.y)?.royal,
      );
      if (targets.length === 0) continue;
      // Приоритет: ближе к потоплению, потом ближе.
      targets.sort((a, b) => (hullOf(a) - a.holes) - (hullOf(b) - b.holes) || chebDist(shooter.pos, a.pos) - chebDist(shooter.pos, b.pos));
      const target = targets[0];
      const need = hullOf(target) - target.holes;
      // Попробовать собрать залп, если хватает выстрелов окружающих кораблей.
      const supporters = mine.filter(
        (s) => !s.sunk && s.shotsLeft > 0 && shipInRange(s, target.pos.x, target.pos.y),
      );
      const total = supporters.reduce((sum, s) => sum + s.shotsLeft, 0);
      if (total >= need && supporters.length > 1) {
        g.salvo(supporters.map((s) => s.id), target.id);
      } else {
        g.fire(shooter.id, target.id);
      }
    }
    // Если кораблей противника в зоне нет — обстреливать вражеские форты.
    for (const shooter of mine) {
      if (shooter.sunk || shooter.shotsLeft <= 0) continue;
      for (const port of g.map.ports) {
        if (port.royal) continue;
        const fort = g.fortOfPort(port.id)!;
        if (fort.destroyed || fort.side === shooter.side) continue;
        if (shipInRange(shooter, port.fortPos.x, port.fortPos.y)) {
          g.fireAtFort(shooter.id, port.id);
          break;
        }
      }
    }
  }

  private movementPhase(): void {
    const g = this.game;
    const enemy = (1 - g.turnSide) as 0 | 1;
    const enemyRoyal = g.map.ports.find((p) => p.royal && p.side === enemy)!;
    const enemies = g.activeShips(enemy);

    // Рейдер: самый быстроходный корабль идёт к Королевскому порту.
    const raider = g.activeShips(g.turnSide)
      .filter((s) => !s.repairing && !s.inRepairCrew)
      .sort((a, b) => spec(b.type).fresh - spec(a.type).fresh)[0];

    for (const ship of g.activeShips(g.turnSide)) {
      if (ship.sunk || ship.moved || ship.repairing || ship.inRepairCrew || ship.fired) continue;
      // Уже стоящий в Королевском порту оккупант не двигается.
      const at = g.portAt(ship.pos.x, ship.pos.y);
      if (at?.royal && at.side !== ship.side) continue;
      // Цель: рейдер — королевский порт; повреждённый — свой порт; прочие — ближайший враг.
      let goals: Pos[];
      if (ship === raider && enemies.length > 0) {
        goals = enemyRoyal.cells;
      } else if (ship.holes >= 2) {
        goals = [nearestOwnPortCell(g, ship)];
      } else if (enemies.length > 0) {
        const near = enemies.reduce((best, e) =>
          chebDist(ship.pos, e.pos) < chebDist(ship.pos, best.pos) ? e : best);
        goals = [near.pos];
      } else {
        goals = enemyRoyal.cells;
      }
      // BFS по воде: идём в достижимую клетку с минимальным путём к цели —
      // так корабли обходят острова за несколько ходов.
      const field = computeBfsField(g.map, goals);
      const targets = g.moveTargetsFor(ship.id);
      if (targets.size === 0) continue;
      let best: Pos | null = null;
      let bestScore = Infinity;
      for (const t of targets.values()) {
        const path = field[t.y * g.map.w + t.x];
        const score = (path === -1 ? 1000 : path) + Math.random() * 0.5;
        if (score < bestScore) {
          bestScore = score;
          best = t;
        }
      }
      const curPath = field[ship.pos.y * g.map.w + ship.pos.x];
      const curScore = curPath === -1 ? 1000 : curPath;
      const improves = best !== null && bestScore < curScore;
      // «Распутывание»: иногда делаем боковой манёвр при равной оценке,
      // чтобы корабли не зажимали друг друга в гаванях.
      const untangle = best !== null && Math.abs(bestScore - curScore) < 0.6 && Math.random() < 0.4;
      if (best && (improves || untangle)) {
        g.moveShip(ship.id, best.x, best.y);
      }
    }
  }

  private fortPhase(): void {
    const g = this.game;
    for (const port of g.map.ports) {
      if (port.royal || port.side !== g.turnSide) continue;
      for (const t of g.fortCanShootTargets(port.id)) {
        g.fireFort(port.id, t.id);
      }
    }
  }

  private repairPhase(): void {
    const g = this.game;
    // Ремонт фортов.
    for (const port of g.map.ports) {
      if (port.royal || port.side !== g.turnSide) continue;
      const fort = g.fortOfPort(port.id)!;
      if (!fort.destroyed && fort.holes >= 3 && !fort.repairing) {
        g.startFortRepair(port.id);
      }
    }
    // Починка кораблей, стоящих в своих портах.
    for (const ship of g.activeShips(g.turnSide)) {
      if (ship.holes > 0 && !ship.repairing && !ship.inRepairCrew && g.isShipInOwnPort(ship)) {
        g.declareRepair(ship.id);
      }
    }
  }
}

function nearestOwnPortCell(g: Game, ship: Ship): Pos {
  let best: Pos = ship.pos;
  let bestD = Infinity;
  for (const port of g.map.ports) {
    if (port.royal || port.side !== ship.side) continue;
    const fort = g.fortOfPort(port.id)!;
    if (fort.destroyed) continue;
    for (const c of port.cells) {
      const d = chebDist(ship.pos, c);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
  }
  return best;
}

function sleep(ms: number): Promise<void> {
  return new Promise((res) => setTimeout(res, ms));
}
