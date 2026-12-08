// Villagers as small jointed 3D figures. Built once; `pose` moves the joints every frame.
import * as THREE from "three";
import type { Doing } from "./director";
import { ball, box, cyl, group, mat, mesh } from "./kit3d";

export type Look = { skin: string; hair: string; shirt: string; legs: string; boots: string; robe?: boolean; beard?: string };
export type WorkStyle = "hammer" | "dig" | "spin" | "read" | "watch" | "gavel" | "count" | "train" | "idle";

export const LOOKS: Record<string, Look> = {
  Chief: { skin: "#e9b48f", hair: "#d9d5cd", shirt: "#3b4a8c", legs: "#2c3358", boots: "#3a2a1e", robe: true, beard: "#ebe7df" },
  Blacksmith: { skin: "#b67a52", hair: "#2a1d15", shirt: "#9a4a2c", legs: "#4a3a2e", boots: "#2b1d14", beard: "#2a1d15" },
  Farmer: { skin: "#f1c7a1", hair: "#a0642c", shirt: "#7c9a34", legs: "#5b6b8a", boots: "#5a3d26" },
  Weaver: { skin: "#d9a27a", hair: "#3d2418", shirt: "#9a5bb0", legs: "#4b3a5e", boots: "#3a2a1e" },
  Librarian: { skin: "#f3d2b5", hair: "#bab3a9", shirt: "#3b78a8", legs: "#2f3e55", boots: "#2b2118", robe: true },
  Guard: { skin: "#8d5a3b", hair: "#1d1410", shirt: "#6b7686", legs: "#3d4552", boots: "#22201e" },
  Judge: { skin: "#c58c63", hair: "#f2efe8", shirt: "#2a2230", legs: "#1f1a24", boots: "#17131a", robe: true },
  Merchant: { skin: "#a86b45", hair: "#2a1a10", shirt: "#c99a2e", legs: "#6a4a2a", boots: "#3a2a1e" },
};

export const WORK: Record<string, WorkStyle> = {
  Chief: "idle", Blacksmith: "hammer", Farmer: "dig", Weaver: "spin",
  Librarian: "read", Guard: "watch", Judge: "gavel", Merchant: "count",
};

/** What someone does inside a building: their own trade at home, otherwise what the place is for. */
export function workStyle(name: string, place: string | undefined): WorkStyle {
  if (place === "library") return "read";
  if (place === "training") return "train";
  return WORK[name] ?? "idle";
}

export type Person = {
  root: THREE.Group;
  body: THREE.Group;
  torso: THREE.Group;
  head: THREE.Group;
  eyes: THREE.Group;
  mouth: THREE.Mesh;
  armL: THREE.Group;
  armR: THREE.Group;
  elbowL: THREE.Group;
  elbowR: THREE.Group;
  legL: THREE.Group;
  legR: THREE.Group;
  kneeL: THREE.Group;
  kneeR: THREE.Group;
  tools: THREE.Object3D[]; // what the trade carries: left at work when off duty
  upright: THREE.Object3D[]; // held things that stay vertical however the arm bends
  broom: THREE.Object3D;
  bucket: THREE.Object3D;
  book?: THREE.Object3D;
  spool?: THREE.Object3D;
  beat: number; // where the hammer swing was last frame
  now: Record<string, number>; // joint angles as drawn, easing toward the pose
};

// Figures are smooth like painted clay; the world around them is faceted.
const soft = (color: string, extra: THREE.MeshStandardMaterialParameters = {}) =>
  mat(color, { flatShading: false, roughness: 0.62, ...extra });
const part = (geo: THREE.BufferGeometry, color: string, x = 0, y = 0, z = 0) => mesh(geo, soft(color), x, y, z);
const METAL = { metalness: 0.65, roughness: 0.32 };

export function makePerson(name: string, look: Look = LOOKS[name]): Person {
  const root = group();
  const body = group();
  root.add(body);

  // Hip and knee: the boot ends up on the ground when the leg is straight.
  const leg = (side: number) => {
    const knee = group(
      part(new THREE.CapsuleGeometry(0.037, 0.05, 4, 10), look.legs, 0, -0.04, 0),
      part(box(0.075, 0.05, 0.115), look.boots, 0, -0.075, 0.016),
    );
    knee.position.y = -0.09;
    const hip = group(part(new THREE.CapsuleGeometry(0.042, 0.05, 4, 10), look.legs, 0, -0.045, 0), knee);
    hip.position.set(side * 0.06, 0.19, 0);
    body.add(hip);
    return { hip, knee };
  };
  // The figure faces +Z, so its right hand is on the -X side.
  const right = leg(-1);
  const left = leg(1);

  const torso = group();
  torso.position.y = 0.19;
  body.add(torso);
  if (look.robe) torso.add(part(cyl(0.1, 0.17, 0.38, 18), look.shirt, 0, 0.02, 0));
  else torso.add(part(cyl(0.1, 0.125, 0.23, 18), look.shirt, 0, 0.11, 0));
  torso.add(part(cyl(0.122, 0.124, 0.03, 18), name === "Chief" ? "#d8b24a" : "#3a2a1e", 0, look.robe ? 0.1 : 0.03, 0));

  const arm = (side: number) => {
    const elbow = group(
      part(new THREE.CapsuleGeometry(0.031, 0.04, 4, 10), look.shirt, 0, -0.035, 0),
      part(ball(0.038), look.skin, 0, -0.08, 0),
    );
    elbow.position.y = -0.08;
    const shoulder = group(part(new THREE.CapsuleGeometry(0.034, 0.045, 4, 10), look.shirt, 0, -0.04, 0), elbow);
    shoulder.position.set(side * 0.135, 0.2, 0);
    torso.add(shoulder);
    return { shoulder, elbow };
  };
  const rightArm = arm(-1);
  const leftArm = arm(1);
  const armR = rightArm.shoulder;
  const armL = leftArm.shoulder;
  const tools: THREE.Object3D[] = [];
  const upright: THREE.Object3D[] = [];
  const hand = (g: THREE.Group, ...things: THREE.Object3D[]) => {
    const hold = group(...things);
    hold.position.y = -0.08;
    (g === armR ? rightArm : leftArm).elbow.add(hold);
    return hold;
  };
  const inHand = (g: THREE.Group, ...things: THREE.Object3D[]) => {
    const hold = hand(g, ...things);
    tools.push(hold);
    return hold;
  };
  const broom = hand(
    armR,
    part(cyl(0.01, 0.01, 0.36, 6), "#8a6a44", 0, -0.06, 0.02),
    part(cyl(0.025, 0.06, 0.08, 8), "#d9b765", 0, -0.25, 0.02),
  );
  upright.push(broom);
  const bucket = hand(
    armL,
    part(cyl(0.05, 0.04, 0.08, 10), "#7d5a3a", 0, -0.06, 0),
    part(cyl(0.044, 0.044, 0.008, 10), "#58b2dc", 0, -0.018, 0),
  );
  upright.push(bucket);
  broom.visible = bucket.visible = false;

  const head = group();
  head.position.y = 0.22;
  torso.add(head);
  head.add(part(cyl(0.035, 0.04, 0.05), look.skin, 0, 0.01, 0));
  head.add(part(ball(0.15, 24, 18), look.skin, 0, 0.15, 0));
  const hair = part(new THREE.SphereGeometry(0.158, 24, 14, 0, Math.PI * 2, 0, Math.PI * 0.55), look.hair, 0, 0.155, 0);
  hair.rotation.x = -0.4;
  head.add(hair);

  const eyes = group(); // centred on the eyes, so a blink squeezes them in place
  eyes.position.y = 0.155;
  for (const side of [-1, 1]) {
    eyes.add(part(ball(0.022, 10, 8), "#1f1a1a", side * 0.055, 0, 0.132));
    eyes.add(part(ball(0.007, 6, 5), "#ffffff", side * 0.055 + 0.008, 0.009, 0.152));
    const cheek = part(ball(0.026, 10, 8), "#f0907c", side * 0.088, 0.105, 0.118);
    cheek.scale.set(1, 0.6, 0.4);
    head.add(cheek);
  }
  head.add(eyes);
  const mouth = part(box(0.034, 0.008, 0.01), "#6a2b22", 0, 0.08, 0.146);
  head.add(mouth);
  if (look.beard) {
    const beard = part(ball(0.105, 16, 12), look.beard, 0, 0.06, 0.07);
    beard.scale.set(1, 1.05, 0.75);
    head.add(beard);
    mouth.visible = false;
  }

  const person: Person = {
    root, body, torso, head, eyes, mouth, armL, armR,
    elbowL: leftArm.elbow, elbowR: rightArm.elbow,
    legL: left.hip, legR: right.hip, kneeL: left.knee, kneeR: right.knee,
    tools, upright, broom, bucket, beat: 0, now: {},
  };

  switch (name) {
    case "Chief": {
      const crown = group(part(cyl(0.085, 0.095, 0.06, 18), "#e3b93c", 0, 0, 0));
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        crown.add(part(new THREE.ConeGeometry(0.018, 0.05, 6), "#e3b93c", Math.sin(a) * 0.085, 0.05, Math.cos(a) * 0.085));
      }
      crown.position.y = 0.3;
      head.add(crown);
      upright.push(
        inHand(
          armR,
          part(cyl(0.014, 0.016, 0.78), "#7a5233", 0, 0.16, 0.03),
          mesh(ball(0.035), mat("#7fd4ff", { emissive: "#3fa9e0", emissiveIntensity: 0.9, flatShading: false }), 0, 0.57, 0.03),
        ),
      );
      break;
    }
    case "Blacksmith":
      torso.add(part(box(0.17, 0.24, 0.02), "#5b3a24", 0, 0.07, 0.118));
      inHand(armR, part(cyl(0.013, 0.013, 0.17), "#7a5233", 0, -0.07, 0), part(box(0.11, 0.05, 0.055), "#555b63", 0, -0.16, 0));
      break;
    case "Farmer": {
      const hat = group(part(cyl(0.25, 0.25, 0.014, 24), "#e3c36a"), part(cyl(0.11, 0.13, 0.09, 18), "#e3c36a", 0, 0.05, 0));
      hat.add(part(cyl(0.132, 0.132, 0.022, 18), "#8a5a2b", 0, 0.02, 0));
      hat.position.y = 0.25;
      hat.rotation.x = -0.12;
      head.add(hat);
      const fork = group(part(cyl(0.012, 0.012, 0.62), "#8a6a44", 0, 0.12, 0.03));
      for (const x of [-0.035, 0, 0.035]) fork.add(part(box(0.008, 0.1, 0.008), "#9aa2a8", x, 0.47, 0.03));
      fork.add(part(box(0.08, 0.01, 0.01), "#9aa2a8", 0, 0.42, 0.03));
      upright.push(inHand(armR, fork));
      break;
    }
    case "Weaver": {
      const band = part(new THREE.TorusGeometry(0.15, 0.014, 8, 28), "#e46a8c", 0, 0.2, 0);
      band.rotation.x = Math.PI / 2 - 0.35;
      head.add(band, part(ball(0.06), look.hair, 0, 0.15, -0.17), part(ball(0.045), look.hair, 0, 0.07, -0.19));
      const spool = group(part(cyl(0.04, 0.04, 0.07, 14), "#f08aa8"), part(cyl(0.05, 0.05, 0.012, 14), "#8a5a2b", 0, 0.04, 0));
      spool.rotation.z = Math.PI / 2;
      person.spool = spool;
      inHand(armL, spool);
      break;
    }
    case "Librarian": {
      head.add(part(ball(0.065), look.hair, 0, 0.29, -0.06));
      for (const side of [-1, 1]) head.add(part(new THREE.TorusGeometry(0.036, 0.006, 6, 18), "#8a6a2a", side * 0.055, 0.155, 0.15));
      head.add(part(box(0.04, 0.006, 0.006), "#8a6a2a", 0, 0.16, 0.152));
      break;
    }
    case "Guard": {
      const helmet = mesh(new THREE.SphereGeometry(0.168, 22, 12, 0, Math.PI * 2, 0, Math.PI * 0.52), mat("#a7afb8", { ...METAL, flatShading: false }), 0, 0.16, 0);
      head.add(helmet, part(box(0.03, 0.09, 0.17), "#c0392b", 0, 0.34, -0.02));
      torso.add(mesh(box(0.2, 0.17, 0.03), mat("#b9c0c7", { ...METAL, flatShading: false }), 0, 0.13, 0.11));
      upright.push(
        inHand(armR, part(cyl(0.012, 0.012, 0.82), "#6e4f33", 0, 0.16, 0.03), mesh(new THREE.ConeGeometry(0.03, 0.1, 8), mat("#d2d7dc", METAL), 0, 0.62, 0.03)),
      );
      break;
    }
    case "Judge":
      for (const [x, y, z] of [[-0.12, 0.12, -0.02], [0.12, 0.12, -0.02], [-0.1, 0.04, -0.05], [0.1, 0.04, -0.05], [0, 0.2, -0.1], [0, 0.08, -0.13]])
        head.add(part(ball(0.06), look.hair, x, y, z));
      torso.add(part(box(0.06, 0.08, 0.02), "#f6f3ec", 0, 0.16, 0.105));
      inHand(armR, part(cyl(0.011, 0.011, 0.13), "#6b3e1f", 0, -0.05, 0), part(cyl(0.032, 0.032, 0.08, 12), "#6b3e1f", 0, -0.12, 0).rotateZ(Math.PI / 2));
      break;
    case "Merchant": {
      const hat = group(part(cyl(0.19, 0.19, 0.014, 22), "#8a2a2a"), part(cyl(0.11, 0.12, 0.1, 18), "#8a2a2a", 0, 0.05, 0));
      const feather = part(new THREE.ConeGeometry(0.022, 0.2, 8), "#f2d35a", 0.09, 0.12, -0.02);
      feather.rotation.z = -0.6;
      hat.add(feather);
      hat.position.y = 0.26;
      head.add(hat);
      torso.add(part(ball(0.05), "#a8743a", 0.13, 0.02, 0.05));
      inHand(armL, part(cyl(0.025, 0.025, 0.008, 12), "#f2c94c", 0, -0.02, 0.03));
      break;
    }
  }
  {
    const book = group(part(box(0.18, 0.13, 0.025), name === "Judge" ? "#5a2a3a" : "#2f5f8f"), part(box(0.16, 0.115, 0.03), "#f6efdc", 0, 0, 0.004));
    book.position.set(0, 0.12, 0.2);
    book.rotation.x = -0.6;
    torso.add(book);
    person.book = book;
  }
  root.traverse((o) => (o.receiveShadow = false));
  return person;
}

export type Motion = {
  speed: number; // tiles per second
  doing: Doing;
  arrived: boolean;
  style: WorkStyle;
  speaking: boolean;
  phase: number;
  t: number;
  dt: number;
  seed: number;
  still: boolean;
};

const ease = (k: number) => k * k * (3 - 2 * k);
const OFF = ["sleeping", "roaming", "resting", "sweeping", "watering", "chatting", "meeting", "briefing", "waiting"];

/** Set every joint for this frame. Returns true when a hammer blow lands. */
export function pose(p: Person, m: Motion): boolean {
  const { t, seed } = m;
  const life = m.still ? 0 : 1;
  const j = {
    legL: 0, legR: 0, kneeL: 0, kneeR: 0, armL: 0, armR: 0, elbowL: -0.12, elbowR: -0.12,
    outL: 0.06, outR: 0.06, lean: 0, lift: 0, sway: 0, headX: 0, headY: 0,
  };
  let hit = false;
  const walking = m.speed > 0.12;
  const council = m.doing === "meeting" || m.doing === "briefing";
  const sitting = !walking && m.arrived && (m.doing === "sleeping" || m.doing === "resting" || council);
  const doing = walking || !m.arrived ? "walking" : m.doing;
  const busy = doing === "working" || doing === "reviewing";
  // Work comes in bursts: a stretch of it, then a breather.
  const breather = busy && !m.still && (t + seed * 1.7) % 9 > 6.4;

  if (walking) {
    const s = Math.sin(m.phase), c = Math.cos(m.phase);
    const reach = 0.36 + 0.12 * Math.min(m.speed, 2);
    j.legL = reach * s;
    j.legR = -reach * s;
    j.kneeL = 0.1 + 0.8 * Math.max(0, -c); // the knee bends as that leg swings forward
    j.kneeR = 0.1 + 0.8 * Math.max(0, c);
    j.armL = -0.75 * reach * s;
    j.armR = 0.75 * reach * s;
    j.elbowL = -0.28 - 0.22 * Math.max(0, -s);
    j.elbowR = -0.28 - 0.22 * Math.max(0, s);
    j.lean = 0.03 + 0.03 * Math.min(m.speed, 2);
    j.lift = 0.014 * Math.abs(c);
    j.sway = 0.035 * s;
    j.headY = 0.12 * Math.sin(t * 0.7 + seed); // glancing about on the way
  } else if (sitting) {
    j.legL = j.legR = -1.45;
    j.kneeL = j.kneeR = 1.4;
    j.armL = j.armR = -0.35;
    j.elbowL = j.elbowR = -0.7;
    j.lift = -0.07;
    if (m.doing === "sleeping") j.headX = 0.38 + 0.05 * Math.sin(t * 1.3 + seed) * life;
    else if (council) {
      j.armL = j.armR = -0.55; // hands on the table
      j.elbowL = j.elbowR = -0.9;
      j.headX = 0.07 * Math.max(0, Math.sin(t * 1.6 + seed)) * life;
      j.headY = 0.2 * Math.sin(t * 0.5 + seed * 2) * life;
      if (m.speaking) {
        j.armR = -0.9 + 0.2 * Math.sin(t * 2.4) * life;
        j.outR = 0.25;
      }
    } else {
      j.headY = 0.5 * Math.sin(t * 0.31 + seed * 2) * life;
      j.legL += 0.12 * Math.sin(t * 1.1 + seed) * life; // a foot idly swinging
      j.lean = -0.05;
    }
  } else if (m.speaking) {
    j.armR = -0.5 + 0.2 * Math.sin(t * 2.2 + seed) * life;
    j.elbowR = -1.0 + 0.4 * Math.sin(t * 2.7) * life;
    j.outR = 0.2;
    j.armL = -0.1;
    j.headX = -0.04 + 0.05 * Math.sin(t * 2.6) * life;
  } else if (doing === "chatting") {
    const mine = Math.sin(t * 0.8 + seed * Math.PI) > 0.2; // taking turns
    if (mine) {
      j.armR = -0.4 + 0.2 * Math.sin(t * 2.4 + seed) * life;
      j.elbowR = -1.0 + 0.35 * Math.sin(t * 3 + seed) * life;
      j.outR = 0.2;
    } else j.headX = 0.07 + 0.08 * Math.max(0, Math.sin(t * 2.4 + seed)) * life;
    j.sway = 0.03 * Math.sin(t * 0.7 + seed) * life;
  } else if (doing === "sweeping") {
    const c = Math.sin(t * 2.1 + seed) * life;
    j.armL = j.armR = -0.65 + 0.18 * c;
    j.elbowL = j.elbowR = -0.45;
    j.outL = j.outR = -0.18 + 0.14 * c;
    j.lean = 0.18;
    j.sway = 0.05 * c;
    j.headX = 0.3;
  } else if (doing === "watering") {
    const c = Math.sin(t * 1.1 + seed) * life;
    j.armL = -0.5 - 0.35 * c;
    j.elbowL = -0.4;
    j.armR = -0.4;
    j.lean = 0.16 + 0.1 * c;
    j.headX = 0.25;
  } else if (doing === "talking") {
    j.headX = 0.08 + 0.08 * Math.max(0, Math.sin(t * 1.8 + seed)) * life; // listening, nodding
    j.armL = j.armR = -0.12;
  } else if (breather) {
    if (m.style === "hammer" || m.style === "dig") {
      j.armL = -1.9; // wiping the brow
      j.elbowL = -1.7;
      j.outL = 0.2;
      j.headX = -0.1;
      j.armR = -0.2;
    } else {
      j.headY = 0.45 * Math.sin(t * 1.2 + seed); // looking the work over
      j.headX = 0.2;
      j.armL = j.armR = -0.5;
      j.elbowL = j.elbowR = -0.8;
    }
  } else if (busy) {
    switch (m.style) {
      case "hammer": {
        const k = m.still ? 0.3 : (t * 0.95 + seed * 0.13) % 1;
        const up = k < 0.7 ? ease(k / 0.7) : 1 - ((k - 0.7) / 0.3) ** 2; // slow lift, quick fall
        j.armR = -0.6 - 1.4 * up;
        j.elbowR = -0.3 - 0.9 * up;
        j.armL = -0.45;
        j.elbowL = -0.7;
        j.lean = 0.1 + 0.1 * (1 - up);
        j.headX = 0.25;
        hit = !m.still && k < p.beat;
        p.beat = k;
        break;
      }
      case "dig": {
        const c = Math.sin(t * 1.9 + seed) * life;
        j.armL = j.armR = -0.6 + 0.35 * c;
        j.elbowL = j.elbowR = -0.6 - 0.25 * c;
        j.outL = j.outR = -0.1;
        j.lean = 0.25 + 0.14 * c;
        j.kneeL = j.kneeR = 0.15;
        j.headX = 0.2;
        break;
      }
      case "spin":
        j.armR = -0.7 + 0.16 * Math.sin(t * 2.8) * life;
        j.elbowR = -0.8 + 0.2 * Math.cos(t * 2.8) * life;
        j.outR = -0.1 + 0.18 * Math.cos(t * 2.8) * life;
        j.armL = -0.7;
        j.elbowL = -0.8;
        j.outL = -0.15;
        j.headX = 0.25;
        if (p.spool) p.spool.rotation.x = t * 3.5 * life;
        break;
      case "read":
      case "gavel":
        j.armL = j.armR = -0.6;
        j.elbowL = j.elbowR = -0.9;
        j.outL = j.outR = -0.25;
        j.headX = 0.35 + 0.05 * Math.sin(t * 0.9 + seed) * life;
        if (m.style === "gavel") j.elbowR -= 0.5 * Math.max(0, Math.sin(t * 1.8)) ** 4 * life;
        else j.armR -= 0.4 * Math.max(0, Math.sin(t * 1.1 + seed)) ** 8 * life; // turning a page
        break;
      case "train": {
        // Trying the work out on the straw dummy.
        const strike = Math.max(0, Math.sin(t * 2.3 + seed)) ** 3 * life;
        j.armR = -0.5 - 1.2 * strike;
        j.elbowR = -1.1 + 0.9 * strike;
        j.armL = -0.7;
        j.elbowL = -1.1;
        j.lean = 0.04 + 0.16 * strike;
        j.legL = -0.25;
        j.kneeL = 0.3;
        j.legR = 0.2;
        break;
      }
      case "watch":
        j.armL = -1.9;
        j.elbowL = -1.6;
        j.outL = 0.5; // a hand shading the eyes
        j.armR = -0.25;
        j.headY = 0.6 * Math.sin(t * 0.55 + seed) * life;
        break;
      case "count":
        j.armR = -0.6;
        j.elbowR = -0.9 - 0.2 * Math.abs(Math.sin(t * 2.6)) * life;
        j.outR = -0.25;
        j.armL = -0.6;
        j.elbowL = -0.9;
        j.headX = 0.3 + 0.05 * Math.sin(t * 2.6) * life;
        break;
      default:
        j.armR = -0.2;
        j.elbowR = -0.4;
        j.sway = 0.03 * Math.sin(t * 0.9 + seed) * life;
    }
  } else {
    // Standing about: weight on one leg then the other, a look around.
    const shift = Math.sin(t * 0.42 + seed * 2.1) * life;
    j.headY = 0.45 * Math.sin(t * 0.37 + seed * 1.7) * life;
    j.headX = 0.04 * Math.sin(t * 0.9 + seed) * life;
    j.sway = 0.045 * shift;
    j.kneeL = 0.22 * Math.max(0, shift);
    j.kneeR = 0.22 * Math.max(0, -shift);
    if (m.style === "idle") {
      j.armR = -0.2; // the Chief leans on the staff
      j.elbowR = -0.4;
    }
  }

  // Ease toward the pose, so one thing flows into the next.
  const k = m.still ? 1 : 1 - Math.exp(-m.dt * 12);
  const now = p.now;
  for (const [name, want] of Object.entries(j)) now[name] = name in now ? now[name] + (want - now[name]) * k : want;

  p.legL.rotation.x = now.legL;
  p.legR.rotation.x = now.legR;
  p.kneeL.rotation.x = now.kneeL;
  p.kneeR.rotation.x = now.kneeR;
  p.armL.rotation.set(now.armL, 0, now.outL);
  p.armR.rotation.set(now.armR, 0, -now.outR);
  p.elbowL.rotation.x = now.elbowL;
  p.elbowR.rotation.x = now.elbowR;
  for (const held of p.upright) {
    const side = held.parent === p.elbowL ? now.armL + now.elbowL : now.armR + now.elbowR;
    held.rotation.x = -0.9 * side;
  }
  p.body.position.y = now.lift;
  p.body.rotation.set(now.lean, 0, now.sway);
  p.torso.scale.y = 1 + 0.018 * Math.sin(t * 2.2 + seed) * life;
  p.head.rotation.set(now.headX, now.headY, 0);
  const blink = !m.still && (t + seed * 1.3) % 4.2 < 0.12;
  p.eyes.scale.y = (sitting && m.doing === "sleeping") || blink ? 0.12 : 1;
  const talking = m.speaking || (doing === "chatting" && Math.sin(t * 0.8 + seed * Math.PI) > 0.2);
  p.mouth.scale.y = talking && !m.still ? 1 + 2 * Math.abs(Math.sin(t * 9)) : 1;
  const offDuty = OFF.includes(m.doing) && m.style !== "idle";
  for (const tool of p.tools) tool.visible = !offDuty;
  p.broom.visible = m.doing === "sweeping" && m.arrived;
  p.bucket.visible = m.doing === "watering";
  if (p.book) p.book.visible = busy && !breather && (m.style === "read" || m.style === "gavel");
  return hit;
}
