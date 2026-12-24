import { describe, expect, it } from "vitest";
import css from "../styles/tokens.css?raw";

type Rgb = [number, number, number];

/** The `--name` declared in the first rule whose selector is exactly `selector`. */
function token(selector: string, name: string): string {
  const start = css.indexOf(`\n${selector} {`);
  const body = css.slice(start, css.indexOf("\n}", start));
  const m = new RegExp(`--${name}:\\s*([^;]+);`).exec(body);
  if (!m) throw new Error(`${name} missing in ${selector}`);
  return m[1].trim();
}
const hex = (v: string): Rgb =>
  [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16)) as unknown as Rgb;
const over = (top: Rgb, alpha: number, under: Rgb): Rgb =>
  top.map((c, i) => c * alpha + under[i] * (1 - alpha)) as unknown as Rgb;
const luminance = (c: Rgb) => {
  const [r, g, b] = c.map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe.each([
  ["light", ":root"],
  ["dark", ':root[data-theme="dark"]'],
])("%s glass", (_name, selector) => {
  const glass = token(selector, "glass-rgb").split(",").map(Number) as unknown as Rgb;
  const base = Number(token("html.is-mac", "glass-base"));
  const range = Number(token("html.is-mac", "glass-range"));

  it("keeps text readable over any wallpaper at every opacity", () => {
    for (const opacity of [0.4, 1]) {
      for (const wallpaper of [[0, 0, 0], [255, 255, 255]] as Rgb[]) {
        const bg = over(glass, base + range * opacity, wallpaper);
        for (const name of ["text", "text-secondary"]) {
          expect(ratio(hex(token(selector, name)), bg), `${name} at ${opacity}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it("keeps white text readable on the blue", () => {
    expect(ratio([255, 255, 255], hex(token(selector, "accent")))).toBeGreaterThanOrEqual(4.5);
  });
});
