import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import gifenc from "gifenc";

const { GIFEncoder, applyPalette, quantize } = gifenc;

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourcePath = path.join(repositoryRoot, "assets", "profile-ascii.txt");
const outputPath = path.join(repositoryRoot, "assets", "profile-animation.gif");
const source = await readFile(sourcePath, "utf8");
const rows = source.split(/\r?\n/).filter((row) => row.trim().length > 0);
const grid = rows.map((row) => Array.from(row));
const columns = Math.max(...grid.map((row) => row.length));
const cellWidth = 6;
const cellHeight = 8;
const padding = 24;
const width = columns * cellWidth + padding * 2;
const height = grid.length * cellHeight + padding * 2;
const shades = new Map([
  ["░", 0.28],
  ["▒", 0.52],
  ["▓", 0.76],
  ["█", 1],
]);
const frameCount = 16;
const frames = [];

function renderFrame(frame) {
  const rgba = new Uint8Array(width * height * 4);
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const offset = pixel * 4;
    rgba[offset] = 13;
    rgba[offset + 1] = 17;
    rgba[offset + 2] = 23;
    rgba[offset + 3] = 255;
  }

  const phase = (frame / frameCount) * Math.PI * 2;
  for (let rowIndex = 0; rowIndex < grid.length; rowIndex += 1) {
    const row = grid[rowIndex];
    for (let columnIndex = 0; columnIndex < row.length; columnIndex += 1) {
      const character = row[columnIndex];
      if (character === " ") continue;
      const shade = shades.get(character);
      if (shade === undefined) {
        throw new Error(`Unsupported character in ASCII art: ${character}`);
      }

      const wave =
        0.5 +
        0.5 *
          Math.cos(
            (columnIndex / columns) * Math.PI * 4 - phase + rowIndex * 0.09,
          );
      const brightness = shade * (0.48 + wave * 0.52);
      const color = [
        Math.round(30 + brightness * 80),
        Math.round(72 + brightness * 157),
        Math.round(120 + brightness * 135),
      ];
      const x = padding + columnIndex * cellWidth;
      const y = padding + rowIndex * cellHeight;

      for (let pixelY = y; pixelY < y + cellHeight - 1; pixelY += 1) {
        for (let pixelX = x; pixelX < x + cellWidth - 1; pixelX += 1) {
          const offset = (pixelY * width + pixelX) * 4;
          rgba[offset] = color[0];
          rgba[offset + 1] = color[1];
          rgba[offset + 2] = color[2];
        }
      }
    }
  }

  return rgba;
}

for (let frame = 0; frame < frameCount; frame += 1) {
  frames.push(renderFrame(frame));
}

const palette = quantize(frames[0], 256);
const animation = GIFEncoder();
for (const frame of frames) {
  animation.writeFrame(applyPalette(frame, palette), width, height, {
    palette,
    delay: 120,
    repeat: 0,
  });
}
animation.finish();

await mkdir(path.dirname(outputPath), { recursive: true });
await writeFile(outputPath, Buffer.from(animation.bytes()));
console.log(`Generated ${frameCount} animation frames (${width}x${height}).`);
