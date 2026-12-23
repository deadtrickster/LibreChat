/**
 * Puts an edited picture back over its parent through a region mask. Pixels outside the mask,
 * grown by `grow` pixels for the editor's own feathered edge, are the parent's bytes exactly.
 */
const sharp = require('sharp');

/** The parent's decoded pixels, RGBA, and whether it had its own alpha. */
async function decode(png) {
  const image = sharp(png);
  const meta = await image.metadata();
  const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, alpha: !!meta.hasAlpha };
}

/** A 0/1 mask at `width` x `height` from a white-on-black PNG. */
async function readMask(png, width, height) {
  const { data, info } = await sharp(png)
    .resize(width, height, { fit: 'fill', kernel: 'nearest' })
    .toColourspace('b-w')
    .raw()
    .toBuffer({ resolveWithObject: true });
  const out = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < out.length; i++, p += info.channels) {
    out[i] = data[p] > 127 ? 1 : 0;
  }
  return out;
}

/** Grows a mask by `r` pixels (a square neighbourhood), in two separable passes. */
function grow(mask, width, height, r) {
  if (r <= 0) {
    return mask;
  }
  const rows = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    let last = -Infinity;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (mask[row + x]) {
        last = x;
      }
      if (x - last <= r) {
        rows[row + x] = 1;
      }
    }
    last = Infinity;
    for (let x = width - 1; x >= 0; x--) {
      if (mask[row + x]) {
        last = x;
      }
      if (last - x <= r) {
        rows[row + x] = 1;
      }
    }
  }
  const out = new Uint8Array(mask.length);
  for (let x = 0; x < width; x++) {
    let last = -Infinity;
    for (let y = 0; y < height; y++) {
      if (rows[y * width + x]) {
        last = y;
      }
      if (y - last <= r) {
        out[y * width + x] = 1;
      }
    }
    last = Infinity;
    for (let y = height - 1; y >= 0; y--) {
      if (rows[y * width + x]) {
        last = y;
      }
      if (last - y <= r) {
        out[y * width + x] = 1;
      }
    }
  }
  return out;
}

/**
 * The parent with the edited picture inside the mask. The result is a PNG at the parent's size,
 * with the parent's channels; `inside` is the share of pixels taken from the edit.
 */
async function compositeThroughMask({ parent, edited, mask, growBy = 8 }) {
  const base = await decode(parent);
  const { width, height } = base;
  const { data: over } = await sharp(edited)
    .resize(width, height, { fit: 'fill' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const region = grow(await readMask(mask, width, height), width, height, growBy);
  const out = Buffer.from(base.data);
  let inside = 0;
  for (let i = 0; i < region.length; i++) {
    if (region[i]) {
      inside++;
      const p = i * 4;
      out[p] = over[p];
      out[p + 1] = over[p + 1];
      out[p + 2] = over[p + 2];
      out[p + 3] = 255;
    }
  }
  let image = sharp(out, { raw: { width, height, channels: 4 } });
  if (!base.alpha) {
    image = image.removeAlpha();
  }
  const png = await image.png({ compressionLevel: 9 }).toBuffer();
  return { png, width, height, inside: inside / region.length };
}

module.exports = { compositeThroughMask, decode, readMask, grow };
