// Day and night by the owner's clock. Decoration only.

/** 0 well before `from`, 1 after `to`, easing between. */
const rise = (h: number, from: number, to: number) => {
  const k = Math.min(1, Math.max(0, (h - from) / (to - from)));
  return k * k * (3 - 2 * k);
};

const mix = (a: string, b: string, k: number) => {
  const part = (c: string, i: number) => parseInt(c.slice(1 + i * 2, 3 + i * 2), 16);
  return `#${[0, 1, 2].map((i) => Math.round(part(a, i) + (part(b, i) - part(a, i)) * k).toString(16).padStart(2, "0")).join("")}`;
};

// Middle, inner and outer colour of the sky.
const NIGHT = ["#43598a", "#22335c", "#101a36"];
const DUSK = ["#ffd9a8", "#e8a9a0", "#7d78ad"];
const DAY = ["#fff8e8", "#dcf0f7", "#b5d9ee"];

/** The sky at an hour of the day (13.5 is half past one). */
export function skyAt(hour: number) {
  const day = rise(hour, 5, 7.5) * (1 - rise(hour, 17.5, 20));
  // Warmest halfway through sunrise and sunset.
  const dusk = 4 * day * (1 - day);
  const [a, b, c] = DAY.map((_, i) => mix(mix(NIGHT[i], DAY[i], day), DUSK[i], dusk));
  return {
    day,
    dusk,
    sunColor: mix(mix("#9db8ff", "#fff0d4", day), "#ffb070", dusk),
    sun: 0.9 + 1.6 * day,
    horizon: b,
    fill: 0.7 + 0.55 * day,
    background: `radial-gradient(ellipse 80% 70% at 50% 38%, ${a} 0%, ${b} 52%, ${c} 100%)`,
  };
}
