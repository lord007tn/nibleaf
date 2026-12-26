import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { projectThemeCss, projectThemeStyle } from './site-theme';

/*
 * The Arabic fallback takes the web font's vertical metrics (#967). They are read
 * from the installed font files, so a font update that changes them fails here.
 */

const FILES = join(dirname(createRequire(import.meta.url).resolve('@fontsource-variable/noto-sans-arabic/package.json')), 'files');
/** Places in WOFF2's list of known table tags; 63 means the tag is spelled out. */
const HEAD = 1;
const HHEA = 2;
const GLYF = 10;
const LOCA = 11;

/** Ascent, descent and line gap of a WOFF2 file, as parts of the em. */
function verticalMetrics(file: string) {
  const font = readFileSync(join(FILES, file));
  let at = 48;
  const length = () => {
    let value = 0;
    let byte: number;
    do {
      byte = font.readUInt8(at++);
      value = value * 128 + (byte % 128);
    } while (byte >= 128);
    return value;
  };
  const starts = new Map<number, number>();
  let start = 0;
  for (let table = font.readUInt16BE(12); table > 0; table--) {
    const flags = font.readUInt8(at++);
    const tag = flags % 64;
    const version = Math.floor(flags / 64);
    if (tag === 63) at += 4;
    const original = length();
    const transformed = tag === GLYF || tag === LOCA ? version !== 3 : version !== 0;
    starts.set(tag, start);
    start += transformed ? length() : original;
  }
  const tables = brotliDecompressSync(font.subarray(at, at + font.readUInt32BE(20)));
  const unitsPerEm = tables.readUInt16BE((starts.get(HEAD) ?? Number.NaN) + 18);
  const hhea = starts.get(HHEA) ?? Number.NaN;
  return {
    ascent: tables.readInt16BE(hhea + 4) / unitsPerEm,
    descent: -tables.readInt16BE(hhea + 6) / unitsPerEm,
    lineGap: tables.readInt16BE(hhea + 8) / unitsPerEm,
  };
}

const css = readFileSync(resolve('src/styles.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const faces = [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)]
  .map((match) => Object.fromEntries((match[1] ?? '').split(';').map((line) => line.split(':').map((part) => part.trim()))) as Record<string, string>)
  .filter((face) => face['font-family'] === '"Noto Arabic Fallback"');
const percent = (value: string | undefined) => Number(value?.replace('%', '')) / 100;

describe('the Arabic fallback face', () => {
  it('has one real face per weight the reader uses', () => {
    expect(faces.map((face) => [face.src, face['font-weight']])).toEqual([
      ['local("Segoe UI")', '400 500'],
      ['local("Segoe UI Semibold")', '600'],
      ['local("Segoe UI Bold")', '700 900'],
    ]);
  });

  it('puts every baseline where Noto Sans Arabic does', () => {
    // The file a page loads first depends on its characters: each must agree.
    const files = readdirSync(FILES).filter((file) => file.endsWith('-wght-normal.woff2'));
    expect(files.length).toBeGreaterThan(1);
    for (const file of files) {
      const { ascent, descent, lineGap } = verticalMetrics(file);
      for (const face of faces) {
        expect(percent(face['ascent-override']), file).toBeCloseTo(ascent, 4);
        expect(percent(face['descent-override']), file).toBeCloseTo(descent, 4);
        expect(percent(face['line-gap-override']), file).toBeCloseTo(lineGap, 4);
      }
    }
  });

  it('comes after the web font and before the plain device font in every stack', () => {
    const stacks = [
      css.match(/--theme-font-arabic:([^;]*);/)?.[1],
      projectThemeCss({ typography: { headingFont: 'Inter' } }),
      String(projectThemeStyle({ typography: { bodyFont: 'Inter' } }).fontFamily),
    ];
    for (const stack of stacks) {
      expect(stack).toMatch(/Noto Sans Arabic Variable["'][^}]*["']Noto Arabic Fallback["'],\s*["']Segoe UI["']/);
    }
  });
});
