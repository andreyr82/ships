import { Game } from './core/game';
import { AIController } from './core/ai';
import { World, SIDE_COLORS_CSS } from './render/world';
import { WheelUI } from './ui/wheel-ui';
import { spec } from './core/constants';
import { fortHullOf, fortRangeOf, fortInRange } from './core/combat';
import type { Pos, Ship } from './core/types';

const HUMAN_SIDE = 0;
const AI_SIDE = 1;

type Mode = 'idle' | 'fire' | 'salvo' | 'portMove';

const game = new Game(Date.now() & 0xffff);
const canvas = document.getElementById('scene') as HTMLCanvasElement;
const world = new World(canvas, game);
const wheelCanvas = document.getElementById('wheel') as HTMLCanvasElement;
const wheel = new WheelUI(wheelCanvas);

let selected: Ship | null = null;
/** Выбранный свой форт для стрельбы (клик по форту, затем по цели). */
let selectedFortPortId: number | null = null;
let mode: Mode = 'idle';
let salvoSet = new Set<number>();
let busy = false; // ход ИИ

// ===== DOM =====
const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const btn = (id: string) => document.getElementById(id) as HTMLButtonElement;
const turnLabel = el('turn-label');
const windLabel = el('wind-label');
const shipPanel = el('ship-panel');
const shipName = el('ship-name');
const shipStats = el('ship-stats');
const logBox = el('log');
const btnSpin = btn('btn-spin');
const btnEndTurn = btn('btn-end-turn');
const btnFire = btn('btn-fire');
const btnSalvo = btn('btn-salvo');
const btnRepair = btn('btn-repair');
const btnPortMove = btn('btn-port-move');
const salvoList = el('salvo-list');
const salvoCount = el('salvo-count');
const banner = el('banner');
const compassRose = document.getElementById('compass-rose') as HTMLDivElement;

// Зум колёсиком с привязкой к курсору.
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  world.zoomAt(e.clientX, e.clientY, e.deltaY);
}, { passive: false });

// Роза ветров вращается вместе с картой (по азимуту камеры).
world.onCompass = (az) => {
  compassRose.style.transform = `rotate(${az}rad)`;
};

// ===== Лог =====
game.onEvent((e) => {
  if (e.kind === 'log' && e.text) {
    addLog(e.text, e.cls ?? '');
  }
  // Выстрел (свой, ИИ или форта) — снаряд и взрыв/всплеск.
  if (e.kind === 'shot' && e.from && e.pos) {
    world.animateShot(e.from, e.pos, e.hit ?? false, (e.seq ?? 0) * 160);
  }
  // Перемещение (дрейф бурей, ход ИИ) — синхронизация узлов с логикой.
  if (e.kind === 'move') {
    world.syncGame();
  }
  // Попадание форта — взрыв в точке (у выстрела корабля эффект уже свой).
  if (e.kind === 'hole' && e.portId !== undefined && e.pos) {
    world.effectAt(e.pos, true);
  }
  // (попадания по кораблям отражаются на их HP-барах в syncGame)
  // Потопление — анимация ухода под воду (запускается в syncGame).
  if (e.kind === 'sunk') {
    world.syncGame();
    addLog('', 'sunk');
  }
  if (e.kind === 'gameOver') {
    const w = e.winner;
    banner.classList.remove('hidden');
    banner.textContent = w === HUMAN_SIDE
      ? `ПОБЕДА! ${e.text}`
      : w === AI_SIDE
        ? `ПОРАЖЕНИЕ. ${e.text}`
        : `НИЧЬЯ. ${e.text}`;
  }
  if (e.kind === 'sunk' || e.kind === 'hole') refresh();
});

function addLog(text: string, cls: string): void {
  const div = document.createElement('div');
  div.className = `entry ${cls}`;
  div.textContent = text;
  logBox.appendChild(div);
  logBox.scrollTop = logBox.scrollHeight;
}

// ===== Взаимодействие =====

function humanTurn(): boolean {
  return game.turnSide === HUMAN_SIDE && game.phase !== 'gameOver' && !busy;
}

function refreshSelection(): void {
  world.clearHighlights();
  // Подсветка выбранного корабля (жёлтое кольцо).
  world.setSelectedShip(selected && !selected.sunk && humanTurn() && selectedFortPortId === null ? selected.id : null);
  // Выбранный свой форт: панель с параметрами и круг обстрела.
  if (selectedFortPortId !== null) {
    const fport = game.port(selectedFortPortId)!;
    const f = game.fortOfPort(selectedFortPortId)!;
    shipPanel.classList.remove('hidden');
    shipName.textContent = `Форт №${selectedFortPortId}`;
    shipName.style.color = SIDE_COLORS_CSS[f.side];
    shipStats.innerHTML =
      `Выстрелов осталось: ${f.shotsLeft}<br>` +
      `Пробоины: ${f.holes}/${fortHullOf(f)}${f.repairing ? '<br>⚓ Ремонт' : ''}<br>` +
      `🎯 Щёлкните корабль противника в зоне обстрела`;
    const R = fortRangeOf(f);
    const zone: Pos[] = [];
    for (let dy = -R; dy <= R; dy++) {
      for (let dx = -R; dx <= R; dx++) {
        if (dx === 0 && dy === 0) continue;
        if (Math.hypot(dx, dy) > R + 0.5) continue;
        zone.push({ x: fport.fortPos.x + dx, y: fport.fortPos.y + dy });
      }
    }
    world.showFireZone(zone);
    salvoList.classList.add('hidden');
    [btnFire, btnSalvo, btnRepair, btnPortMove].forEach((b) => b.classList.add('hidden'));
    return;
  }
  [btnFire, btnSalvo, btnRepair, btnPortMove].forEach((b) => b.classList.remove('hidden'));
  salvoList.classList.add('hidden');
  mode = 'idle';
  [btnFire, btnSalvo, btnRepair, btnPortMove].forEach((b) => {
    b.classList.remove('active');
    b.disabled = true;
  });
  if (!selected || selected.sunk || !humanTurn()) {
    shipPanel.classList.add('hidden');
    return;
  }
  shipPanel.classList.remove('hidden');
  const s = spec(selected.type);
  shipName.textContent = game.shipLabel(selected);
  shipName.style.color = SIDE_COLORS_CSS[selected.side];
  shipStats.innerHTML =
    `Пробоины: ${selected.holes}/${s.hull}<br>` +
    `Выстрелов осталось: ${selected.shotsLeft}<br>` +
    `Ход: ${selected.moved ? 'использован' : 'доступен'}${selected.fired ? ' (стрелял — сойти нельзя)' : ''}` +
    (selected.repairing ? '<br>⚠ В доке, починка...' : '') +
    (selected.inRepairCrew ? '<br>⚓ Ремонтная партия форта' : '') +
    (game.isShipInOwnPort(selected) ? '<br>📍 В своём порту' : '');

  // Подсветка зоны обстрела (круг).
  const zone: Pos[] = [];
  for (let dy = -s.range; dy <= s.range; dy++) {
    for (let dx = -s.range; dx <= s.range; dx++) {
      if (dx === 0 && dy === 0) continue;
      if (Math.hypot(dx, dy) > s.range + 0.5) continue;
      zone.push({ x: selected.pos.x + dx, y: selected.pos.y + dy });
    }
  }
  world.showFireZone(zone);

  // Кнопки.
  const canMove = !selected.moved && !selected.fired && !selected.repairing && !selected.inRepairCrew &&
    game.wind !== null && game.wind.weather !== 'storm';
  if (canMove) {
    const targets = game.moveTargetsFor(selected.id);
    world.showMoveTargets([...targets.values()]);
  }
  if (selected.shotsLeft > 0 && !selected.repairing && !selected.inRepairCrew) {
    btnFire.disabled = false;
    btnSalvo.disabled = false;
  }
  if (selected.holes > 0 && !selected.repairing && game.isShipInOwnPort(selected)) {
    const port = game.portAt(selected.pos.x, selected.pos.y)!;
    const fort = game.fortOfPort(port.id);
    if (!fort?.destroyed) btnRepair.disabled = false;
  }
  if (!selected.moved && !selected.fired && game.isShipInOwnPort(selected) && !selected.repairing && !selected.inRepairCrew) {
    if (game.portMoveTargets(selected.id).length > 0) btnPortMove.disabled = false;
  }
}

function refresh(): void {
  const side = game.turnSide;
  turnLabel.textContent = `Ход ${game.turn} — ${side === HUMAN_SIDE ? 'Жёлтый флот (вы)' : 'Зелёный флот (ИИ)'}`;
  turnLabel.style.color = SIDE_COLORS_CSS[side];
  windLabel.textContent = game.wind
    ? `Ветер: ${WheelUI.describe(game.wind.dir, game.wind.weather)}`
    : 'Вертушка не запущена';
  btnSpin.disabled = !humanTurn() || game.phase !== 'spin';
  btnEndTurn.disabled = !humanTurn() || game.phase !== 'action';
  if (!selected || selected.sunk) {
    selected = null;
  }
  refreshSelection();
}

btnSpin.addEventListener('click', () => {
  if (!humanTurn() || game.phase !== 'spin') return;
  const result = game.spinWheel();
  if (!result) return;
  btnSpin.disabled = true;
  wheel.spin(result, 'move', () => {
    refresh();
  });
});

btnEndTurn.addEventListener('click', () => {
  if (!humanTurn() || game.phase !== 'action') return;
  selected = null;
  selectedFortPortId = null;
  world.clearTarget();
  game.endTurn();
  refresh();
  if (game.turnSide === AI_SIDE && (game.phase as string) !== 'gameOver') runAI();
});

btnFire.addEventListener('click', () => {
  mode = mode === 'fire' ? 'idle' : 'fire';
  btnFire.classList.toggle('active', mode === 'fire');
  if (mode === 'fire') {
    addLog('Огонь: цель подсвечивается при наведении — щёлкните по ней для выстрела', '');
  } else {
    world.clearTarget();
  }
});

btnSalvo.addEventListener('click', () => {
  if (mode !== 'salvo') {
    mode = 'salvo';
    salvoSet = new Set();
    if (selected && btnSalvo.disabled === false) salvoSet.add(selected.id);
    salvoList.classList.remove('hidden');
    btnSalvo.classList.add('active');
    addLog('Залп: щёлкайте свои корабли для добавления, затем цель противника', '');
  } else {
    mode = 'idle';
    salvoSet.clear();
    salvoList.classList.add('hidden');
    btnSalvo.classList.remove('active');
  }
  updateSalvoCount();
});

btnRepair.addEventListener('click', () => {
  if (selected) {
    game.declareRepair(selected.id);
    refresh();
  }
});

btnPortMove.addEventListener('click', () => {
  mode = mode === 'portMove' ? 'idle' : 'portMove';
  btnPortMove.classList.toggle('active', mode === 'portMove');
  if (mode === 'portMove' && selected) {
    world.clearHighlights();
    world.showMoveTargets(game.portMoveTargets(selected.id));
    addLog('Выберите клетку внутри порта', '');
  }
});

el('btn-salvo-cancel').addEventListener('click', () => {
  mode = 'idle';
  salvoSet.clear();
  salvoList.classList.add('hidden');
  btnSalvo.classList.remove('active');
});

function updateSalvoCount(): void {
  salvoCount.textContent = String(
    [...salvoSet].reduce((sum, id) => sum + (game.ship(id)?.shotsLeft ?? 0), 0),
  );
}

// Клик по полю (отличаем от вращения камеры).
let downPos: { x: number; y: number } | null = null;
canvas.addEventListener('pointerdown', (e) => {
  downPos = { x: e.clientX, y: e.clientY };
});
canvas.addEventListener('pointerup', (e) => {
  if (!downPos) return;
  const dx = e.clientX - downPos.x;
  const dy = e.clientY - downPos.y;
  downPos = null;
  if (dx * dx + dy * dy > 25) return; // это было вращение камеры
  if (!humanTurn() || game.phase !== 'action') return;
  const cell = world.pickCell(e.clientX, e.clientY);
  if (!cell) return;
  handleCellClick(cell);
});

// Наведение в режиме огня: цель подсвечивается сразу, до выстрела.
let hoverCellKey = '';
canvas.addEventListener('pointermove', (e) => {
  // Наведение при выбранном форте: цель подсвечивается сразу.
  if (selectedFortPortId !== null && humanTurn() && game.phase === 'action') {
    const cell = world.pickCell(e.clientX, e.clientY);
    if (!cell) return;
    const key = `f${cell.x},${cell.y}`;
    if (key === hoverCellKey) return;
    hoverCellKey = key;
    const fport = game.port(selectedFortPortId)!;
    const f = game.fortOfPort(selectedFortPortId)!;
    const enemy = game.shipsAt(cell.x, cell.y).find((s) => s.side !== HUMAN_SIDE);
    if (enemy && f.shotsLeft > 0 && !f.destroyed &&
        fortInRange(f, fport.fortPos.x, fport.fortPos.y, enemy.pos.x, enemy.pos.y)) {
      world.showTargetMarker(enemy.pos);
    } else {
      world.clearTarget();
    }
    return;
  }
  if (mode !== 'fire' || !selected || !humanTurn() || game.phase !== 'action') return;
  const cell = world.pickCell(e.clientX, e.clientY);
  if (!cell) return;
  const key = `${cell.x},${cell.y}`;
  if (key === hoverCellKey) return;
  hoverCellKey = key;
  const shipsHere = game.shipsAt(cell.x, cell.y);
  const enemy = shipsHere.find((s) => s.side !== selected!.side);
  if (enemy && Math.hypot(selected.pos.x - enemy.pos.x, selected.pos.y - enemy.pos.y) <= spec(selected.type).range + 0.5) {
    world.showTargetMarker(enemy.pos);
    return;
  }
  const port = game.portAt(cell.x, cell.y);
  if (port && !port.royal) {
    const fort = game.fortOfPort(port.id);
    if (fort && !fort.destroyed && fort.side !== HUMAN_SIDE &&
        Math.hypot(selected.pos.x - port.fortPos.x, selected.pos.y - port.fortPos.y) <= spec(selected.type).range + 0.5) {
      world.showTarget(port.fortPos, `Форт · до разрушения ${fortHullOf(fort) - fort.holes}`);
      return;
    }
  }
  world.clearTarget();
});

function handleCellClick(cell: Pos): void {
  const shipsHere = game.shipsAt(cell.x, cell.y);

  // Залп: добавление своих кораблей.
  if (mode === 'salvo') {
    const own = shipsHere.find((s) => s.side === HUMAN_SIDE && s.shotsLeft > 0);
    if (own && !salvoSet.has(own.id)) {
      salvoSet.add(own.id);
      updateSalvoCount();
      return;
    }
    const enemy = shipsHere.find((s) => s.side === AI_SIDE);
    if (enemy) {
      const inRange = [...salvoSet].filter((id) => {
        const s = game.ship(id)!;
        return s.shotsLeft > 0 && Math.hypot(s.pos.x - enemy.pos.x, s.pos.y - enemy.pos.y) <= spec(s.type).range + 0.5;
      });
      if (inRange.length > 0) {
        const holesBefore = enemy.holes;
        const sunkBefore = enemy.sunk;
        world.showTargetMarker(enemy.pos);
        game.salvo(inRange, enemy.id);
        const hit = enemy.sunk !== sunkBefore || enemy.holes !== holesBefore;
        // Снаряды анимируются по событиям ядра; вертушка показывает результат
        // и возвращается к текущему ветру.
        wheel.spin({ hit }, 'fire', () => {
          if (game.wind) wheel.setWind(game.wind.dir, game.wind.weather);
          if (enemy.sunk) world.clearTarget();
          refresh();
        });
        mode = 'idle';
        salvoSet.clear();
        salvoList.classList.add('hidden');
        btnSalvo.classList.remove('active');
        refresh();
      }
      return;
    }
    return;
  }

  // Огонь по кораблю или форту: цель подсвечивается сразу при наведении, клик — выстрел.
  if (mode === 'fire' && selected) {
    const enemy = shipsHere.find((s) => s.side !== selected!.side);
    if (enemy && Math.hypot(selected.pos.x - enemy.pos.x, selected.pos.y - enemy.pos.y) <= spec(selected.type).range + 0.5) {
      const holesBefore = enemy.holes;
      const sunkBefore = enemy.sunk;
      world.showTargetMarker(enemy.pos);
      game.fire(selected.id, enemy.id);
      const hit = enemy.sunk !== sunkBefore || enemy.holes !== holesBefore;
      wheel.spin({ hit }, 'fire', () => {
        // Вернуть вертушку к текущему ветру до передачи хода.
        if (game.wind) wheel.setWind(game.wind.dir, game.wind.weather);
        if (enemy.sunk) world.clearTarget();
        refresh();
      });
      mode = 'idle';
      btnFire.classList.remove('active');
      refresh();
      return;
    }
    const port = game.portAt(cell.x, cell.y);
    if (port && !port.royal) {
      const fort = game.fortOfPort(port.id)!;
      if (fort && !fort.destroyed && fort.side !== HUMAN_SIDE &&
          Math.hypot(selected.pos.x - port.fortPos.x, selected.pos.y - port.fortPos.y) <= spec(selected.type).range + 0.5) {
        const holesBefore = fort.holes;
        world.showTarget(port.fortPos, `Форт · до разрушения ${fortHullOf(fort) - fort.holes}`);
        game.fireAtFort(selected.id, port.id);
        const hit = fort.holes !== holesBefore;
        wheel.spin({ hit }, 'fire', () => {
          if (game.wind) wheel.setWind(game.wind.dir, game.wind.weather);
          if (fort.destroyed) world.clearTarget();
          else world.updateTargetText(`Форт · до разрушения ${fortHullOf(fort) - fort.holes}`);
          refresh();
        });
        mode = 'idle';
        btnFire.classList.remove('active');
        refresh();
        return;
      }
    }
    world.clearTarget();
    return;
  }

  // Перестановка в порту.
  if (mode === 'portMove' && selected) {
    if (game.repositionInPort(selected.id, cell.x, cell.y)) {
      world.animateShipMove(selected.id, { x: cell.x, y: cell.y });
      mode = 'idle';
      btnPortMove.classList.remove('active');
      refresh();
    }
    return;
  }

  // Выбор своего форта: клик ровно по клетке форта.
  const fortHere = game.map.ports.find((p) => !p.royal && p.fortPos.x === cell.x && p.fortPos.y === cell.y);
  if (fortHere && humanTurn()) {
    const f = game.fortOfPort(fortHere.id)!;
    if (f.side === HUMAN_SIDE && !f.destroyed) {
      selectedFortPortId = fortHere.id;
      selected = null;
      refresh();
      return;
    }
  }
  if (selectedFortPortId !== null) {
    const fport = game.port(selectedFortPortId)!;
    const f = game.fortOfPort(selectedFortPortId)!;
    const enemy = shipsHere.find((s) => s.side !== HUMAN_SIDE);
    if (enemy && f.shotsLeft > 0 && !f.destroyed &&
        fortInRange(f, fport.fortPos.x, fport.fortPos.y, enemy.pos.x, enemy.pos.y)) {
      game.fireFort(selectedFortPortId, enemy.id);
      world.showTargetMarker(enemy.pos);
      refresh();
      return;
    }
    // Клик по своему кораблю или мимо — снять выбор форта
    // и продолжить обычную обработку (выбор корабля, ход и т.д.).
    selectedFortPortId = null;
    refresh();
  }

  // Обычный выбор/ход.
  const own = shipsHere.find((s) => s.side === HUMAN_SIDE);
  if (own) {
    world.clearTarget();
    selected = own;
    refresh();
    return;
  }
  // Ход в подсвеченную клетку.
  if (selected && !selected.moved && !selected.fired) {
    const targets = game.moveTargetsFor(selected.id);
    if (targets.has(`${cell.x},${cell.y}`)) {
      game.moveShip(selected.id, cell.x, cell.y);
      // Анимация плавного хода корабля в выбранную клетку.
      world.animateShipMove(selected.id, { x: cell.x, y: cell.y });
      refresh();
    }
  }
}

// ===== Ход ИИ =====
async function runAI(): Promise<void> {
  busy = true;
  refresh();
  const ai = new AIController(game);
  await ai.takeTurn(700, () => {
    world.syncGame();
    refresh();
  });
  world.syncGame();
  busy = false;
  refresh();
}

// ===== Старт =====
world.syncGame();
world.animate();
refresh();
addLog('Игра началась. Жребий: ходит Жёлтый флот. Раскрутите вертушку!', 'important');
