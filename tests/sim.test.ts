import { describe, it, expect } from 'vitest';
import { Game } from '../src/core/game';
import { computeBfsField } from '../src/core/ai';

/** Полная симуляция партии ИИ против ИИ: не должно быть исключений, игра должна завершаться. */
describe('Симуляция партии', () => {
  it('100 ходов без исключений, бои идут', () => {
    const game = new Game(2024);
    for (let i = 0; i < 100 && game.phase !== 'gameOver'; i++) {
      aiTurn(game);
    }
    expect(game.ships.filter((s) => s.sunk).length).toBeGreaterThan(0);
  });

  it('партия завершается победой за разумное число ходов', () => {
    for (const seed of [1, 2, 3]) {
      const game = new Game(seed);
      for (let i = 0; i < 500 && game.phase !== 'gameOver'; i++) {
        aiTurn(game);
      }
      expect(game.phase).toBe('gameOver');
      expect(game.gameOver).not.toBeNull();
    }
  });
});

const RANGES: Record<string, number> = {
  brig: 3, galley: 2, corvette: 4, frigate: 5,
  steamFrigate: 5, paddleSteamer: 4, shipOfLine: 6, monitor: 5,
};
function rangeOf(type: string): number {
  return RANGES[type] ?? 3;
}
function cheb(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
}

/** Синхронный ход «жадного» ИИ через публичный API ядра (с BFS-навигацией). */
function aiTurn(game: Game): void {
  game.spinWheel();
  if (!game.wind || game.wind.weather === 'storm') {
    game.endTurn();
    return;
  }
  const side = game.turnSide;
  const enemies = game.activeShips((1 - side) as 0 | 1);
  // Стрельба по кораблям.
  for (const shooter of game.activeShips(side)) {
    if (shooter.shotsLeft <= 0) continue;
    const targets = enemies.filter(
      (t) => !t.sunk && cheb(shooter.pos, t.pos) <= rangeOf(shooter.type),
    );
    if (targets[0]) game.fire(shooter.id, targets[0].id);
  }
  // Движение к ближайшему противнику (BFS-поле, обход островов).
  for (const ship of game.activeShips(side)) {
    if (ship.moved || ship.fired || enemies.length === 0) continue;
    const near = enemies.reduce((best, e) => (cheb(ship.pos, e.pos) < cheb(ship.pos, best.pos) ? e : best));
    const field = computeBfsField(game.map, [near.pos]);
    const targets = game.moveTargetsFor(ship.id);
    let best: { x: number; y: number } | null = null;
    let bestScore = Infinity;
    for (const t of targets.values()) {
      const path = field[t.y * game.map.w + t.x];
      const score = (path === -1 ? 1000 : path) + Math.random() * 0.5;
      if (score < bestScore) {
        bestScore = score;
        best = t;
      }
    }
    const cur = field[ship.pos.y * game.map.w + ship.pos.x];
    const curScore = cur === -1 ? 1000 : cur;
    const improves = best !== null && bestScore < curScore;
    const untangle = best !== null && Math.abs(bestScore - curScore) < 0.6 && Math.random() < 0.4;
    if (best && (improves || untangle)) game.moveShip(ship.id, best.x, best.y);
  }
  // Обстрел вражеских фортов, если кораблей в зоне нет.
  for (const shooter of game.activeShips(side)) {
    if (shooter.shotsLeft <= 0) continue;
    for (const port of game.map.ports) {
      if (port.royal) continue;
      const fort = game.fortOfPort(port.id)!;
      if (fort.destroyed || fort.side === side) continue;
      if (cheb(shooter.pos, port.fortPos) <= rangeOf(shooter.type)) {
        game.fireAtFort(shooter.id, port.id);
        break;
      }
    }
  }
  // Форт.
  for (const port of game.map.ports) {
    if (port.royal || port.side !== game.turnSide) continue;
    const targets = game.fortCanShootTargets(port.id);
    if (targets[0]) game.fireFort(port.id, targets[0].id);
  }
  game.endTurn();
}
