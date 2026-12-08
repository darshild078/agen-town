// The ready-made models (Kenney's Fantasy Town Kit and Nature Kit, CC0), repainted in earthy colours.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const TOWN = [
  "wall", "wall-door", "wall-window-shutters", "wall-wood", "wall-wood-door", "wall-wood-window-shutters",
  "roof-gable", "roof-high-gable", "chimney", "fence", "lantern", "cart", "stall", "stall-green",
  "windmill", "watermill", "fountain-round-detail", "hedge",
];
const NATURE = [
  "tree_default", "tree_oak", "tree_detailed", "tree_fat", "tree_pineRoundA", "tree_pineTallA", "plant_bush",
  "plant_bushLarge", "rock_largeA", "rock_smallA", "flower_redA", "flower_yellowA", "flower_purpleA",
  "grass_large", "crops_wheatStageB", "crop_pumpkin", "log_stack", "stump_round", "bridge_wood",
];

// The nature kit's colours by material name: its own are a bright teal and orange.
const NATURE_COLORS: Record<string, string> = {
  leafsGreen: "#6f9a41", leafsDark: "#44703d", grass: "#7fa648", leafsFall: "#d58a2f", woodBark: "#85583a",
  woodBarkDark: "#684531", wood: "#a3714a", woodInner: "#d8bb88", dirt: "#9c7850", stone: "#a9a395",
  colorRed: "#cf4f43", colorYellow: "#efb844", colorPurple: "#9a83c8",
};

export type Roof = "tile" | "thatch" | "moss" | "slate" | "plum";
const ROOFS: Record<Roof, [number, number, number]> = { tile: [0.03, 0.5, -0.1], thatch: [0.105, 0.52, 0], moss: [0.23, 0.3, -0.12], slate: [0.58, 0.18, -0.13], plum: [0.89, 0.3, -0.14] };

/** The town kit's one palette texture, repainted: warm stone for lavender. For a roof, its teal and red take the roof colour. */
function repaint(source: THREE.Texture, roof: Roof | null) {
  const image = source.image as ImageBitmap;
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(image, 0, 0);
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const done = new Map<number, number[]>(); // a palette has few colours, so work each out once
  const color = new THREE.Color();
  const hsl = { h: 0, s: 0, l: 0 };
  for (let i = 0; i < data.data.length; i += 4) {
    const [r, g, b] = [data.data[i], data.data[i + 1], data.data[i + 2]];
    const key = (r << 16) | (g << 8) | b;
    let out = done.get(key);
    if (!out) {
      color.setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace).getHSL(hsl, THREE.SRGBColorSpace);
      const { h, s, l } = hsl;
      const teal = h > 0.38 && h < 0.52;
      const red = (h > 0.93 || h < 0.015) && s > 0.45;
      if (h > 0.58 && h < 0.75) color.setHSL(0.095, 0.26, Math.min(0.92, l * 1.08), THREE.SRGBColorSpace);
      else if (roof && (teal || red)) color.setHSL(ROOFS[roof][0], ROOFS[roof][1], l + ROOFS[roof][2], THREE.SRGBColorSpace);
      else if (teal) color.setHSL(0.24, s * 0.5, l * 0.95, THREE.SRGBColorSpace);
      const to = color.getHex(THREE.SRGBColorSpace);
      done.set(key, (out = [to >> 16, (to >> 8) & 255, to & 255]));
    }
    data.data.set(out, i);
  }
  ctx.putImageData(data, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.flipY = source.flipY;
  texture.magFilter = texture.minFilter = THREE.NearestFilter;
  return texture;
}

export type Kit = {
  /** A copy of a model, ready to be placed. `roof` picks the roof colour of town pieces. */
  place(name: string, x: number, z: number, o?: { y?: number; turn?: number; size?: number; roof?: Roof }): THREE.Group;
  /** Many copies of one model as one draw call per part: for woods, grass and flowers. */
  scatter(name: string, at: { x: number; z: number; turn: number; size: number }[]): THREE.Group;
};

export async function loadKit(base = "/models"): Promise<Kit> {
  const loader = new GLTFLoader();
  const models = new Map<string, THREE.Group>();
  await Promise.all(
    [...TOWN.map((n) => ["town", n]), ...NATURE.map((n) => ["nature", n])].map(async ([pack, name]) => {
      models.set(name, (await loader.loadAsync(`${base}/${pack}/${name}.glb`)).scene);
    }),
  );

  const town = new Map<string, THREE.MeshStandardMaterial>();
  const natural = new Map<string, THREE.MeshStandardMaterial>();
  const dress = (root: THREE.Object3D, roof: Roof | null) =>
    root.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      o.castShadow = o.receiveShadow = true;
      const from = o.material as THREE.MeshStandardMaterial;
      if (from.map) {
        let painted = town.get(roof ?? "plain");
        if (!painted) town.set(roof ?? "plain", (painted = new THREE.MeshStandardMaterial({ map: repaint(from.map, roof), roughness: 0.9 })));
        o.material = painted;
        return;
      }
      let plain = natural.get(from.name);
      if (!plain) {
        const hex = NATURE_COLORS[from.name];
        natural.set(from.name, (plain = new THREE.MeshStandardMaterial({ color: hex ?? from.color, roughness: 0.9, flatShading: true })));
        if (from.name === "Water") plain.color.set("#5fa8c4");
      }
      o.material = plain;
    });

  const copy = (name: string, roof: Roof) => {
    const source = models.get(name);
    if (!source) throw new Error(`no model ${name}`);
    const made = source.clone(true);
    dress(made, name.startsWith("roof") ? roof : null);
    return made;
  };

  return {
    place(name, x, z, o = {}) {
      const made = copy(name, o.roof ?? "tile");
      made.position.set(x, o.y ?? 0, z);
      made.rotation.y = o.turn ?? 0;
      made.scale.setScalar(o.size ?? 1);
      return made;
    },
    scatter(name, at) {
      const model = copy(name, "tile");
      model.updateMatrixWorld(true);
      const group = new THREE.Group();
      const spot = new THREE.Matrix4();
      const turn = new THREE.Quaternion();
      model.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        const many = new THREE.InstancedMesh(o.geometry, o.material, at.length);
        at.forEach((p, i) => {
          turn.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, p.turn);
          spot.compose(new THREE.Vector3(p.x, 0, p.z), turn, new THREE.Vector3(p.size, p.size, p.size));
          many.setMatrixAt(i, spot.multiply(o.matrixWorld));
        });
        many.castShadow = many.receiveShadow = true;
        group.add(many);
      });
      return group;
    },
  };
}
