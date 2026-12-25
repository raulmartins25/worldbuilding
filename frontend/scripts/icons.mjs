// Gera os ícones PNG do app instalável (globo branco sobre o roxo do Loregrid) sem dependências:
// desenha cada pixel com antisserrilhado por distância e grava o PNG com o zlib do próprio Node.
// Roda no build (Dockerfile) antes do Vite; os arquivos vão para public/ e de lá para dist/.
import { deflateSync } from "node:zlib";
import { writeFileSync } from "node:fs";

const BG = [0x53, 0x4a, 0xb7];
const FG = [255, 255, 255];

// distância (em unidades do ícone 24×24) até o traço do globo
function globeDist(x, y) {
  const ring = Math.abs(Math.hypot(x - 12, y - 12) - 9);
  const seg = (y0) => (x < 3.6 ? Math.hypot(x - 3.6, y - y0) : x > 20.4 ? Math.hypot(x - 20.4, y - y0) : Math.abs(y - y0));
  const k = Math.sqrt(17 * 17 - 9 * 9); // 14,42
  const arc = (cx) => {
    // arco de raio 17 entre (·,3) e (·,21); fora do trecho vale a distância às pontas
    if (y >= 3 && y <= 21) return Math.abs(Math.hypot(x - cx, y - 12) - 17);
    const ex = cx > 12 ? cx - k : cx + k;
    return Math.min(Math.hypot(x - ex, y - 3), Math.hypot(x - ex, y - 21));
  };
  return Math.min(ring, seg(9), seg(15), arc(11.5 + k), arc(12.5 - k));
}

function roundedRectDist(px, py, size, r) {
  const h = size / 2;
  const qx = Math.abs(px - h) - (h - r), qy = Math.abs(py - h) - (h - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function render(size, { radius, glyph, offset }) {
  // glyph: tamanho do desenho 24×24 em pixels; offset: margem até ele
  const scale = glyph / 24, half = (1.6 / 2) * scale;
  const rows = [];
  for (let py = 0; py < size; py++) {
    const row = Buffer.alloc(1 + size * 4);
    for (let px = 0; px < size; px++) {
      const cx = px + 0.5, cy = py + 0.5;
      const bgA = radius ? Math.min(1, Math.max(0, 0.5 - roundedRectDist(cx, cy, size, radius))) : 1;
      const d = globeDist((cx - offset) / scale, (cy - offset) / scale) * scale - half;
      const fgA = Math.min(1, Math.max(0, 0.5 - d));
      const i = 1 + px * 4;
      for (let c = 0; c < 3; c++) row[i + c] = Math.round(BG[c] * (1 - fgA) + FG[c] * fgA);
      row[i + 3] = Math.round(255 * bgA);
    }
    rows.push(row);
  }
  return png(size, Buffer.concat(rows));
}

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = (b) => { let c = -1; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, raw) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8 bits, RGBA
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

const out = process.argv[2] ?? "public";
// "any": quadrado arredondado; maskable e iPhone: fundo cheio, globo menor (área segura)
for (const [name, size, radius, glyphPct] of [["icon-192.png", 192, 42, 0.625], ["icon-512.png", 512, 112, 0.625], ["icon-maskable-512.png", 512, 0, 0.47], ["apple-touch-icon.png", 180, 0, 0.58]]) {
  const glyph = size * glyphPct;
  writeFileSync(`${out}/${name}`, render(size, { radius, glyph, offset: (size - glyph) / 2 }));
}
console.log("ícones gerados em", out);
