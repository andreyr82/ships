import type { Fort, Ship } from './types';
import { spec, FORT_SPECS } from './constants';

/** Евклидово расстояние (зоны стрельбы приближены к кругу). */
export function euclid(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(ax - bx, ay - by);
}

/** Клетка в круге обстрела: евклидово расстояние ≤ радиус + 0.5. */
export function shipInRange(shooter: Ship, tx: number, ty: number): boolean {
  return euclid(shooter.pos.x, shooter.pos.y, tx, ty) <= spec(shooter.type).range + 0.5;
}

export function shipCanFire(shooter: Ship): boolean {
  return shooter.shotsLeft > 0 && !shooter.sunk && !shooter.repairing;
}

export function fortRangeOf(fort: Fort): number {
  return fort.line ? FORT_SPECS[fort.line].range : 0;
}

export function fortShotsOf(fort: Fort): number {
  return fort.line ? FORT_SPECS[fort.line].shots : 0;
}

export function fortHullOf(fort: Fort): number {
  return fort.line ? FORT_SPECS[fort.line].hull : 0;
}

export function fortInRange(fort: Fort, fx: number, fy: number, tx: number, ty: number): boolean {
  return euclid(fx, fy, tx, ty) <= fortRangeOf(fort) + 0.5;
}

/** Цели корабля: стрелять можно и по своим (правило наказания за перепутанный выстрел). */
export function targetsFor(ship: Ship, ships: Ship[]): Ship[] {
  if (!shipCanFire(ship)) return [];
  return ships.filter((t) => !t.sunk && t !== ship && shipInRange(ship, t.pos.x, t.pos.y));
}
