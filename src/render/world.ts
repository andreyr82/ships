import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { Game } from '../core/game';
import type { Pos, Ship, Side } from '../core/types';
import { cellAt } from '../core/movement';
import { SHIP_SPECS } from '../core/constants';
import { fortHullOf } from '../core/combat';
import { mulberry32 } from '../core/rng';

const SIDE_COLORS: Record<Side, number> = { 0: 0xe8c34a, 1: 0x4caf50 };
const SIDE_COLORS_CSS: Record<Side, string> = { 0: '#e8c34a', 1: '#4caf50' };
export { SIDE_COLORS_CSS };

/** Простой твин: движение объекта по прямой (с дугой) + колбэки. */
interface Tween {
  obj?: THREE.Object3D;
  t: number;
  dur: number;
  from: THREE.Vector3;
  to: THREE.Vector3;
  /** Высота параболы (для снарядов). */
  arc: number;
  onUpdate?: (p: number) => void;
  onDone?: () => void;
}

export class World {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  controls: OrbitControls;

  private shipNodes = new Map<number, THREE.Group>();
  private fortNodes = new Map<number, THREE.Group>();
  private highlightGroup = new THREE.Group();
  /** Отдельные пулы: зелёные (ход) и красные (огонь) не перезаписывают друг друга. */
  private movePool: THREE.Mesh[] = [];
  private firePool: THREE.Mesh[] = [];
  private water: THREE.Mesh;
  private time = 0;
  private shipPhases = new Map<number, number>();
  /** Активные твины (движение кораблей, снаряды, эффекты). */
  private tweens: Tween[] = [];
  /** Объекты, уже движущиеся по твину (чтобы не запустить дважды). */
  private moving = new Set<THREE.Object3D>();
  /** Корабли, анимация потопления которых идёт прямо сейчас. */
  private sinking = new Set<number>();
  /** Угол носа корабля (для разворота при ходе). */
  private shipHeading = new Map<number, number>();
  /** Маркер выбранной цели для стрельбы + подпись над ней. */
  private targetMarker: THREE.Mesh | null = null;
  private targetLabel: THREE.Sprite | null = null;
  private targetLabelCanvas: HTMLCanvasElement | null = null;
  private targetLabelTexture: THREE.CanvasTexture | null = null;
  /** Кольцо под выбранным кораблём. */
  private selectionRing: THREE.Mesh | null = null;
  private selectedShipId: number | null = null;
  /** Колбэк азимута камеры для виджета розы ветров. */
  onCompass?: (azimuth: number) => void;

  private raycaster = new THREE.Raycaster();
  private groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

  constructor(private canvas: HTMLCanvasElement, private game: Game) {
    this.scene = new THREE.Scene();
    // Светло-голубое небо и дымка того же цвета.
    this.scene.background = new THREE.Color(0x9ed9f7);
    this.scene.fog = new THREE.Fog(0x9ed9f7, 150, 420);

    this.camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.1, 700);
    this.camera.position.set(0, 85, 75);

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.maxPolarAngle = Math.PI / 2.2;
    this.controls.minDistance = 10;
    this.controls.maxDistance = 220;

    // Свет.
    const sun = new THREE.DirectionalLight(0xfff2d9, 1.7);
    sun.position.set(40, 80, 20);
    this.scene.add(sun);
    this.scene.add(new THREE.AmbientLight(0x8899bb, 0.75));

    // Лазурная вода (непрозрачная — подсветки всегда рисуются поверх неё).
    const waterGeo = new THREE.PlaneGeometry(600, 600, 70, 70);
    const waterMat = new THREE.MeshStandardMaterial({
      color: 0x2f9fe0,
      roughness: 0.3,
      metalness: 0.05,
    });
    this.water = new THREE.Mesh(waterGeo, waterMat);
    this.water.rotation.x = -Math.PI / 2;
    // Волны максимум до −0.12: не задевают подсветки, отмели и клетки портов.
    this.water.position.y = -0.18;
    this.scene.add(this.water);

    this.scene.add(this.highlightGroup);

    this.buildTiles();
    this.syncGame();
    window.addEventListener('resize', () => this.onResize());
  }

  private cellToWorld(x: number, y: number): THREE.Vector3 {
    const { w, h } = this.game.map;
    return new THREE.Vector3(x - w / 2 + 0.5, 0, y - h / 2 + 0.5);
  }

  /** Ландшафт на InstancedMesh — карта 100×100 требует минимум draw-call'ов. */
  private buildTiles(): void {
    const { map } = this.game;
    const rng = mulberry32(0x5eaf00d);
    const fortPositions = new Set(map.ports.map((p) => `${p.fortPos.x},${p.fortPos.y}`));

    interface LandData { x: number; z: number; h: number; rot: number; color: number }
    const land: LandData[] = [];
    const trees: { x: number; y: number; z: number; s: number; rot: number; tone: number }[] = [];
    const landRocks: { x: number; y: number; z: number; s: number }[] = [];
    const coast: { x: number; z: number; rot: number }[] = [];
    const reefRocks: { x: number; y: number; z: number; s: number; red: boolean }[] = [];
    const landPalette = [0x4e7f3e, 0x5a8f4a, 0x6b9c50, 0x87a05a, 0x9aa76a, 0x7c8f52];
    const crownTones = [0x2f5d2f, 0x3c6e34, 0x4f7d3a];

    /** Верх суши в клетках фортов — форт ставится на эту высоту. */
    const fortTop = new Map<string, number>();
    for (let y = 0; y < map.h; y++) {
      for (let x = 0; x < map.w; x++) {
        const cell = cellAt(map, x, y);
        const pos = this.cellToWorld(x, y);
        if (cell.kind === 'land') {
          // Клетка форта — фиксированная невысокая площадка, форт всегда виден.
          const h = fortPositions.has(`${x},${y}`) ? 0.8 : 0.7 + rng() * 1.0 + (rng() < 0.12 ? 0.5 : 0);
          land.push({
            x: pos.x, z: pos.z, h,
            rot: (rng() - 0.5) * 0.14,
            color: landPalette[Math.floor(rng() * landPalette.length)],
          });
          if (fortPositions.has(`${x},${y}`)) fortTop.set(`${x},${y}`, h * 0.92 - 0.08);
          if (!fortPositions.has(`${x},${y}`)) {
            const n = rng() < 0.55 ? (rng() < 0.35 ? 2 : 1) : 0;
            for (let i = 0; i < n; i++) {
              trees.push({
                x: pos.x + (rng() - 0.5) * 0.6,
                y: h - 0.06,
                z: pos.z + (rng() - 0.5) * 0.6,
                s: 0.8 + rng() * 0.5,
                rot: rng() * Math.PI,
                tone: Math.floor(rng() * crownTones.length),
              });
            }
            if (rng() < 0.12) {
              landRocks.push({
                x: pos.x + (rng() - 0.5) * 0.6,
                y: h - 0.02,
                z: pos.z + (rng() - 0.5) * 0.6,
                s: 0.12 + rng() * 0.1,
              });
            }
          }
        } else if (cell.kind === 'coast') {
          coast.push({ x: pos.x, z: pos.z, rot: (rng() - 0.5) * 0.3 });
        } else if (cell.kind === 'reef') {
          const n = 2 + Math.floor(rng() * 2);
          for (let i = 0; i < n; i++) {
            reefRocks.push({
              x: pos.x + (rng() - 0.5) * 0.55,
              y: 0.1 + rng() * 0.12,
              z: pos.z + (rng() - 0.5) * 0.55,
              s: 0.16 + rng() * 0.16,
              red: rng() < 0.5,
            });
          }
        }
      }
    }

    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const v = new THREE.Vector3();
    const sv = new THREE.Vector3();
    const col = new THREE.Color();
    const setInstance = (
      mesh: THREE.InstancedMesh, i: number,
      px: number, py: number, pz: number, rotY: number, sx: number, sy: number, sz: number, color?: number,
    ) => {
      e.set(0, rotY, 0);
      q.setFromEuler(e);
      v.set(px, py, pz);
      sv.set(sx, sy, sz);
      m.compose(v, q, sv);
      mesh.setMatrixAt(i, m);
      if (color !== undefined) mesh.setColorAt(i, col.set(color));
    };

    // Суша.
    if (land.length > 0) {
      const geo = new RoundedBoxGeometry(1.18, 1, 1.18, 3, 0.24);
      const mesh = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ roughness: 0.95 }), land.length);
      land.forEach((c, i) => setInstance(mesh, i, c.x, c.h * 0.92 / 2 - 0.08, c.z, c.rot, 1, c.h * 0.92, 1, c.color));
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      this.scene.add(mesh);
    }
    // Деревья.
    if (trees.length > 0) {
      const trunkMesh = new THREE.InstancedMesh(
        new THREE.CylinderGeometry(0.03, 0.045, 0.18),
        new THREE.MeshStandardMaterial({ color: 0x6b4a2a, roughness: 0.9 }),
        trees.length,
      );
      const crownMesh = new THREE.InstancedMesh(
        new THREE.ConeGeometry(0.18, 0.42, 6),
        new THREE.MeshStandardMaterial({ roughness: 0.9 }),
        trees.length,
      );
      trees.forEach((t, i) => {
        setInstance(trunkMesh, i, t.x, t.y + 0.09 * t.s, t.z, t.rot, t.s, t.s, t.s);
        setInstance(crownMesh, i, t.x, t.y + 0.38 * t.s, t.z, t.rot, t.s, t.s, t.s, crownTones[t.tone]);
      });
      trunkMesh.instanceMatrix.needsUpdate = true;
      crownMesh.instanceMatrix.needsUpdate = true;
      if (crownMesh.instanceColor) crownMesh.instanceColor.needsUpdate = true;
      this.scene.add(trunkMesh, crownMesh);
    }
    // Камни на суше и рифы.
    if (landRocks.length > 0) {
      const mesh = new THREE.InstancedMesh(
        new THREE.DodecahedronGeometry(1),
        new THREE.MeshStandardMaterial({ color: 0x8a7f70, roughness: 0.9 }),
        landRocks.length,
      );
      landRocks.forEach((r, i) => {
        e.set(rng() * 3, rng() * 3, rng() * 3);
        q.setFromEuler(e);
        v.set(r.x, r.y, r.z);
        sv.setScalar(r.s);
        m.compose(v, q, sv);
        mesh.setMatrixAt(i, m);
      });
      mesh.instanceMatrix.needsUpdate = true;
      this.scene.add(mesh);
    }
    if (reefRocks.length > 0) {
      const mesh = new THREE.InstancedMesh(
        new THREE.DodecahedronGeometry(1),
        new THREE.MeshStandardMaterial({ roughness: 0.85 }),
        reefRocks.length,
      );
      reefRocks.forEach((r, i) => {
        e.set(rng() * 3, rng() * 3, rng() * 3);
        q.setFromEuler(e);
        v.set(r.x, r.y, r.z);
        sv.setScalar(r.s);
        m.compose(v, q, sv);
        mesh.setMatrixAt(i, m);
        mesh.setColorAt(i, col.set(r.red ? 0xb0443a : 0x8a7f70));
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      this.scene.add(mesh);
    }
    // Песчаная кромка побережья (скруглённая, непроходимая для кораблей).
    if (coast.length > 0) {
      const mesh = new THREE.InstancedMesh(
        new RoundedBoxGeometry(1.08, 1, 1.08, 2, 0.14),
        new THREE.MeshStandardMaterial({ color: 0xd9c583, roughness: 0.95 }),
        coast.length,
      );
      coast.forEach((c, i) => setInstance(mesh, i, c.x, 0.0, c.z, c.rot, 1, 0.16, 1));
      mesh.instanceMatrix.needsUpdate = true;
      this.scene.add(mesh);
    }
    // Отмель у побережья.
    const coastShallow = map.cells.filter((c) => c.kind === 'coast');
    if (coastShallow.length > 0) {
      const mesh = new THREE.InstancedMesh(
        new THREE.PlaneGeometry(1.05, 1.05),
        new THREE.MeshStandardMaterial({ color: 0x3b8bc4, transparent: true, opacity: 0.55, roughness: 0.4, side: THREE.DoubleSide }),
        coastShallow.length,
      );
      coastShallow.forEach((c, i) => {
        const pos = this.cellToWorld(c.x, c.y);
        e.set(-Math.PI / 2, 0, 0);
        q.setFromEuler(e);
        v.set(pos.x, 0.015, pos.z);
        sv.set(1, 1, 1);
        m.compose(v, q, sv);
        mesh.setMatrixAt(i, m);
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.renderOrder = 1;
      this.scene.add(mesh);
    }
    // Портовые клетки (тёмно-синие / золотые для королевского).
    const portMat = new THREE.MeshStandardMaterial({ color: 0x0c3557, roughness: 0.4 });
    const royalMat = new THREE.MeshStandardMaterial({ color: 0x8a6d1d, roughness: 0.4, emissive: 0x332200 });
    const portGeo = new THREE.BoxGeometry(1, 0.06, 1);
    for (const cell of map.cells) {
      if (cell.portId === null) continue;
      const port = this.game.map.ports.find((p) => p.id === cell.portId)!;
      const pos = this.cellToWorld(cell.x, cell.y);
      const overlay = new THREE.Mesh(portGeo, port.royal ? royalMat : portMat);
      overlay.position.set(pos.x, 0.0, pos.z);
      this.scene.add(overlay);
    }

    // Форты (стоят на верхней поверхности клетки суши).
    for (const port of map.ports) {
      const pos = this.cellToWorld(port.fortPos.x, port.fortPos.y);
      const group = new THREE.Group();
      group.position.y = fortTop.get(`${port.fortPos.x},${port.fortPos.y}`) ?? 0;
      const base = new THREE.Mesh(
        new THREE.CylinderGeometry(0.42, 0.5, 0.7, 8),
        new THREE.MeshStandardMaterial({ color: 0x8d8577, roughness: 0.85 }),
      );
      base.position.y = 0.35;
      group.add(base);
      const flagPole = new THREE.Mesh(
        new THREE.CylinderGeometry(0.02, 0.02, 0.9),
        new THREE.MeshStandardMaterial({ color: 0x333333 }),
      );
      flagPole.position.y = 1.1;
      group.add(flagPole);
      const flag = new THREE.Mesh(
        new THREE.PlaneGeometry(0.42, 0.26),
        new THREE.MeshStandardMaterial({ color: SIDE_COLORS[port.side], side: THREE.DoubleSide }),
      );
      flag.position.set(0.22, 1.35, 0);
      flag.name = 'flag';
      group.add(flag);
      group.position.copy(pos);
      // HP-бар над фортом: спрайт-биллборд без фона.
      const barFg = new THREE.Sprite(
        new THREE.SpriteMaterial({ color: 0x35c84a, depthWrite: false, depthTest: false }),
      );
      barFg.center.set(0, 0.5);
      barFg.position.set(-0.43, 2.0, 0);
      barFg.scale.set(0.86, 0.12, 1);
      barFg.renderOrder = 8;
      group.add(barFg);
      group.userData.hpFg = barFg;
      this.scene.add(group);
      this.fortNodes.set(port.id, group);
    }
  }

  /** Точка на «земле» под курсором (луч к плоскости y=0). */
  groundPoint(clientX: number, clientY: number): THREE.Vector3 | null {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const point = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(this.groundPlane, point)) return null;
    return point;
  }

  /** Зум колёсиком с привязкой к позиции курсора. */
  zoomAt(clientX: number, clientY: number, deltaY: number): void {
    const factor = deltaY > 0 ? 1.12 : 1 / 1.12;
    const dir = this.camera.position.clone().sub(this.controls.target);
    const newDist = THREE.MathUtils.clamp(dir.length() * factor, this.controls.minDistance, this.controls.maxDistance);
    dir.setLength(newDist);
    const p = this.groundPoint(clientX, clientY);
    if (p) {
      this.controls.target.lerp(p, Math.min(0.6, Math.abs(1 - factor)));
      // Не уводить цель далеко за пределы карты.
      const { w, h } = this.game.map;
      this.controls.target.x = THREE.MathUtils.clamp(this.controls.target.x, -w / 2 - 4, w / 2 + 4);
      this.controls.target.z = THREE.MathUtils.clamp(this.controls.target.z, -h / 2 - 4, h / 2 + 4);
    }
    this.camera.position.copy(this.controls.target).add(dir);
  }

  private buildShipMesh(ship: Ship): THREE.Group {
    const group = new THREE.Group();
    const color = SIDE_COLORS[ship.side];
    const hullMat = new THREE.MeshStandardMaterial({ color, roughness: 0.6 });
    const scale = 0.55 + SHIP_SPECS[ship.type].hull * 0.06;
    const hull = new THREE.Mesh(new THREE.BoxGeometry(0.85 * scale, 0.22, 0.36 * scale), hullMat);
    hull.position.y = 0.12;
    group.add(hull);
    const bow = new THREE.Mesh(new THREE.ConeGeometry(0.18 * scale, 0.35 * scale, 4), hullMat);
    bow.rotation.z = -Math.PI / 2;
    bow.rotation.y = Math.PI / 4;
    bow.position.set(0.5 * scale, 0.12, 0);
    group.add(bow);
    const mast = new THREE.Mesh(
      new THREE.CylinderGeometry(0.025, 0.025, 0.7),
      new THREE.MeshStandardMaterial({ color: 0x5a4630 }),
    );
    mast.position.y = 0.5;
    group.add(mast);
    const sail = new THREE.Mesh(
      new THREE.PlaneGeometry(0.4, 0.45),
      new THREE.MeshStandardMaterial({ color: 0xf2ead8, side: THREE.DoubleSide }),
    );
    sail.position.y = 0.55;
    group.add(sail);
    // HP-бар над кораблём: спрайт-биллборд, всегда обращён к камере,
    // без фона; ширина убывает по мере попаданий (якорь — левый край).
    const barFg = new THREE.Sprite(
      new THREE.SpriteMaterial({ color: 0x35c84a, depthWrite: false, depthTest: false }),
    );
    barFg.center.set(0, 0.5); // якорь — левый край
    barFg.position.set(-0.43, 1.25, 0);
    barFg.scale.set(0.86, 0.12, 1);
    barFg.renderOrder = 8;
    group.add(barFg);
    group.userData.hpFg = barFg;
    return group;
  }

  /** Синхронизация мешей с состоянием игры (вызывается после каждого действия). */
  syncGame(): void {
    for (const ship of this.game.ships) {
      if (ship.sunk) {
        const node = this.shipNodes.get(ship.id);
        if (node && !this.sinking.has(ship.id)) {
          this.animateSink(ship.id);
        }
        continue;
      }
      let node = this.shipNodes.get(ship.id);
      if (!node) {
        node = this.buildShipMesh(ship);
        this.shipPhases.set(ship.id, Math.random() * Math.PI * 2);
        this.scene.add(node);
        this.shipNodes.set(ship.id, node);
      }
      const pos = this.cellToWorld(ship.pos.x, ship.pos.y);
      if (!this.moving.has(node) && node.position.distanceTo(pos) > 0.15) {
        // Авто-анимация перемещения (ход ИИ, дрейф в бурю).
        const d = pos.clone().sub(node.position);
        if (d.lengthSq() > 0.001) {
          const heading = Math.atan2(-d.z, d.x);
          this.shipHeading.set(ship.id, heading);
          node.rotation.y = heading;
        }
        this.moving.add(node);
        this.addTween({
          obj: node,
          t: 0,
          dur: 320,
          from: node.position.clone(),
          to: pos,
          arc: 0,
          onDone: () => this.moving.delete(node),
        });
      } else {
        node.position.x = pos.x;
        node.position.z = pos.z;
      }
      // Обновление HP-бара (убывает по мере попаданий).
      const fg = node.userData.hpFg as THREE.Sprite | undefined;
      if (fg) {
        const hull = SHIP_SPECS[ship.type].hull;
        const frac = Math.max(0, (hull - ship.holes) / hull);
        fg.scale.x = Math.max(0.001, 0.86 * frac);
        (fg.material as THREE.SpriteMaterial).color.set(
          frac > 0.6 ? 0x35c84a : frac > 0.3 ? 0xe8c34a : 0xe8443f,
        );
      }
    }
    // Флаги, разрушение и HP-бары фортов.
    for (const fort of this.game.forts) {
      const node = this.fortNodes.get(fort.portId);
      if (!node) continue;
      const base = node.children[0] as THREE.Mesh;
      if (fort.destroyed) {
        base.scale.set(1, 0.35, 1);
        (base.material as THREE.MeshStandardMaterial).color.set(0x555555);
        (node.children[2] as THREE.Mesh).visible = false;
      }
      const fg = node.userData.hpFg as THREE.Sprite | undefined;
      if (fg) {
        const hull = fortHullOf(fort);
        const frac = fort.destroyed ? 0 : Math.max(0, (hull - fort.holes) / hull);
        fg.scale.x = Math.max(0.001, 0.86 * frac);
        (fg.material as THREE.SpriteMaterial).color.set(
          frac > 0.6 ? 0x35c84a : frac > 0.3 ? 0xe8c34a : 0xe8443f,
        );
        fg.visible = !fort.destroyed;
      }
    }
  }

  // ===== Подсветка зон (всегда поверх воды) =====

  /** Отдельные пулы: зелёные (ход) и красные (огонь) не перезаписывают друг друга. */
  private getHighlight(pool: THREE.Mesh[], i: number): THREE.Mesh {
    while (pool.length <= i) {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(0.96, 0.96),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, depthWrite: false }),
      );
      m.rotation.x = -Math.PI / 2;
      m.renderOrder = 5; // поверх воды и отмелей при любом повороте камеры
      m.visible = false;
      this.highlightGroup.add(m);
      pool.push(m);
    }
    return pool[i];
  }

  private showCells(pool: THREE.Mesh[], cells: Iterable<Pos>, color: number): void {
    let i = 0;
    for (const c of cells) {
      const m = this.getHighlight(pool, i++);
      const pos = this.cellToWorld(c.x, c.y);
      m.position.set(pos.x, 0.06, pos.z);
      (m.material as THREE.MeshBasicMaterial).color.set(color);
      m.visible = true;
    }
    for (let j = i; j < pool.length; j++) pool[j].visible = false;
  }

  showMoveTargets(cells: Pos[]): void {
    this.showCells(this.movePool, cells, 0x3fd46a);
  }

  showFireZone(cells: Pos[]): void {
    this.showCells(this.firePool, cells, 0xe8443f);
  }

  showSelection(cells: Pos[]): void {
    this.showCells(this.movePool, cells, 0xffd94a);
  }

  clearHighlights(): void {
    for (const m of this.movePool) m.visible = false;
    for (const m of this.firePool) m.visible = false;
  }

  // ===== Подсветка выбранного корабля =====

  /** Жёлтое пульсирующее кольцо под выбранным для хода/стрельбы кораблём. */
  setSelectedShip(id: number | null): void {
    this.selectedShipId = id;
    if (!this.selectionRing) {
      this.selectionRing = new THREE.Mesh(
        new THREE.RingGeometry(0.52, 0.68, 32),
        new THREE.MeshBasicMaterial({ color: 0xffd94a, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }),
      );
      this.selectionRing.rotation.x = -Math.PI / 2;
      this.selectionRing.renderOrder = 6;
      this.selectionRing.visible = false;
      this.scene.add(this.selectionRing);
    }
    this.selectionRing.visible = id !== null;
  }

  // ===== Выбранная цель для стрельбы =====

  /** Красный пульсирующий маркер на клетке цели (HP корабля виден на его баре). */
  showTargetMarker(pos: Pos): void {
    this.clearTarget();
    const v = this.cellToWorld(pos.x, pos.y);
    const marker = new THREE.Mesh(
      new THREE.RingGeometry(0.42, 0.6, 32),
      new THREE.MeshBasicMaterial({ color: 0xff3b30, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }),
    );
    marker.rotation.x = -Math.PI / 2;
    marker.renderOrder = 6;
    marker.position.set(v.x, 0.07, v.z);
    this.scene.add(marker);
    this.targetMarker = marker;
  }

  /** Маркер цели + текстовая подпись (для фортов). */
  showTarget(pos: Pos, text: string): void {
    this.showTargetMarker(pos);
    const v = this.cellToWorld(pos.x, pos.y);
    const sprite = this.makeTextSprite(text, '#ffd98a', 34);
    sprite.position.set(v.x, 2.1, v.z);
    this.scene.add(sprite);
    this.targetLabel = sprite;
    // Сохраняем canvas/texture для обновления текста на месте.
    this.targetLabelCanvas = ((sprite.material as THREE.SpriteMaterial).map as THREE.CanvasTexture).image as HTMLCanvasElement;
    this.targetLabelTexture = (sprite.material as THREE.SpriteMaterial).map as THREE.CanvasTexture;
  }

  /** Обновить текст подписи цели (например, после попадания). */
  updateTargetText(text: string): void {
    if (!this.targetLabelCanvas || !this.targetLabelTexture || !this.targetLabel) return;
    const canvas = this.targetLabelCanvas;
    canvas.height = 128;
    let ctx = canvas.getContext('2d')!;
    const fontSize = 34;
    ctx.font = `bold ${fontSize}px "Segoe UI", sans-serif`;
    const textW = Math.ceil(ctx.measureText(text).width);
    const w = Math.min(1600, Math.max(120, textW + 48));
    canvas.width = w;
    ctx = canvas.getContext('2d')!;
    ctx.font = `bold ${fontSize}px "Segoe UI", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(10, 22, 40, 0.75)';
    ctx.fillRect(3, 12, w - 6, 104);
    ctx.strokeStyle = '#2c4a72';
    ctx.lineWidth = 3;
    ctx.strokeRect(3, 12, w - 6, 104);
    ctx.fillStyle = '#ffd98a';
    ctx.fillText(text, w / 2, 66);
    this.targetLabelTexture.needsUpdate = true;
    this.targetLabel.scale.set(w * (1.2 / 128), 1.2, 1);
  }

  clearTarget(): void {
    if (this.targetMarker) {
      this.scene.remove(this.targetMarker);
      this.targetMarker = null;
    }
    if (this.targetLabel) {
      this.scene.remove(this.targetLabel);
      this.targetLabel = null;
      this.targetLabelCanvas = null;
      this.targetLabelTexture = null;
    }
  }

  /** Спрайт с текстом: ширина канваса подбирается под текст, чтобы надпись не обрезалась. */
  private makeTextSprite(text: string, color = '#ffffff', fontSize = 64): THREE.Sprite {
    const canvas = document.createElement('canvas');
    canvas.height = 128;
    let ctx = canvas.getContext('2d')!;
    ctx.font = `bold ${fontSize}px "Segoe UI", sans-serif`;
    const textW = Math.ceil(ctx.measureText(text).width);
    const w = Math.min(1600, Math.max(120, textW + 48));
    canvas.width = w; // сбрасывает контекст — настраиваем заново
    ctx = canvas.getContext('2d')!;
    ctx.font = `bold ${fontSize}px "Segoe UI", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(10, 22, 40, 0.75)';
    ctx.fillRect(3, 12, w - 6, 104);
    ctx.strokeStyle = '#2c4a72';
    ctx.lineWidth = 3;
    ctx.strokeRect(3, 12, w - 6, 104);
    ctx.fillStyle = color;
    ctx.fillText(text, w / 2, 66);
    const texture = new THREE.CanvasTexture(canvas);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, depthTest: false, transparent: true }));
    sprite.renderOrder = 10;
    // Высота фиксирована (1.2 мира на 128px), ширина пропорциональна канвасу.
    sprite.scale.set(w * (1.2 / 128), 1.2, 1);
    return sprite;
  }

  // ===== Анимации =====

  private addTween(tw: Tween): void {
    this.tweens.push(tw);
  }

  /** Плавный ход корабля из текущей позиции в клетку to. */
  animateShipMove(shipId: number, to: Pos, cb?: () => void): void {
    const node = this.shipNodes.get(shipId);
    if (!node) {
      cb?.();
      return;
    }
    const from = node.position.clone();
    const toV = this.cellToWorld(to.x, to.y);
    // Разворот носа по направлению движения (модель смотрит в +X).
    const d = toV.clone().sub(from);
    if (d.lengthSq() > 0.001) {
      const heading = Math.atan2(-d.z, d.x);
      this.shipHeading.set(shipId, heading);
      node.rotation.y = heading;
    }
    const dist = d.length();
    this.moving.add(node);
    this.addTween({
      obj: node,
      t: 0,
      dur: 240 + dist * 70,
      from,
      to: toV,
      arc: 0,
      onDone: () => {
        this.moving.delete(node);
        cb?.();
      },
    });
  }

  /** Выстрел: снаряд по параболе, затем взрыв (попадание) или всплеск (промах). */
  animateShot(from: Pos, to: Pos, hit: boolean, delayMs = 0, cb?: () => void): void {
    const fromV = this.cellToWorld(from.x, from.y);
    const toV = this.cellToWorld(to.x, to.y);
    const dist = fromV.distanceTo(toV);
    const shell = new THREE.Mesh(
      new THREE.SphereGeometry(0.12, 8, 8),
      new THREE.MeshBasicMaterial({ color: 0xffe08a }),
    );
    shell.position.copy(fromV).setY(0.5);
    shell.visible = false;
    this.scene.add(shell);
    this.addTween({
      obj: shell,
      t: -delayMs / 1000,
      dur: 300 + dist * 45,
      from: shell.position.clone(),
      to: toV.clone().setY(0.35),
      arc: 1.2 + dist * 0.08,
      onUpdate: (p) => {
        shell.visible = p > 0;
      },
      onDone: () => {
        this.scene.remove(shell);
        if (hit) this.spawnExplosion(toV, cb);
        else this.spawnSplash(toV, cb);
      },
    });
  }

  /** Эффект в точке без снаряда (например, попадание форта). */
  effectAt(pos: Pos, hit: boolean): void {
    const v = this.cellToWorld(pos.x, pos.y);
    if (hit) this.spawnExplosion(v);
    else this.spawnSplash(v);
  }

  private spawnExplosion(at: THREE.Vector3, cb?: () => void): void {
    const fire = new THREE.Mesh(
      new THREE.SphereGeometry(0.3, 10, 10),
      new THREE.MeshBasicMaterial({ color: 0xff7a2a, transparent: true, opacity: 0.95 }),
    );
    fire.position.copy(at).setY(0.5);
    this.scene.add(fire);
    const smoke = new THREE.Mesh(
      new THREE.SphereGeometry(0.2, 8, 8),
      new THREE.MeshBasicMaterial({ color: 0x555555, transparent: true, opacity: 0.6 }),
    );
    smoke.position.copy(at).setY(0.8);
    this.scene.add(smoke);
    this.addTween({
      t: 0,
      dur: 700,
      from: at.clone(),
      to: at.clone(),
      arc: 0,
      onUpdate: (p) => {
        fire.scale.setScalar(0.5 + p * 2.2);
        (fire.material as THREE.MeshBasicMaterial).opacity = 0.95 * (1 - p);
        smoke.scale.setScalar(0.5 + p * 3.2);
        smoke.position.y = 0.8 + p * 1.2;
        (smoke.material as THREE.MeshBasicMaterial).opacity = 0.6 * (1 - p);
      },
      onDone: () => {
        this.scene.remove(fire);
        this.scene.remove(smoke);
        cb?.();
      },
    });
  }

  private spawnSplash(at: THREE.Vector3, cb?: () => void): void {
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.25, 0.42, 24),
      new THREE.MeshBasicMaterial({ color: 0x9fd8ff, transparent: true, opacity: 0.85, side: THREE.DoubleSide }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.renderOrder = 6;
    ring.position.copy(at).setY(0.12);
    this.scene.add(ring);
    this.addTween({
      t: 0,
      dur: 600,
      from: at.clone(),
      to: at.clone(),
      arc: 0,
      onUpdate: (p) => {
        ring.scale.setScalar(0.4 + p * 2.4);
        (ring.material as THREE.MeshBasicMaterial).opacity = 0.85 * (1 - p);
      },
      onDone: () => {
        this.scene.remove(ring);
        cb?.();
      },
    });
  }

  /** Потопление: корабль уходит под воду с креном, затем меш удаляется. */
  private animateSink(shipId: number): void {
    const node = this.shipNodes.get(shipId);
    if (!node) return;
    this.sinking.add(shipId);
    const start = node.position.clone();
    this.addTween({
      obj: node,
      t: 0,
      dur: 900,
      from: start,
      to: start.clone().setY(-1.4),
      arc: 0,
      onUpdate: (p) => {
        node.rotation.z = p * 0.9;
        node.rotation.x = p * 0.4;
      },
      onDone: () => {
        this.scene.remove(node);
        this.shipNodes.delete(shipId);
        this.sinking.delete(shipId);
      },
    });
  }

  /** Пикинг клетки по клику. */
  pickCell(clientX: number, clientY: number): Pos | null {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const point = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(this.groundPlane, point)) return null;
    const { w, h } = this.game.map;
    const x = Math.floor(point.x + w / 2);
    const y = Math.floor(point.z + h / 2);
    if (x < 0 || x >= w || y < 0 || y >= h) return null;
    return { x, y };
  }

  animate(): void {
    requestAnimationFrame(() => this.animate());
    const dt = 0.016;
    this.time += dt;
    // Покачивание кораблей (не трогаем тонущие).
    for (const [id, node] of this.shipNodes) {
      if (this.sinking.has(id)) continue;
      const phase = this.shipPhases.get(id) ?? 0;
      const heading = this.shipHeading.get(id);
      if (heading !== undefined) node.rotation.y = heading;
      node.position.y = Math.sin(this.time * 2 + phase) * 0.04;
      node.rotation.z = Math.sin(this.time * 1.5 + phase) * 0.05;
    }
    // Пульсация маркера выбранной цели.
    if (this.targetMarker) {
      const s = 1 + Math.sin(this.time * 6) * 0.18;
      this.targetMarker.scale.setScalar(s);
    }
    // Кольцо выбранного корабля следует за ним и пульсирует.
    if (this.selectionRing && this.selectionRing.visible && this.selectedShipId !== null) {
      const node = this.shipNodes.get(this.selectedShipId);
      if (node) {
        this.selectionRing.position.set(node.position.x, 0.09, node.position.z);
        this.selectionRing.scale.setScalar(1 + Math.sin(this.time * 5) * 0.1);
      } else {
        this.selectionRing.visible = false;
      }
    }
    // Азимут камеры для виджета розы ветров.
    const cdx = this.camera.position.x - this.controls.target.x;
    const cdz = this.camera.position.z - this.controls.target.z;
    this.onCompass?.(Math.atan2(cdx, cdz));
    // Твины.
    for (let i = this.tweens.length - 1; i >= 0; i--) {
      const tw = this.tweens[i];
      tw.t += dt;
      const p = Math.min(1, Math.max(0, tw.t / (tw.dur / 1000)));
      const eased = p * p * (3 - 2 * p); // smoothstep
      if (tw.obj) {
        tw.obj.position.lerpVectors(tw.from, tw.to, eased);
        tw.obj.position.y += Math.sin(Math.PI * Math.max(0, p)) * tw.arc;
      }
      tw.onUpdate?.(p);
      if (p >= 1) {
        this.tweens.splice(i, 1);
        tw.onDone?.();
      }
    }
    // Волны воды.
    const geo = this.water.geometry as THREE.PlaneGeometry;
    const posAttr = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < posAttr.count; i++) {
      const wx = posAttr.getX(i);
      const wy = posAttr.getY(i);
      posAttr.setZ(i, Math.sin(wx * 0.25 + this.time) * 0.06 + Math.cos(wy * 0.22 + this.time * 0.8) * 0.06);
    }
    posAttr.needsUpdate = true;
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  onResize(): void {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }
}
