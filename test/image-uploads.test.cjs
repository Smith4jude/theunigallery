'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const sharp = require('sharp');
const {
  ImageUploadError,
  MAX_AVATAR_INPUT_BYTES,
  MAX_PORTFOLIO_INPUT_BYTES,
  normalizeAvatarImage,
  normalizePortfolioImage,
  readAvatarValue,
  writeRandomJpeg,
} = require('../image-uploads');

async function jpegWithMetadata() {
  return sharp({
    create: {
      width: 40,
      height: 30,
      channels: 3,
      background: { r: 220, g: 90, b: 40 },
    },
  })
    .withMetadata({
      exif: {
        IFD0: { Artist: 'test creator' },
        IFD3: { GPSLatitude: '51,30,0', GPSLongitude: '0,7,0' },
      },
    })
    .jpeg()
    .toBuffer();
}

test('avatar and portfolio normalization detect content and strip EXIF metadata', async () => {
  const source = await jpegWithMetadata();
  const sourceMetadata = await sharp(source).metadata();
  assert.ok(sourceMetadata.exif);

  const dataUrl = `data:image/jpeg;base64,${source.toString('base64')}`;
  const avatar = await normalizeAvatarImage(dataUrl);
  const portfolio = await normalizePortfolioImage(dataUrl);
  for (const normalized of [avatar, portfolio]) {
    const metadata = await sharp(normalized).metadata();
    assert.equal(metadata.format, 'jpeg');
    assert.equal(metadata.exif, undefined);
    assert.equal(metadata.width <= 1600, true);
  }
  assert.deepEqual(
    await sharp(avatar).metadata().then(({ width, height }) => ({ width, height })),
    { width: 320, height: 320 },
  );
});

test('image content, not the declared MIME label, determines accepted input type', async () => {
  const png = await sharp({
    create: {
      width: 2,
      height: 2,
      channels: 3,
      background: '#ff6600',
    },
  }).png().toBuffer();
  const normalized = await normalizeAvatarImage(
    `data:image/jpeg;base64,${png.toString('base64')}`,
  );
  assert.equal((await sharp(normalized).metadata()).format, 'jpeg');
});

test('SVG is rejected even when disguised as a supported image MIME type', async () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>');
  await assert.rejects(
    normalizeAvatarImage(`data:image/png;base64,${svg.toString('base64')}`),
    (error) => error instanceof ImageUploadError && error.status === 415,
  );
});

test('avatar and portfolio source images have independent byte limits', async () => {
  const avatarData = `data:image/jpeg;base64,${Buffer.alloc(MAX_AVATAR_INPUT_BYTES + 1).toString('base64')}`;
  const portfolioData = `data:image/jpeg;base64,${Buffer.alloc(MAX_PORTFOLIO_INPUT_BYTES + 1).toString('base64')}`;
  await assert.rejects(
    normalizeAvatarImage(avatarData),
    (error) => error instanceof ImageUploadError && error.status === 413,
  );
  await assert.rejects(
    normalizePortfolioImage(portfolioData),
    (error) => error instanceof ImageUploadError && error.status === 413,
  );
});

test('avatar files use randomized names and are read only as JPEG data', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'gpc-avatar-test-'));
  try {
    const source = await sharp({
      create: {
        width: 2,
        height: 2,
        channels: 3,
        background: '#ff6600',
      },
    }).jpeg().toBuffer();
    const first = await writeRandomJpeg(source, directory, 'avatar');
    const second = await writeRandomJpeg(source, directory, 'avatar');
    assert.match(first, /^avatar_[0-9a-f-]{36}\.jpg$/i);
    assert.notEqual(first, second);
    assert.deepEqual(await readAvatarValue(first, directory), source);
    assert.equal(await readAvatarValue('not-an-avatar.jpg', directory), null);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
