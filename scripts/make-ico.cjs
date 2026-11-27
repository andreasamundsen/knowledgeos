/* Build a multi-resolution Windows .ico from a square PNG using Electron.
 * Usage: electron scripts/make-ico.cjs [input.png] [output.ico]
 */

const fs = require("fs");
const path = require("path");
const electron = require("electron");

if (typeof electron === "string" || !electron.app || !electron.nativeImage) {
  console.error("Run this with Electron: npx electron scripts/make-ico.cjs [input.png] [output.ico]");
  process.exit(1);
}

const { app, nativeImage } = electron;
const input = path.resolve(process.argv[2] || path.join(process.cwd(), "build", "icon.png"));
const output = path.resolve(process.argv[3] || path.join(process.cwd(), "build", "icon.ico"));
const sizes = [16, 24, 32, 48, 64, 128, 256];

app.whenReady().then(() => {
  const source = nativeImage.createFromPath(input);
  if (source.isEmpty()) throw new Error(`cannot read icon: ${input}`);

  const { width, height } = source.getSize();
  if (width !== height) throw new Error(`icon must be square: ${width}x${height}`);

  const images = sizes.map((size) => ({
    size,
    png: source.resize({ width: size, height: size, quality: "best" }).toPNG(),
  }));

  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(images.length, 4); // image count

  let offset = 6 + images.length * 16;
  const entries = images.map(({ size, png }) => {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0);
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt8(0, 2); // palette size
    entry.writeUInt8(0, 3); // reserved
    entry.writeUInt16LE(1, 4); // color planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += png.length;
    return entry;
  });

  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, Buffer.concat([header, ...entries, ...images.map((image) => image.png)]));
  console.log(`wrote ${output} (${sizes.join(", ")})`);
  app.quit();
}).catch((err) => {
  console.error(err.message);
  app.exit(1);
});
