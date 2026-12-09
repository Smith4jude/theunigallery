'use strict';

const sharp = require('sharp');

const width = 640;
const height = 480;
const channels = 3;
const rawPixels = Buffer.alloc(width * height * channels);
const fixtureCache = new Map();

for (let y = 0; y < height; y += 1) {
  for (let x = 0; x < width; x += 1) {
    const offset = (y * width + x) * channels;
    rawPixels[offset] = (x * 17 + y * 3) & 0xff;
    rawPixels[offset + 1] = (x * 5 + y * 11) & 0xff;
    rawPixels[offset + 2] = (x * 7 + y * 13) & 0xff;
  }
}

async function realImageDataUrl(format) {
  if (!['jpeg', 'png'].includes(format)) {
    throw new TypeError('Image fixture format must be JPEG or PNG.');
  }
  if (!fixtureCache.has(format)) {
    const source = sharp(rawPixels, {
      raw: { width, height, channels },
    });
    const image = format === 'jpeg'
      ? await source.jpeg({ quality: 85 }).toBuffer()
      : await source.png().toBuffer();
    fixtureCache.set(format, `data:image/${format};base64,${image.toString('base64')}`);
  }
  return fixtureCache.get(format);
}

module.exports = { realImageDataUrl };
