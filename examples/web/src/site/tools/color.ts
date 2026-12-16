/** Colours in hex, rgb() and hsl() notation, with contrast against white and black. */

export interface Rgb {
  r: number;
  g: number;
  b: number;
  /** 0 to 1. */
  a: number;
}

const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, value));

/** A colour the user wrote, or nothing when it is none of the notations this reads. */
export function parseColor(input: string): Rgb | undefined {
  const text = input.trim().toLowerCase();
  const hex = /^#?([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(text);
  if (hex) {
    let digits = hex[1];
    if (digits.length <= 4)
      digits = [...digits].map((digit) => digit + digit).join("");
    const value = (at: number) => Number.parseInt(digits.slice(at, at + 2), 16);
    return {
      r: value(0),
      g: value(2),
      b: value(4),
      a: digits.length === 8 ? Math.round((value(6) / 255) * 100) / 100 : 1,
    };
  }
  const call = /^(rgba?|hsla?)\(\s*([^)]*)\)$/.exec(text);
  if (!call) return undefined;
  const parts = call[2]
    .split(/[\s,/]+/)
    .filter(Boolean)
    .map((part) => part.trim());
  if (parts.length < 3 || parts.length > 4) return undefined;
  const number = (part: string, scale: number) => {
    const value = Number.parseFloat(part);
    if (!Number.isFinite(value)) return Number.NaN;
    return part.endsWith("%") ? (value / 100) * scale : value;
  };
  const alpha = parts[3] === undefined ? 1 : clamp(number(parts[3], 1), 0, 1);
  if (call[1].startsWith("rgb")) {
    const [r, g, b] = parts.slice(0, 3).map((part) => number(part, 255));
    if ([r, g, b, alpha].some(Number.isNaN)) return undefined;
    return {
      r: Math.round(clamp(r, 0, 255)),
      g: Math.round(clamp(g, 0, 255)),
      b: Math.round(clamp(b, 0, 255)),
      a: alpha,
    };
  }
  const h = Number.parseFloat(parts[0].replace(/deg$/, ""));
  const s = number(parts[1], 1);
  const l = number(parts[2], 1);
  if ([h, s, l, alpha].some(Number.isNaN)) return undefined;
  return { ...hslToRgb(h, clamp(s, 0, 1), clamp(l, 0, 1)), a: alpha };
}

function hslToRgb(h: number, s: number, l: number) {
  const hue = ((h % 360) + 360) % 360;
  const k = (n: number) => (n + hue / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) =>
    l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return {
    r: Math.round(f(0) * 255),
    g: Math.round(f(8) * 255),
    b: Math.round(f(4) * 255),
  };
}

export function toHsl({ r, g, b }: Rgb) {
  const [rn, gn, bn] = [r / 255, g / 255, b / 255];
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  if (d) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
  }
  const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
  return {
    h: Math.round((((h * 60) % 360) + 360) % 360),
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  };
}

const two = (value: number) => value.toString(16).padStart(2, "0");

export function formats(color: Rgb) {
  const { h, s, l } = toHsl(color);
  const alpha = color.a < 1;
  return {
    hex: `#${two(color.r)}${two(color.g)}${two(color.b)}${alpha ? two(Math.round(color.a * 255)) : ""}`,
    rgb: alpha
      ? `rgb(${color.r} ${color.g} ${color.b} / ${color.a})`
      : `rgb(${color.r} ${color.g} ${color.b})`,
    hsl: alpha ? `hsl(${h} ${s}% ${l}% / ${color.a})` : `hsl(${h} ${s}% ${l}%)`,
  };
}

/** Relative luminance, as WCAG 2 defines it. Transparency is ignored. */
function luminance({ r, g, b }: Rgb) {
  const linear = (channel: number) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** The WCAG contrast ratio of two colours, from 1 to 21, rounded to two places. */
export function contrast(one: Rgb, other: Rgb) {
  const [light, dark] = [luminance(one), luminance(other)].sort(
    (x, y) => y - x,
  );
  return Math.round(((light + 0.05) / (dark + 0.05)) * 100) / 100;
}

const BLACK: Rgb = { r: 17, g: 17, b: 17, a: 1 };
const WHITE: Rgb = { r: 255, g: 255, b: 255, a: 1 };

/**
 * Lighter and darker versions of a colour, by lightness in HSL, each with
 * whichever of near-black and white text reads better on it.
 */
export function shades(color: Rgb) {
  const { h, s } = toHsl(color);
  return [90, 75, 60, 45, 30, 15].map((l) => {
    const shade = { ...hslToRgb(h, s / 100, l / 100), a: 1 };
    const text =
      contrast(shade, BLACK) >= contrast(shade, WHITE) ? "#111" : "#fff";
    return { l, text, ...formats(shade) };
  });
}
