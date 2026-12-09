'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');

const MAX_AVATAR_INPUT_BYTES = 3 * 1024 * 1024;
const MAX_PORTFOLIO_INPUT_BYTES = 10 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 40_000_000;
const SUPPORTED_IMAGE_FORMATS = new Set(['jpeg', 'png', 'webp']);

class ImageUploadError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'ImageUploadError';
    this.status = status;
  }
}

function decodeImageDataUrl(dataUrl, maxBytes, label) {
  const match = typeof dataUrl === 'string'
    ? dataUrl.match(/^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/)
    : null;
  if (!match || match[1].length % 4 === 1) {
    throw new ImageUploadError(415, `Choose a JPEG, PNG, or WebP ${label}.`);
  }
  const image = Buffer.from(match[1], 'base64');
  if (image.length === 0) {
    throw new ImageUploadError(400, `The ${label} is empty.`);
  }
  if (image.length > maxBytes) {
    throw new ImageUploadError(413, `The ${label} must be ${maxBytes / 1024 / 1024} MB or smaller.`);
  }
  return image;
}

async function normalizeJpeg(image, {
  label,
  maxWidth,
  maxHeight,
  fit,
  quality,
}) {
  try {
    const source = sharp(image, { limitInputPixels: MAX_IMAGE_PIXELS });
    const metadata = await source.metadata();
    if (!SUPPORTED_IMAGE_FORMATS.has(metadata.format)) {
      throw new ImageUploadError(415, `Choose a JPEG, PNG, or WebP ${label}. SVG is not supported.`);
    }
    return await sharp(image, { limitInputPixels: MAX_IMAGE_PIXELS })
      .rotate()
      .resize({
        width: maxWidth,
        height: maxHeight,
        fit,
        withoutEnlargement: fit === 'inside',
      })
      .jpeg({ quality })
      .toBuffer();
  } catch (error) {
    if (error instanceof ImageUploadError) throw error;
    throw new ImageUploadError(400, `The ${label} could not be decoded or processed.`);
  }
}

async function normalizeAvatarImage(dataUrl) {
  const image = decodeImageDataUrl(dataUrl, MAX_AVATAR_INPUT_BYTES, 'profile photo');
  return normalizeJpeg(image, {
    label: 'profile photo',
    maxWidth: 320,
    maxHeight: 320,
    fit: 'cover',
    quality: 78,
  });
}

async function normalizePortfolioImage(dataUrl) {
  const image = decodeImageDataUrl(dataUrl, MAX_PORTFOLIO_INPUT_BYTES, 'portfolio photo');
  return normalizeJpeg(image, {
    label: 'portfolio photo',
    maxWidth: 1600,
    maxHeight: 1600,
    fit: 'inside',
    quality: 85,
  });
}

async function writeRandomJpeg(image, directory, prefix) {
  await fs.mkdir(directory, { recursive: true });
  const fileName = `${prefix}_${crypto.randomUUID()}.jpg`;
  await fs.writeFile(path.join(directory, fileName), image, { flag: 'wx' });
  return fileName;
}

async function readAvatarValue(value, directory) {
  if (typeof value !== 'string' || value.length === 0) return null;
  if (/^avatar_[0-9a-f-]{36}\.jpg$/i.test(value)) {
    try {
      return await fs.readFile(path.join(directory, value));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }
  const match = value.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match) return null;
  const data = Buffer.from(match[2], 'base64');
  return data.length ? data : null;
}

module.exports = {
  ImageUploadError,
  MAX_AVATAR_INPUT_BYTES,
  MAX_PORTFOLIO_INPUT_BYTES,
  normalizeAvatarImage,
  normalizePortfolioImage,
  readAvatarValue,
  writeRandomJpeg,
};
