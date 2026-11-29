import { readFile } from 'node:fs/promises';
import { create } from 'fontkitten';
import sharp from 'sharp';

const width = 1200;
const height = 630;

type Font = Extract<ReturnType<typeof create>, { isCollection: false }>;
let bundledFonts: Promise<Font[]> | undefined;

function fonts() {
  // Rasterize outlines from the checked-in fonts so OS font discovery cannot alter the PNG.
  return (bundledFonts ??= Promise.all(
    ['bricolagegrotesque', 'jetbrainsmono'].map(async (name) => {
      const font = create(await readFile(`public/fonts/${name}.woff2`));
      if (font.isCollection) throw new Error(`Expected a single font in ${name}.woff2.`);
      return font;
    }),
  ));
}

function glyphRun(font: Font, text: string) {
  let advance = 0;
  const paths = font.glyphsForString(text.normalize('NFC')).map((glyph) => {
    const offset = advance;
    advance += glyph.advanceWidth;
    const path = glyph.path.toSVG();
    return path ? `<path transform="translate(${offset} 0)" d="${path}" />` : '';
  });
  return { advance: advance / font.unitsPerEm, paths: paths.join('') };
}

function drawRun(
  font: Font,
  run: ReturnType<typeof glyphRun>,
  x: number,
  y: number,
  size: number,
  color: string,
) {
  const scale = (size / font.unitsPerEm).toFixed(8);
  return `<g transform="translate(${x} ${y}) scale(${scale} -${scale})" fill="${color}">${run.paths}</g>`;
}

function titleLines(title: string) {
  const words = title.trim().split(/\s+/);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    if (line && line.length + word.length + 1 > 27) {
      lines.push(line);
      line = '';
    }
    line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  if (lines.length > 3) lines.splice(2, lines.length, `${lines[2]}…`);
  return lines.map((value) => (value.length > 38 ? `${value.slice(0, 37)}…` : value));
}

export async function renderSocialImage({
  title,
  label,
  hostname,
}: {
  title: string;
  label: string;
  hostname: string;
}) {
  const [display, mono] = await fonts();
  const lines = titleLines(title).map((line) => glyphRun(display, line));
  const fontSize = Math.min(
    90,
    Math.floor(963 / Math.max(...lines.map((line) => line.advance), 1)),
  );
  const labelRun = glyphRun(mono, label);
  const labelSize = Math.min(27, Math.floor(930 / Math.max(1, labelRun.advance)));
  const offset = Math.round(fontSize * 1.12);
  const base = 352 - Math.round(((lines.length - 1) * offset) / 2);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <defs>
      <pattern id="dots" width="16" height="16" patternUnits="userSpaceOnUse">
        <path fill="#f472b6" fill-opacity="0.16" d="M0 0h2v2H0zm8 8h2v2H8z" />
      </pattern>
    </defs>
    <path fill="#101114" d="M0 0h1200v630H0z" />
    <path fill="#1d141e" stroke="#663749" stroke-width="2" d="M64 66h1068v486H64z" />
    <path fill="url(#dots)" d="M64 66h1068v486H64z" />
    <path fill="#221623" stroke="#8e4c72" stroke-width="2" d="M794 552V468h96v-90h112v-93h130v267z" />
    <path fill="url(#dots)" d="M794 552V468h96v-90h112v-93h130v267z" />
    <path fill="#f472b6" d="M64 66h1068v4H64zM110 156h12v12h-12z" />
    ${drawRun(mono, labelRun, 141, 172, labelSize, '#f9a8d4')}
    ${lines.map((line, index) => drawRun(display, line, 108, base + index * offset, fontSize, '#faf7fa')).join('')}
    ${drawRun(mono, glyphRun(mono, hostname), 110, 483, 26, '#d9c6d1')}
  </svg>`;
  const image = await sharp(Buffer.from(svg)).png().toBuffer();
  return new Response(new Uint8Array(image), { headers: { 'Content-Type': 'image/png' } });
}
