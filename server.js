'use strict';

require('dotenv').config();

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { URL } = require('node:url');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const sharp = require('sharp');
const db = require('./db');
const {
  SESSION_COOKIE,
  hashPassword,
  verifyPassword,
  newSessionId,
  parseCookies,
  setSessionCookie,
  clearSessionCookie,
  sessionTtl,
} = require('./auth');

const PORT = Number(process.env.PORT) || 3000;
const UPLOADS_DIR = path.join(__dirname, 'uploads');
const REACT_DIST_DIR = path.join(__dirname, 'react-client', 'dist');
const REACT_ASSET_DIR = path.join(REACT_DIST_DIR, 'assets');
const allowedOrigins = new Set([
  ...String(process.env.CORS_ALLOWED_ORIGINS || '').split(',').map((origin) => origin.trim()).filter(Boolean),
  'capacitor://localhost',
  'https://localhost',
  'http://localhost',
  'http://localhost:3000',
  'http://localhost:5173',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:5173',
]);
if (process.env.CAPACITOR_SERVER_URL) {
  try {
    allowedOrigins.add(new URL(process.env.CAPACITOR_SERVER_URL).origin);
  } catch {
    console.warn('[CORS] Ignoring invalid CAPACITOR_SERVER_URL origin.');
  }
}
const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
const MAX_JSON_BYTES = 50 * 1024 * 1024;
const MAX_MATCH_PHOTOS = 40;
const MAX_REFERENCE_IMAGE_BYTES = 6 * 1024 * 1024;
const MAX_PROFILE_PHOTO_BYTES = 6 * 1024 * 1024;
const MAX_AUTO_MATCH_CLIENTS = 25;
const AUTO_MATCH_PROMPT =
  'Compare the reference image with this gallery photo. The reference may be a person, pet, ' +
  'clothing item, vehicle, building, or other object. Answer YES only when the exact same ' +
  'person or object is clearly visible; do not match general similarity or category. ' +
  'If uncertain, answer NO. Return only YES or NO.';
const AI_MATCH_TEXT = '🤖 AI found a match!';
const RATE_WINDOW_MS = 15 * 60 * 1000;
const MATCH_WINDOW_MS = 60 * 1000;
const MAX_LOGIN_REQUESTS = 10;
const MAX_REGISTER_REQUESTS = 5;
const MAX_BOOKINGS_PER_CLIENT_PER_HOUR = 3;
const BOOKING_RATE_WINDOW_MS = 60 * 60 * 1000;
const MAX_MATCHES_PER_USER_PER_MINUTE = 5;
const MAX_MATCHES_PER_IP_PER_MINUTE = 3;
const MAX_MATCHES_PER_SERVER_PER_MINUTE = 20;
const MAX_FACE_SAVE_REQUESTS = 10;
const MAX_CLIENT_CHAT_UPLOADS = 20;
const MAX_PENDING_AUTO_MATCH_JOBS = 10;

const devices = [];
const searchLog = [];
const photos = [];
const chatUploadFileNames = new Map();
const messages = [];
const loginRequestTimes = new Map();
const registerRequestTimes = new Map();
const matchRequestTimes = new Map();
const matchIpRequestTimes = new Map();
const matchApiRequestTimes = [];
const faceSaveRequestTimes = new Map();
const chatUploadRequestTimes = new Map();
const bookingRequestTimes = new Map();
const autoMatchJobs = [];
let autoMatchJobRunning = false;
let nextMessageId = 1;
let lastPhotoTimestamp = 0;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJSON(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function redirect(res, location) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' });
  res.end();
}

async function sendFile(res, filePath, contentType) {
  let data;
  try {
    data = await fs.promises.readFile(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    throw error;
  }

  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(data);
}

function applyCors(req, res) {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (!allowedOrigins.has(origin)) return false;

  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Vary', 'Origin');
  return true;
}

async function readJSON(req, maxBytes = 64 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw new HttpError(413, 'Request body too large');
    chunks.push(chunk);
  }

  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new Error('JSON body must be an object');
    }
    return body;
  } catch {
    throw new HttpError(400, 'Invalid JSON body');
  }
}

function parseCoordinates(latValue, lngValue) {
  if (latValue === null || latValue === undefined || latValue === '' ||
      lngValue === null || lngValue === undefined || lngValue === '') {
    throw new HttpError(400, 'Valid latitude and longitude are required');
  }
  const lat = Number(latValue);
  const lng = Number(lngValue);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 ||
      !Number.isFinite(lng) || lng < -180 || lng > 180) {
    throw new HttpError(400, 'Valid latitude and longitude are required');
  }
  return { lat, lng };
}

function haversineDistance(a, b) {
  const earthRadiusMeters = 6371000;
  const radians = (degrees) => degrees * Math.PI / 180;
  const lat1 = radians(a.lat);
  const lat2 = radians(b.lat);
  const deltaLat = radians(b.lat - a.lat);
  const deltaLng = radians(b.lng - a.lng);
  const h = Math.min(1, Math.max(0, Math.sin(deltaLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLng / 2) ** 2));
  return earthRadiusMeters * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function isValidId(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function toPublicUser(user) {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    spot: user.spot || '',
    phone: user.phone || '',
    bio: user.bio || '',
    verified: user.verified === true || user.verified === 1,
    allowGemini: user.allowGemini === true || user.allow_gemini === 1,
    hourlyRate: Number(user.hourly_rate) || 0,
    acceptBookings: user.accept_bookings === 1 || user.accept_bookings === true,
    hasProfilePhoto: user.has_profile_photo === 1 || user.has_profile_photo === true,
    createdAt: user.created_at,
  };
}

function publicDevice(device) {
  return {
    id: device.userId,
    role: device.role,
    spot: device.spot,
    phone: device.phone,
    bio: device.bio,
    verified: device.verified === true,
    allowGeminiPhotoMatching: device.allowGeminiPhotoMatching === true,
    hourlyRate: Number(device.hourlyRate) || 0,
    acceptBookings: device.acceptBookings === true,
    hasProfilePhoto: device.hasProfilePhoto === true,
    profilePhotoUrl: device.hasProfilePhoto === true ? `/photographer/${device.userId}/photo` : null,
    lat: device.lat,
    lng: device.lng,
    accuracy: device.accuracy,
    online: device.online,
    lastSeen: device.lastSeen,
  };
}

function messageSenderName(message, sender) {
  const isGenericName = (name) =>
    !name ||
    /^(client|student|photographer|device)$/i.test(name) ||
    /^(client|user)\s*#?\d+$/i.test(name);
  const profileName = typeof sender?.spot === 'string' ? sender.spot.trim() : '';
  const storedName = typeof message.senderName === 'string'
    ? message.senderName.trim()
    : '';
  if (!isGenericName(profileName)) return profileName;
  if (!isGenericName(storedName)) return storedName;
  return sender?.role === 'photographer' ? 'Photographer' : 'Client';
}

function photoUnlockedByClient(imageUrl, clientId) {
  const imageMatch = typeof imageUrl === 'string'
    ? imageUrl.match(/^\/uploads\/(photo_[0-9]+\.jpg)$/)
    : null;
  if (!imageMatch) return false;
  const photo = photos.find((candidate) => candidate.fileName === imageMatch[1]);
  return Array.isArray(photo?.unlockedBy) && photo.unlockedBy.includes(clientId);
}

function getDevice(userId) {
  return devices.find((device) => device.userId === userId);
}

async function saveJpegUpload(imageData) {
  await fs.promises.mkdir(UPLOADS_DIR, { recursive: true });
  while (true) {
    const timestamp = Math.max(Date.now(), lastPhotoTimestamp + 1);
    lastPhotoTimestamp = timestamp;
    const fileName = `photo_${timestamp}.jpg`;
    const filePath = path.join(UPLOADS_DIR, fileName);
    try {
      await fs.promises.writeFile(filePath, imageData, { flag: 'wx' });
      return fileName;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
}

function requireSession(req) {
  if (!req.session) throw new HttpError(401, 'Please log in to continue');
  return req.session.user;
}

function requireRole(req, role) {
  const user = requireSession(req);
  if (user.role !== role) throw new HttpError(403, 'You do not have access to this resource');
  return user;
}

function requireAdminToken(req) {
  const expected = process.env.ADMIN_TOKEN;
  const provided = req.headers['x-admin-token'];
  if (!expected) throw new HttpError(503, 'Admin access is not configured');
  if (typeof provided !== 'string') throw new HttpError(401, 'Admin authorization required');
  const expectedBuffer = Buffer.from(expected);
  const providedBuffer = Buffer.from(provided);
  if (expectedBuffer.length !== providedBuffer.length ||
      !crypto.timingSafeEqual(expectedBuffer, providedBuffer)) {
    throw new HttpError(403, 'Invalid admin token');
  }
}

function takeRateLimit(bucket, key, limit, windowMs, now = Date.now()) {
  const recent = (bucket.get(key) || []).filter((time) => now - time < windowMs);
  if (recent.length >= limit) {
    bucket.set(key, recent);
    return false;
  }
  recent.push(now);
  bucket.set(key, recent);
  return true;
}

function requestIp(req) {
  return req.socket.remoteAddress || 'unknown';
}

function reserveGeminiRequest(now = Date.now()) {
  while (matchApiRequestTimes.length &&
      now - matchApiRequestTimes[0] >= MATCH_WINDOW_MS) {
    matchApiRequestTimes.shift();
  }
  if (matchApiRequestTimes.length >= MAX_MATCHES_PER_SERVER_PER_MINUTE) return false;
  matchApiRequestTimes.push(now);
  return true;
}

async function waitForGeminiRequestSlot(client, photographer) {
  while (true) {
    if (db.getReferenceImage(client.id) !== client.reference_image ||
        getDevice(photographer.userId)?.allowGeminiPhotoMatching !== true) {
      return false;
    }
    if (reserveGeminiRequest()) return true;
    const oldestRequest = matchApiRequestTimes[0];
    const waitMs = oldestRequest
      ? Math.max(50, MATCH_WINDOW_MS - (Date.now() - oldestRequest) + 10)
      : 50;
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
}

function decodeReferenceImage(dataUrl) {
  if (typeof dataUrl !== 'string') throw new HttpError(400, 'referenceImage must be a Base64 image');
  const match = dataUrl.match(/^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match || match[1].length % 4 === 1) {
    throw new HttpError(400, 'referenceImage must be a valid JPEG, PNG, or WebP data URL');
  }
  const image = Buffer.from(match[1], 'base64');
  if (image.length === 0 || image.length > 3 * 1024 * 1024) {
    throw new HttpError(413, 'The prepared reference image must be 3 MB or smaller');
  }
  return image;
}

async function normalizeMatchImage(image) {
  return sharp(image, { limitInputPixels: 40000000 })
    .rotate()
    .resize({ width: 768, height: 768, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 72 })
    .toBuffer();
}

function geminiModel(options = {}) {
  const baseUrl = process.env.GEMINI_API_BASE_URL;
  const ai = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
  // Per-model request options are the only ones the SDK honours for the base URL.
  return ai.getGenerativeModel(
    { model: 'gemini-2.5-flash', ...options },
    baseUrl ? { baseUrl: baseUrl.replace(/\/+$/, '') } : {},
  );
}

function parseImageDataUrl(referenceImage) {
  const match = typeof referenceImage === 'string'
    ? referenceImage.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/)
    : null;
  if (!match || match[2].length % 4 === 1) return null;
  const data = Buffer.from(match[2], 'base64');
  if (data.length === 0) return null;
  return { mimeType: `image/${match[1]}`, data };
}

function todayIsoDate(now = new Date()) {
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

function publicBooking(row) {
  return {
    id: row.id,
    clientId: row.client_id,
    photographerId: row.photographer_id,
    date: row.event_date,
    time: row.event_time,
    details: row.details,
    status: row.status,
    createdAt: row.created_at,
  };
}

function pushMessage(fields) {
  const message = { id: nextMessageId++, ...fields, time: Date.now() };
  messages.push(message);
  if (messages.length > 5000) messages.splice(0, messages.length - 5000);
  return message;
}

// Profile photos are stored as a small square JPEG data URL in the users table.
async function normalizeProfilePhoto(dataUrl) {
  const match = typeof dataUrl === 'string'
    ? dataUrl.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/)
    : null;
  if (!match || match[2].length % 4 === 1) {
    throw new HttpError(400, 'profilePhoto must be a valid JPEG, PNG, or WebP data URL');
  }
  const image = Buffer.from(match[2], 'base64');
  if (image.length === 0 || image.length > 3 * 1024 * 1024) {
    throw new HttpError(413, 'The profile photo must be 3 MB or smaller');
  }
  let prepared;
  try {
    prepared = await sharp(image, { limitInputPixels: 40000000 })
      .rotate()
      .resize({ width: 320, height: 320, fit: 'cover' })
      .jpeg({ quality: 78 })
      .toBuffer();
  } catch {
    throw new HttpError(400, 'The profile photo could not be decoded');
  }
  return `data:image/jpeg;base64,${prepared.toString('base64')}`;
}

// Reference images are stored as small JPEG data URLs so the users table stays compact.
async function normalizeReferenceImage(dataUrl) {
  const image = decodeReferenceImage(dataUrl);
  let prepared;
  try {
    prepared = await sharp(image, { limitInputPixels: 40000000 })
      .rotate()
      .resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 72 })
      .toBuffer();
  } catch {
    throw new HttpError(400, 'The reference image could not be decoded');
  }
  return `data:image/jpeg;base64,${prepared.toString('base64')}`;
}

function isYesAnswer(text) {
  const answer = typeof text === 'string' ? text.trim().toUpperCase() : '';
  return /^(YES|YES[.!])$/.test(answer);
}

function createAiMatchMessage(photo, photographer, client) {
  const imageUrl = `/uploads/${photo.fileName}`;
  const duplicate = messages.some((message) =>
    message.aiMatch === true &&
    message.toId === client.id &&
    message.imageUrl === imageUrl);
  if (duplicate) return null;

  const senderName = photographer.spot || photographer.username || 'Photographer';
  const message = {
    id: nextMessageId++,
    fromId: photographer.userId,
    senderName,
    fromName: senderName,
    toId: client.id,
    toName: client.spot || client.username,
    text: AI_MATCH_TEXT,
    imageUrl,
    locked: true,
    aiMatch: true,
    time: Date.now(),
  };
  messages.push(message);
  if (messages.length > 5000) messages.splice(0, messages.length - 5000);
  return message;
}

async function runReferenceImageAutoMatch(photo, photographer, clients) {
  if (clients.length === 0 || !process.env.GEMINI_API_KEY) return;
  let photoJpeg;
  try {
    const image = await fs.promises.readFile(path.join(UPLOADS_DIR, photo.fileName));
    photoJpeg = await normalizeMatchImage(image);
  } catch (error) {
    console.error('[AUTO-MATCH] Could not prepare the uploaded photo:', error);
    return;
  }

  const model = geminiModel();
  let matched = 0;
  for (const client of clients) {
    const activePhotographer = getDevice(photographer.userId);
    if (!activePhotographer || activePhotographer.allowGeminiPhotoMatching !== true) {
      console.info(`[AUTO-MATCH] Stopped ${photo.fileName}: photographer matching permission is off.`);
      break;
    }
    if (db.getReferenceImage(client.id) !== client.reference_image) continue;
    const referenceImage = parseImageDataUrl(client.reference_image);
    if (!referenceImage) {
      console.error(`[AUTO-MATCH] Skipping invalid saved reference image for client ${client.id}.`);
      continue;
    }
    if (!(await waitForGeminiRequestSlot(client, photographer))) continue;
    try {
      const generated = await model.generateContent([
        { text: AUTO_MATCH_PROMPT },
        { inlineData: { mimeType: referenceImage.mimeType, data: referenceImage.data.toString('base64') } },
        { inlineData: { mimeType: 'image/jpeg', data: photoJpeg.toString('base64') } },
      ]);
      if (isYesAnswer(generated.response.text()) &&
          db.getReferenceImage(client.id) === client.reference_image &&
          getDevice(photographer.userId)?.allowGeminiPhotoMatching === true) {
        if (createAiMatchMessage(photo, photographer, client)) matched += 1;
      }
    } catch (error) {
      console.error(`[AUTO-MATCH] Gemini check failed for client ${client.id}:`, error);
    }
  }
  if (matched > 0) {
    console.info(`[AUTO-MATCH] ${photo.fileName} matched ${matched} client(s).`);
  }
}

function enqueueAutoMatch(photo, photographer, clients) {
  if (autoMatchJobs.length >= MAX_PENDING_AUTO_MATCH_JOBS) return false;
  autoMatchJobs.push({ photo, photographer, clients });
  if (!autoMatchJobRunning) void processAutoMatchQueue();
  return true;
}

async function processAutoMatchQueue() {
  if (autoMatchJobRunning) return;
  autoMatchJobRunning = true;
  try {
    while (autoMatchJobs.length > 0) {
      const job = autoMatchJobs.shift();
      try {
        await runReferenceImageAutoMatch(job.photo, job.photographer, job.clients);
      } catch (error) {
        console.error('[AUTO-MATCH] Auto-match run failed:', error);
      }
    }
  } finally {
    autoMatchJobRunning = false;
    if (autoMatchJobs.length > 0) void processAutoMatchQueue();
  }
}

function parseGeminiMatches(text, allowedNames) {
  let result;
  try {
    result = JSON.parse(text);
  } catch {
    throw new HttpError(502, 'Gemini returned an unreadable match result');
  }
  const names = Array.isArray(result) ? result : result?.matches;
  if (!Array.isArray(names) || names.some((name) => typeof name !== 'string')) {
    throw new HttpError(502, 'Gemini returned an invalid match result');
  }
  return names.filter((name) => allowedNames.has(name));
}

function createSession(res, user, remember) {
  const id = newSessionId();
  const ttl = sessionTtl(remember);
  db.insertSession({ id, user_id: user.id, expires_at: Date.now() + ttl });
  setSessionCookie(res, id, ttl, remember);
}

function cleanupExpiredSessions() {
  try {
    const count = db.deleteExpiredSessions(Date.now());
    if (count > 0) console.info(`[AUTH] Removed ${count} expired session(s).`);
  } catch (error) {
    console.error('[AUTH] Could not clean expired sessions:', error);
  }
}

function cleanupRateLimitBuckets() {
  const now = Date.now();
  for (const [bucket, windowMs] of [
    [loginRequestTimes, RATE_WINDOW_MS],
    [registerRequestTimes, RATE_WINDOW_MS],
    [matchRequestTimes, MATCH_WINDOW_MS],
    [matchIpRequestTimes, MATCH_WINDOW_MS],
    [faceSaveRequestTimes, RATE_WINDOW_MS],
    [chatUploadRequestTimes, RATE_WINDOW_MS],
  ]) {
    for (const [key, timestamps] of bucket) {
      const recent = timestamps.filter((time) => now - time < windowMs);
      if (recent.length) bucket.set(key, recent);
      else bucket.delete(key);
    }
  }
  while (matchApiRequestTimes.length &&
      now - matchApiRequestTimes[0] >= MATCH_WINDOW_MS) {
    matchApiRequestTimes.shift();
  }
}

async function handleRequest(req, res) {
  const requestUrl = new URL(req.url, 'http://localhost');
  const pathname = requestUrl.pathname;
  const query = requestUrl.searchParams;
  const sessionId = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  req.session = sessionId ? db.findSession(sessionId) : null;
  if (sessionId && !req.session) clearSessionCookie(res);

  if (!applyCors(req, res)) {
    throw new HttpError(403, 'Origin is not allowed.');
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Token',
      'Access-Control-Allow-Credentials': 'true',
      'Vary': 'Origin',
    });
    res.end();
    return;
  }

  if (req.method === 'GET') {
    if (pathname.startsWith('/assets/')) {
      let requestedAsset;
      try {
        requestedAsset = decodeURIComponent(pathname.slice('/assets/'.length));
      } catch {
        throw new HttpError(400, 'Invalid asset path.');
      }
      const assetPath = path.resolve(REACT_ASSET_DIR, requestedAsset);
      if (!assetPath.startsWith(`${REACT_ASSET_DIR}${path.sep}`)) {
        throw new HttpError(404, 'Not found');
      }
      const assetTypes = {
        '.css': 'text/css; charset=utf-8',
        '.js': 'text/javascript; charset=utf-8',
        '.svg': 'image/svg+xml',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.webp': 'image/webp',
      };
      await sendFile(res, assetPath, assetTypes[path.extname(assetPath).toLowerCase()] || 'application/octet-stream');
      return;
    }
    if (['/', '/index.html', '/login', '/register', '/role-select', '/home', '/client', '/photographer'].includes(pathname)) {
      await sendFile(res, path.join(REACT_DIST_DIR, 'index.html'), 'text/html; charset=utf-8');
      return;
    }
    if (pathname === '/style.css') {
      await sendFile(res, path.join(__dirname, 'style.css'), 'text/css; charset=utf-8');
      return;
    }
    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (pathname === '/admin') {
      if (!process.env.ADMIN_TOKEN) throw new HttpError(503, 'Admin access is not configured');
      await sendFile(res, path.join(__dirname, 'admin.html'), 'text/html; charset=utf-8');
      return;
    }
    if (pathname === '/api/me' || pathname === '/api/session') {
      if (!req.session) {
        const status = pathname === '/api/session' ? 401 : 200;
        sendJSON(res, status, { authenticated: false, user: null });
        return;
      }
      sendJSON(res, 200, {
        authenticated: true,
        user: {
          ...toPublicUser(req.session.user),
          hasReferenceImage: db.getReferenceImage(req.session.user.id) !== '',
          hasFaceId: db.getReferenceImage(req.session.user.id) !== '',
        },
      });
      return;
    }

    if (pathname === '/devices') {
      requireAdminToken(req);
      sendJSON(res, 200, { devices: devices.map(publicDevice), searchLog });
      return;
    }
    if (pathname === '/admin/messages') {
      requireAdminToken(req);
      const recentMessages = messages.slice(-50).map((message) => {
        const sender = getDevice(message.fromId);
        const recipient = getDevice(message.toId);
        return {
          fromName: message.senderName || sender?.spot || sender?.username || 'User',
          senderName: message.senderName || sender?.spot || sender?.username || 'User',
          fromRole: sender?.role || 'user',
          toName: recipient?.spot || recipient?.username || 'User',
          toRole: recipient?.role || 'user',
          text: message.text,
          time: message.time,
        };
      });
      sendJSON(res, 200, { messages: recentMessages });
      return;
    }

    if (pathname === '/active-photographers') {
      requireRole(req, 'client');
      const now = Date.now();
      devices.forEach((device) => {
        if (device.role === 'photographer' && device.online === true &&
            now - device.lastSeen > 5 * 60 * 1000) {
          device.online = false;
        }
      });
      const activePhotographers = devices
        .filter((device) =>
          device.role === 'photographer' &&
          device.online === true &&
          Number.isFinite(device.lat) &&
          Number.isFinite(device.lng))
        .map(({ userId, spot, lat, lng, accuracy, acceptBookings }) => ({
          id: userId,
          spot,
          lat,
          lng,
          accuracy: Number.isFinite(accuracy) ? accuracy : null,
          acceptBookings: acceptBookings === true,
        }));
      sendJSON(res, 200, activePhotographers);
      return;
    }

    if (pathname === '/photos') {
      const user = requireSession(req);
      sendJSON(res, 200, {
        photos: photos.map((photo) => ({
          fileName: photo.fileName,
          spot: photo.spot,
          lat: photo.lat,
          lng: photo.lng,
          photographerId: photo.photographerId,
          allowGeminiPhotoMatching:
            getDevice(photo.photographerId)?.allowGeminiPhotoMatching === true,
          time: photo.time,
          locked: !photoUnlockedByClient(`/uploads/${photo.fileName}`, user.id),
        })),
      });
      return;
    }

    if (pathname === '/messages') {
      const user = requireSession(req);
      if (user.role === 'photographer') {
        const photographerId = user.id;
        const clientIds = new Set(messages
          .filter((message) => message.toId === photographerId)
          .map((message) => message.fromId));
        const inbox = messages
          .filter((message) =>
            (message.toId === photographerId && clientIds.has(message.fromId)) ||
            (message.fromId === photographerId && clientIds.has(message.toId)))
          .slice(-500)
          .map((message) => ({
            ...message,
            imageUrl: message.imageUrl || null,
            locked: message.locked === true,
            senderName: messageSenderName(message, getDevice(message.fromId)),
          }));
        sendJSON(res, 200, { messages: inbox });
        return;
      }

      if (!query.has('theirId') && !query.has('photographerId')) {
        const conversations = new Map();
        messages.forEach((message) => {
          if (message.fromId !== user.id && message.toId !== user.id) return;
          const photographerId = message.fromId === user.id ? message.toId : message.fromId;
          const photographer = db.findById(photographerId);
          if (!photographer || photographer.role !== 'photographer') return;
          const current = conversations.get(photographerId);
          if (!current || Number(message.id) > Number(current.lastMessage.id)) {
            const photographerDevice = getDevice(photographerId);
            conversations.set(photographerId, {
              photographerId,
              photographerName: messageSenderName(
                { fromId: photographerId },
                photographerDevice || photographer
              ),
              lastMessage: {
                id: message.id,
                fromId: message.fromId,
                toId: message.toId,
                text: message.text,
                imageUrl: message.imageUrl || null,
                time: message.time,
                senderName: messageSenderName(message, getDevice(message.fromId)),
              },
            });
          }
        });
        sendJSON(res, 200, {
          conversations: [...conversations.values()]
            .sort((left, right) => Number(right.lastMessage.time) - Number(left.lastMessage.time)),
        });
        return;
      }

      const theirId = Number(query.get('theirId') || query.get('photographerId'));
      if (!isValidId(theirId) || theirId === user.id) {
        throw new HttpError(400, 'A valid conversation participant is required');
      }
      const recipient = db.findById(theirId);
      if (!recipient || recipient.role !== 'photographer') {
        throw new HttpError(404, 'Photographer not found');
      }
      const conversation = messages
        .filter((message) =>
          (message.fromId === user.id && message.toId === theirId) ||
          (message.fromId === theirId && message.toId === user.id))
        .slice(-200)
        .map((message) => ({
          ...message,
          imageUrl: message.imageUrl || null,
          locked: message.locked === true &&
            !photoUnlockedByClient(message.imageUrl, user.id),
          senderName: messageSenderName(message, getDevice(message.fromId)),
        }));
      sendJSON(res, 200, { messages: conversation });
      return;
    }

    if (pathname === '/ai-matches') {
      const client = requireRole(req, 'client');
      const matches = messages
        .filter((message) =>
          message.aiMatch === true &&
          message.toId === client.id &&
          typeof message.imageUrl === 'string')
        .slice(-50)
        .map((message) => ({
          id: message.id,
          photographerId: message.fromId,
          photographerName: messageSenderName(message, getDevice(message.fromId)),
          imageUrl: message.imageUrl,
          locked: message.locked === true &&
            !photoUnlockedByClient(message.imageUrl, client.id),
          text: message.text,
          time: message.time,
        }));
      sendJSON(res, 200, { matches });
      return;
    }

    const photographerProfileMatch = pathname.match(/^\/photographer\/([0-9]+)\/profile$/);
    if (photographerProfileMatch) {
      requireSession(req);
      const photographerId = Number(photographerProfileMatch[1]);
      if (!isValidId(photographerId)) {
        throw new HttpError(400, 'A valid photographerId is required');
      }
      const photographerUser = db.findById(photographerId);
      if (!photographerUser || photographerUser.role !== 'photographer') {
        throw new HttpError(404, 'Photographer not found');
      }
      const device = getDevice(photographerId);
      sendJSON(res, 200, {
        photographer: {
          id: photographerUser.id,
          username: photographerUser.username,
          spot: photographerUser.spot || photographerUser.username,
          bio: photographerUser.bio || '',
          verified: photographerUser.verified === 1,
          hourlyRate: Number(photographerUser.hourly_rate) || 0,
          acceptBookings: photographerUser.accept_bookings === 1,
          hasProfilePhoto: photographerUser.has_profile_photo === 1,
          profilePhotoUrl: photographerUser.has_profile_photo === 1
            ? `/photographer/${photographerUser.id}/photo`
            : null,
          online: device ? device.online === true : false,
          phone: photographerUser.phone || '',
        },
      });
      return;
    }

    const photographerPhotoMatch = pathname.match(/^\/photographer\/([0-9]+)\/photo$/);
    if (photographerPhotoMatch) {
      requireSession(req);
      const photographerId = Number(photographerPhotoMatch[1]);
      const photo = isValidId(photographerId) ? db.getProfilePhoto(photographerId) : '';
      const parsed = parseImageDataUrl(photo);
      if (!parsed) throw new HttpError(404, 'Profile photo not found');
      res.writeHead(200, {
        'Content-Type': parsed.mimeType,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(parsed.data);
      return;
    }

    if (pathname === '/bookings') {
      const user = requireSession(req);
      const bookings = user.role === 'photographer'
        ? db.listBookingsForPhotographer(user.id).map((row) => ({
            ...publicBooking(row),
            clientName: row.client_spot || row.client_username || 'Client',
          }))
        : db.listBookingsForClient(user.id).map((row) => ({
            ...publicBooking(row),
            photographerName: row.photographer_spot || row.photographer_username || 'Photographer',
          }));
      sendJSON(res, 200, { bookings });
      return;
    }

    const photographerMatch = pathname.match(/^\/photographer\/([0-9]+)$/);
    if (photographerMatch) {
      requireRole(req, 'client');
      const photographerId = Number(photographerMatch[1]);
      const photographer = getDevice(photographerId);
      if (!photographer || photographer.role !== 'photographer' || !photographer.online) {
        throw new HttpError(404, 'Online photographer not found');
      }
      sendJSON(res, 200, {
        photographer: {
          id: photographer.userId,
          spot: photographer.spot,
          bio: photographer.bio || '',
          verified: photographer.verified === true,
          allowGeminiPhotoMatching: photographer.allowGeminiPhotoMatching === true,
          lat: photographer.lat,
          lng: photographer.lng,
          online: photographer.online,
        },
      });
      return;
    }

    if (pathname.startsWith('/uploads/')) {
      if (!req.session) {
        throw new HttpError(403, 'Please log in to view uploaded photos');
      }
      const user = requireSession(req);
      const fileName = pathname.slice('/uploads/'.length);
      if (!/^photo_[0-9]+\.jpg$/.test(fileName)) {
        throw new HttpError(404, 'Photo not found');
      }
      const photo = photos.find((candidate) => candidate.fileName === fileName);
      const chatOwnerId = chatUploadFileNames.get(fileName);
      const imageUrl = `/uploads/${fileName}`;
      const relatedChat = messages.some((message) =>
        message.imageUrl === imageUrl &&
        (message.fromId === user.id || message.toId === user.id));
      if (!photo && chatOwnerId !== user.id && !relatedChat) {
        throw new HttpError(404, 'Photo not found');
      }

      const isPhotographerOwner = photo &&
        user.role === 'photographer' && photo.photographerId === user.id;
      const isClientUnlocked = photo &&
        user.role === 'client' && photoUnlockedByClient(imageUrl, user.id);
      const isChatUploadOwner = chatOwnerId === user.id;
      if (photo && !isPhotographerOwner && !isClientUnlocked) {
        const image = await fs.promises.readFile(path.join(UPLOADS_DIR, fileName));
        const preview = await sharp(image).blur(20).jpeg({ quality: 72 }).toBuffer();
        res.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(preview);
        return;
      }
      if (!photo && !isChatUploadOwner && !relatedChat) {
        throw new HttpError(404, 'Photo not found');
      }
      await sendFile(res, path.join(UPLOADS_DIR, fileName), 'image/jpeg');
      return;
    }

    if (pathname === '/find-expanding') {
      requireRole(req, 'client');
      const { lat, lng } = parseCoordinates(query.get('lat'), query.get('lng'));
      const start = query.has('start') ? Number(query.get('start')) : 50;
      const max = query.has('max') ? Number(query.get('max')) : 5000;
      if (!Number.isFinite(start) || start <= 0 ||
          !Number.isFinite(max) || max <= 0 || start > max || max > 1000000) {
        throw new HttpError(400, 'start and max must be positive radii, with start no greater than max');
      }

      const attempts = [];
      let radius = start;
      let found = [];
      while (true) {
        const nearby = devices
          .filter((device) => device.role === 'photographer' && device.online)
          .map((device) => ({
            id: device.userId,
            spot: device.spot,
            bio: device.bio || '',
            verified: device.verified === true,
            allowGeminiPhotoMatching: device.allowGeminiPhotoMatching === true,
            hourlyRate: Number(device.hourlyRate) || 0,
            acceptBookings: device.acceptBookings === true,
            hasProfilePhoto: device.hasProfilePhoto === true,
            lat: device.lat,
            lng: device.lng,
            exactDistance: haversineDistance({ lat, lng }, device),
          }))
          .filter((photographer) => photographer.exactDistance <= radius)
          .sort((a, b) => a.exactDistance - b.exactDistance)
          .map(({ exactDistance, ...photographer }) => ({
            ...photographer,
            distance: Math.round(exactDistance),
          }));
        attempts.push({ radius, count: nearby.length });
        if (nearby.length > 0) {
          found = nearby;
          break;
        }
        if (radius >= max) break;
        radius = Math.min(radius * 2, max);
      }

      const result = {
        found: found.length > 0,
        radiusUsed: found.length > 0 ? radius : null,
        photographers: found,
        attempts,
      };
      searchLog.unshift({
        time: new Date().toLocaleTimeString(),
        from: { lat, lng },
        ...result,
      });
      if (searchLog.length > 100) searchLog.length = 100;
      sendJSON(res, 200, result);
      return;
    }
  }

  if (req.method === 'POST' && pathname === '/register') {
    const ip = requestIp(req);
    if (!takeRateLimit(registerRequestTimes, ip, MAX_REGISTER_REQUESTS, RATE_WINDOW_MS)) {
      throw new HttpError(429, 'Too many registration attempts. Try again later.');
    }
    const body = await readJSON(req);
    const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
    const password = body.password;
    const role = body.role;
    const spot = typeof body.spot === 'string' ? body.spot.trim().slice(0, 120) : '';
    const phone = typeof body.phone === 'string' ? body.phone.trim().slice(0, 40) : '';
    if (!/^[a-z0-9_.-]{3,32}$/.test(username)) {
      throw new HttpError(400, 'Username must be 3–32 lowercase letters, numbers, dots, underscores, or hyphens.');
    }
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
      throw new HttpError(400, 'Password must be between 8 and 128 characters.');
    }
    if (role !== 'photographer' && role !== 'client') {
      throw new HttpError(400, 'Choose Photographer or Client.');
    }
    try {
      const passwordHash = await hashPassword(password);
      const userId = db.insertUser({
        username,
        password_hash: passwordHash,
        role,
        spot: spot || username,
        phone,
      });
      const user = db.findById(Number(userId));
      createSession(res, user, false);
      sendJSON(res, 201, {
        ok: true,
        redirect: '/home',
      });
    } catch (error) {
      if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
        throw new HttpError(409, 'That username is already taken.');
      }
      throw error;
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/login') {
    const ip = requestIp(req);
    if (!takeRateLimit(loginRequestTimes, ip, MAX_LOGIN_REQUESTS, RATE_WINDOW_MS)) {
      throw new HttpError(429, 'Too many login attempts. Try again later.');
    }
    const body = await readJSON(req);
    const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
    const password = body.password;
    if (typeof password !== 'string' || password.length > 128) {
      throw new HttpError(400, 'Invalid username or password.');
    }
    if (body.remember !== undefined && typeof body.remember !== 'boolean') {
      throw new HttpError(400, 'remember must be a boolean');
    }
    const user = db.findByUsername(username);
    if (!user || !(await verifyPassword(password, user.password_hash))) {
      throw new HttpError(401, 'Invalid username or password.');
    }
    createSession(res, user, body.remember === true);
    sendJSON(res, 200, {
      ok: true,
      redirect: '/home',
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/logout') {
    if (req.session) db.deleteSession(req.session.id);
    const user = req.session?.user;
    if (user && user.role === 'photographer') {
      const device = getDevice(user.id);
      if (device) {
        device.online = false;
        device.lastSeen = Date.now();
      }
    }
    clearSessionCookie(res);
    sendJSON(res, 200, { ok: true, redirect: '/' });
    return;
  }

  if (req.method === 'POST') {
    const user = requireSession(req);
    if (pathname === '/device') {
      const body = await readJSON(req, MAX_PROFILE_PHOTO_BYTES);
      if (typeof body.online !== 'boolean') {
        throw new HttpError(400, 'online must be a boolean');
      }
      if (user.role !== 'photographer' && body.online) {
        throw new HttpError(403, 'Only photographers can go online');
      }
      for (const field of ['spot', 'phone', 'bio']) {
        if (body[field] !== undefined && typeof body[field] !== 'string') {
          throw new HttpError(400, `${field} must be a string`);
        }
      }
      const spot = typeof body.spot === 'string' ? body.spot.trim().slice(0, 120) : '';
      const phone = typeof body.phone === 'string' ? body.phone.trim().slice(0, 40) : '';
      const bio = typeof body.bio === 'string' ? body.bio.trim().slice(0, 500) : '';
      if (body.allowGeminiPhotoMatching !== undefined &&
          typeof body.allowGeminiPhotoMatching !== 'boolean') {
        throw new HttpError(400, 'allowGeminiPhotoMatching must be a boolean');
      }
      if (body.accuracy !== undefined &&
          (typeof body.accuracy !== 'number' || !Number.isFinite(body.accuracy) ||
           body.accuracy < 0 || body.accuracy > 10000)) {
        throw new HttpError(400, 'accuracy must be a number between 0 and 10000 meters');
      }
      const coordinates = body.online
        ? parseCoordinates(body.lat, body.lng)
        : null;
      const isPhotographer = user.role === 'photographer';
      if (body.hourlyRate !== undefined &&
          (typeof body.hourlyRate !== 'number' || !Number.isInteger(body.hourlyRate) ||
           body.hourlyRate < 0 || body.hourlyRate > 100000)) {
        throw new HttpError(400, 'hourlyRate must be a whole number between 0 and 100000');
      }
      if (body.acceptBookings !== undefined && typeof body.acceptBookings !== 'boolean') {
        throw new HttpError(400, 'acceptBookings must be a boolean');
      }
      let profilePhoto = null;
      if (body.profilePhoto !== undefined) {
        if (!isPhotographer) {
          throw new HttpError(403, 'Only photographers can set a profile photo');
        }
        profilePhoto = await normalizeProfilePhoto(body.profilePhoto);
      }
      const allowGemini = isPhotographer && body.allowGeminiPhotoMatching === true;
      const profile = {
        id: user.id,
        spot: spot || user.username,
        phone,
        bio: isPhotographer ? bio : '',
        allow_gemini: allowGemini ? 1 : 0,
        hourly_rate: isPhotographer && Number.isInteger(body.hourlyRate)
          ? body.hourlyRate
          : Number(user.hourly_rate) || 0,
        accept_bookings: isPhotographer && typeof body.acceptBookings === 'boolean'
          ? (body.acceptBookings ? 1 : 0)
          : (user.accept_bookings === 1 ? 1 : 0),
      };
      db.updateProfile(profile);
      if (profilePhoto !== null) db.setProfilePhoto(user.id, profilePhoto);
      const updatedUser = db.findById(user.id);
      let device = getDevice(user.id);
      if (!device) {
        device = {
          userId: user.id,
          username: updatedUser.username,
          role: updatedUser.role,
          spot: updatedUser.spot,
          phone: updatedUser.phone,
          bio: updatedUser.bio,
          verified: updatedUser.verified === 1,
          allowGeminiPhotoMatching: updatedUser.allow_gemini === 1,
          hourlyRate: Number(updatedUser.hourly_rate) || 0,
          acceptBookings: updatedUser.accept_bookings === 1,
          hasProfilePhoto: updatedUser.has_profile_photo === 1,
          lat: coordinates ? coordinates.lat : null,
          lng: coordinates ? coordinates.lng : null,
          accuracy: coordinates && body.accuracy !== undefined ? body.accuracy : null,
          online: false,
          lastSeen: Date.now(),
        };
        devices.push(device);
      } else {
        device.username = updatedUser.username;
        device.role = updatedUser.role;
        device.spot = updatedUser.spot;
        device.phone = updatedUser.phone;
        device.bio = updatedUser.bio;
        device.verified = updatedUser.verified === 1;
        device.allowGeminiPhotoMatching = updatedUser.allow_gemini === 1;
        device.hourlyRate = Number(updatedUser.hourly_rate) || 0;
        device.acceptBookings = updatedUser.accept_bookings === 1;
        device.hasProfilePhoto = updatedUser.has_profile_photo === 1;
        if (coordinates) {
          device.lat = coordinates.lat;
          device.lng = coordinates.lng;
          if (body.accuracy !== undefined) device.accuracy = body.accuracy;
        }
      }
      device.online = user.role === 'photographer' && body.online;
      device.lastSeen = Date.now();
      sendJSON(res, 200, { ok: true, id: user.id, device: publicDevice(device) });
      return;
    }

    if (pathname === '/save-face') {
      const client = requireRole(req, 'client');
      if (!takeRateLimit(faceSaveRequestTimes, client.id, MAX_FACE_SAVE_REQUESTS, RATE_WINDOW_MS)) {
        throw new HttpError(429, 'Too many reference image updates. Please try again later.');
      }
      const body = await readJSON(req, MAX_REFERENCE_IMAGE_BYTES);
      if (body.consent !== true) {
        throw new HttpError(400, 'Consent is required before saving a reference image');
      }
      const referenceImage = await normalizeReferenceImage(
        body.referenceImage === undefined ? body.faceId : body.referenceImage
      );
      db.setReferenceImage(client.id, referenceImage);
      sendJSON(res, 200, {
        ok: true,
        hasReferenceImage: true,
        hasFaceId: true,
      });
      return;
    }

    if (pathname === '/remove-face') {
      const client = requireRole(req, 'client');
      db.setReferenceImage(client.id, '');
      sendJSON(res, 200, {
        ok: true,
        hasReferenceImage: false,
        hasFaceId: false,
      });
      return;
    }

    if (pathname === '/chat-upload') {
      const client = requireRole(req, 'client');
      if (!takeRateLimit(
        chatUploadRequestTimes,
        client.id,
        MAX_CLIENT_CHAT_UPLOADS,
        RATE_WINDOW_MS
      )) {
        throw new HttpError(429, 'Too many photo uploads. Please try again later.');
      }
      const body = await readJSON(req, MAX_JSON_BYTES);
      if (typeof body.image !== 'string') throw new HttpError(400, 'image is required');
      const match = body.image.match(/^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/);
      if (!match || match[1].length % 4 === 1) {
        throw new HttpError(400, 'A Base64 JPEG image is required');
      }
      const imageData = Buffer.from(match[1], 'base64');
      const validJpeg = imageData.length >= 4 &&
        imageData[0] === 0xff && imageData[1] === 0xd8 &&
        imageData[imageData.length - 2] === 0xff &&
        imageData[imageData.length - 1] === 0xd9;
      if (!validJpeg) throw new HttpError(400, 'Image data is not a valid JPEG');
      if (imageData.length > MAX_IMAGE_BYTES) {
        throw new HttpError(413, 'Image must be 50 MB or smaller');
      }

      const fileName = await saveJpegUpload(imageData);
      if (chatUploadFileNames.size >= 5000) {
        const oldestFileName = chatUploadFileNames.keys().next().value;
        if (oldestFileName !== undefined) chatUploadFileNames.delete(oldestFileName);
      }
      chatUploadFileNames.set(fileName, client.id);
      sendJSON(res, 201, { ok: true, imageUrl: `/uploads/${fileName}` });
      return;
    }

    if (pathname === '/upload') {
      requireRole(req, 'photographer');
      const body = await readJSON(req, MAX_JSON_BYTES);
      const photographer = getDevice(user.id);
      if (!photographer || !photographer.online) {
        throw new HttpError(400, 'Go online before uploading photos.');
      }
      if (typeof body.image !== 'string') throw new HttpError(400, 'image is required');
      const match = body.image.match(/^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/);
      if (!match || match[1].length % 4 === 1) {
        throw new HttpError(400, 'A Base64 JPEG image is required');
      }
      const imageData = Buffer.from(match[1], 'base64');
      const validJpeg = imageData.length >= 4 &&
        imageData[0] === 0xff && imageData[1] === 0xd8 &&
        imageData[imageData.length - 2] === 0xff &&
        imageData[imageData.length - 1] === 0xd9;
      if (!validJpeg) throw new HttpError(400, 'Image data is not a valid JPEG');
      if (imageData.length > MAX_IMAGE_BYTES) {
        throw new HttpError(413, 'Image must be 50 MB or smaller');
      }

      const fileName = await saveJpegUpload(imageData);

      const photo = {
        fileName,
        spot: photographer.spot,
        lat: photographer.lat,
        lng: photographer.lng,
        photographerId: user.id,
        time: Date.now(),
        unlockedBy: [],
      };
      photos.push(photo);

      const referenceImageClients =
        db.listClientsWithReferenceImage(MAX_AUTO_MATCH_CLIENTS + 1);
      const hasMoreReferenceImageClients =
        referenceImageClients.length > MAX_AUTO_MATCH_CLIENTS;
      const eligibleReferenceImageClients =
        referenceImageClients.slice(0, MAX_AUTO_MATCH_CLIENTS);
      let autoMatchSkipped = null;
      if (referenceImageClients.length > 0) {
        if (photographer.allowGeminiPhotoMatching !== true) {
          autoMatchSkipped = 'Enable Gemini photo matching in your profile to auto-match new uploads.';
        } else if (!process.env.GEMINI_API_KEY) {
          autoMatchSkipped = 'Gemini photo matching is not configured on the server.';
        } else if (hasMoreReferenceImageClients) {
          autoMatchSkipped = `Only the first ${MAX_AUTO_MATCH_CLIENTS} opted-in clients are checked per upload.`;
        }
      }
      const autoMatchClients = autoMatchSkipped && !hasMoreReferenceImageClients
        ? []
        : eligibleReferenceImageClients;
      let queued = 0;
      if (autoMatchClients.length > 0) {
        if (photographer.allowGeminiPhotoMatching !== true) {
          autoMatchSkipped = 'Enable Gemini photo matching in your profile to auto-match new uploads.';
        } else if (!process.env.GEMINI_API_KEY) {
          autoMatchSkipped = 'Gemini photo matching is not configured on the server.';
        } else if (enqueueAutoMatch(photo, photographer, autoMatchClients)) {
          queued = autoMatchClients.length;
        } else {
          autoMatchSkipped = 'Automatic matching is busy. This photo was not queued for matching.';
        }
      }
      sendJSON(res, 201, {
        ok: true,
        photo,
        autoMatch: {
          referenceImageClients: Math.min(referenceImageClients.length, MAX_AUTO_MATCH_CLIENTS),
          faceIdClients: Math.min(referenceImageClients.length, MAX_AUTO_MATCH_CLIENTS),
          queued,
          skipped: autoMatchSkipped,
        },
      });
      return;
    }

    if (pathname === '/match-photo') {
      requireRole(req, 'client');
      const body = await readJSON(req, 5 * 1024 * 1024);
      const photographerId = Number(body.photographerId);
      if (body.consent !== true) throw new HttpError(400, 'Consent is required before matching photos');
      const clientId = user.id;
      const client = getDevice(clientId);
      const photographer = getDevice(photographerId);
      if (!client) throw new HttpError(400, 'Save your client profile before matching photos');
      if (body.useSavedReference !== undefined && typeof body.useSavedReference !== 'boolean') {
        throw new HttpError(400, 'useSavedReference must be a boolean');
      }
      if (!isValidId(photographerId) || !photographer ||
          photographer.role !== 'photographer') {
        throw new HttpError(400, 'A valid photographerId is required');
      }
      if (photographer.allowGeminiPhotoMatching !== true) {
        throw new HttpError(403, 'This photographer has not enabled Gemini photo matching');
      }

      let referenceImageData = body.referenceImage === undefined ? body.selfie : body.referenceImage;
      if (body.useSavedReference === true) {
        if (body.referenceImage !== undefined || body.selfie !== undefined) {
          throw new HttpError(400, 'Choose either a saved reference image or a new image');
        }
        referenceImageData = db.getReferenceImage(clientId);
        if (!referenceImageData) {
          throw new HttpError(400, 'Save a reference image before using it for photo matching');
        }
      }
      const referenceImage = decodeReferenceImage(referenceImageData);
      let referenceImageJpeg;
      try {
        referenceImageJpeg = await normalizeMatchImage(referenceImage);
      } catch {
        throw new HttpError(400, 'The reference image could not be decoded');
      }

      const photographerPhotos = photos
        .filter((photo) => photo.photographerId === photographerId)
        .slice()
        .reverse();
      if (photographerPhotos.length === 0) {
        sendJSON(res, 200, { ok: true, matches: [], scannedCount: 0 });
        return;
      }
      if (photographerPhotos.length > MAX_MATCH_PHOTOS) {
        throw new HttpError(413, `This gallery has more than ${MAX_MATCH_PHOTOS} photos; ask the photographer to narrow the gallery before matching`);
      }
      if (!process.env.GEMINI_API_KEY) {
        throw new HttpError(503, 'Photo matching is not configured. Set GEMINI_API_KEY on the server.');
      }

      const now = Date.now();
      const userRequests = (matchRequestTimes.get(clientId) || [])
        .filter((time) => now - time < MATCH_WINDOW_MS);
      if (userRequests.length >= MAX_MATCHES_PER_USER_PER_MINUTE) {
        throw new HttpError(429, 'Too many photo searches. Please try again later.');
      }
      const ip = requestIp(req);
      const ipRequests = (matchIpRequestTimes.get(ip) || [])
        .filter((time) => now - time < MATCH_WINDOW_MS);
      if (ipRequests.length >= MAX_MATCHES_PER_IP_PER_MINUTE) {
        throw new HttpError(429, 'Too many photo searches from this network. Please try again later.');
      }
      while (matchApiRequestTimes.length &&
          now - matchApiRequestTimes[0] >= MATCH_WINDOW_MS) {
        matchApiRequestTimes.shift();
      }
      if (matchApiRequestTimes.length >= MAX_MATCHES_PER_SERVER_PER_MINUTE) {
        throw new HttpError(429, 'Photo matching is busy. Please try again later.');
      }
      matchRequestTimes.set(clientId, [...userRequests, now]);
      matchIpRequestTimes.set(ip, [...ipRequests, now]);
      matchApiRequestTimes.push(now);

      const model = geminiModel({
        generationConfig: { responseMimeType: 'application/json' },
      });
      const matches = [];
      for (let index = 0; index < photographerPhotos.length; index += 4) {
        const batch = photographerPhotos.slice(index, index + 4);
        const normalizedPhotos = await Promise.all(batch.map(async (photo) => {
          const imagePath = path.join(UPLOADS_DIR, photo.fileName);
          const image = await fs.promises.readFile(imagePath);
          return { fileName: photo.fileName, image: await normalizeMatchImage(image) };
        }));
        const allowedNames = new Set(normalizedPhotos.map((photo) => photo.fileName));
        const parts = [
          {
            text: 'You are an AI visual search assistant. The first image is the reference object ' +
              '(it could be a person, a specific piece of clothing, a pet, a car, or a building). ' +
              'Compare this reference image with the following gallery images. Return a JSON array ' +
              'of filenames where the reference object is clearly visible. Do not match based on ' +
              'general similarity; only match if it is the exact same object or person. Use only ' +
              'the exact gallery filenames provided. If uncertain, return an empty array.',
          },
          { inlineData: { mimeType: 'image/jpeg', data: referenceImageJpeg.toString('base64') } },
        ];
        normalizedPhotos.forEach((photo) => {
          parts.push({ text: `Gallery photo filename: ${photo.fileName}` });
          parts.push({
            inlineData: { mimeType: 'image/jpeg', data: photo.image.toString('base64') },
          });
        });

        let generated;
        try {
          generated = await model.generateContent(parts);
        } catch (error) {
          console.error('[MATCH] Gemini request failed:', error);
          throw new HttpError(502, 'Gemini photo matching failed. Please try again later.');
        }
        matches.push(...parseGeminiMatches(generated.response.text(), allowedNames));
      }
      sendJSON(res, 200, {
        ok: true,
        matches: [...new Set(matches)],
        scannedCount: photographerPhotos.length,
      });
      return;
    }

    if (pathname === '/unlock-photo') {
      const client = requireRole(req, 'client');
      const body = await readJSON(req);
      let fileName = typeof body.fileName === 'string' ? body.fileName : '';
      if (typeof body.imageUrl === 'string') {
        const imageMatch = body.imageUrl.match(/^\/uploads\/(photo_[0-9]+\.jpg)$/);
        if (!imageMatch) throw new HttpError(400, 'A valid uploaded imageUrl is required');
        fileName = imageMatch[1];
      }
      const photo = photos.find((candidate) => candidate.fileName === fileName);
      if (!photo) throw new HttpError(404, 'Photo not found');
      if (!Array.isArray(photo.unlockedBy)) photo.unlockedBy = [];
      if (!photo.unlockedBy.includes(client.id)) photo.unlockedBy.push(client.id);
      const imageUrl = `/uploads/${photo.fileName}`;
      messages.forEach((message) => {
        if (message.imageUrl === imageUrl && message.toId === client.id) {
          message.locked = false;
        }
      });
      sendJSON(res, 200, { ok: true, fileName: photo.fileName, imageUrl, locked: false });
      return;
    }

    if (pathname === '/book') {
      const client = requireRole(req, 'client');
      const body = await readJSON(req);
      const photographerId = Number(body.photographerId);
      const date = typeof body.date === 'string' ? body.date.trim() : '';
      const time = typeof body.time === 'string' ? body.time.trim() : '';
      const details = typeof body.details === 'string' ? body.details.trim() : '';
      if (!isValidId(photographerId)) {
        throw new HttpError(400, 'A valid photographerId is required');
      }
      const photographerUser = db.findById(photographerId);
      if (!photographerUser || photographerUser.role !== 'photographer') {
        throw new HttpError(404, 'Photographer not found');
      }
      if (photographerUser.accept_bookings !== 1) {
        throw new HttpError(403, 'This photographer is not accepting bookings');
      }
      const parsedDate = /^\d{4}-\d{2}-\d{2}$/.test(date)
        ? new Date(`${date}T00:00:00Z`)
        : null;
      if (!parsedDate || Number.isNaN(parsedDate.getTime()) ||
          parsedDate.toISOString().slice(0, 10) !== date) {
        throw new HttpError(400, 'Choose a valid event date');
      }
      if (date < todayIsoDate()) {
        throw new HttpError(400, 'Bookings must be for today or a later date');
      }
      if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(time)) {
        throw new HttpError(400, 'Choose a valid event time');
      }
      if (details.length < 3 || details.length > 1000) {
        throw new HttpError(400, 'Event details must be between 3 and 1000 characters');
      }
      if (!takeRateLimit(
        bookingRequestTimes,
        client.id,
        MAX_BOOKINGS_PER_CLIENT_PER_HOUR,
        BOOKING_RATE_WINDOW_MS
      )) {
        throw new HttpError(429, 'You can send up to 3 booking requests per hour.');
      }

      const bookingId = db.insertBooking({
        client_id: client.id,
        photographer_id: photographerId,
        event_date: date,
        event_time: time,
        details,
      });
      const booking = db.findBookingById(Number(bookingId));
      const clientUser = db.findById(client.id);
      const clientName = clientUser?.spot || clientUser?.username || 'Client';
      pushMessage({
        fromId: client.id,
        senderName: clientName,
        fromName: clientName,
        toId: photographerId,
        toName: photographerUser.spot || photographerUser.username,
        text: `📅 Booking request: ${date} at ${time} — ${details.slice(0, 200)}`,
      });
      sendJSON(res, 201, { ok: true, booking: publicBooking(booking) });
      return;
    }

    const bookingResponseMatch = pathname.match(/^\/bookings\/([0-9]+)\/respond$/);
    if (bookingResponseMatch) {
      const photographer = requireRole(req, 'photographer');
      const bookingId = Number(bookingResponseMatch[1]);
      const body = await readJSON(req);
      if (body.status !== 'accepted' && body.status !== 'declined') {
        throw new HttpError(400, 'status must be accepted or declined');
      }
      const booking = isValidId(bookingId) ? db.findBookingById(bookingId) : null;
      if (!booking || booking.photographer_id !== photographer.id) {
        throw new HttpError(404, 'Booking not found');
      }
      if (booking.status !== 'pending') {
        throw new HttpError(409, 'This booking has already been answered');
      }
      db.updateBookingStatus(bookingId, photographer.id, body.status);
      const updated = db.findBookingById(bookingId);
      const photographerUser = db.findById(photographer.id);
      const clientUser = db.findById(booking.client_id);
      const photographerName = photographerUser?.spot || photographerUser?.username || 'Photographer';
      if (clientUser) {
        pushMessage({
          fromId: photographer.id,
          senderName: photographerName,
          fromName: photographerName,
          toId: booking.client_id,
          toName: clientUser.spot || clientUser.username,
          text: body.status === 'accepted'
            ? `📅 Booking accepted for ${booking.event_date} at ${booking.event_time}. See you there!`
            : `📅 Booking declined for ${booking.event_date} at ${booking.event_time}.`,
        });
      }
      sendJSON(res, 200, { ok: true, booking: publicBooking(updated) });
      return;
    }

    if (pathname === '/send-message') {
      const body = await readJSON(req);
      const fromId = user.id;
      const toId = Number(body.toId);
      const sender = db.findById(fromId);
      const recipient = db.findById(toId);
      const senderDevice = getDevice(fromId);
      const recipientDevice = getDevice(toId);
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (body.locked !== undefined && typeof body.locked !== 'boolean') {
        throw new HttpError(400, 'locked must be a boolean');
      }
      if (!isValidId(toId) || toId === fromId || !sender || !recipient ||
          sender.role === recipient.role) {
        throw new HttpError(400, 'A valid conversation recipient is required');
      }
      if ((!text && body.imageUrl === undefined) || text.length > 1000) {
        throw new HttpError(400, 'Message must be between 1 and 1000 characters');
      }
      const senderName = senderDevice?.spot || sender.username;
      let imageUrl = null;
      if (body.imageUrl !== undefined) {
        if (typeof body.imageUrl !== 'string') {
          throw new HttpError(400, 'imageUrl must be a string');
        }
        const imageMatch = body.imageUrl.trim().match(/^\/uploads\/(photo_[0-9]+\.jpg)$/);
        if (!imageMatch) throw new HttpError(400, 'A valid uploaded imageUrl is required');
        const photo = photos.find((candidate) => candidate.fileName === imageMatch[1]);
        const validPhotographerPhoto =
          sender.role === 'photographer' && photo && photo.photographerId === fromId;
        const validClientAttachment =
          sender.role === 'client' && chatUploadFileNames.get(imageMatch[1]) === fromId;
        if (!validPhotographerPhoto && !validClientAttachment) {
          throw new HttpError(400, 'The uploaded photo cannot be sent in this conversation');
        }
        imageUrl = `/uploads/${imageMatch[1]}`;
      } else if (body.locked !== undefined) {
        throw new HttpError(400, 'locked can only be set for a photo message');
      }
      const message = {
        id: nextMessageId++,
        fromId,
        senderName,
        fromName: senderName,
        toId,
        toName: recipientDevice?.spot || recipient.username,
        text: text || (imageUrl ? '📷 Photo' : ''),
        ...(imageUrl ? { imageUrl, locked: body.locked === true } : {}),
        time: Date.now(),
      };
      messages.push(message);
      if (messages.length > 5000) messages.splice(0, messages.length - 5000);
      sendJSON(res, 201, { ok: true, message });
      return;
    }
  }

  if (req.method === 'GET' &&
      req.headers.accept?.includes('text/html') &&
      !pathname.startsWith('/api/') &&
      !path.extname(pathname)) {
    await sendFile(res, path.join(REACT_DIST_DIR, 'index.html'), 'text/html; charset=utf-8');
    return;
  }

  throw new HttpError(404, 'Not found');
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((error) => {
    if (res.headersSent) {
      res.destroy(error);
      return;
    }
    if (error instanceof HttpError) {
      sendJSON(res, error.status, { ok: false, error: error.message });
      return;
    }
    console.error('[SERVER] Request failed:', error);
    sendJSON(res, 500, { ok: false, error: 'Internal server error' });
  });
});

const sessionCleanupTimer = setInterval(cleanupExpiredSessions, 60 * 60 * 1000);
sessionCleanupTimer.unref();
cleanupExpiredSessions();
const rateLimitCleanupTimer = setInterval(cleanupRateLimitBuckets, 60 * 60 * 1000);
rateLimitCleanupTimer.unref();

server.listen(PORT, '0.0.0.0', () => {
  console.log(`GPC server running on port ${PORT}`);
  console.log(`Home:         http://localhost:${PORT}/`);
  console.log(`Log in:       http://localhost:${PORT}/login`);
  console.log(`Photographer: http://localhost:${PORT}/photographer`);
  console.log(`Client:       http://localhost:${PORT}/client`);
  if (!process.env.ADMIN_TOKEN) {
    console.warn('[WARN] ADMIN_TOKEN is not set; /admin and admin data routes are disabled.');
  } else {
    console.log(`Admin:        http://localhost:${PORT}/admin  (open once with ?adminToken=YOUR_TOKEN)`);
  }
});
