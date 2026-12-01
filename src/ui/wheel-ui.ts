import type { Dir, Weather } from '../core/types';
import { DIRS } from '../core/types';

/**
 * Интерактивная вертушка: 8 секторов направлений, каждый разделён на три
 * 15-градусных клина (синий=свежий ветер, белый=штиль, красный=буря).
 * Стрелка неподвижна и смотрит вверх; вращается колесо. Две зелёные дуги
 * на ободе — попадания при стрельбе.
 */
export class WheelUI {
  private ctx: CanvasRenderingContext2D;
  /** Текущий угол поворота колеса (радианы). */
  private rotation = 0;
  private animating = false;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    this.draw();
  }

  private static BAND_COLORS = ['#2f6fce', '#e8e8e8', '#c8392f'];

  draw(): void {
    const ctx = this.ctx;
    const size = this.canvas.width;
    const c = size / 2;
    const rOuter = c - 14;
    const rInner = rOuter * 0.26;
    ctx.clearRect(0, 0, size, size);

    // 24 клина: (сектор, полоса погоды).
    for (let sector = 0; sector < 8; sector++) {
      for (let band = 0; band < 3; band++) {
        const start = sector * (Math.PI / 4) + band * (Math.PI / 12) - Math.PI / 2 + this.rotation;
        const end = start + Math.PI / 12;
        ctx.beginPath();
        ctx.arc(c, c, rOuter, start, end);
        ctx.arc(c, c, rInner, end, start, true);
        ctx.closePath();
        ctx.fillStyle = WheelUI.BAND_COLORS[band];
        ctx.fill();
        ctx.strokeStyle = '#0a1628';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    // Разделители секторов.
    for (let sector = 0; sector < 8; sector++) {
      const a = sector * (Math.PI / 4) - Math.PI / 2 + this.rotation;
      ctx.beginPath();
      ctx.moveTo(c + Math.cos(a) * rInner, c + Math.sin(a) * rInner);
      ctx.lineTo(c + Math.cos(a) * rOuter, c + Math.sin(a) * rOuter);
      ctx.strokeStyle = '#0a1628';
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }

    // Подписи направлений (нарисованы на колесе, поворачиваются с ним).
    for (let sector = 0; sector < 8; sector++) {
      const mid = sector * (Math.PI / 4) + Math.PI / 8 - Math.PI / 2 + this.rotation;
      const x = c + Math.cos(mid) * rOuter * 0.9;
      const y = c + Math.sin(mid) * rOuter * 0.9;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(mid + Math.PI / 2); // текст вдоль радиуса, читается снаружи
      ctx.fillStyle = '#0a1628';
      ctx.font = 'bold 11px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(['С', 'СВ', 'В', 'ЮВ', 'Ю', 'ЮЗ', 'З', 'СЗ'][sector], 0, 0);
      ctx.restore();
    }

    // Обод.
    ctx.beginPath();
    ctx.arc(c, c, rOuter + 6, 0, Math.PI * 2);
    ctx.strokeStyle = '#2c4a72';
    ctx.lineWidth = 5;
    ctx.stroke();

    // Две зелёные дуги попадания на ободе (вращаются с колесом).
    for (const base of [GREEN_ARC_START, GREEN_ARC_START + Math.PI]) {
      ctx.beginPath();
      ctx.arc(c, c, rOuter + 6, base + this.rotation, base + GREEN_ARC_LEN + this.rotation);
      ctx.strokeStyle = '#35c84a';
      ctx.lineWidth = 7;
      ctx.stroke();
    }

    // Неподвижная стрелка, смотрит вверх (-PI/2).
    ctx.beginPath();
    ctx.moveTo(c - 7, c - rOuter * 0.4);
    ctx.lineTo(c, c - rOuter - 12);
    ctx.lineTo(c + 7, c - rOuter * 0.4);
    ctx.closePath();
    ctx.fillStyle = '#ffd94a';
    ctx.fill();
    ctx.strokeStyle = '#0a1628';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Центр.
    ctx.beginPath();
    ctx.arc(c, c, rInner * 0.55, 0, Math.PI * 2);
    ctx.fillStyle = '#12263f';
    ctx.fill();
    ctx.strokeStyle = '#2c4a72';
    ctx.stroke();
  }

  /**
   * Раскрутка колеса: результат определён заранее (RNG ядра), колесо тормозит
   * так, чтобы нужный клин оказался под неподвижной стрелкой.
   */
  spin(result: { dir: Dir; weather: Weather } | { hit: boolean }, mode: 'move' | 'fire', onDone: () => void): void {
    if (this.animating) return;
    this.animating = true;

    // Угол клина в системе колеса: стрелка на экране под -PI/2,
    // значит клин под стрелкой: wheelAngle = -PI/2 - rotation.
    const target = (angle: number) => {
      // Подобрать rotation так, чтобы стрелка указывала на angle (система колеса).
      return -Math.PI / 2 - angle;
    };

    let finalRotation: number;
    if (mode === 'move') {
      const r = result as { dir: Dir; weather: Weather };
      const band = r.weather === 'fresh' ? 0 : r.weather === 'calm' ? 1 : 2;
      // Центр клина (dir, band) в системе колеса.
      const wedgeCenter = r.dir * (Math.PI / 4) + band * (Math.PI / 12) + Math.PI / 24 - Math.PI / 2;
      const jitter = (Math.random() - 0.5) * (Math.PI / 12) * 0.7;
      finalRotation = target(wedgeCenter + jitter);
    } else {
      const r = result as { hit: boolean };
      if (r.hit) {
        // Центр зелёной дуги №1 в системе колеса.
        const arcCenter = GREEN_ARC_START + GREEN_ARC_LEN / 2;
        const jitter = (Math.random() - 0.5) * GREEN_ARC_LEN * 0.6;
        finalRotation = target(arcCenter + jitter);
      } else {
        // Промах: на 90° от дуги (вне обеих дуг).
        const missAngle = GREEN_ARC_START + GREEN_ARC_LEN / 2 + Math.PI / 2;
        finalRotation = target(missAngle + (Math.random() - 0.5) * 0.4);
      }
    }

    // Добавить полные обороты вперёд (по часовой).
    const turns = 4 + Math.floor(Math.random() * 3);
    const startRot = this.rotation;
    const delta = turns * Math.PI * 2 + normalizeDelta(finalRotation - startRot);
    const duration = 1500 + Math.random() * 600;
    const t0 = performance.now();
    const tick = (t: number) => {
      const p = Math.min(1, (t - t0) / duration);
      const ease = 1 - Math.pow(1 - p, 3); // easeOutCubic
      this.rotation = startRot + delta * ease;
      this.draw();
      if (p < 1) {
        requestAnimationFrame(tick);
      } else {
        this.animating = false;
        onDone();
      }
    };
    requestAnimationFrame(tick);
  }

  /**
   * Показать текущий ветер на вертушке без анимации. Значение ветра
   * сохраняется на вертушке до передачи хода (при стрельбе колесо
   * показывает результат попадания, затем возвращается к ветру).
   */
  setWind(dir: Dir, weather: Weather): void {
    if (this.animating) return;
    const band = weather === 'fresh' ? 0 : weather === 'calm' ? 1 : 2;
    const wedgeCenter = dir * (Math.PI / 4) + band * (Math.PI / 12) + Math.PI / 24 - Math.PI / 2;
    this.rotation = -Math.PI / 2 - wedgeCenter;
    this.draw();
  }

  /** Имя направления и погоды (для HUD). */
  static describe(dir: Dir, weather: Weather): string {
    return `${weather === 'fresh' ? 'свежий ветер' : weather === 'calm' ? 'штиль' : 'буря'} на ${DIRS[dir].name}`;
  }
}

/** Зелёные дуги: начало и длина в системе колеса (каждая — четверть круга). */
const GREEN_ARC_START = 0;
const GREEN_ARC_LEN = Math.PI / 2;

/** Кратчайший дельта-угол (чтобы крутиться в одну сторону без «отматывания»). */
function normalizeDelta(d: number): number {
  const twoPi = Math.PI * 2;
  let x = d % twoPi;
  if (x < 0) x += twoPi;
  return x;
}
