// The village and the countryside round it, the camera and the lights. Villagers are added to `land`
// by the caller. Scenery is in scenery.ts, ready-made models in models.ts.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { bake, box, cyl, forgetMaterials, group, mesh, moves, rock } from "./kit3d";
import { townLife } from "./life";
import { BENCHES, BUILDINGS, COLS, door, ROWS, VILLAGERS } from "./map";
import { loadKit } from "./models";
import { anvilSpot, feet, frame, homeAt, type Spot } from "./motion";
import { dressing, fronts, ground, lamps } from "./scenery";
import { C, forgetShingles, homeInterior, interior, outdoors, type Place, type Workplace } from "./workplaces";

const X = (x: number) => x - COLS / 2; // map coordinates (tile edges) to world units
const Z = (y: number) => y - ROWS / 2;

const FOV = 30;
const HOME_THETA = 0;
const HOME_PHI = 0.98;

// ---------------------------------------------------------------- particles

type Puff = { m: THREE.Mesh; life: number; max: number; v: THREE.Vector3; size: number; spark: boolean };

// ---------------------------------------------------------------- the stage

/** How tall each building stands, where it is more than one storey. */
const HEIGHT: Record<string, number> = { library: 2.6, townhall: 3.2, court: 2.6, watchtower: 3 };

/** Where a click goes into a building, and where its labels hang. The training ground has no inside. */
const ENTRANCES = [
  ...BUILDINGS.filter((b) => b.id !== "training").map((b) => ({
    id: b.id,
    box: new THREE.Box3(new THREE.Vector3(X(b.x), 0, Z(b.y)), new THREE.Vector3(X(b.x + b.w), HEIGHT[b.id] ?? 1.7, Z(b.y + b.h))),
  })),
  ...Object.keys(VILLAGERS).map((name) => {
    const [x, z] = homeAt(name);
    return { id: `home:${name}`, box: new THREE.Box3(new THREE.Vector3(x - 0.8, 0, z - 0.4), new THREE.Vector3(x + 0.8, 1.3, z + 0.45)) };
  }),
];

export function roofOf(id: string) {
  const { box } = ENTRANCES.find((e) => e.id === id)!;
  return new THREE.Vector3((box.min.x + box.max.x) / 2, box.max.y + 0.35, (box.min.z + box.max.z) / 2);
}


export type Stage = {
  land: THREE.Group;
  setLit(places: Set<string>): void;
  update(dt: number, t: number): void;
  render(): void;
  toScreen(v: THREE.Vector3): { x: number; y: number; hidden: boolean };
  spark(at: THREE.Vector3): void;
  passersBy: Spot[]; // the townsfolk, so villagers and they keep out of each other's way
  zoom(by: number): void;
  home(): void;
  follow(at: THREE.Vector3 | null): void; // keep the camera on someone, or go back to the whole village
  inset(px: number): void; // how much of the right edge a panel covers
  enter(id: string | null): void; // go into a building, or back out to the village
  entranceAt(x: number, y: number): string | null; // the building at this point of the view
  daylight(sky: { day: number; sun: number; fill: number; sunColor: string; horizon: string }): void;
  dispose(): void;
};

export function createStage(host: HTMLElement, still: boolean): Stage {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  host.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 1, 1, 220);
  const haze = new THREE.Fog("#cfe3e8", 40, 90); // the far country fades into the sky
  scene.fog = haze;
  scene.background = haze.color;
  const fill = new THREE.HemisphereLight("#e4f2ff", "#8a7656", 1.25);
  scene.add(fill);
  const sun = new THREE.DirectionalLight("#fff0d4", 2.5);
  sun.position.set(-9, 17, 9);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -15, right: 15, top: 15, bottom: -15, near: 1, far: 60 });
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.025;
  sun.shadow.radius = 3;
  scene.add(sun);

  const land = group(); // everything; the villagers are added to it
  scene.add(land);
  const outdoor = group(); // the village itself, hidden while inside a building
  land.add(outdoor);
  outdoor.add(ground());

  const front = fronts();
  const places: Record<string, Place> = { ...front.places };
  const flags: THREE.Object3D[] = [...front.flags];
  const hands = front.hands;
  outdoor.add(front.g);
  const moving: { id: string; animate: (t: number, busy: boolean) => void }[] = [];
  for (const b of BUILDINGS) {
    const built = outdoors(b);
    if (!built) continue;
    outdoor.add(built.root);
    places[b.id] = built.place;
    if (built.flag) flags.push(built.flag);
    if (built.animate) moving.push({ id: b.id, animate: built.animate });
  }
  for (const [x, y] of BENCHES) {
    const bench = group(
      mesh(box(0.72, 0.035, 0.2), "#9a6b3f", 0, 0.085, -0.02),
      mesh(box(0.72, 0.1, 0.03), "#9a6b3f", 0, 0.2, -0.13),
    );
    for (const side of [-0.31, 0.31]) bench.add(mesh(box(0.045, 0.2, 0.18), C.timber, side, 0.08, -0.05));
    bench.position.set(X(x + 0.5), 0, Z(y + 0.5));
    outdoor.add(bench);
  }

  const [ax, az] = anvilSpot();
  const anvilAt = new THREE.Vector3(ax, 0.2, az);
  const rooms: Record<string, Workplace> = {}; // built the first time someone goes in
  let inside: string | null = null;
  let outside = { target: new THREE.Vector3(), zoomBy: 1 }; // where the camera was before going in

  const homes = lamps();
  Object.assign(places, homes.places);
  outdoor.add(homes.g);
  // With motion reduced nobody goes indoors, so they need somewhere to sit.
  if (still)
    for (const name of Object.keys(VILLAGERS)) {
      const [sx, sz] = feet(name, door(`home:${name}`));
      outdoor.add(mesh(cyl(0.1, 0.11, 0.12, 9), "#8a5a3b", sx, 0.06, sz - 0.04));
    }
  bake(outdoor); // everything added so far stays put, except what is marked as moving

  // The ready-made models arrive a moment later.
  let disposed = false;
  let scenery: ReturnType<typeof dressing> | undefined;
  loadKit()
    .then((kit) => {
      if (disposed) return;
      scenery = dressing(kit);
      bake(scenery.g);
      outdoor.add(scenery.g);
    })
    .catch((error) => console.error("The village scenery could not be loaded", error));

  // Two invisible clouds whose shadows drift over the village.
  const shade = new THREE.MeshStandardMaterial({ colorWrite: false, depthWrite: false });
  const shadows = [0, 1].map((i) => {
    const c = group();
    for (let j = 0; j < 4; j++) {
      const p = new THREE.Mesh(rock(1.1 + j * 0.2, 1), shade);
      p.position.set(j * 1.2 - 1.8, 0, (j % 2) * 0.8);
      p.castShadow = true;
      c.add(p);
    }
    c.position.set(-20 + i * 22, 8, -3 + i * 6);
    scene.add(c);
    return c;
  });

  const life_ = townLife(outdoor);

  const puffs: Puff[] = [];
  const emit = (at: THREE.Vector3, spark: boolean, dark = false) => {
    let p = puffs.find((q) => q.life >= q.max);
    if (!p) {
      if (puffs.length >= 120) return;
      const material = new THREE.MeshStandardMaterial({ color: "#ffffff", transparent: true, depthWrite: false, roughness: 1 });
      const m = new THREE.Mesh(rock(1, 1), material);
      land.add(m);
      p = { m, life: 0, max: 0, v: new THREE.Vector3(), size: 1, spark };
      puffs.push(p);
    }
    const material = p.m.material as THREE.MeshStandardMaterial;
    p.spark = spark;
    p.life = 0;
    p.m.visible = true;
    p.m.position.copy(at);
    if (spark) {
      material.color.set("#ffb347");
      material.emissive.set("#ff8a1e");
      material.emissiveIntensity = 2;
      p.max = 0.45;
      p.size = 0.025;
      p.v.set((Math.random() - 0.5) * 1.4, 0.8 + Math.random() * 1.2, (Math.random() - 0.5) * 1.4);
    } else {
      material.color.set(dark ? "#9a948c" : "#ffffff");
      material.emissive.set("#000000");
      material.emissiveIntensity = 0;
      p.max = 3 + Math.random();
      p.size = 0.07;
      p.v.set(0.12 + Math.random() * 0.06, 0.42 + Math.random() * 0.12, (Math.random() - 0.5) * 0.05);
    }
  };
  const smokeClock: Record<string, number> = {};
  let lit = new Set<string>();

  // Camera: drag to move over the village, right-drag to turn it, scroll to come closer.
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableZoom = false; // zooming is eased by hand below
  controls.screenSpacePanning = false;
  controls.enableDamping = !still;
  controls.dampingFactor = 0.08;
  controls.minPolarAngle = 0.55;
  controls.maxPolarAngle = 1.2;
  controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
  controls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE };
  renderer.domElement.style.touchAction = "none";
  controls.target.set(0, 0, -0.4);
  const view = new THREE.Spherical(1, HOME_PHI, HOME_THETA);
  let fit = 30;
  let zoomBy = 1;
  let idleSince = -1e9;
  let clock = 0;
  let intro = still ? 1 : 0;
  let followed: THREE.Vector3 | null = null;
  let covered = 0;
  let night = 0;
  const middle = controls.target.clone();
  let returning = false; // on the way back to the middle of the village
  const wheelZoom = (e: WheelEvent) => {
    e.preventDefault();
    zoomBy = THREE.MathUtils.clamp(zoomBy * (e.deltaY > 0 ? 1.12 : 0.89), 0.4, 1.35);
  };
  renderer.domElement.addEventListener("wheel", wheelZoom, { passive: false });
  controls.addEventListener("start", () => ((idleSince = Infinity), (returning = false)));
  controls.addEventListener("end", () => (idleSince = clock));

  const resize = () => {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    // Centre the village in the part a panel leaves uncovered.
    const hidden = Math.min(covered, w / 2);
    camera.setViewOffset(w, h, hidden / 2, 0, w, h);
    const half = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    fit = Math.max(9.6 / (half * ((w - hidden) / h)), 6.3 / half);
    haze.near = fit + 6;
    haze.far = fit + 55;
    if (intro >= 1) {
      view.radius = fit * zoomBy;
      camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(view));
    }
  };
  const observer = new ResizeObserver(resize);
  observer.observe(host);
  resize();
  camera.position.copy(controls.target).add(new THREE.Vector3().setFromSpherical(new THREE.Spherical(fit * (still ? 1 : 1.75), still ? HOME_PHI : 0.5, still ? HOME_THETA : 0.5)));

  const offset = new THREE.Vector3();
  return {
    land,
    passersBy: life_.people,
    setLit(next) {
      lit = next;
    },
    update(dt, t) {
      clock = t;
      const life = still ? 0 : 1;

      // Inside a building the camera looks into the room from its open side.
      if (inside) {
        const room = rooms[inside];
        const size = inside.startsWith("home:") || inside === "watchtower" ? { w: 1.9, d: 1.4 } : frame(BUILDINGS.find((b) => b.id === inside)!);
        const half = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
        const across = (host.clientWidth - Math.min(covered, host.clientWidth / 2)) / host.clientHeight;
        const radius = Math.max((size.w / 2 + 0.35) / (half * across), (size.d / 2 + 0.75) / half) * zoomBy;
        const aim = room.root.position.clone().setY(0.45);
        camera.position.copy(aim).add(offset.setFromSpherical(view.set(radius, 1.03, still ? 0 : 0.07 * Math.sin(t * 0.3))));
        camera.lookAt(aim);
        room.place.glow.emissiveIntensity = lit.has(inside) ? 1.4 : 0.5;
        if (!still) room.animate?.(t, lit.has(inside));
      } else {
      // Camera.
      offset.copy(camera.position).sub(controls.target);
      view.setFromVector3(offset);
      if (intro < 1) {
        intro = Math.min(1, intro + dt / 2.4);
        const k = 1 - Math.pow(2, -10 * intro);
        view.radius = fit * zoomBy * (1.5 - 0.5 * k);
        view.phi = 0.5 + (HOME_PHI - 0.5) * k;
        view.theta = 0.5 * (1 - k) + HOME_THETA * k;
        controls.enabled = intro >= 1;
      } else {
        view.radius += (fit * zoomBy * (followed ? 0.42 : 1) - view.radius) * Math.min(1, dt * (followed ? 2.5 : 4));
        if (!still && !followed && t - idleSince > 7) {
          const want = HOME_THETA + 0.14 * Math.sin(t * 0.07);
          const theta = view.theta + Math.atan2(Math.sin(want - view.theta), Math.cos(want - view.theta));
          view.theta += (theta - view.theta) * Math.min(1, dt * 0.6);
          view.phi += (HOME_PHI - view.phi) * Math.min(1, dt * 0.6);
        }
      }
      const aim = followed ?? (returning ? middle : null);
      if (aim) controls.target.lerp(aim, still ? 1 : Math.min(1, dt * 2.5));
      if (returning && controls.target.distanceTo(middle) < 0.05) returning = false;
      // However far you drag, the village stays in reach.
      controls.target.set(
        THREE.MathUtils.clamp(controls.target.x, -COLS / 2, COLS / 2),
        0,
        THREE.MathUtils.clamp(controls.target.z, -ROWS / 2, ROWS / 2),
      );
      camera.position.copy(controls.target).add(offset.setFromSpherical(view));
      controls.update();
      }

      // Windows warm up and cool down; the forge flickers.
      for (const [id, p] of Object.entries(places)) {
        const target = lit.has(id) ? (p.dark ? 1.6 + 0.5 * Math.sin(t * 13) * Math.sin(t * 7) * life : 1.5) : 0.04 + 0.4 * night;
        p.glow.emissiveIntensity += (target - p.glow.emissiveIntensity) * Math.min(1, dt * 3);
        if (!p.smoke || still || inside) continue;
        smokeClock[id] = (smokeClock[id] ?? Math.random() * 2) - dt;
        if (smokeClock[id] < 0) {
          smokeClock[id] = lit.has(id) ? 0.38 : 1.4;
          emit(p.smoke, false, p.dark);
        }
      }

      flags.forEach((f, i) => (f.rotation.y = (0.35 * Math.sin(t * 3 + i) + 0.12 * Math.sin(t * 7.3)) * life));
      if (hands) {
        const now = new Date();
        const minutes = now.getHours() * 60 + now.getMinutes();
        hands[0].rotation.z = -((minutes % 720) / 720) * Math.PI * 2;
        hands[1].rotation.z = -(now.getMinutes() / 60) * Math.PI * 2;
      }
      shadows.forEach((c, i) => {
        c.position.x = ((c.position.x + dt * 0.5 * life + 24) % 48) - 24;
        c.position.z = -3 + i * 6;
      });
      if (!still) {
        life_.update(dt, t);
        scenery?.turn(dt);
        for (const m of moving) m.animate(t, lit.has(m.id));
      }
      for (const p of puffs) {
        if (p.life >= p.max) continue;
        p.life += dt;
        const k = p.life / p.max;
        if (k >= 1) {
          p.m.visible = false;
          continue;
        }
        if (p.spark) p.v.y -= 4.5 * dt;
        p.m.position.addScaledVector(p.v, dt);
        p.m.scale.setScalar(p.spark ? p.size : p.size * (1 + k * 2));
        (p.m.material as THREE.MeshStandardMaterial).opacity = p.spark ? 1 - k : 0.5 * (1 - k) * Math.min(1, k * 6);
      }
    },
    render() {
      renderer.render(scene, camera);
    },
    toScreen(v) {
      const p = v.clone().project(camera);
      return { x: ((p.x + 1) / 2) * host.clientWidth, y: ((1 - p.y) / 2) * host.clientHeight, hidden: p.z > 1 };
    },
    spark(at) {
      if (!still) for (let i = 0; i < 6; i++) emit(at ?? anvilAt, true);
    },
    enter(id) {
      if (id === inside) return;
      if (!inside) outside = { target: controls.target.clone(), zoomBy };
      if (inside) rooms[inside].root.visible = false;
      inside = id;
      if (id) {
        if (!rooms[id]) {
          const name = id.slice(5);
          rooms[id] = id.startsWith("home:") ? homeInterior(name, VILLAGERS[name].color) : interior(BUILDINGS.find((b) => b.id === id)!);
          land.add(rooms[id].root);
        }
        rooms[id].root.visible = true;
        zoomBy = 1;
      } else {
        // Back where we were.
        zoomBy = outside.zoomBy;
        controls.target.copy(outside.target);
        view.set(fit * zoomBy, HOME_PHI, HOME_THETA);
        camera.position.copy(controls.target).add(offset.setFromSpherical(view));
      }
      intro = 1;
      controls.enabled = !id;
      outdoor.visible = !id;
      shadows.forEach((c) => (c.visible = !id));
      scene.background = id ? new THREE.Color("#2b201a") : haze.color;
      scene.fog = id ? null : haze;
    },
    entranceAt(x, y) {
      const ray = new THREE.Raycaster();
      ray.setFromCamera(new THREE.Vector2((x / host.clientWidth) * 2 - 1, 1 - (y / host.clientHeight) * 2), camera);
      let best: string | null = null;
      let near = Infinity;
      const hit = new THREE.Vector3();
      for (const e of ENTRANCES) {
        if (!ray.ray.intersectBox(e.box, hit)) continue;
        const d = hit.distanceTo(camera.position);
        if (d < near) [best, near] = [e.id, d];
      }
      return best;
    },
    zoom(by) {
      zoomBy = THREE.MathUtils.clamp(zoomBy * by, 0.4, 1.35);
    },
    home() {
      zoomBy = 1;
      idleSince = -1e9;
      returning = true;
    },
    follow(at) {
      if (followed && !at) returning = true;
      followed = at;
    },
    inset(px) {
      if (px === covered) return;
      covered = px;
      resize();
    },
    daylight(sky) {
      night = 1 - sky.day;
      sun.intensity = sky.sun;
      sun.color.set(sky.sunColor);
      fill.intensity = sky.fill;
      haze.color.set(sky.horizon);
    },
    dispose() {
      disposed = true;
      renderer.domElement.removeEventListener("wheel", wheelZoom);
      observer.disconnect();
      controls.dispose();
      scene.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        o.geometry.dispose();
        for (const m of [o.material].flat()) {
          (m as THREE.MeshStandardMaterial).map?.dispose();
          m.dispose();
        }
      });
      forgetShingles();
      forgetMaterials();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}

export const anvilTop = () => {
  const [x, z] = anvilSpot();
  return new THREE.Vector3(x, 0.2, z);
};
