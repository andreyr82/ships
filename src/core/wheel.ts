import type { Dir, Weather } from './types';
import { DIRS } from './types';
import { HIT_CHANCE } from './constants';
import type { Rng } from './rng';

/**
 * Вертusшка: 8 секторов направлений × 3 полосы погоды (синяя/белая/красная).
 * Для стрельбы — 2 зелёные дуги на краю (модель — вероятность HIT_CHANCE).
 */
export interface WheelResult {
  dir: Dir;
  weather: Weather;
}

export function spin(rng: Rng): WheelResult {
  const dir = Math.floor(rng() * 8) as Dir;
  const band = rng();
  const weather: Weather = band < 1 / 3 ? 'fresh' : band < 2 / 3 ? 'calm' : 'storm';
  return { dir, weather };
}

/** Выстрел: попадание, если стрелка указала на одну из зелёных дуг. */
export function fireRoll(rng: Rng): boolean {
  return rng() < HIT_CHANCE;
}

export function dirName(dir: Dir): string {
  return DIRS[dir].name;
}
