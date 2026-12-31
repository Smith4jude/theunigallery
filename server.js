'use strict';

require('dotenv').config({ path: ['.env.local', '.env'] });

const {
  EmailServiceError,
  assertProductionEmailConfiguration,
  sendEmail: deliverEmail,
} = require('./email-service');
assertProductionEmailConfiguration(process.env);

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const { URL } = require('node:url');
const { Server: SocketServer } = require('socket.io');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const {
  classifyGoogleAccount,
  GoogleAuthenticationError,
  verifyGoogleAuthorizationCode,
} = require('./google-auth');
const sharp = require('sharp');
const { geminiBillingBlock } = require('./gemini-policy');
const {
  FACE_MATCH_SCAN_WINDOW_MS,
  FACE_MATCH_UNAVAILABLE_MESSAGE,
  FACE_REFERENCE_CHANGE_INTERVAL_MS,
  MAX_FACE_MATCH_PHOTOS_PER_SEARCH,
  MAX_FACE_MATCH_SCANS_PER_DAY,
  canChangeFaceReference,
  faceMatchEnabled,
  parseFaceCount,
  pruneScanTimes,
} = require('./face-match-policy');
const db = require('./db');
const { resetCreatorLocationForPersonalSwitch } = require('./creator-location-switch');
const {
  ImageUploadError,
  MAX_PORTFOLIO_INPUT_BYTES,
  normalizeAvatarImage,
  normalizePortfolioImage,
  readAvatarValue,
  writeRandomJpeg,
} = require('./image-uploads');
const {
  CREATOR_NAME_MAX_LENGTH,
  CREATOR_NAME_MIN_LENGTH,
  RESERVED_CREATOR_NAMES,
  creatorBusinessNameAvailable,
  normalizeCreatorName,
} = require('./creator-name-availability');
const {
  USERNAME_MIN_LENGTH,
  USERNAME_MAX_LENGTH,
  RESERVED_USERNAMES,
  normalizeUsername,
  isReservedUsername,
  validateUsername,
  suggestUsernames,
} = require('./username-policy');
const {
  CreatorPriceValidationError,
  assertProductionPriceLimits,
  parseHourlyRateMinor: parseCreatorHourlyRateMinor,
} = require('./creator-pricing');
const {
  EmailVerificationError,
  createEmailVerificationService,
} = require('./email-verification');
const {
  LOCATION_TTL_MS,
  RADAR_CONTINUATION_WINDOW_MS,
  RADAR_RADII,
  RADAR_SEARCH_WINDOW_MS,
  allowRadarContinuation,
  allowRadarSearch,
  allowPositionUpdate,
  canSetAvailability,
  clearCreatorAvailability: clearCreatorAvailabilityState,
  createSocketAuthMiddleware,
  getNearbyCreators,
  getNearbyStudents,
  hasImpossibleLocationJump,
  parseSocketPosition,
  parseReportedAccuracy,
  pruneStalePositions,
  startRadarSearch,
} = require('./live-location');
const { createActionRateLimiter } = require('./rate-limit');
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
const PHOTO_PRESET_IDS = new Set([
  'golden-hour',
  'kumasi-film',
  'studio-crisp',
  'moody-noir',
  'soft-pastel',
]);
const REGISTRATION_COOKIE = 'gpc_registration';
const GOOGLE_AUTH_BINDING_COOKIE = 'gpc_google_auth_binding';
const GOOGLE_AUTH_BINDING_COOKIE_PATH = '/api/auth/google/complete';
const PENDING_REGISTRATION_TTL_MS = 24 * 60 * 60 * 1000;
const GOOGLE_AUTH_STATE_TTL_MS = 10 * 60 * 1000;
const GOOGLE_ONBOARDING_TTL_MS = 10 * 60 * 1000;
const GOOGLE_AUTH_RATE_WINDOW_MS = 15 * 60 * 1000;
const MAX_GOOGLE_AUTH_REQUESTS_PER_IP = 20;
const MAX_GOOGLE_AUTH_REQUESTS_PER_ACCOUNT = 10;
const LEGAL_VERSION = 'placeholder-v1';
const PRIVACY_POLICY_VERSION = LEGAL_VERSION;
const RADAR_FILTERS = new Set(['all', 'creators', 'friends']);
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "script-src 'self' https://accounts.google.com/gsi/client",
  "style-src 'self' https://accounts.google.com/gsi/style",
  "style-src-attr 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' https://accounts.google.com/gsi/",
  "frame-src https://accounts.google.com/gsi/",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join('; ');
const PRIVACY_POLICY_GATE_EXEMPT_API_ROUTES = new Set([
  '/api/session',
  '/api/public-config',
  '/api/privacy/accept',
  '/api/legal/accept',
  '/api/account/age-confirm',
]);

function needsLegalAcceptance(user) {
  return !user ||
    user.privacy_policy_version !== PRIVACY_POLICY_VERSION ||
    user.terms_version !== LEGAL_VERSION;
}
function normalizeIpAddress(address) {
  if (typeof address !== 'string') return null;
  const trimmed = address.trim().toLowerCase();
  const normalized = trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
  return net.isIP(normalized) ? normalized : null;
}
const trustedProxyIpValues = String(process.env.TRUSTED_PROXY_IPS || '')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);
const invalidTrustedProxyIp = trustedProxyIpValues.find((value) => !normalizeIpAddress(value));
if (invalidTrustedProxyIp) {
  throw new Error('TRUSTED_PROXY_IPS must contain only comma-separated IP addresses.');
}
const trustedProxyIps = new Set(trustedProxyIpValues.map(normalizeIpAddress));
// Render puts every public request through Cloudflare, which sets a
// non-forgeable CF-Connecting-IP header (Cloudflare rejects client-supplied
// copies). Railway's public HTTP edge overwrites X-Real-IP on every request
// that arrives through the edge (private-network callers in the same
// environment can set their own headers, so the environment is the trust
// boundary). Because both providers' proxy peers use dynamic internal
// addresses, TRUSTED_PROXY_IPS cannot be pinned there; set TRUST_PROXY_HEADER
// instead.
const trustedProxyHeader = String(process.env.TRUST_PROXY_HEADER || '')
  .trim()
  .toLowerCase();
if (trustedProxyHeader &&
    trustedProxyHeader !== 'cf-connecting-ip' &&
    trustedProxyHeader !== 'x-real-ip') {
  throw new Error('TRUST_PROXY_HEADER must be "cf-connecting-ip" or "x-real-ip" when set.');
}
const UPLOADS_DIR = process.env.GPC_UPLOADS_DIR
  ? path.resolve(process.env.GPC_UPLOADS_DIR)
  : path.join(__dirname, 'uploads');
const POST_UPLOADS_DIR = path.join(UPLOADS_DIR, 'posts');
const MODERATION_EVIDENCE_DIR = path.join(UPLOADS_DIR, 'moderation-evidence');
const REACT_DIST_DIR = path.join(__dirname, 'react-client', 'dist');
const androidGradle = fs.readFileSync(
  path.join(__dirname, 'android', 'app', 'build.gradle'),
  'utf8',
);
const appVersionMatch = androidGradle.match(/versionName\s+["']([^"']+)["']/);
if (!appVersionMatch) throw new Error('Android versionName is missing.');
const APP_VERSION = appVersionMatch[1];
const SUPPORT_EMAIL = process.env.SUPPORT_EMAIL?.trim() ||
  'theunigallery.support@gmail.com';
if (process.env.NODE_ENV === 'production' &&
    SUPPORT_EMAIL === 'REPLACE_WITH_SUPPORT_EMAIL') {
  throw new Error('SUPPORT_EMAIL must be configured before starting in production.');
}
if (process.env.NODE_ENV !== 'test' && db.databasePath === ':memory:') {
  throw new Error('GPC_DB_PATH=:memory: is only permitted in tests.');
}
if (process.env.NODE_ENV === 'production') {
  const dataDirConfigured = process.env.GPC_DATA_DIR?.trim() || '';
  if (!dataDirConfigured) {
    throw new Error(
      'GPC_DATA_DIR must be set in production to the persistent data directory (for example /var/data).',
    );
  }
  const dataDir = path.resolve(dataDirConfigured);
  const requirePathUnderDataDir = (target, label) => {
    if (typeof target !== 'string' || target.length === 0) {
      throw new Error(`${label} must be set to a path under the persistent data directory ${dataDirConfigured}.`);
    }
    const relative = path.relative(dataDir, target);
    if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error(`${label} must be under the persistent data directory ${dataDirConfigured}.`);
    }
  };
  requirePathUnderDataDir(db.databasePath, 'GPC_DB_PATH');
  requirePathUnderDataDir(UPLOADS_DIR, 'GPC_UPLOADS_DIR');
  assertProductionPriceLimits();
}
const ACCOUNT_UNAVAILABLE_MESSAGE = `Account unavailable. Contact ${SUPPORT_EMAIL}.`;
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
const socketAllowedOrigins = new Set();
if (process.env.APP_BASE_URL) {
  const appBaseUrl = new URL(process.env.APP_BASE_URL);
  if (!['http:', 'https:'].includes(appBaseUrl.protocol)) {
    throw new Error('APP_BASE_URL must use HTTP or HTTPS.');
  }
  socketAllowedOrigins.add(appBaseUrl.origin);
  allowedOrigins.add(appBaseUrl.origin);
} else if (process.env.NODE_ENV === 'production') {
  throw new Error('APP_BASE_URL is required in production.');
}
if (process.env.NODE_ENV !== 'production') {
  for (const origin of [
    'http://localhost:3000',
    'http://localhost:5173',
  ]) {
    socketAllowedOrigins.add(origin);
  }
}
if (process.env.CAPACITOR_SERVER_URL) {
  try {
    allowedOrigins.add(new URL(process.env.CAPACITOR_SERVER_URL).origin);
  } catch {
    console.warn('[CORS] Ignoring invalid CAPACITOR_SERVER_URL origin.');
  }
}
const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
const MAX_JSON_BYTES = 50 * 1024 * 1024;
const MAX_REFERENCE_IMAGE_BYTES = 6 * 1024 * 1024;
const MAX_PROFILE_PHOTO_BYTES = 6 * 1024 * 1024;
const MAX_POST_PHOTO_BYTES = 10 * 1024 * 1024;
const MAX_POST_REQUEST_BYTES = Math.ceil(MAX_POST_PHOTO_BYTES * 4 / 3) + 64 * 1024;
const MAX_PORTFOLIO_REQUEST_BYTES = Math.ceil(MAX_PORTFOLIO_INPUT_BYTES * 4 / 3) + 64 * 1024;
const MAX_AUTO_MATCH_CLIENTS = 25;
const AUTO_MATCH_PROMPT =
  'Compare the reference image with this gallery photo. The reference may be a person, pet, ' +
  'clothing item, vehicle, building, or other object. Answer YES only when the exact same ' +
  'person or object is clearly visible; do not match general similarity or category. ' +
  'If uncertain, answer NO. Return only YES or NO.';
const AI_MATCH_TEXT = '🤖 AI found a match!';

function calculateCommission(amountMinor) {
  // 20% platform fee, rounded half up (fractional .5 always rounds up)
  // Using integer arithmetic: floor(amountMinor * 2 / 10 + 0.5)
  // Equivalent to: round half up of (amountMinor * 0.2)
  const platformFeeMinor = Math.floor((amountMinor * 2 + 5) / 10);
  const creatorNetMinor = amountMinor - platformFeeMinor;
  return { platformFeeMinor, creatorNetMinor };
}

// Ledger status transition graph:
//   pending -> available -> paid_out -> reversed
// Invalid transitions are rejected inside a transaction.
function isValidLedgerTransition(fromStatus, toStatus) {
  const allowed = [
    ['pending', ['available']],
    ['available', ['paid_out']],
    ['paid_out', ['reversed']],
    ['reversed', []], // terminal state
  ].reduce((acc, [from, tos]) => {
    if (acc) return acc;
    if (from === fromStatus) return tos;
    return acc;
  }, null);
  return allowed !== null ? allowed.includes(toStatus) : false;
}

function requireValidLedgerTransition(dbRef, ledgerId, fromStatus, toStatus) {
  if (!isValidLedgerTransition(fromStatus, toStatus)) {
    throw new HttpError(400, `Invalid ledger status transition from ${fromStatus} to ${toStatus}`);
  }
}

// ============================================================
// Item 5: Refunds
// One admin action in a single SQLite transaction that:
//   Calls Paystack's refund API.
//   Marks the receipt refunded.
//   Removes the unlock entitlement.
//   Writes a reversing ledger entry (and records a debt if the
//     creator was already paid).
//   Writes the audit log.
//   Emails both parties *after* the transaction commits.
// Refund rules (marked "LAWYER TO CONFIRM" — confirm with legal):
//   • Bookings: fully refunded if the creator cancels OR the student
//     cancels more than 24 hours ahead of the scheduled event.
//   • Unlocks: only if the photo is not as described OR within 24 hours
//     and NOT downloaded (download_logs IS NULL).
//   • Payout-then-refund clawback: the 20% platform fee is kept;
//     the creator nets creatorNetMinor reversed (i.e. a debt is recorded).
// ============================================================

function initiateRefund(referenceId, adminId, refundReason) {
  const receipt = db.findReceiptByReferenceId(referenceId);
  if (!receipt) {
    throw new HttpError(404, 'Receipt not found');
  }

  // Determine item type and refund eligibility
  const itemType = receipt.item_type; // 'booking' or 'unlock'
  let refundEligible = false;
  let refundRuleNote = '';
  const now = Date.now();
  let hoursDiff = null;

  if (itemType === 'booking') {
    // Bookings: refund if creator cancels OR student cancels >24h ahead
    // LAWYER TO CONFIRM: exact cancellation logic and 24-hour window
    const eventDate = receipt.event_date ? new Date(receipt.event_date) : null;
    hoursDiff = eventDate ? (now - eventDate) / (1000 * 60 * 60) : null;

    if (receipt.creatorCancelled) {
      refundEligible = true;
      refundRuleNote = 'LAWYER TO CONFIRM: creator-initiated cancellation';
    } else if (hoursDiff !== null && hoursDiff < -24) {
      // Student cancelled more than 24 hours before event
      refundEligible = true;
      refundRuleNote = 'LAWYER TO CONFIRM: student cancellation >24h ahead';
    }
  } else if (itemType === 'unlock') {
    // Unlocks: refund if not as described OR within 24h + NOT downloaded
    // LAWYER TO CONFIRM: photo-not-as-described + download check
    const eventDate = receipt.event_date ? new Date(receipt.event_date) : null;
    hoursDiff = eventDate ? (now - eventDate) / (1000 * 60 * 60) : null;
    const downloadStatus = receipt.download_logs ? 'downloaded' : 'not_downloaded';
    if (receipt.refundReason === 'not_as_described') {
      refundEligible = true;
      refundRuleNote = 'LAWYER TO CONFIRM: photo not as described';
    } else if (
      hoursDiff !== null && hoursDiff < -24 &&
      downloadStatus === 'not_downloaded'
    ) {
      // Within 24h and not downloaded
      refundEligible = true;
      refundRuleNote = 'LAWYER TO CONFIRM: within 24h + not downloaded';
    }
  }

  if (!refundEligible) {
    throw new HttpError(400, 'Refund not eligible per current rules. ' + refundRuleNote);
  }

  // ---------- Paystack refund API call ----------
  // Paystack endpoint: POST https://api.paystack.co/transaction/{ref}/refund
  // Body: { "amount": <amount in minor units> }
  // Auth:  Authorization: Bearer PAYSTACK_SECRET_KEY
  // We perform the call outside the SQLite transaction so that a failed API
  // does not roll back the receipt/ledger changes (per the spec: failures log
  // but do not roll back the refund).
  const paystackSecret = process.env.PAYSTACK_SECRET_KEY || '';
  let paystackApiResult = null;
  if (paystackSecret) {
    const https = require('node:https');
    const refundUrl = `https://api.paystack.co/transaction/${referenceId}/refund`;
    const paystackBody = JSON.stringify({ amount: receipt.amount_minor });
    const paystackOptions = {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${paystackSecret}`,
        'Content-Type': 'application/json',
      },
    };
    paystackApiResult = new Promise((resolve, reject) => {
      const req = https.request(refundUrl, paystackOptions, (res) => {
        let data = '';
        res.on('data', (chunk) => data += chunk);
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch {
            resolve(data);
          }
        });
      });
      req.on('error', reject);
      req.write(paystackBody);
      req.end();
    });
  }

  // Begin single transaction: receipt + entitlement + ledger + audit log
  return db.db.transaction(() => {
    // 1. Mark receipt refunded
    db.updateReceiptStatus({ reference_id: referenceId, payment_status: 'refunded', paid_at: now });

    // 2. Remove the unlock entitlement (if unlock item type)
    if (itemType === 'unlock') {
      // Delete the unlock entitlement record
      db.db.prepare(`
        DELETE FROM unlock_entitlements
        WHERE payment_reference = ? AND item_type = ? AND item_id = ?
      `).run(referenceId, itemType, receipt.item_id);
    }

    // 3. Write reversing ledger entry
    // If the creator was already paid, record a debt (negative creator_net_minor)
    const existingLedger = db.db.prepare(
      'SELECT * FROM creator_ledger WHERE reference_id = ? ORDER BY created_at DESC LIMIT 1'
    ).get(referenceId);

    let reversalEntries = [];
    if (existingLedger && existingLedger.status === 'credited') {
      // Record a debt: reverse the creator_net_minor
      db.db.prepare(`
        INSERT INTO creator_ledger (creator_id, reference_id, amount_minor, platform_fee_minor, creator_net_minor, status, created_at)
        VALUES (?, ?, ?, ?, ?, 'reversed', ?)
      `).run(
        existingLedger.creator_id,
        referenceId,
        -existingLedger.creator_net_minor, // negative = debt
        -existingLedger.platform_fee_minor,   // negative = fee refunded
        -existingLedger.creator_net_minor,
        now
      );
      reversalEntries.push({
        type: 'creator_debt',
        amount: existingLedger.creator_net_minor,
        status: 'reversed',
      });
    }

    // Always add a generic reversal entry for the platform fee
    db.db.prepare(`
      INSERT INTO creator_ledger (creator_id, reference_id, amount_minor, platform_fee_minor, creator_net_minor, status, created_at)
      VALUES (?, ?, ?, ?, ?, 'reversed', ?)
    `).run(
      receipt.creator_id,
      referenceId,
      -receipt.amount_minor, // reverse the full amount
      -receipt.amount_minor * 0.2, // reverse platform fee (20%)
      receipt.amount_minor * 0.2,  // creator net reversed (positive = refund to creator)
      now
    );

    // 4. Audit log entry (simplified - just record the refund action)
    // In a full system, this would go to a dedicated audit_log table
    const auditEntry = {
      admin_id,
      reference_id: referenceId,
      action: 'refund',
      status: 'completed',
      timestamp: now,
      reason: refundReason,
    };
    // Store audit info (implementation-dependent)
    // For now, we just log to console
    console.log('[AUDIT] Refund processed:', JSON.stringify(auditEntry));

    // 5. Email both parties (after transaction commits - log failures)
    // Note: Email sending is async; failure does NOT roll back the refund.
    // TODO: Implement sendRefundEmails(adminId, referenceId, itemType);
    // if (emailSent) { console.log('Emails sent successfully'); }
    // else { console.log('Warning: email send failed, refund already committed'); }

    return { ok: true, refundEligible, refundRuleNote, auditEntry };
  })();
}

const DISABLED_ROUTE_BODY = Object.freeze({ ok: false, error: 'Not found' });
function sendDisabledRoute(res) {
  sendJSON(res, 404, DISABLED_ROUTE_BODY);
}

function logAuditEvent(action, actorId, meta = {}) {
  try {
    const payload = {
      action,
      actorId: actorId ?? null,
      pairingId: meta.pairingId ?? null,
      bookingId: meta.bookingId ?? null,
      creatorUserId: meta.creatorUserId ?? null,
      studentUserId: meta.studentUserId ?? null,
      by: meta.by ?? null,
      at: meta.at ?? Date.now(),
    };
    console.log('[PAIRING_AUDIT]', JSON.stringify(payload));
  } catch {
    // audit logging must not break the request path
  }
}

function featureFlagEnabled(name) {
  const row = db.getFeatureFlag(name);
  if (!row) return false;
  return Number(row.enabled) === 1;
}

function requireFeatureEnabled(name) {
  if (!featureFlagEnabled(name)) {
    throw new HttpError(503, 'FEATURE_PAUSED');
  }
}

// Payment processing is switched off for the free launch. Every paid feature
// stays in the codebase behind this flag; set paymentsEnabled = 1 to restore.
function paymentsEnabled() {
  return featureFlagEnabled('paymentsEnabled');
}

function fellowCreatorsEnabled() {
  return featureFlagEnabled('fellowCreatorsEnabled');
}

function driveEnabled() {
  return featureFlagEnabled('driveEnabled');
}

function faceMatchFeatureActive() {
  return faceMatchEnabled() &&
    featureFlagEnabled('faceMatchEnabled') &&
    !geminiBillingBlock();
}

// Resolve the booking or creator-drive item a checkout request is paying for.
// Prices are always read from the database, never from the client.
function findPayableItemById(itemId, itemTypeHint) {
  const id = Number(itemId);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const bookingItem = () => {
    const booking = db.findBookingById(id);
    if (!booking) return null;
    return {
      type: 'booking',
      id: booking.id,
      creator_id: booking.photographer_id,
      amount_minor: Number(booking.amount_minor || 0),
      currency: 'GHS',
    };
  };
  const unlockItem = () => {
    const item = typeof db.findDriveItemById === 'function' ? db.findDriveItemById(id) : null;
    if (!item) return null;
    return {
      type: 'unlock',
      id: item.id,
      creator_id: item.owner_id,
      amount_minor: Number(item.amount_minor || 0),
      currency: 'GHS',
    };
  };
  if (itemTypeHint === 'booking') return bookingItem();
  if (itemTypeHint === 'unlock' || itemTypeHint === 'matched_photo') return unlockItem();
  return bookingItem() || unlockItem();
}

const RATE_WINDOW_MS = 15 * 60 * 1000;
const MATCH_WINDOW_MS = 60 * 1000;
const MAX_LOGIN_REQUESTS = 10;
const MAX_LOGIN_IDENTIFIER_REQUESTS = 10;
const MAX_REGISTER_REQUESTS = 5;
const FRIEND_REQUEST_RATE_WINDOW_MS = 15 * 60 * 1000;
const MAX_FRIEND_REQUESTS_PER_ACCOUNT = 10;
const MAX_FRIEND_REQUESTS_PER_TARGET = 3;
const MAX_FRIEND_REQUESTS_PER_IP = 100;
const USERNAME_AVAILABILITY_RATE_WINDOW_MS = 10 * 60 * 1000;
const MAX_USERNAME_AVAILABILITY_REQUESTS = 30;
const FRIEND_REQUEST_GENERIC_MESSAGE = 'If that person can be added, we sent a request.';
const ACCOUNT_SETTINGS_RATE_WINDOW_MS = 60 * 60 * 1000;
const MAX_PASSWORD_CHANGES_PER_HOUR = 5;
const MAX_PASSWORD_CHANGES_PER_IP_PER_HOUR = 20;
const MAX_ACCOUNT_DELETIONS_PER_HOUR = 3;
const MAX_ACCOUNT_DELETIONS_PER_IP_PER_HOUR = 10;
const ACCOUNT_EXPORT_RATE_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_ACCOUNT_EXPORTS_PER_DAY = 3;
const MAX_POSTS_PER_HOUR = 15;
const MAX_PORTFOLIO_UPLOADS_PER_HOUR = 10;
const ACCOUNT_EXPORT_GRANT_TTL_MS = 5 * 60 * 1000;
const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;
const PASSWORD_RESET_WINDOW_MS = 60 * 60 * 1000;
const MAX_PASSWORD_RESET_REQUESTS_PER_HOUR = 5;
const MAX_BOOKINGS_PER_CLIENT_PER_HOUR = 10;
const BOOKING_RATE_WINDOW_MS = 60 * 60 * 1000;
const MAX_MATCHES_PER_USER_PER_MINUTE = 5;
const MAX_MATCHES_PER_IP_PER_MINUTE = 3;
const MAX_MATCHES_PER_SERVER_PER_MINUTE = 20;
const MAX_FACE_SAVE_REQUESTS = 10;
const MAX_CLIENT_CHAT_UPLOADS = 20;
const MAX_PENDING_AUTO_MATCH_JOBS = 10;
const RADAR_RATE_LIMIT_MESSAGE =
  "You're searching a little quickly. Please wait a moment, then try again.";
const ADMIN_RATE_WINDOW_MS = 60 * 1000;
const MAX_ADMIN_REQUESTS_PER_MINUTE = 60;
const MAX_SPEED_CHECK_ACCURACY_METERS = 30;
const MAX_REJECTED_LOCATION_UPDATES_PER_MINUTE = 3;
const REJECTED_LOCATION_UPDATE_WINDOW_MS = 60 * 1000;
const REPORT_RATE_WINDOW_MS = 60 * 60 * 1000;
const MAX_REPORTS_PER_USER_PER_HOUR = 5;
const MAX_REPORTS_PER_IP_PER_HOUR = 20;
const REPORT_DISMISSED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const REPORT_RESOLVED_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const REPORT_OPEN_RETENTION_MS = 365 * 24 * 60 * 60 * 1000;
const MODERATION_AUDIT_RETENTION_MS = 365 * 24 * 60 * 60 * 1000;
const REPORT_REASONS = new Set([
  'harassment',
  'impersonation',
  'unsafe meeting',
  'inappropriate content',
  'spam',
  'other',
]);
const CREATOR_CATEGORIES = new Set([
  'Photographer',
  'Videographer',
  'Event',
  'Portrait',
  'Landscape',
]);
const CREATOR_GEAR = new Set([
  'Camera body',
  'Prime lens',
  'Zoom lens',
  'Lighting',
  'Tripod',
  'Drone',
]);
const CREATOR_MESSAGE_POLICIES = new Set([
  'everyone',
  'accepted_booking_clients',
  'nobody',
]);
const CREATOR_NAME_CHECK_LIMIT = 30;
const CREATOR_NAME_CHECK_WINDOW_MS = 60 * 1000;
const PORTFOLIO_FILENAME_PATTERN =
  /^(?:photo_[0-9]+|portfolio_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jpg$/i;

const devices = [];
const availablePositions = new Map();
const studentPositions = new Map();
const positionUpdateTimes = new Map();
const rejectedLocationUpdateTimes = new Map();
const socketsByUserId = new Map();
const removedModerationFiles = new Set();
for (const removedFile of db.listRetainedModerationFiles(Date.now())) {
  if (typeof removedFile.removed_file_path === 'string' &&
      PORTFOLIO_FILENAME_PATTERN.test(removedFile.removed_file_path)) {
    removedModerationFiles.add(removedFile.removed_file_path);
  }
}
const loginRequestTimes = new Map();
const loginIdentifierRequestTimes = new Map();
const registerRequestTimes = new Map();
const waitlistRequestTimes = new Map();
const INVITE_GATE_ENABLED = process.env.INVITE_GATE_ENABLED === 'true';
const friendRequestUserTimes = new Map();
const friendRequestTargetTimes = new Map();
const friendRequestIpTimes = new Map();
const usernameAvailabilityIpTimes = new Map();
const googleAuthIpRequestTimes = new Map();
const googleAuthAccountRequestTimes = new Map();
const passwordResetIpRequestTimes = new Map();
const passwordResetEmailRequestTimes = new Map();
const passwordChangeUserRequestTimes = new Map();
const passwordChangeIpRequestTimes = new Map();
const accountDeletionUserRequestTimes = new Map();
const accountDeletionIpRequestTimes = new Map();
const accountExportUserRequestTimes = new Map();
const postCreationUserRequestTimes = new Map();
const pairingClaimAttemptTimes = new Map();
const pairingClaimAttemptIpTimes = new Map();
const PAIRING_TOKEN_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const portfolioUploadUserRequestTimes = new Map();
const matchRequestTimes = new Map();
const faceMatchScanTimes = new Map();
const matchIpRequestTimes = new Map();
const radarRequestTimes = new Map();
const radarContinuationRequestTimes = new Map();
const radarSearches = new Map();
const adminIpRequestTimes = new Map();
const adminUserRequestTimes = new Map();
const reportUserRequestTimes = new Map();
const reportIpRequestTimes = new Map();
const matchApiRequestTimes = [];
const faceSaveRequestTimes = new Map();
const chatUploadRequestTimes = new Map();
const bookingRequestTimes = new Map();
const creatorNameCheckTimes = new Map();
const autoMatchJobs = [];
let autoMatchJobRunning = false;
let lastPhotoTimestamp = 0;
let io = null;
const emailVerification = createEmailVerificationService({
  db,
  sendEmail: deliverEmail,
});

class HttpError extends Error {
  constructor(status, message, retryAfterSeconds) {
    super(message);
    this.status = status;
    if (retryAfterSeconds) {
      this.retryAfterSeconds = retryAfterSeconds;
    }
  }
}

function sendJSON(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function appendSetCookie(res, cookie) {
  const existing = res.getHeader('Set-Cookie');
  const cookies = existing
    ? (Array.isArray(existing) ? existing : [existing])
    : [];
  res.setHeader('Set-Cookie', [...cookies, cookie]);
}

function setPendingRegistrationCookie(res, token) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${REGISTRATION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${secure}`,
  );
}

function clearPendingRegistrationCookie(res) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  appendSetCookie(
    res,
    `${REGISTRATION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`,
  );
}

function setGoogleAuthBindingCookie(res, value) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  appendSetCookie(
    res,
    `${GOOGLE_AUTH_BINDING_COOKIE}=${encodeURIComponent(value)}; Path=${GOOGLE_AUTH_BINDING_COOKIE_PATH}; HttpOnly; SameSite=Lax; Max-Age=${GOOGLE_AUTH_STATE_TTL_MS / 1000}${secure}`,
  );
}

function clearGoogleAuthBindingCookie(res) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  appendSetCookie(
    res,
    `${GOOGLE_AUTH_BINDING_COOKIE}=; Path=${GOOGLE_AUTH_BINDING_COOKIE_PATH}; HttpOnly; SameSite=Lax; Max-Age=0${secure}`,
  );
}

function getGoogleAuthBinding(req) {
  const value = parseCookies(req.headers.cookie)[GOOGLE_AUTH_BINDING_COOKIE];
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
    ? value
    : null;
}

function getPendingRegistration(req) {
  const token = parseCookies(req.headers.cookie)[REGISTRATION_COOKIE];
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const registration = db.findPendingRegistrationByFlowTokenHash(tokenHash);
  if (!registration) return null;
  if (registration.expires_at <= Date.now()) {
    db.deleteExpiredPendingRegistrations(Date.now());
    return null;
  }
  return registration;
}

function redirect(res, location) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' });
  res.end();
}

async function sendFile(res, filePath, contentType, extraHeaders = {}) {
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
    ...extraHeaders,
  });
  res.end(data);
}

const REACT_ASSET_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.webmanifest': 'application/manifest+json',
};

// Map a URL pathname to a file inside react-client/dist, or null when the
// request cannot be mapped to a safe in-dist path. Never throws on malformed
// input (bad percent-encoding, null bytes, traversal attempts).
function resolveReactDistPath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const relativePath = decoded.replace(/^\/+/, '');
  if (!relativePath) return null;
  const resolved = path.resolve(REACT_DIST_DIR, relativePath);
  if (!resolved.startsWith(`${REACT_DIST_DIR}${path.sep}`)) return null;
  return resolved;
}

async function trySendReactDistFile(res, pathname) {
  const filePath = resolveReactDistPath(pathname);
  if (!filePath) return false;
  let stat;
  try {
    stat = await fs.promises.stat(filePath);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'ENAMETOOLONG', 'EINVAL'].includes(error.code)) {
      return false;
    }
    throw error;
  }
  if (!stat.isFile()) return false;
  const contentType =
    REACT_ASSET_TYPES[path.extname(filePath).toLowerCase()] ||
    'application/octet-stream';
  // Vite emits content-hashed filenames under /assets/, so those can be
  // cached aggressively; everything else stays no-store via sendFile.
  const extraHeaders = pathname.startsWith('/assets/')
    ? { 'Cache-Control': 'public, max-age=31536000, immutable' }
    : undefined;
  await sendFile(res, filePath, contentType, extraHeaders);
  return true;
}

// A non-backend GET path is a client-side (React Router) route when it has
// no file extension and is not a hidden/dot path or a traversal attempt.
function isSpaRoutePath(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return false;
  const segments = decoded.split('/').filter(Boolean);
  if (segments.length === 0) return true;
  for (const segment of segments) {
    if (segment === '.' || segment === '..' || segment.startsWith('.')) return false;
  }
  return !path.extname(segments[segments.length - 1]);
}

// True when the browser-set Origin is either explicitly allowlisted or is the
// same host this request was addressed to. The second case covers single-port
// deployments reached through a reverse proxy / port forwarder (for example a
// VS Code forwarded https://<id>.lcl.link URL): the Origin matches the Host or
// the proxy's X-Forwarded-Host / X-Original-Host header. A cross-site attacker
// cannot make the browser send its own Origin while claiming our host.
function isAllowedRequestOrigin(origin, req) {
  if (typeof origin !== 'string' || !origin) return false;
  let originUrl;
  try {
    originUrl = new URL(origin);
  } catch {
    return false;
  }
  if (!['http:', 'https:'].includes(originUrl.protocol)) return false;
  if (allowedOrigins.has(originUrl.origin)) return true;

  const forwardedHost = req.headers['x-forwarded-host'];
  const candidateHeaders = [
    req.headers.host,
    ...(typeof forwardedHost === 'string' ? forwardedHost.split(',') : []),
    ...(typeof req.headers['x-original-host'] === 'string'
      ? req.headers['x-original-host'].split(',')
      : []),
  ];
  for (const rawHost of candidateHeaders) {
    const host = typeof rawHost === 'string' ? rawHost.trim() : '';
    if (!host) continue;
    try {
      if (new URL(`${originUrl.protocol}//${host}`).host === originUrl.host) {
        return true;
      }
    } catch {
      // Ignore a malformed Host / forwarded-host value.
    }
  }
  return false;
}

function applyCors(req, res) {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (!isAllowedRequestOrigin(origin, req)) return false;

  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Vary', 'Origin');
  return true;
}

function readRawBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new HttpError(413, 'Payload too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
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

function hasCoordinateQuery(query) {
  return ['lat', 'lng', 'latitude', 'longitude'].some((key) => query.has(key));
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
    bio: user.bio || '',
    verified: user.verified === true || user.verified === 1,
    allowGemini: user.allowGemini === true || user.allow_gemini === 1,
    hourlyRate: Number(user.hourly_rate) || 0,
    acceptBookings: user.accept_bookings === 1 || user.accept_bookings === true,
    hasProfilePhoto: user.has_profile_photo === 1 || user.has_profile_photo === true,
    createdAt: user.created_at,
  };
}

function toAccountUser(user) {
  const emailVerified = user.email_verified === 1 || user.emailVerified === true;
  const creatorProfile = db.findCreatorProfileByUserId(user.id) || user.creatorProfile;
  const personalIdentity = db.findPersonalIdentityByAccountId(user.id);
  const activeIdentityType = user.activeIdentityType || user.active_identity_type;
  const now = Date.now();
  const creatorAvailabilityIsActive = isCreatorAvailabilityActive(creatorProfile, now);
  const personalSharingIsActive = activeIdentityType === 'personal' &&
    personalIdentity?.sharing_mode === 'friends' &&
    Number.isSafeInteger(personalIdentity.sharing_expires_at) &&
    personalIdentity.sharing_expires_at > now;
  const creatorHourlyRateMinor = creatorProfile?.hourly_rate ??
    creatorProfile?.hourlyRateMinor ?? null;
  let creatorGear = [];
  if (creatorProfile?.gear) {
    try {
      creatorGear = JSON.parse(creatorProfile.gear);
    } catch (error) {
      throw new Error('Stored Creator gear data is invalid.', { cause: error });
    }
    if (!Array.isArray(creatorGear)) {
      throw new Error('Stored Creator gear data is invalid.');
    }
  }
  const postCounts = db.getProfilePostCounts(user.id);
  return {
    ...toPublicUser(user),
    email: user.email || null,
    needsEmail: !user.email,
    emailVerified,
    ageConfirmed: Number.isSafeInteger(user.age_confirmed_at) &&
      user.age_confirmed_at > 0,
    needsPrivacyAcceptance: needsLegalAcceptance(user),
    needsLegalAcceptance: needsLegalAcceptance(user),
    needsEmailVerification: !emailVerified,
    faceMatchOptIn: hasCurrentFaceMatchConsent(user.id),
    faceMatchConsentStale: faceMatchConsentState(user.id).stale,
    hidePeopleYouMayKnow: user.hidePeopleYouMayKnow === true ||
      user.hide_pymk === 1,
    suggestMe: user.suggestMe === true || user.suggest_me === 1,
    pymkPromptAnswered: user.pymkPromptAnswered === true ||
      user.pymk_prompt_answered === 1,
    personalMapVisible: user.personal_map_visible === 1,
    personalSharingMode: activeIdentityType === 'personal'
      ? personalSharingIsActive ? 'friends' : 'ghost'
      : null,
    personalSharingExpiresAt: personalSharingIsActive
      ? personalIdentity.sharing_expires_at
      : null,
    phone: user.phone || '',
    creatorProfileExists: Boolean(creatorProfile),
    creatorProfile: creatorProfile
      ? {
          id: creatorProfile.id || creatorProfile.identity_id,
          businessName: creatorProfile.businessName || creatorProfile.business_name,
          category: creatorProfile.category,
          profilePhotoUrl: `/photographer/${creatorProfile.id || creatorProfile.identity_id}/photo`,
          bio: creatorProfile.bio || '',
          hourlyRateMinor: creatorHourlyRateMinor,
          hourlyRate: creatorHourlyRateMinor === null
            ? null
            : creatorHourlyRateMinor / 100,
          gear: creatorGear,
          messagePolicy: creatorProfile.message_policy ||
            creatorProfile.messagePolicy || 'everyone',
          acceptBookings: creatorProfile.acceptBookings === true ||
            creatorProfile.acceptBookings === 1 ||
            creatorProfile.accept_bookings === 1,
          available: creatorAvailabilityIsActive,
          availableUntil: creatorAvailabilityIsActive
            ? creatorProfile.available_until
            : null,
        }
      : null,
    personalPostCount: postCounts.personal || 0,
    creatorPostCount: postCounts.creator || 0,
    personalIdentity: personalIdentity
      ? {
          id: personalIdentity.id,
          type: 'personal',
          name: user.spot || user.username,
          username: user.username,
          photoUrl: user.has_profile_photo || user.profile_photo
            ? `/identity/${personalIdentity.id}/photo`
            : null,
        }
      : null,
    activeIdentity: user.activeIdentityId
      ? {
          id: user.activeIdentityId,
          type: user.activeIdentityType,
          ...(user.activeIdentityType === 'creator' && user.creatorProfile
            ? {
                businessName: user.creatorProfile.businessName,
                username: user.username,
                category: user.creatorProfile.category,
                profilePhotoUrl: `/photographer/${user.activeIdentityId}/photo`,
              }
            : user.activeIdentityType === 'personal'
              ? {
                  name: user.spot || user.username,
                  username: user.username,
                  photoUrl: user.has_profile_photo
                    ? `/identity/${user.activeIdentityId}/photo`
                    : null,
                }
              : {}),
        }
      : null,
  };
}

function pairingCreatorSummary(creatorUserId) {
  const profile = db.findCreatorProfileByUserId(creatorUserId);
  const account = db.findById(creatorUserId);
  return {
    businessName: profile?.business_name || account?.spot || account?.username || 'Creator',
    username: account?.username || '',
    category: profile?.category || '',
    photoUrl: profile?.profile_photo
      ? `/photographer/${profile.identity_id}/photo`
      : null,
  };
}

function bookingPairingSummary(bookingId, viewerId) {
  const pairing = db.findPairingByBookingId(bookingId);
  if (!pairing) return null;
  const student = pairing.student_user_id
    ? db.findById(pairing.student_user_id)
    : null;
  return {
    id: pairing.id,
    bookingId: pairing.booking_id,
    status: pairing.claimed_at ? 'claimed' : 'waiting',
    studentName: student ? (student.spot || student.username) : null,
    claimedByMe: Boolean(pairing.claimed_at && pairing.student_user_id === viewerId),
    expiresAt: pairing.expires_at,
  };
}

function createBookingPairing(booking) {
  const now = Date.now();
  const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
  return db.createPairingToken({
    creatorUserId: booking.photographer_id,
    studentUserId: booking.client_id,
    bookingId: booking.id,
    tokenHash: hash(crypto.randomBytes(32).toString('base64url')),
    codeHash: hash(String(crypto.randomInt(100000, 1000000))),
    createdAt: now,
    expiresAt: now + 30 * 24 * 60 * 60 * 1000,
  });
}

function bookingHourlyRate(row) {
  const creator = db.findCreatorProfileByUserId(row.photographer_id);
  return creator?.hourly_rate ? creator.hourly_rate / 100 : null;
}

function publicIdentity(identityId) {
  const identity = db.findIdentityById(identityId);
  if (!identity) return null;
  if (identity.identity_type === 'creator') {
    if (!identity.business_name || !identity.creator_profile_photo ||
        !identity.category) return null;
    return {
      id: identity.id,
      businessName: identity.business_name,
      username: identity.username,
      category: identity.category,
      photoUrl: `/photographer/${identity.id}/photo`,
    };
  }
  return {
    id: identity.id,
    type: 'personal',
    name: identity.spot || identity.username,
    username: identity.username,
    photoUrl: identity.profile_photo ? `/identity/${identity.id}/photo` : null,
  };
}

function canViewProfile(viewerAccountId, targetIdentityId) {
  if (!isValidId(viewerAccountId) || !isValidId(targetIdentityId)) return false;
  const targetIdentity = db.findIdentityById(targetIdentityId);
  return Boolean(targetIdentity &&
    !db.areUsersBlocked(viewerAccountId, targetIdentity.account_id));
}

function moderationDisplayName(userId, identityId = null) {
  const identity = identityId ? db.findIdentityById(identityId) : null;
  const creatorName = identity?.identity_type === 'creator'
    ? identity.business_name
    : null;
  const user = db.findById(userId);
  return creatorName || user?.spot || user?.username || 'Deleted account';
}

function stripCoordinatePairs(value) {
  if (typeof value !== 'string') return '';
  return value.replace(
    /(^|[^\w])(-?(?:90(?:\.0+)?|[0-8]?\d(?:\.\d+)?))\s*[,/ ]\s*(-?(?:180(?:\.0+)?|1[0-7]\d(?:\.\d+)?|\d{1,2}(?:\.\d+)?))(?=$|[^\w])/g,
    '$1[location removed]',
  );
}

function containsCoordinatePair(value) {
  return stripCoordinatePairs(value) !== value;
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

function getDevice(userId) {
  return devices.find((device) => device.userId === userId);
}

function isEmailVerified(user) {
  return user?.email_verified === 1 || user?.emailVerified === true;
}

function emailVerificationSecretConfigured() {
  return typeof process.env.EMAIL_VERIFICATION_HMAC_KEY === 'string' &&
    Buffer.byteLength(process.env.EMAIL_VERIFICATION_HMAC_KEY) >= 32;
}

function requireVerifiedEmail(user) {
  if (!isEmailVerified(user)) {
    throw new HttpError(
      403,
      user?.email
        ? 'Verify your email to use this feature.'
        : 'Add an email address and verify it to use this feature.',
    );
  }
  return user;
}

function requireBrowseIdentity(req) {
  const user = requireSession(req);
  if (!user.role || user.role === 'admin' ||
      !user.activeIdentityId ||
      !['personal', 'creator'].includes(user.activeIdentityType)) {
    throw new HttpError(403, 'Choose a profile identity before continuing.');
  }
  return user;
}

function currentRadarFilter(value) {
  if (value === undefined) return 'all';
  return RADAR_FILTERS.has(value) ? value : null;
}

function isPersonalSharingActive(device, now = Date.now()) {
  return device?.personalSharingMode === 'friends' &&
    Number.isFinite(device.personalSharingExpiresAt) &&
    device.personalSharingExpiresAt > now;
}

function personalSharingExpiry(duration, now = Date.now()) {
  if (duration === '1_hour') return now + 60 * 60 * 1000;
  if (duration === '3_hours') return now + 3 * 60 * 60 * 1000;
  if (duration === '8_hours') return now + 8 * 60 * 60 * 1000;
  throw new HttpError(400, 'Choose a sharing duration of 1, 3, or 8 hours.');
}

function creatorAvailabilityExpiry(duration, now = Date.now()) {
  if (duration === '1_hour') return now + 60 * 60 * 1000;
  if (duration === '3_hours') return now + 3 * 60 * 60 * 1000;
  if (duration === '8_hours') return now + 8 * 60 * 60 * 1000;
  throw new HttpError(400, 'Choose a Creator availability duration of 1, 3, or 8 hours.');
}

function isCreatorAvailabilityActive(profile, now = Date.now()) {
  return profile?.available === 1 &&
    Number.isSafeInteger(profile.available_until) &&
    profile.available_until > now;
}

function verifiedRadarDevices() {
  const verifiedDevices = [];
  const now = Date.now();
  for (const device of devices) {
    const user = db.findById(device.userId);
    const profile = db.findCreatorProfileByUserId(device.userId);
    const personalIdentity = db.findPersonalIdentityByAccountId(device.userId);
    if (db.isAccountSuspended(device.userId)) {
      if (profile) db.setCreatorAvailability(device.userId, false);
      device.available = false;
      device.availableUntil = null;
      device.online = false;
      removeAvailablePosition(device.userId);
      removeStudentPosition(device.userId);
      continue;
    }
    device.emailVerified = isEmailVerified(user);
    device.username = user?.username || device.username;
    device.spot = user?.spot || user?.username || device.spot;
    device.creatorProfileId = profile?.identity_id || null;
    device.businessName = profile?.business_name || '';
    device.category = profile?.category || '';
    device.hasProfilePhoto = Boolean(profile?.profile_photo);
    device.available = isCreatorAvailabilityActive(profile, now);
    device.availableUntil = device.available ? profile.available_until : null;
    if (!device.available) {
      device.online = false;
      removeAvailablePosition(device.userId);
    }
    device.hourlyRate = profile?.hourly_rate
      ? profile.hourly_rate / 100
      : 0;
    device.personalProfileId = personalIdentity?.id || null;
    device.personalMapVisible = Boolean(personalIdentity?.show_on_map);
    const sharingActive = personalIdentity?.sharing_mode === 'friends' &&
      Number.isFinite(personalIdentity.sharing_expires_at) &&
      personalIdentity.sharing_expires_at > now;
    device.personalSharingMode = sharingActive ? 'friends' : 'ghost';
    device.personalSharingExpiresAt = sharingActive
      ? personalIdentity.sharing_expires_at
      : null;
    device.hasPersonalPhoto = Boolean(user?.profile_photo);
    device.acceptBookings = profile?.accept_bookings === 1;
    if (!device.emailVerified) {
      if (profile) db.setCreatorAvailability(device.userId, false);
      device.available = false;
      device.availableUntil = null;
      device.online = false;
      removeAvailablePosition(device.userId);
      removeStudentPosition(device.userId);
      continue;
    }
    if (!sharingActive) removeStudentPosition(device.userId);
    if (!profile) {
      device.available = false;
      device.availableUntil = null;
      device.online = false;
      removeAvailablePosition(device.userId);
    }
    verifiedDevices.push(device);
  }
  return verifiedDevices;
}

function lastKnownPositionForUser(userId) {
  const candidates = [];
  const device = getDevice(userId);
  const availablePosition = availablePositions.get(userId);
  const studentPosition = studentPositions.get(userId);
  if (availablePosition) candidates.push(availablePosition);
  if (studentPosition) candidates.push(studentPosition);
  if (Number.isFinite(device?.lat) && Number.isFinite(device?.lng) &&
      Number.isFinite(device?.lastSeen)) {
    candidates.push({
      lat: device.lat,
      lng: device.lng,
      accuracy: device.accuracy,
      updatedAt: device.lastSeen,
    });
  }
  for (const socketId of socketsByUserId.get(userId) || []) {
    const position = io?.sockets.sockets.get(socketId)?.data.location;
    if (position) candidates.push(position);
  }
  return candidates.reduce(
    (latest, position) =>
      !latest || position.updatedAt > latest.updatedAt ? position : latest,
    null,
  );
}

function createDevice(user) {
  const creatorProfile = db.findCreatorProfileByUserId(user.id);
  const personalIdentity = db.findPersonalIdentityByAccountId(user.id);
  const device = {
    userId: user.id,
    username: user.username,
    role: user.role,
    spot: user.spot || user.username,
    phone: user.phone || '',
    bio: user.bio || '',
    verified: user.verified === true || user.verified === 1,
    emailVerified: isEmailVerified(user),
    allowGeminiPhotoMatching: user.allowGemini === true || user.allow_gemini === 1,
    hourlyRate: creatorProfile?.hourly_rate
      ? creatorProfile.hourly_rate / 100
      : 0,
    acceptBookings: creatorProfile?.accept_bookings === 1,
    available: isCreatorAvailabilityActive(creatorProfile),
    availableUntil: isCreatorAvailabilityActive(creatorProfile)
      ? creatorProfile.available_until
      : null,
    hasProfilePhoto: Boolean(creatorProfile?.profile_photo),
    personalProfileId: personalIdentity?.id || null,
    personalMapVisible: Boolean(personalIdentity?.show_on_map),
    personalSharingMode: personalIdentity?.sharing_mode === 'friends' &&
      Number.isFinite(personalIdentity.sharing_expires_at) &&
      personalIdentity.sharing_expires_at > Date.now()
      ? 'friends'
      : 'ghost',
    personalSharingExpiresAt: personalIdentity?.sharing_mode === 'friends' &&
      Number.isFinite(personalIdentity.sharing_expires_at) &&
      personalIdentity.sharing_expires_at > Date.now()
      ? personalIdentity.sharing_expires_at
      : null,
    hasPersonalPhoto: Boolean(user.profile_photo),
    creatorProfileId: creatorProfile?.identity_id || null,
    businessName: creatorProfile?.business_name || '',
    category: creatorProfile?.category || '',
    lat: null,
    lng: null,
    accuracy: null,
    available: false,
    online: false,
    lastSeen: Date.now(),
  };
  devices.push(device);
  return device;
}

function ensureDevice(userId) {
  const existing = getDevice(userId);
  const user = db.findById(userId);
  if (!user) throw new HttpError(404, 'User profile not found');
  if (existing) {
    existing.emailVerified = isEmailVerified(user);
    existing.username = user.username;
    existing.spot = user.spot || user.username;
    const creatorProfile = db.findCreatorProfileByUserId(userId);
    existing.creatorProfileId = creatorProfile?.identity_id || null;
    existing.businessName = creatorProfile?.business_name || '';
    existing.category = creatorProfile?.category || '';
    existing.hasProfilePhoto = Boolean(creatorProfile?.profile_photo);
    const personalIdentity = db.findPersonalIdentityByAccountId(userId);
    existing.personalProfileId = personalIdentity?.id || null;
    existing.personalMapVisible = Boolean(personalIdentity?.show_on_map);
    existing.personalSharingMode = personalIdentity?.sharing_mode === 'friends' &&
      Number.isFinite(personalIdentity.sharing_expires_at) &&
      personalIdentity.sharing_expires_at > Date.now()
      ? 'friends'
      : 'ghost';
    existing.personalSharingExpiresAt = existing.personalSharingMode === 'friends'
      ? personalIdentity.sharing_expires_at
      : null;
    existing.hasPersonalPhoto = Boolean(user.profile_photo);
    existing.allowGeminiPhotoMatching = user.allow_gemini === 1;
    existing.acceptBookings = creatorProfile?.accept_bookings === 1;
    existing.available = isCreatorAvailabilityActive(creatorProfile);
    existing.availableUntil = existing.available
      ? creatorProfile.available_until
      : null;
    if (!existing.available) {
      existing.online = false;
      removeAvailablePosition(userId);
    }
    return existing;
  }
  return createDevice(user);
}

function removeAvailablePosition(userId) {
  const removed = availablePositions.delete(userId);
  const device = getDevice(userId);
  if (device) {
    device.lat = null;
    device.lng = null;
    device.accuracy = null;
  }
  return removed;
}

function clearCreatorAvailability(userId) {
  return clearCreatorAvailabilityState(userId, devices, availablePositions);
}

function removeStudentPosition(userId) {
  studentPositions.delete(userId);
}

function clearUserLocations(userId) {
  removeAvailablePosition(userId);
  removeStudentPosition(userId);
  for (const socketId of socketsByUserId.get(userId) || []) {
    const socket = io?.sockets.sockets.get(socketId);
    if (!socket) continue;
    socket.data.location = null;
    socket.data.radarRadius = null;
    socket.data.radarSearchId = null;
  }
}

function hidePersonalSharing(userId) {
  const changed = db.hidePersonalSharingForAccount(userId);
  const device = getDevice(userId);
  if (device) {
    device.personalSharingMode = 'ghost';
    device.personalSharingExpiresAt = null;
  }
  removeStudentPosition(userId);
  return changed;
}

function updateStudentPosition(userId, position, socketId = null) {
  const device = getDevice(userId);
  if (!device ||
      !Number.isSafeInteger(device.personalProfileId) ||
      !isPersonalSharingActive(device) ||
      device.emailVerified !== true) {
    removeStudentPosition(userId);
    return false;
  }

  studentPositions.set(userId, {
    lat: position.lat,
    lng: position.lng,
    accuracy: position.accuracy || 0,
    updatedAt: position.updatedAt || Date.now(),
    socketId,
  });
  return true;
}

function updateAvailablePosition(userId, position, socketId = null) {
  const device = getDevice(userId);
  if (!device || !Number.isSafeInteger(device.creatorProfileId) ||
      device.emailVerified !== true ||
      device.available !== true || device.online !== true ||
      !Number.isSafeInteger(device.availableUntil) ||
      device.availableUntil <= Date.now()) {
    removeAvailablePosition(userId);
    return false;
  }

  const location = {
    lat: position.lat,
    lng: position.lng,
    accuracy: position.accuracy || 0,
    updatedAt: position.updatedAt || Date.now(),
    socketId,
  };
  availablePositions.set(userId, location);
  device.lat = location.lat;
  device.lng = location.lng;
  device.accuracy = location.accuracy;
  device.lastSeen = location.updatedAt;
  return true;
}

function syncStudentPositionFromSockets(userId) {
  const device = getDevice(userId);
  const socketIds = socketsByUserId.get(userId);
  if (!device || !isPersonalSharingActive(device) ||
      device.emailVerified !== true || !socketIds || !io) {
    removeStudentPosition(userId);
    return;
  }

  const latest = [...socketIds]
    .map((socketId) => io.sockets.sockets.get(socketId))
    .filter((socket) => {
      if (!socket?.data.location) return false;
      const currentSession = db.findSession(socket.data.sessionId);
      return currentSession?.user?.id === userId &&
        currentSession.user.activeIdentityType === 'personal';
    })
    .map((socket) => ({ socket, position: socket.data.location }))
    .sort((first, second) => second.position.updatedAt - first.position.updatedAt)[0];
  if (!latest || Date.now() - latest.position.updatedAt > LOCATION_TTL_MS) {
    removeStudentPosition(userId);
    return;
  }
  updateStudentPosition(userId, latest.position, latest.socket.id);
}

function syncAvailablePositionFromSockets(userId) {
  const device = getDevice(userId);
  const socketIds = socketsByUserId.get(userId);
  if (!device || !device.available || !socketIds || !io) {
    removeAvailablePosition(userId);
    return;
  }

  const latest = [...socketIds]
    .map((socketId) => io.sockets.sockets.get(socketId))
    .filter((socket) => {
      if (!socket?.data.location) return false;
      const currentSession = db.findSession(socket.data.sessionId);
      return currentSession?.user?.id === userId &&
        currentSession.user.activeIdentityType === 'creator' &&
        currentSession.user.creatorProfile?.id === currentSession.user.activeIdentityId;
    })
    .map((socket) => ({ socket, position: socket.data.location }))
    .sort((first, second) => second.position.updatedAt - first.position.updatedAt)[0];
  if (!latest || Date.now() - latest.position.updatedAt > LOCATION_TTL_MS) {
    removeAvailablePosition(userId);
    return;
  }
  updateAvailablePosition(userId, latest.position, latest.socket.id);
}

function getCurrentSocketUser(socket) {
  const session = db.findSession(socket.data.sessionId);
  if (!session?.user?.id || !session.user.role || session.user.role === 'admin' ||
      !Number.isSafeInteger(session.user.age_confirmed_at) ||
      session.user.age_confirmed_at <= 0 ||
      db.isAccountSuspended(session.user.id)) {
    socket.disconnect(true);
    return null;
  }
  socket.data.user = session.user;
  socket.data.userId = session.user.id;
  return session.user;
}

function nearbyRadarResults({
  user,
  position,
  radius,
  devices: radarDevices,
  sessionId,
  filter,
  now = Date.now(),
}) {
  const isBlockedBetween = (firstId, secondId) =>
    db.areUsersBlocked(firstId, secondId);
  const canUseFriends = user.activeIdentityType === 'personal';
  // Reciprocal friends visibility: a Student only sees friends while they
  // are themselves sharing (unexpired Friends mode). Available Creators are
  // unaffected (see the creators call below for non-Friends filters).
  const requesterIdentity = canUseFriends
    ? db.findPersonalIdentityByAccountId(user.id)
    : null;
  const requesterIsSharing = canUseFriends &&
    isEmailVerified(user) &&
    requesterIdentity?.sharing_mode === 'friends' &&
    Number.isFinite(requesterIdentity.sharing_expires_at) &&
    requesterIdentity.sharing_expires_at > now;
  const includeCreator = filter === 'friends'
    ? (creatorUserId) => canUseFriends && requesterIsSharing &&
      db.hasAcceptedFriendship(user.id, creatorUserId)
    : undefined;
  const creators = filter === 'friends' && !canUseFriends
    ? []
    : getNearbyCreators({
        requesterId: user.id,
        requesterPosition: position,
        radius,
        positions: availablePositions,
        devices: radarDevices,
        sessionId,
        isBlockedBetween,
        includeCreator,
        now,
      });
  const students = filter === 'creators'
    ? []
    : getNearbyStudents({
        requesterId: user.id,
        requesterIdentityType: user.activeIdentityType,
        requesterIsSharing,
        requesterPosition: position,
        radius,
        positions: studentPositions,
        devices: radarDevices,
        isBlockedBetween,
        hasAcceptedFriendship: (firstId, secondId) =>
          db.hasAcceptedFriendship(firstId, secondId),
        sessionId,
        now,
      });
  return { creators, students };
}

function radarPayload(
  socket,
  radius = socket.data.radarRadius,
  filter = socket.data.radarFilter || 'all',
) {
  const user = getCurrentSocketUser(socket);
  if (!user || user.role === 'admin' || !user.activeIdentityId ||
      !socket.data.location ||
      Date.now() - socket.data.location.updatedAt > LOCATION_TTL_MS ||
      !RADAR_RADII.includes(radius)) return null;
  const radarDevices = verifiedRadarDevices();
  const nearby = nearbyRadarResults({
    user,
    position: socket.data.location,
    radius,
    devices: radarDevices,
    sessionId: socket.data.sessionId,
    filter,
  });
  return {
    radius,
    filter,
    searchId: socket.data.radarSearchId || null,
    ...nearby,
  };
}

function broadcastRadarUpdates() {
  if (!io) return;
  for (const socket of io.sockets.sockets.values()) {
    if (!RADAR_RADII.includes(socket.data.radarRadius)) continue;
    const payload = radarPayload(socket);
    if (payload) socket.emit('radar:update', payload);
  }
}

function registerSocketForUser(socket) {
  const userId = socket.data.userId;
  let socketIds = socketsByUserId.get(userId);
  if (!socketIds) {
    socketIds = new Set();
    socketsByUserId.set(userId, socketIds);
  }
  socketIds.add(socket.id);
  socket.join(`user:${userId}`);
}

function unregisterSocketForUser(socket) {
  const userId = socket.data.userId;
  const socketIds = socketsByUserId.get(userId);
  if (!socketIds) return;
  socketIds.delete(socket.id);
  if (socketIds.size === 0) {
    socketsByUserId.delete(userId);
    removeAvailablePosition(userId);
    removeStudentPosition(userId);
    broadcastRadarUpdates();
    return;
  }

  if (studentPositions.get(userId)?.socketId === socket.id) {
    syncStudentPositionFromSockets(userId);
    broadcastRadarUpdates();
  }
  if (availablePositions.get(userId)?.socketId === socket.id) {
    syncAvailablePositionFromSockets(userId);
    broadcastRadarUpdates();
  }
}

function pauseSocketLocation(socket) {
  socket.data.location = null;
  socket.data.radarRadius = null;
  if (availablePositions.get(socket.data.userId)?.socketId === socket.id) {
    syncAvailablePositionFromSockets(socket.data.userId);
  }
  if (studentPositions.get(socket.data.userId)?.socketId === socket.id) {
    syncStudentPositionFromSockets(socket.data.userId);
  }
  broadcastRadarUpdates();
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

function requireSession(
  req,
  allowUnconfirmedAge = false,
  allowUnacceptedPrivacyPolicy = false,
) {
  if (!req.session) throw new HttpError(401, 'Please log in to continue');
  if (db.isAccountSuspended(req.session.user.id)) {
    throw new HttpError(403, ACCOUNT_UNAVAILABLE_MESSAGE);
  }
  if (!allowUnacceptedPrivacyPolicy &&
      needsLegalAcceptance(req.session.user)) {
    throw new HttpError(428, 'Accept the updated Privacy Policy and Terms of Service to continue.');
  }
  if (!allowUnconfirmedAge &&
      (!Number.isSafeInteger(req.session.user.age_confirmed_at) ||
       req.session.user.age_confirmed_at <= 0)) {
    throw new HttpError(403, 'Confirm that you are 18 or older to continue.');
  }
  return req.session.user;
}

function getPostLoginRedirect(user) {
  if (!Number.isSafeInteger(user.age_confirmed_at) || user.age_confirmed_at <= 0) {
    return '/confirm-age';
  }
  if (needsLegalAcceptance(user)) {
    return '/accept-privacy';
  }
  if (user.role !== null) return '/home';
  return isEmailVerified(user)
    ? '/who-are-you'
    : user.email
      ? '/verify-email'
      : '/home';
}

function requireRole(req, role) {
  const user = requireSession(req);
  if (user.role !== role) throw new HttpError(403, 'You do not have access to this resource');
  return user;
}

function requirePersonalIdentity(req) {
  const user = requireVerifiedEmail(requireSession(req));
  if (!user.role || user.role === 'admin' || user.activeIdentityType !== 'personal') {
    throw new HttpError(403, 'Switch to your personal profile to use this feature.');
  }
  return user;
}

function requireActiveCreator(req) {
  const user = requireVerifiedEmail(requireSession(req));
  if (!user.role || user.role === 'admin' || !canSetAvailability(user)) {
    throw new HttpError(403, 'Switch to a completed Creator profile to use this feature.');
  }
  return user;
}

function requireMemberIdentity(req) {
  const user = requireVerifiedEmail(requireSession(req));
  if (!user.role || user.role === 'admin' ||
      !user.activeIdentityId ||
      !['personal', 'creator'].includes(user.activeIdentityType)) {
    throw new HttpError(403, 'Choose a profile identity before continuing.');
  }
  return user;
}

function disconnectSessionSockets(sessionId) {
  if (!io) return;
  for (const socket of io.sockets.sockets.values()) {
    if (socket.data.sessionId === sessionId) socket.disconnect(true);
  }
}

function disconnectUserSockets(userId) {
  if (!io) return;
  for (const socket of io.sockets.sockets.values()) {
    if (socket.data.userId === userId) socket.disconnect(true);
  }
}

function clearUserRadarSearches(userId) {
  for (const [searchId, search] of radarSearches) {
    if (search.userId === userId) radarSearches.delete(searchId);
  }
}

function removeUserFromLiveNetwork(userId) {
  const device = getDevice(userId);
  if (device) {
    device.available = false;
    device.online = false;
  }
  db.setCreatorAvailabilityToggleRequired(userId, true);
  removeAvailablePosition(userId);
  clearUserRadarSearches(userId);
  radarContinuationRequestTimes.delete(userId);
  disconnectUserSockets(userId);
  broadcastRadarUpdates();
}

async function deleteAccountForUser(userId) {
  if (db.hasFutureAcceptedBooking(userId)) {
    throw new HttpError(409, 'Resolve your accepted future bookings before deleting your account.');
  }
  const account = db.findById(userId);
  if (!account) throw new HttpError(404, 'Account not found.');
  const ownedFiles = db.listOwnedFilesForAccount(userId);
  db.hidePersonalSharingForAccount(userId);
  if (!db.deleteAccount(userId)) {
    throw new HttpError(409, 'Account could not be deleted.');
  }
  disconnectUserSockets(userId);
  removeAvailablePosition(userId);
  removeStudentPosition(userId);
  clearUserRadarSearches(userId);
  radarContinuationRequestTimes.delete(userId);
  const device = getDevice(userId);
  if (device) {
    devices.splice(devices.indexOf(device), 1);
  }
  broadcastRadarUpdates();
  let filesDeleted = true;
  let orphansDeleted = 0;
  try {
    await removeOwnedAccountFiles(ownedFiles);
  } catch (error) {
    filesDeleted = false;
    console.error(`[ACCOUNT] Account ${userId} was deleted, but some registered files remain:`, error instanceof Error ? `${error.name}: ${error.message}` : 'Unknown error');
  }
  try {
    orphansDeleted = await removeOrphanedUploadFiles();
  } catch (error) {
    console.error(`[ACCOUNT] Account ${userId} was deleted, but orphaned uploads could not be cleaned up:`, error instanceof Error ? `${error.name}: ${error.message}` : 'Unknown error');
  }
  const noticeSent = await sendAccountNotice(
    isEmailVerified(account) ? account.email : null,
    'Your TheUniGallery account was deleted',
    'Your TheUniGallery account has been deleted. If you did not request this, contact support.',
    'Account deletion',
  );
  return { filesDeleted, orphansDeleted, noticeSent };
}

async function performAccountDeletion(user, res) {
  const { filesDeleted, orphansDeleted, noticeSent } = await deleteAccountForUser(user.id);
  clearSessionCookie(res);
  sendJSON(res, 200, { ok: true, filesDeleted, orphansDeleted, noticeSent });
}

function requireSameOriginMutation(req) {
  requireSameOriginAdminMutation(req);
}

function requireSameOriginAdminMutation(req) {
  const origin = req.headers.origin;
  if (typeof origin !== 'string') {
    throw new HttpError(403, 'A same-origin request is required.');
  }
  let originValue;
  try {
    originValue = new URL(origin).origin;
  } catch {
    throw new HttpError(403, 'A same-origin request is required.');
  }
  const allowed = new Set(allowedOrigins);
  if (process.env.APP_BASE_URL) {
    allowed.add(new URL(process.env.APP_BASE_URL).origin);
  }
  if (!allowed.has(originValue) && !isAllowedRequestOrigin(originValue, req)) {
    throw new HttpError(403, 'A same-origin request is required.');
  }
}

function googleOAuthConfiguration() {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new HttpError(
      503,
      'Google sign-in is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.',
    );
  }
  return { clientId, clientSecret };
}

function enforceGoogleAuthRateLimit(req, userId = null) {
  if (!takeRateLimit(
    googleAuthIpRequestTimes,
    requestIp(req),
    MAX_GOOGLE_AUTH_REQUESTS_PER_IP,
    GOOGLE_AUTH_RATE_WINDOW_MS,
  )) {
    throw new HttpError(429, 'Too many Google sign-in attempts. Try again later.');
  }
  if (userId !== null && !takeRateLimit(
    googleAuthAccountRequestTimes,
    userId,
    MAX_GOOGLE_AUTH_REQUESTS_PER_ACCOUNT,
    GOOGLE_AUTH_RATE_WINDOW_MS,
  )) {
    throw new HttpError(429, 'Too many Google sign-in attempts. Try again later.');
  }
}

async function verifyGoogleActionPassword(user, body) {
  const account = db.getGoogleLinkDetails(user.id);
  if (!account) {
    throw new HttpError(401, 'Could not verify account credentials. Please retry.');
  }
  if (!account.passwordLoginEnabled) return false;
  if (typeof body.currentPassword !== 'string' ||
      body.currentPassword.length < 1 ||
      body.currentPassword.length > 128 ||
      !(await verifyPassword(body.currentPassword, account.passwordHash))) {
    throw new HttpError(401, 'Could not verify account credentials. Please retry.');
  }
  return true;
}

function endOtherAccountSessions(userId, currentSessionId) {
  const endedSessionIds = db.deleteOtherSessionsForUser(userId, currentSessionId);
  for (const sessionId of endedSessionIds) disconnectSessionSockets(sessionId);
}

function normalizeCreatorBusinessName(value) {
  if (typeof value !== 'string') throw new HttpError(400, 'Business name is required.');
  const normalized = normalizeCreatorName(value);
  if (!normalized) {
    const key = value.trim().normalize('NFKC').toLocaleLowerCase('en-US');
    if (RESERVED_CREATOR_NAMES.has(key)) {
      throw new HttpError(400, 'That business name is reserved.');
    }
    throw new HttpError(
      400,
      `Business name must be ${CREATOR_NAME_MIN_LENGTH}–${CREATOR_NAME_MAX_LENGTH} characters.`,
    );
  }
  return normalized;
}

function normalizeProfileDisplayName(value) {
  if (typeof value !== 'string') {
    throw new HttpError(400, 'Display name must be text.');
  }
  const displayName = value.normalize('NFC').trim().replace(/\s+/gu, ' ');
  if (/[<>]/u.test(displayName)) {
    throw new HttpError(400, 'Display name must be plain text.');
  }
  if (!/[\p{L}\p{N}]/u.test(displayName)) {
    throw new HttpError(400, 'Display name must include a letter or number.');
  }
  const displayNameLength = Array.from(displayName).length;
  if (displayNameLength < 2 || displayNameLength > 40) {
    throw new HttpError(400, 'Display name must be 2 to 40 characters.');
  }
  return displayName;
}

function normalizeCreatorCategory(value, existingCategory = '') {
  const category = typeof value === 'string' ? value.trim() : '';
  if (!CREATOR_CATEGORIES.has(category) && category !== existingCategory) {
    throw new HttpError(400, 'Choose one of the listed Creator categories.');
  }
  return category;
}

function normalizeCreatorGear(value) {
  if (!Array.isArray(value) ||
      value.some((item) => typeof item !== 'string' || !CREATOR_GEAR.has(item)) ||
      new Set(value).size !== value.length) {
    throw new HttpError(400, 'Choose only the listed gear options.');
  }
  return value;
}

function parseCreatorGear(value, existingGear = '[]') {
  if (value === undefined) {
    try {
      return JSON.parse(existingGear || '[]');
    } catch (error) {
      throw new Error('Stored Creator gear data is invalid.', { cause: error });
    }
  }
  return normalizeCreatorGear(value);
}

function parseHourlyRateMinor(body, currentValue = null, category = '') {
  try {
    return parseCreatorHourlyRateMinor(body, currentValue, category);
  } catch (error) {
    if (error instanceof CreatorPriceValidationError) {
      throw new HttpError(400, error.message);
    }
    throw error;
  }
}

function requireAdminToken(req) {
  const expected = process.env.ADMIN_TOKEN;
  const provided = req.headers['x-admin-token'];
  if (!expected) throw new HttpError(503, 'Admin access is not configured');
  if (typeof provided !== 'string') throw new HttpError(401, 'Admin authorization required');
  const expectedHash = crypto.createHash('sha256').update(expected).digest();
  const providedHash = crypto.createHash('sha256').update(provided).digest();
  if (!crypto.timingSafeEqual(expectedHash, providedHash)) {
    throw new HttpError(403, 'Invalid admin token');
  }
}

function requireAdminAccess(req, route, checkToken = false) {
  const ipKey = `${route}:${requestIp(req)}`;
  if (!takeRateLimit(
    adminIpRequestTimes,
    ipKey,
    MAX_ADMIN_REQUESTS_PER_MINUTE,
    ADMIN_RATE_WINDOW_MS,
  )) {
    throw new HttpError(429, 'Too many admin requests. Try again later.');
  }

  const admin = requireRole(req, 'admin');
  if (!takeRateLimit(
    adminUserRequestTimes,
    `${route}:${admin.id}`,
    MAX_ADMIN_REQUESTS_PER_MINUTE,
    ADMIN_RATE_WINDOW_MS,
  )) {
    throw new HttpError(429, 'Too many admin requests. Try again later.');
  }
  if (checkToken) requireAdminToken(req);
  return admin;
}

function auditAdminMessageRead(admin, report) {
  const createdAt = Date.now();
  db.insertModerationAudit({
    admin_id: admin.id,
    report_id: report.id,
    action: 'messages.read',
    target_type: 'message',
    target_id: report.target_id,
    reason: 'Admin read reported message.',
    created_at: createdAt,
  });
  console.info('[ADMIN_AUDIT]', JSON.stringify({
    adminId: admin.id,
    reportId: report.id,
    action: 'messages.read',
    targetType: 'message',
    targetId: report.target_id,
    createdAt,
  }));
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

const actionRateLimiter = createActionRateLimiter();

function takeActionRateLimit(req, userId, action, limits) {
  const key = userId ? `u:${userId}:${action}` : `ip:${requestIp(req)}:${action}`;
  return actionRateLimiter.take(key, limits);
}

function throwIfActionRateLimited(result, message) {
  if (!result.allowed) {
    throw new HttpError(429, message, result.retryAfterSeconds);
  }
}

function moderationReason(value) {
  const reason = typeof value === 'string' ? value.trim() : '';
  if (reason.length < 3 || reason.length > 500) {
    throw new HttpError(400, 'Enter a reason between 3 and 500 characters.');
  }
  if (containsCoordinatePair(reason)) {
    throw new HttpError(400, 'Reasons must not contain location coordinates.');
  }
  return reason;
}

function parseSuspensionEnd(value, now = Date.now()) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') {
    throw new HttpError(400, 'The suspension end date is invalid.');
  }
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || timestamp <= now) {
    throw new HttpError(400, 'The suspension end date must be in the future.');
  }
  return timestamp;
}

function suspendAccount(
  admin,
  targetUser,
  reason,
  endsAt,
  now = Date.now(),
  reportAction = null,
) {
  if (admin.id === targetUser.id || targetUser.role === 'admin') {
    throw new HttpError(403, 'This account cannot be suspended.');
  }
  db.expireAccountSuspensions(now);
  try {
    db.createAccountSuspensionWithAudit({
      user_id: targetUser.id,
      suspended_by: admin.id,
      reason,
      suspended_at: now,
      ends_at: endsAt,
    }, {
      admin_id: admin.id,
      report_id: reportAction?.id || null,
      action: reportAction ? 'report.suspend' : 'user.suspend',
      target_type: 'account',
      target_id: String(targetUser.id),
      reason,
      created_at: now,
    }, reportAction);
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      throw new HttpError(409, 'This account is already suspended.');
    }
    if (error.code === 'MODERATION_CONFLICT') {
      throw new HttpError(409, 'The report changed. Refresh and try again.');
    }
    throw error;
  }
  db.deleteSessionsForUser(targetUser.id);
  hidePersonalSharing(targetUser.id);
  removeUserFromLiveNetwork(targetUser.id);
}

function unsuspendAccount(admin, targetUser, reason, now = Date.now()) {
  const suspension = db.findActiveAccountSuspension(targetUser.id, now);
  if (!suspension) throw new HttpError(409, 'This account is not suspended.');
  const changed = db.updateAccountSuspensionWithAudit({
    id: suspension.id,
    status: 'unsuspended',
    unsuspended_by: admin.id,
    unsuspended_at: now,
  }, {
    admin_id: admin.id,
    report_id: null,
    action: 'user.unsuspend',
    target_type: 'account',
    target_id: String(targetUser.id),
    reason,
    created_at: now,
  });
  if (!changed) throw new HttpError(409, 'This account is not suspended.');
  db.setCreatorAvailabilityToggleRequired(targetUser.id, true);
  return suspension;
}

function allowRejectedLocationUpdate(userId, now) {
  return takeRateLimit(
    rejectedLocationUpdateTimes,
    userId,
    MAX_REJECTED_LOCATION_UPDATES_PER_MINUTE,
    REJECTED_LOCATION_UPDATE_WINDOW_MS,
    now,
  );
}

function requestHeaderValue(req, name) {
  const value = req.headers[name];
  return typeof value === 'string' ? value : null;
}

function requestIp(req) {
  if (trustedProxyHeader) {
    const clientIp = normalizeIpAddress(req.headers[trustedProxyHeader]);
    if (clientIp) return clientIp;
  }

  const peerIp = normalizeIpAddress(req.socket.remoteAddress);
  if (!peerIp || !trustedProxyIps.has(peerIp)) return peerIp || 'unknown';

  const forwardedFor = req.headers['x-forwarded-for'];
  if (typeof forwardedFor !== 'string' || forwardedFor.length > 1024) return peerIp;
  const forwardedHops = forwardedFor.split(',').map(normalizeIpAddress);
  if (forwardedHops.length === 0 || forwardedHops.some((ip) => !ip)) return peerIp;

  for (let index = forwardedHops.length - 1; index >= 0; index -= 1) {
    if (!trustedProxyIps.has(forwardedHops[index])) return forwardedHops[index];
  }
  return forwardedHops[0] || peerIp;
}

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function isValidEmail(email) {
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function isValidPhone(phone) {
  if (!phone) return true;
  if (phone.length > 40 || !/^\+?[0-9\s().-]+$/.test(phone)) return false;
  const digitCount = phone.replace(/\D/g, '').length;
  return digitCount >= 7 && digitCount <= 15;
}

function passwordResetUrl(token) {
  const configuredBase = process.env.APP_BASE_URL;
  if (!configuredBase) throw new Error('APP_BASE_URL is required.');
  const base = new URL(configuredBase);
  if (!['http:', 'https:'].includes(base.protocol) ||
      base.username || base.password || base.pathname !== '/' || base.search || base.hash ||
      (process.env.NODE_ENV === 'production' && base.protocol !== 'https:')) {
    throw new Error('APP_BASE_URL must be an HTTP(S) origin.');
  }
  const link = new URL('/reset-password', base.origin);
  link.searchParams.set('token', token);
  return link.toString();
}

async function sendEmail({ to, subject, text, verificationCode, resetLink }) {
  return deliverEmail({ to, subject, text, verificationCode, resetLink });
}

async function sendAccountNotice(email, subject, text, label) {
  if (!email) return false;
  const missingEmailConfig = [];
  if (!process.env.RESEND_API_KEY?.trim()) missingEmailConfig.push('RESEND_API_KEY');
  if (!process.env.EMAIL_FROM?.trim()) missingEmailConfig.push('EMAIL_FROM');
  if (missingEmailConfig.length > 0) {
    console.warn(
      `[AUTH] Cannot deliver the ${label.toLowerCase()} notice. Missing ${missingEmailConfig.join(', ')}.`,
    );
    return false;
  }
  try {
    await sendEmail({ to: email, subject, text });
    return true;
  } catch (error) {
    console.error(`[AUTH] ${label} succeeded, but its email notice could not be sent:`, error);
    return false;
  }
}

async function removeOwnedAccountFiles(files) {
  const removed = new Set();
  for (const file of files) {
    if (typeof file.file_name !== 'string') continue;
    let directory;
    let validName = false;
    if ((file.kind === 'avatar' || file.kind === 'creator-avatar') &&
        /^avatar_[0-9a-f-]{36}\.jpg$/i.test(file.file_name)) {
      directory = UPLOADS_DIR;
      validName = true;
    } else if (file.kind === 'avatar' || file.kind === 'creator-avatar') {
      if (/^data:image\/(?:jpeg|png|webp);base64,/.test(file.file_name)) continue;
      throw new Error('A registered avatar file has an invalid filename.');
    } else if (file.kind === 'post') {
      if (!/^[0-9a-f-]{36}\.jpg$/i.test(file.file_name)) {
        throw new Error('A registered post file has an invalid filename.');
      }
      directory = POST_UPLOADS_DIR;
      validName = true;
    } else if (file.kind === 'upload') {
      if (!PORTFOLIO_FILENAME_PATTERN.test(file.file_name)) {
        throw new Error('A registered upload file has an invalid filename.');
      }
      directory = UPLOADS_DIR;
      validName = true;
    }
    if (!validName) continue;

    const filePath = path.join(directory, file.file_name);
    if (removed.has(filePath)) continue;
    removed.add(filePath);
    try {
      await fs.promises.unlink(filePath);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
}

const ORPHAN_UPLOAD_MIN_AGE_MS = 60 * 60 * 1000;

function isManagedUploadFileName(fileName) {
  return /^avatar_[0-9a-f-]{36}\.jpg$/i.test(fileName) ||
    PORTFOLIO_FILENAME_PATTERN.test(fileName) ||
    /^[0-9a-f-]{36}\.jpg$/i.test(fileName);
}

// Remove files that no account row references any more (for example, an
// upload that was written to disk but whose database row was never created).
// Only known upload-file names older than one hour are touched, so a file
// that is still being written is never removed.
async function removeOrphanedUploadFiles(now = Date.now()) {
  const registered = new Set(db.listRegisteredFileNames());
  let removed = 0;
  for (const directory of [UPLOADS_DIR, POST_UPLOADS_DIR]) {
    let entries;
    try {
      entries = await fs.promises.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !isManagedUploadFileName(entry.name)) continue;
      if (registered.has(entry.name)) continue;
      const filePath = path.join(directory, entry.name);
      try {
        const stat = await fs.promises.stat(filePath);
        if (now - stat.mtimeMs < ORPHAN_UPLOAD_MIN_AGE_MS) continue;
        await fs.promises.unlink(filePath);
        removed += 1;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
  }
  return removed;
}

function emailVerificationFailure(error) {
  if (error instanceof EmailServiceError) {
    const isDevelopment = process.env.NODE_ENV === 'development';
    if (error.code === 'EMAIL_NOT_CONFIGURED') {
      return {
        status: 503,
        message: isDevelopment
          ? `We could not send the verification email. ${error.message}`
          : 'We could not send the verification email. Please try again later.',
      };
    }
    if (error.code === 'EMAIL_PROVIDER_UNSUPPORTED') {
      return {
        status: 503,
        message: isDevelopment
          ? 'The configured email provider is unsupported. EMAIL_PROVIDER must be resend.'
          : 'We could not send the verification email. Please try again later.',
      };
    }
    return {
      status: 503,
      message: 'We could not send the verification email. Please try again later.',
    };
  }

  if (!(error instanceof EmailVerificationError)) return null;
  switch (error.code) {
    case 'EMAIL_HASH_SECRET_NOT_CONFIGURED':
      return {
        status: 503,
        message: 'Email verification is not configured. Set EMAIL_VERIFICATION_HMAC_KEY in .env.',
      };
    case 'EMAIL_REQUIRED':
      return { status: 409, message: 'Add an email address before verifying it.' };
    case 'EMAIL_CHANGE_INVALID':
      return { status: 400, message: 'Enter a different email address.' };
    case 'EMAIL_CHANGE_NOT_ALLOWED':
      return { status: 409, message: 'A verified email address cannot be changed here.' };
    case 'EMAIL_RESEND_COOLDOWN':
      return {
        status: 429,
        message: 'Wait before requesting another verification code.',
        retryAfterSeconds: error.retryAfterSeconds,
      };
    case 'EMAIL_SEND_RATE_LIMITED':
      return {
        status: 429,
        message: 'You can request up to 5 verification codes per hour.',
        retryAfterSeconds: error.retryAfterSeconds,
      };
    case 'EMAIL_CODE_EXPIRED':
      return { status: 400, message: 'That code has expired. Request a new one.' };
    case 'EMAIL_CODE_ATTEMPTS_EXCEEDED':
      return { status: 429, message: 'Too many incorrect attempts. Request a new code.' };
    case 'EMAIL_CODE_WRONG':
    case 'EMAIL_CODE_INVALID':
      return { status: 400, message: 'That verification code is incorrect.' };
    case 'EMAIL_CODE_MISSING':
      return { status: 400, message: 'Request a verification code first.' };
    case 'EMAIL_VERIFY_STATE_CHANGED':
      return { status: 409, message: 'Your email status changed. Refresh and try again.' };
    default:
      return null;
  }
}

function respondEmailVerificationError(res, error) {
  const failure = emailVerificationFailure(error);
  if (!failure) return false;
  sendJSON(res, failure.status, {
    ok: false,
    error: failure.message,
    ...(failure.retryAfterSeconds
      ? { retryAfterSeconds: failure.retryAfterSeconds }
      : {}),
  });
  return true;
}

async function sendPasswordResetEmail(email) {
  const user = db.findByEmail(email);
  if (!user || !isEmailVerified(user)) return;

  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const now = Date.now();
  db.upsertPasswordResetToken({
    user_id: user.id,
    token_hash: tokenHash,
    expires_at: now + PASSWORD_RESET_TTL_MS,
    created_at: now,
  });

  try {
    const link = passwordResetUrl(token);
    await sendEmail({
      to: email,
      subject: 'Reset your TheUniGallery password',
      text: `Use this link within 30 minutes to reset your password:\n${link}`,
      resetLink: link,
    });
  } catch (error) {
    db.deletePasswordResetTokenByHash(tokenHash);
    console.error('[AUTH] Password reset email delivery failed.', {
      name: error instanceof Error ? error.name : 'Error',
    });
  }
}

function queuePasswordResetEmail(email) {
  setImmediate(() => {
    void sendPasswordResetEmail(email).catch((error) => {
      console.error('[AUTH] Password reset could not be processed.', {
        name: error instanceof Error ? error.name : 'Error',
      });
    });
  });
}

function passwordResetResponse() {
  return {
    ok: true,
    message: "If that email has an account, we've sent a link.",
  };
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
        !hasCurrentFaceMatchConsent(client.id) ||
        db.areUsersBlocked(client.id, photographer.userId) ||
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
  const billingBlock = geminiBillingBlock();
  if (billingBlock) throw new Error(billingBlock);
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

function hasBookingTimePassed(date, time, now = Date.now()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    return false;
  }
  const scheduledAt = Date.parse(`${date}T${time}:00Z`);
  if (!Number.isFinite(scheduledAt) ||
      new Date(scheduledAt).toISOString().slice(0, 16) !== `${date}T${time}`) {
    return false;
  }
  return scheduledAt <= now;
}

function publicBooking(row) {
  const creator = db.findCreatorProfileByUserId(row.photographer_id);
  const unavailable = db.isAccountSuspended(row.client_id) ||
    db.isAccountSuspended(row.photographer_id);
  const isCompleted = Number.isSafeInteger(row.completed_at) &&
    row.completed_at > 0;
  return {
    id: row.id,
    creatorId: creator?.identity_id || null,
    date: row.event_date,
    time: row.event_time,
    details: row.details,
    status: isCompleted ? 'completed' : row.status,
    completedAt: isCompleted ? new Date(row.completed_at).toISOString() : null,
    canMarkComplete: !unavailable && !isCompleted &&
      row.status === 'accepted' &&
      hasBookingTimePassed(row.event_date, row.event_time),
    unavailable,
    createdAt: row.created_at,
  };
}

function broadcastChatMessage(message) {
  if (!io || !message) return;
  const payload = { message: publicMessage(message) };
  const rooms = new Set();
  if (Number.isSafeInteger(Number(message.fromId))) {
    rooms.add(`user:${message.fromId}`);
  }
  if (Number.isSafeInteger(Number(message.toId))) {
    rooms.add(`user:${message.toId}`);
  }
  for (const room of rooms) {
    io.to(room).emit('chat:message', payload);
  }
}

function broadcastChatDelete(messageId, fromId, toId) {
  if (!io) return;
  const payload = { id: messageId };
  const rooms = new Set();
  if (Number.isSafeInteger(Number(fromId))) {
    rooms.add(`user:${fromId}`);
  }
  if (Number.isSafeInteger(Number(toId))) {
    rooms.add(`user:${toId}`);
  }
  for (const room of rooms) {
    io.to(room).emit('chat:delete', payload);
  }
}

function pushMessage(fields) {
  const message = db.insertMessage({ ...fields, time: Date.now() });
  broadcastChatMessage(message);
  return message;
}

function publicMessage(message) {
  const replyToId = message?.replyToId || null;
  const replyTo = replyToId
    ? (() => {
      const target = db.findMessageById(replyToId);
      return target ? publicMessage(target) : null;
    })()
    : null;
  return {
    id: message.id,
    sender: publicIdentity(message.fromIdentityId),
    recipient: publicIdentity(message.toIdentityId),
    text: message.text,
    imageUrl: message.imageUrl || null,
    time: message.time,
    reactions: (Array.isArray(message.reactions) ? message.reactions : []).map(
      (entry) => ({ emoji: entry.emoji, identityId: Number(entry.identityId) }),
    ),
    ...(replyTo ? { replyTo } : {}),
  };
}

async function storeAvatarPhoto(dataUrl) {
  try {
    const prepared = await normalizeAvatarImage(dataUrl);
    return await writeRandomJpeg(prepared, UPLOADS_DIR, 'avatar');
  } catch (error) {
    if (error instanceof ImageUploadError) {
      throw new HttpError(error.status, error.message);
    }
    throw error;
  }
}

async function storePortfolioPhoto(dataUrl) {
  try {
    const prepared = await normalizePortfolioImage(dataUrl);
    return await writeRandomJpeg(prepared, UPLOADS_DIR, 'portfolio');
  } catch (error) {
    if (error instanceof ImageUploadError) {
      throw new HttpError(error.status, error.message);
    }
    throw error;
  }
}

async function copyModerationEvidence(sourcePath) {
  if (!sourcePath || !fs.existsSync(sourcePath)) return null;
  await fs.promises.mkdir(MODERATION_EVIDENCE_DIR, { recursive: true });
  const fileName = `evidence_${crypto.randomUUID()}.jpg`;
  await fs.promises.copyFile(
    sourcePath,
    path.join(MODERATION_EVIDENCE_DIR, fileName),
    fs.constants.COPYFILE_EXCL,
  );
  return fileName;
}

async function writeModerationEvidence(image) {
  if (!Buffer.isBuffer(image) || image.length === 0) return null;
  await fs.promises.mkdir(MODERATION_EVIDENCE_DIR, { recursive: true });
  const fileName = `evidence_${crypto.randomUUID()}.jpg`;
  await fs.promises.writeFile(
    path.join(MODERATION_EVIDENCE_DIR, fileName),
    image,
    { flag: 'wx' },
  );
  return fileName;
}

function reportedTarget(user, targetType, targetIdValue) {
  const targetId = String(targetIdValue || '').trim();
  if (!targetId || targetId.length > 64) throw new HttpError(400, 'Invalid report target.');
  if (targetType === 'profile') {
    const identityId = Number(targetId);
    const identity = Number.isSafeInteger(identityId) && identityId > 0
      ? db.findIdentityById(identityId)
      : null;
    if (!identity) throw new HttpError(404, 'Report target not found.');
    const targetUser = db.findById(identity.account_id);
    if (!targetUser) throw new HttpError(404, 'Report target not found.');
    if (identity.identity_type === 'personal') {
      // Personal profile reports carry the display name only. The snapshot
      // must never include location, distance band, email, or phone.
      const displayName = stripCoordinatePairs(
        identity.spot || identity.username || '',
      );
      return {
        id: targetId,
        targetUserId: targetUser.id,
        displayName: moderationDisplayName(targetUser.id, identityId),
        snapshot: {
          type: 'personal profile',
          displayName,
        },
      };
    }
    const profile = identity.identity_type === 'creator'
      ? db.findCreatorProfileByIdentityId(identityId)
      : null;
    if (!profile) throw new HttpError(404, 'Report target not found.');
    return {
      id: targetId,
      targetUserId: targetUser.id,
      displayName: moderationDisplayName(targetUser.id, identityId),
      snapshot: {
        type: 'creator profile',
        businessName: stripCoordinatePairs(profile.business_name),
        category: stripCoordinatePairs(profile.category),
        bio: stripCoordinatePairs(profile.bio || ''),
      },
      profilePhoto: profile.profile_photo,
    };
  }

  if (targetType === 'post') {
    const postId = Number(targetId);
    const post = Number.isSafeInteger(postId) && postId > 0
      ? db.findPostById(postId)
      : null;
    if (!post || post.removed_at !== null) throw new HttpError(404, 'Report target not found.');
    const targetUser = db.findById(post.owner_id);
    if (!targetUser) throw new HttpError(404, 'Report target not found.');
    const identity = publicIdentity(post.identity_id);
    return {
      id: targetId,
      targetUserId: targetUser.id,
      displayName: moderationDisplayName(targetUser.id, post.identity_id),
      snapshot: {
        type: 'post',
        identity: identity
          ? {
              name: stripCoordinatePairs(identity.businessName || identity.name || ''),
              category: stripCoordinatePairs(identity.category || ''),
            }
          : null,
        caption: stripCoordinatePairs(post.caption || ''),
        createdAt: post.created_at,
      },
      evidenceSource: path.join(POST_UPLOADS_DIR, path.basename(post.photo_filename)),
    };
  }

  if (targetType === 'comment') {
    const commentId = Number(targetId);
    const comment = Number.isSafeInteger(commentId) && commentId > 0
      ? db.findPostComment(commentId)
      : null;
    if (!comment || comment.post_removed_at !== null ||
        db.areUsersBlocked(user.id, comment.comment_owner_id) ||
        db.areUsersBlocked(user.id, comment.post_owner_id)) {
      throw new HttpError(404, 'Report target not found.');
    }
    const targetUser = db.findById(comment.comment_owner_id);
    if (!targetUser) throw new HttpError(404, 'Report target not found.');
    const identity = publicIdentity(comment.actor_identity_id);
    const evidence = /^[a-f0-9-]{36}\.jpg$/.test(comment.photo_filename)
      ? path.join(POST_UPLOADS_DIR, path.basename(comment.photo_filename))
      : null;
    return {
      id: targetId,
      targetUserId: targetUser.id,
      displayName: moderationDisplayName(targetUser.id, comment.actor_identity_id),
      snapshot: {
        type: 'post comment',
        identity: identity
          ? {
              name: stripCoordinatePairs(identity.businessName || identity.name || ''),
              category: stripCoordinatePairs(identity.category || ''),
            }
          : null,
        comment: stripCoordinatePairs(comment.body),
        postCaption: stripCoordinatePairs(comment.post_caption || ''),
      },
      evidenceSource: evidence,
    };
  }

  if (targetType === 'message') {
    const messageId = Number(targetId);
    const message = Number.isSafeInteger(messageId) && messageId > 0
      ? db.findMessageById(messageId)
      : null;
    if (!message) throw new HttpError(404, 'Report target not found.');
    if (message.fromId !== user.id && message.toId !== user.id) {
      throw new HttpError(404, 'Report target not found.');
    }
    if (message.fromId === user.id) {
      throw new HttpError(400, 'You cannot report your own message.');
    }
    const targetUserId = message.fromId;
    const targetUser = db.findById(targetUserId);
    if (!targetUser) throw new HttpError(404, 'Report target not found.');
    const context = db.listMessagesAround(messageId, 2)
      .map((item) => ({
        senderId: item.fromId,
        senderName: stripCoordinatePairs(item.senderName || item.fromName || 'User'),
        text: stripCoordinatePairs(item.text || ''),
        time: item.time,
      }));
    const imageName = typeof message.imageUrl === 'string'
      ? message.imageUrl.match(/^\/uploads\/([^/]+)$/)?.[1]
      : null;
    return {
      id: targetId,
      targetUserId: targetUser.id,
      displayName: moderationDisplayName(targetUser.id, message.fromIdentityId),
      snapshot: {
        type: 'chat message',
        messages: context,
      },
      evidenceSource: imageName && PORTFOLIO_FILENAME_PATTERN.test(imageName)
        ? path.join(UPLOADS_DIR, imageName)
        : null,
    };
  }

  if (targetType === 'photo') {
    const fileName = targetId;
    if (!PORTFOLIO_FILENAME_PATTERN.test(fileName) ||
        removedModerationFiles.has(fileName)) {
      throw new HttpError(404, 'Report target not found.');
    }
    const photo = db.findCreatorPhotoByFileName(fileName);
    if (!photo || db.areUsersBlocked(user.id, photo.owner_id)) {
      throw new HttpError(404, 'Report target not found.');
    }
    const targetUser = db.findById(photo.owner_id);
    if (!targetUser) throw new HttpError(404, 'Report target not found.');
    const creator = db.findCreatorProfileByIdentityId(photo.identity_id);
    return {
      id: targetId,
      targetUserId: targetUser.id,
      displayName: moderationDisplayName(targetUser.id, photo.identity_id),
      snapshot: {
        type: 'creator photo',
        fileName,
        creator: creator
          ? {
              businessName: stripCoordinatePairs(creator.business_name || ''),
              category: stripCoordinatePairs(creator.category || ''),
            }
          : null,
      },
      evidenceSource: path.join(UPLOADS_DIR, fileName),
    };
  }

  throw new HttpError(400, 'Choose a profile, post, comment, photo, or chat message to report.');
}

async function normalizePostPhoto(dataUrl) {
  const match = typeof dataUrl === 'string'
    ? dataUrl.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/)
    : null;
  if (!match || match[2].length % 4 === 1) {
    throw new HttpError(415, 'Choose a JPG, PNG, or WebP photo');
  }

  const image = Buffer.from(match[2], 'base64');
  if (image.length === 0) throw new HttpError(400, 'The selected photo is empty');
  if (image.length > MAX_POST_PHOTO_BYTES) {
    throw new HttpError(413, 'Photo must be 10 MB or smaller');
  }

  let metadata;
  try {
    metadata = await sharp(image, { limitInputPixels: 40000000 }).metadata();
  } catch {
    throw new HttpError(400, 'The selected photo could not be decoded');
  }
  if (!['jpeg', 'png', 'webp'].includes(metadata.format)) {
    throw new HttpError(415, 'Choose a JPG, PNG, or WebP photo');
  }

  try {
    return await sharp(image, { limitInputPixels: 40000000 })
      .rotate()
      .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 85 })
      .toBuffer();
  } catch {
    throw new HttpError(400, 'The selected photo could not be processed');
  }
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

// Face matching may only run while the stored consent is for the current
// LEGAL_VERSION. When the legal version changes, consent counts as stale:
// matching is effectively off (the reference photo is kept but never used)
// until the person agrees again, which re-stamps version + timestamp.
function faceMatchConsentState(userId) {
  const state = db.getFaceMatchState(userId);
  const current = state?.optIn === true && state.consentVersion === LEGAL_VERSION;
  const stale = state?.optIn === true && state.consentVersion !== LEGAL_VERSION;
  return { state, current, stale };
}

function hasCurrentFaceMatchConsent(userId) {
  return faceMatchConsentState(userId).current;
}

// Returns true when storing nextReference would change the saved reference
// (including a first store after deletion) and records the change time.
// Deleting face data clears the image but not face_reference_last_changed_at,
// so the 30-day window survives deletion. Re-storing the identical image is
// not a change.
function storeFaceReference(clientId, nextReference, now = Date.now()) {
  const storedReference = db.getReferenceImage(clientId);
  if (storedReference === nextReference) return false;
  const state = db.getFaceMatchState(clientId);
  const lastChangedAt = state?.lastChangedAt ?? state?.referenceUpdatedAt ?? null;
  if (!canChangeFaceReference(lastChangedAt, now)) {
    const againOn = new Intl.DateTimeFormat('en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).format(new Date(lastChangedAt + FACE_REFERENCE_CHANGE_INTERVAL_MS));
    throw new HttpError(
      400,
      `Your saved reference photo can change at most once every 30 days. You can change it again on ${againOn}.`,
    );
  }
  db.setReferenceImage(clientId, nextReference, now);
  db.recordFaceReferenceChange(clientId, now);
  return true;
}

function isYesAnswer(text) {
  const answer = typeof text === 'string' ? text.trim().toUpperCase() : '';
  return /^(YES|YES[.!])$/.test(answer);
}

function createAiMatchMessage(photo, photographer, client) {
  if (!hasCurrentFaceMatchConsent(client.id) ||
      db.areUsersBlocked(client.id, photographer.userId)) return null;
  const imageUrl = `/uploads/${photo.fileName}`;
  if (db.hasAiMatchMessage(client.id, imageUrl)) return null;

  const senderName = photographer.spot || photographer.username || 'Photographer';
  const message = db.insertMessage({
    fromId: photographer.userId,
    fromIdentityId: photographer.creatorProfileId,
    senderName,
    fromName: senderName,
    toId: client.id,
    toIdentityId: db.findPersonalIdentityByAccountId(client.id)?.id || null,
    toName: client.spot || client.username,
    text: AI_MATCH_TEXT,
    imageUrl,
    aiMatch: true,
    time: Date.now(),
  });
  broadcastChatMessage(message);
  return message;
}

async function runReferenceImageAutoMatch(photo, photographer, clients) {
  if (clients.length === 0 || !process.env.GEMINI_API_KEY) return;
  const billingBlock = geminiBillingBlock();
  if (billingBlock) {
    console.info(`[AUTO-MATCH] Skipped ${photo.fileName}: ${billingBlock}`);
    return;
  }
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
    if (!hasCurrentFaceMatchConsent(client.id) ||
        db.areUsersBlocked(client.id, photographer.userId) ||
        db.getReferenceImage(client.id) !== client.reference_image) continue;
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
          hasCurrentFaceMatchConsent(client.id) &&
          !db.areUsersBlocked(client.id, photographer.userId) &&
          db.getReferenceImage(client.id) === client.reference_image &&
          getDevice(photographer.userId)?.allowGeminiPhotoMatching === true) {
        if (createAiMatchMessage(photo, photographer, client)) matched += 1;
      }
    } catch (error) {
      console.error(`[AUTO-MATCH] Gemini check failed for client ${client.id}:`, error instanceof Error ? `${error.name}: ${error.message}` : 'Unknown error');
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
    const now = Date.now();
    const count = db.deleteExpiredSessions(now);
    if (count > 0) console.info(`[AUTH] Removed ${count} expired session(s).`);
    db.deleteExpiredPendingRegistrations(now);
    const resetTokens = db.deleteExpiredPasswordResetTokens(now);
    if (resetTokens > 0) {
      console.info(`[AUTH] Removed ${resetTokens} expired password reset token(s).`);
    }
    const verificationCodes = db.deleteExpiredEmailVerificationCodes(now);
    if (verificationCodes > 0) {
      console.info(`[AUTH] Removed ${verificationCodes} expired verification code(s).`);
    }
    const declinedRequests = db.pruneDeclinedFriendRequests(now);
    if (declinedRequests > 0) {
      console.info(`[FRIENDS] Removed ${declinedRequests} expired declined friend request(s).`);
    }
    const staleFaceConsents = db.cleanupStaleFaceMatchConsent(now, LEGAL_VERSION);
    if (staleFaceConsents > 0) {
      console.info(`[FACE-MATCH] Removed stored reference photos for ${staleFaceConsents} stale-consent account(s).`);
    }
  } catch (error) {
    console.error('[AUTH] Could not clean expired sessions:', error instanceof Error ? `${error.name}: ${error.message}` : 'Unknown error');
  }
}

function cleanupRateLimitBuckets() {
  const now = Date.now();
  for (const [bucket, windowMs] of [
    [loginRequestTimes, RATE_WINDOW_MS],
    [loginIdentifierRequestTimes, RATE_WINDOW_MS],
    [registerRequestTimes, RATE_WINDOW_MS],
    [friendRequestUserTimes, FRIEND_REQUEST_RATE_WINDOW_MS],
    [friendRequestTargetTimes, FRIEND_REQUEST_RATE_WINDOW_MS],
    [accountExportUserRequestTimes, ACCOUNT_EXPORT_RATE_WINDOW_MS],
    [postCreationUserRequestTimes, ACCOUNT_SETTINGS_RATE_WINDOW_MS],
    [portfolioUploadUserRequestTimes, ACCOUNT_SETTINGS_RATE_WINDOW_MS],
    [friendRequestIpTimes, FRIEND_REQUEST_RATE_WINDOW_MS],
    [usernameAvailabilityIpTimes, USERNAME_AVAILABILITY_RATE_WINDOW_MS],
    [googleAuthIpRequestTimes, GOOGLE_AUTH_RATE_WINDOW_MS],
    [googleAuthAccountRequestTimes, GOOGLE_AUTH_RATE_WINDOW_MS],
    [passwordResetIpRequestTimes, PASSWORD_RESET_WINDOW_MS],
    [passwordResetEmailRequestTimes, PASSWORD_RESET_WINDOW_MS],
    [matchRequestTimes, MATCH_WINDOW_MS],
    [faceMatchScanTimes, FACE_MATCH_SCAN_WINDOW_MS],
    [matchIpRequestTimes, MATCH_WINDOW_MS],
    [radarRequestTimes, RADAR_SEARCH_WINDOW_MS],
    [radarContinuationRequestTimes, RADAR_SEARCH_WINDOW_MS],
    [rejectedLocationUpdateTimes, REJECTED_LOCATION_UPDATE_WINDOW_MS],
    [adminIpRequestTimes, ADMIN_RATE_WINDOW_MS],
    [adminUserRequestTimes, ADMIN_RATE_WINDOW_MS],
    [reportUserRequestTimes, REPORT_RATE_WINDOW_MS],
    [reportIpRequestTimes, REPORT_RATE_WINDOW_MS],
    [faceSaveRequestTimes, RATE_WINDOW_MS],
    [chatUploadRequestTimes, RATE_WINDOW_MS],
  ]) {
    for (const [key, timestamps] of bucket) {
      const recent = timestamps.filter((time) => now - time < windowMs);
      if (recent.length) bucket.set(key, recent);
      else bucket.delete(key);
    }
  }
  for (const [searchId, search] of radarSearches) {
    if (now - search.startedAt > RADAR_CONTINUATION_WINDOW_MS) {
      radarSearches.delete(searchId);
    }
  }
  while (matchApiRequestTimes.length &&
      now - matchApiRequestTimes[0] >= MATCH_WINDOW_MS) {
    matchApiRequestTimes.shift();
  }
  emailVerification.pruneRateLimits();
  db.expireAccountSuspensions(now);
}

async function submitUserReport(req, reporter) {
  const body = await readJSON(req);
  if (!['profile', 'post', 'comment', 'message', 'photo'].includes(body.targetType)) {
    throw new HttpError(400, 'Choose a profile, post, comment, photo, or chat message to report.');
  }
  if (!REPORT_REASONS.has(body.reason)) {
    throw new HttpError(400, 'Choose a report reason.');
  }
  if (body.note !== undefined && typeof body.note !== 'string') {
    throw new HttpError(400, 'The report note must be text.');
  }
  const rawNote = typeof body.note === 'string' ? body.note.trim() : '';
  if (rawNote.length > 500) throw new HttpError(400, 'The report note is too long.');
  const note = stripCoordinatePairs(rawNote);
  const target = reportedTarget(reporter, body.targetType, body.targetId);
  if (target.targetUserId === reporter.id) {
    throw new HttpError(400, 'You cannot report your own profile or content.');
  }
  const targetUser = db.findById(target.targetUserId);
  if (!targetUser || targetUser.role === 'admin') {
    throw new HttpError(400, 'This profile or content cannot be reported.');
  }
  const duplicate = db.findDuplicateUserReport(
    reporter.id,
    body.targetType,
    target.id,
  );
  const accountAllowed = takeRateLimit(
    reportUserRequestTimes,
    reporter.id,
    MAX_REPORTS_PER_USER_PER_HOUR,
    REPORT_RATE_WINDOW_MS,
  );
  const ipAllowed = takeRateLimit(
    reportIpRequestTimes,
    requestIp(req),
    MAX_REPORTS_PER_IP_PER_HOUR,
    REPORT_RATE_WINDOW_MS,
  );
  if ((!accountAllowed || !ipAllowed) && !duplicate) {
    throw new HttpError(429, 'Too many reports. Please try again later.');
  }
  if (duplicate) return;

  const activeIdentity = publicIdentity(reporter.activeIdentityId);
  const reporterName = stripCoordinatePairs(
    activeIdentity?.businessName || activeIdentity?.name || reporter.username,
  );
  let evidencePath = null;
  if (target.evidenceSource) {
    evidencePath = await copyModerationEvidence(target.evidenceSource);
  } else if (target.profilePhoto) {
    const photo = await readAvatarValue(target.profilePhoto, UPLOADS_DIR);
    if (photo) evidencePath = await writeModerationEvidence(photo);
  }

  const snapshot = { ...target.snapshot, ...(note ? { reporterNote: note } : {}) };
  const createdAt = Date.now();
  try {
    const saved = db.insertUserReport({
      reporter_id: reporter.id,
      reporter_display_name: reporterName,
      target_type: body.targetType,
      target_id: target.id,
      target_user_id: target.targetUserId,
      target_display_name: stripCoordinatePairs(target.displayName),
      reason: body.reason,
      note: note || null,
      snapshot_json: JSON.stringify(snapshot),
      evidence_path: evidencePath,
      created_at: createdAt,
      snapshot_expires_at: createdAt + REPORT_OPEN_RETENTION_MS,
    });
    if (saved.changes === 0 && evidencePath) {
      await fs.promises.unlink(path.join(MODERATION_EVIDENCE_DIR, evidencePath))
        .catch((error) => {
          if (error.code !== 'ENOENT') throw error;
        });
    }
  } catch (error) {
    if (evidencePath) {
      await fs.promises.unlink(path.join(MODERATION_EVIDENCE_DIR, evidencePath))
        .catch((cleanupError) => {
          if (cleanupError.code !== 'ENOENT') {
            console.error('[MODERATION] Could not clean duplicate evidence file.', {
              name: cleanupError.name,
            });
          }
        });
    }
    throw error;
  }
}

async function cleanupModerationRetention() {
  const now = Date.now();
  const expiredModerationFiles = db.listExpiredModerationFiles(now);
  for (const removedFile of expiredModerationFiles) {
    if (typeof removedFile.removed_file_path === 'string' &&
        PORTFOLIO_FILENAME_PATTERN.test(removedFile.removed_file_path)) {
      await fs.promises.unlink(
        path.join(UPLOADS_DIR, path.basename(removedFile.removed_file_path)),
      ).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      });
    }
    db.clearRemovedModerationFile(removedFile.id);
  }

  const expiredSnapshots = db.listExpiredReportSnapshots(now);
  for (const report of expiredSnapshots) {
    if (report.evidence_path && /^evidence_[0-9a-f-]{36}\.jpg$/i.test(report.evidence_path)) {
      await fs.promises.unlink(path.join(MODERATION_EVIDENCE_DIR, report.evidence_path))
        .catch((error) => {
          if (error.code !== 'ENOENT') throw error;
        });
    }
    db.purgeReportSnapshot(report.id, now);
  }

  const expiredPostFiles = db.listExpiredRemovedPostFiles(now);
  for (const post of expiredPostFiles) {
    if (/^[a-f0-9-]{36}\.jpg$/i.test(post.photo_filename)) {
      await fs.promises.unlink(path.join(POST_UPLOADS_DIR, post.photo_filename))
        .catch((error) => {
          if (error.code !== 'ENOENT') throw error;
        });
    }
    db.markRemovedPostFilePurged(post.id, now);
  }
  const expiredAuditEntries = db.deleteOldModerationAudit(now);
  if (expiredSnapshots.length || expiredPostFiles.length || expiredAuditEntries) {
    console.info('[MODERATION] Retention cleanup completed.', {
      snapshots: expiredSnapshots.length,
      removedPostFiles: expiredPostFiles.length,
      auditEntries: expiredAuditEntries,
    });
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
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Token',
      'Access-Control-Allow-Credentials': 'true',
      'Vary': 'Origin',
    });
    res.end();
    return;
  }

  const deleteMessageMatch = pathname.match(/^\/messages\/([0-9]+)$/);
  if (deleteMessageMatch && req.method === 'DELETE') {
    requireSameOriginMutation(req);
    const user = requireMemberIdentity(req);
    const messageId = Number(deleteMessageMatch[1]);
    if (!isValidId(messageId)) {
      throw new HttpError(400, 'Invalid message id.');
    }
    const message = db.findMessageById(messageId);
    if (!message) {
      throw new HttpError(404, 'Message not found.');
    }
    if (message.fromIdentityId !== user.activeIdentityId) {
      throw new HttpError(403, 'Only the sender can delete this message.');
    }
    if (Date.now() - Number(message.time) > 2 * 24 * 60 * 60 * 1000) {
      throw new HttpError(409, 'Messages can only be deleted within 2 days.');
    }
    const removed = db.deleteMessage(messageId);
    if (!removed) {
      throw new HttpError(409, 'Message could not be deleted.');
    }
    broadcastChatDelete(messageId, message.fromId, message.toId);
    sendJSON(res, 200, { ok: true, id: messageId });
    return;
  }

  // Paystack webhook: server-to-server, no session cookie. Must run before
  // session/privacy gates. Signature is HMAC-SHA512 of raw body with
  // PAYSTACK_SECRET_KEY; invalid/missing signature => 401.
  if (req.method === 'POST' && pathname === '/api/payments/webhook') {
    if (!paymentsEnabled()) {
      sendDisabledRoute(res);
      return;
    }
    const raw = await readRawBody(req);
    const secret = process.env.PAYSTACK_SECRET_KEY || '';
    if (!secret) {
      // No PAYSTACK_SECRET_KEY configured - service not properly configured
      sendJSON(res, 503, { ok: false, error: 'Payment service not configured' });
      return;
    }

    // Requirement 1: APP_BASE_URL must use https (in production)
    const appBaseUrl = process.env.APP_BASE_URL || '';
    const isProduction = appBaseUrl.startsWith('https://');
    if (isProduction && !secret.startsWith('sk_live_')) {
      sendJSON(res, 503, { ok: false, error: 'Live key required in production' });
      return;
    }
    if (!isProduction && secret.startsWith('sk_live_')) {
      sendJSON(res, 503, { ok: false, error: 'Test key not allowed in production' });
      return;
    }

    const signature = String(req.headers['x-paystack-signature'] || '');
    const expected = crypto.createHmac('sha512', secret).update(raw).digest('hex');
    const sigBuf = Buffer.from(signature);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      sendJSON(res, 401, { ok: false, error: 'Invalid signature' });
      return;
    }
    let event;
    try { event = JSON.parse(raw.toString('utf8')); } catch { sendJSON(res, 400, { ok: false, error: 'Invalid JSON' }); return; }
    const reference = event?.data?.reference;
    if (!reference) { sendJSON(res, 400, { ok: false, error: 'Missing reference' }); return; }
    const existing = db.findReceiptByReferenceId(reference);
    if (existing && existing.payment_status === 'paid') {
      // Idempotency — already processed; skip re-entry (ledger/unlock already inserted).
      sendJSON(res, 200, { ok: true, duplicate: true });
      return;
    }
    if (existing) {
      // Validate receipt payment transition -> paid inside a transaction.
      db.db.transaction(() => {
        if (!['pending', 'failed'].includes(existing.payment_status)) {
          throw new HttpError(400, `Invalid receipt status transition from ${existing.payment_status} to paid`);
        }

        const paidAt = Date.now();
        db.updateReceiptStatus({ reference_id: reference, payment_status: 'paid', paid_at: paidAt });
        try {
          db.db.prepare(`
            INSERT OR IGNORE INTO unlock_entitlements (user_id, item_type, item_id, creator_id, paid_at, payment_reference)
            VALUES (?, ?, ?, ?, ?, ?)
          `).run(existing.user_id, existing.item_type, existing.item_id, existing.creator_id, paidAt, reference);
          const commission = calculateCommission(Number(existing.amount_minor || 0));
          db.db.prepare(`
            INSERT INTO creator_ledger (creator_id, receipt_id, reference_id, amount_minor, platform_fee_minor, creator_net_minor, status, created_at)
            VALUES (?, ?, ?, ?, ?, ?, 'credited', ?)
          `).run(existing.creator_id, existing.id, reference, Number(existing.amount_minor || 0), commission.platformFeeMinor, commission.creatorNetMinor, paidAt);
        } catch (e) {
          console.error('[WEBHOOK] post-payment side effect failed', e?.message || e);
          throw e;
        }
      })();
    } else {
      // No prior receipt — this should not happen if the checkout created one,
      // but guard against it gracefully.
      sendJSON(res, 404, { ok: false, error: 'Receipt not found; checkout may have failed.' });
    }
    return;
  }

  // Cancel a booking before it is marked complete.
  // Triggers refund rules and notifies the other party.
  // Both student and creator can cancel their own bookings.
  if (req.method === 'POST' && pathname === '/api/booking/cancel') {
    requireSameOriginMutation(req);
    const user = requireSession(req, true, true);
    const body = await readJSON(req);
    const { referenceId } = body;
    if (!referenceId) {
    sendJSON(res, 400, { ok: false, error: 'Missing reference ID' });
    return;
  }

  const receipt = db.findReceiptByReferenceId(referenceId);
  if (!receipt) {
    sendJSON(res, 404, { ok: false, error: 'Receipt not found' });
    return;
  }

  // Only the booking participant can cancel
  const isStudent = user.id === receipt.user_id;
  const isCreator = user.id === receipt.creator_id;

  if (!isStudent && !isCreator) {
    sendJSON(res, 403, { ok: false, error: 'You are not associated with this booking' });
    return;
  }

  // Wrap cancellation, ledger reversal, and entitlement revocation in one transaction.
  db.db.transaction(() => {
    const now = Date.now();

    // 1. Mark the receipt as cancelled
    db.updateReceiptStatus({ reference_id: referenceId, payment_status: 'cancelled', paid_at: null });

    // 2. Ledger reversal — only if the receipt was previously 'credited'
    const existingLedger = db.db.prepare(
      'SELECT * FROM creator_ledger WHERE reference_id = ? ORDER BY created_at DESC LIMIT 1'
    ).get(referenceId);
    if (existingLedger && existingLedger.status === 'credited') {
      db.db.prepare(`
        INSERT INTO creator_ledger (creator_id, reference_id, amount_minor, platform_fee_minor, creator_net_minor, status, created_at)
        VALUES (?, ?, ?, ?, ?, 'reversed', ?)
      `).run(
        existingLedger.creator_id,
        referenceId,
        -existingLedger.creator_net_minor, // negative = debt reversed
        -existingLedger.platform_fee_minor,
        -existingLedger.creator_net_minor,
        now
      );
    }

    // 3. Revoke unlock entitlement if the item was an unlock
    const itemType = receipt.item_type;
    if (itemType === 'unlock') {
      db.db.prepare(`
        DELETE FROM unlock_entitlements
        WHERE payment_reference = ? AND item_type = ? AND item_id = ?
      `).run(referenceId, itemType, receipt.item_id);
    }
  })();

  // Trigger refund rules logic (LAWYER TO CONFIRM: exact cancellation logic and 24-hour window)
  // Both student and creator can cancel their own bookings.
  const refundEligible = receipt.creatorCancelled ||
    (!receipt.creatorCancelled && receipt.event_date
      ? ((Date.now() - new Date(receipt.event_date)) / (1000 * 60 * 60) > 24)
      : false);
  // Note: full refund eligibility rules are LAWYER TO CONFIRM; this flag
  // indicates whether a Paystack refund API call should be triggered later.

  // Notify the other party via session/socket (simplified: just log)
  const otherPartyId = isStudent ? receipt.creator_id : receipt.user_id;
  console.log('[NOTIFY] Booking cancelled:', referenceId, 'by', user.id, '(other party:', otherPartyId, ')');

  sendJSON(res, 200, { ok: true, cancelledBy: user.id, otherPartyId, refundEligible });
  return;
}

// POST /api/checkout — initialize a Paystack transaction
  if (req.method === 'POST' && pathname === '/api/checkout') {
    if (!paymentsEnabled()) {
      sendDisabledRoute(res);
      return;
    }
    // Require authentication
    const user = requireSession(req, true, true);
    const body = await readJSON(req);
    const { itemId } = body;
    if (!itemId) {
      sendJSON(res, 400, { ok: false, error: 'Missing item ID' });
      return;
    }

    // Only allow demo payment method in test mode
    const isTest = process.env.NODE_ENV === 'test';
    if (!isTest) {
      const paymentMethod = body.paymentMethod || '';
      if (paymentMethod === 'demo') {
        sendJSON(res, 403, { ok: false, error: 'Demo payment method not allowed' });
        return;
      }
    }

    // Look up the item (booking or unlock) to get price details
    const item = findPayableItemById(itemId, body.itemType || body.type);
    if (!item) {
      sendJSON(res, 404, { ok: false, error: 'Item not found' });
      return;
    }

    // Compute prices on server from the item (never from client)
    const grossMinor = Number(item.amount_minor || 0);
    const currency = item.currency || 'GHS';
    if (grossMinor <= 0) {
      sendJSON(res, 400, { ok: false, error: 'Invalid item price' });
      return;
    }

    // Generate a strong unguessable receipt reference (full base64url, 32 bytes).
    const now = Date.now();
    const idempotencyKey = req.headers['idempotency-key'] || null;
    let existingByKey = null;
    if (idempotencyKey) {
      existingByKey = db.db.prepare(
        `SELECT * FROM receipts WHERE idempotency_key = ?`
      ).get(idempotencyKey) || null;
    }
    const reference = existingByKey?.reference_id
      || crypto.randomBytes(32).toString('base64url');

    const existing = db.findReceiptByReferenceId(reference);
    if (existing && !existingByKey) {
      sendJSON(res, 500, { ok: false, error: 'Reference collision, please try again' });
      return;
    }

    // Create receipt record (pending payment)
    if (!existing) {
      db.db.prepare(`
        INSERT INTO receipts (reference_id, user_id, creator_id, item_type, item_id, amount_minor, currency, payment_method, payment_status, paid_at, created_at, idempotency_key)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'paystack', 'pending', NULL, ?, ?)
      `).run(
        reference,
        user.id,
        item.creator_id,
        item.type,
        itemId,
        grossMinor,
        currency,
        now,
        idempotencyKey,
      );
    }

    // Return checkout session for Paystack hosted checkout
    sendJSON(res, 200, {
      ok: true,
      reference,
      // Paystack requires amount in minor units, currency
      amountMinor: grossMinor,
      currency,
      // Customer will be redirected to Paystack hosted page
      // The frontend should redirect the user to Paystack's payment page
      paystack: {
        email: user.email,
        name: user.displayName || user.username,
        description: item.type === 'booking' ? `Booking #${itemId}` : `Unlock #${itemId}`,
        custom_fields: [
          {
            display_name: 'Receipt Reference',
            variable_name: 'receipt_ref',
            value: reference,
          },
        ],
      },
    });
    return;
  }

  // POST /api/disputes — a student or creator can open a dispute on a receipt
  if (req.method === 'POST' && pathname === '/api/disputes') {
    if (!paymentsEnabled()) {
      sendDisabledRoute(res);
      return;
    }
    const user = requireSession(req, true, true);
    const body = await readJSON(req);
    const { receiptId, reason } = body;

    if (!receiptId || !reason) {
      sendJSON(res, 400, { ok: false, error: 'Missing receipt ID or reason' });
      return;
    }

    const receipt = db.findReceiptByReferenceId(receiptId);
    if (!receipt) {
      sendJSON(res, 404, { ok: false, error: 'Receipt not found' });
      return;
    }

    // Only booking participants can open disputes
    const isStudent = user.id === receipt.user_id;
    const isCreator = user.id === receipt.creator_id;

    if (!isStudent && !isCreator) {
      sendJSON(res, 403, { ok: false, error: 'You are not associated with this receipt' });
      return;
    }

    // Check deadline: disputes must be opened within 7 days of receipt payment
    const now = Date.now();
    const paidAt = receipt.paid_at || 0;
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000;
    if (now - paidAt > sevenDaysMs) {
      sendJSON(res, 400, { ok: false, error: 'Dispute window closed. Must be opened within 7 days of payment.' });
      return;
    }

    // Insert the dispute
    db.insertDispute({
      receipt_id: receipt.id,
      opened_by: user.id,
      reason,
      opened_at: now,
      deadline_at: now + sevenDaysMs,
    });

    // Freeze the creator's ledger entry: move from available back to held_in_escrow
    const ledgerEntry = db.findLedgerByReceipt(receipt.id);
    if (ledgerEntry) {
      db.db.prepare(`
        UPDATE creator_ledger SET status = 'held_in_escrow' WHERE id = ?
      `).run(ledgerEntry.id);
    }

    sendJSON(res, 200, { ok: true, receiptId, openedBy: user.id });
    return;
  }

  // GET /api/disputes — admin-only queue
  if (req.method === 'GET' && pathname === '/api/disputes') {
    if (!paymentsEnabled()) {
      sendDisabledRoute(res);
      return;
    }
    // Check admin auth
    const user = requireSession(req, true, true);
    if (user.role !== 'admin') {
      sendJSON(res, 403, { ok: false, error: 'Admin access required' });
      return;
    }

    const status = query.status || null; // optional filter
    const disputes = db.listDisputes(status, null);

    sendJSON(res, 200, { ok: true, disputes });
    return;
  }

  // POST /api/disputes/:id/resolve — admin-only resolution
  if (req.method === 'POST' && pathname.startsWith('/api/disputes/') && pathname.endsWith('/resolve')) {
    if (!paymentsEnabled()) {
      sendDisabledRoute(res);
      return;
    }
    const user = requireSession(req, true, true);
    if (user.role !== 'admin') {
      sendJSON(res, 403, { ok: false, error: 'Admin access required' });
      return;
    }

    const id = pathname.split('/')[2];
    if (!id) {
      sendJSON(res, 400, { ok: false, error: 'Missing dispute ID' });
      return;
    }

    const body = await readJSON(req);
    const { resolution_note, resolution_type } = body;

    if (!resolution_note) {
      sendJSON(res, 400, { ok: false, error: 'Missing resolution note' });
      return;
    }

    // resolution_type: 'creator_favor' releases frozen funds to available;
    // 'student_favor' triggers refund/review handling.
    const ok = db.resolveDispute(Number(id), resolution_note, resolution_type);
    if (!ok) {
      sendJSON(res, 404, { ok: false, error: 'Dispute not found' });
      return;
    }

    sendJSON(res, 200, { ok: true, id, resolution_note, resolution_type });
    return;
  }

  const isDisabledHiddenRoute =
    (!fellowCreatorsEnabled() && pathname === '/api/suggestions/fellow-creators') ||
    (!paymentsEnabled() && (
      pathname === '/api/checkout' ||
      pathname === '/api/payments/webhook' ||
      pathname === '/api/receipts' ||
      pathname.startsWith('/api/receipts/') ||
      pathname === '/api/creator/ledger' ||
      pathname === '/api/disputes' ||
      (pathname.startsWith('/api/disputes/') && pathname.endsWith('/resolve'))
    )) ||
    (!driveEnabled() && (pathname === '/api/drive' || pathname.startsWith('/api/drive/'))) ||
    (!faceMatchFeatureActive() && (
      pathname === '/match-photo' ||
      pathname === '/save-face' ||
      pathname === '/api/face-match/scan'
    ));

  if (isDisabledHiddenRoute) {
    sendDisabledRoute(res);
    return;
  }

  if (req.session &&
      needsLegalAcceptance(req.session.user) &&
      pathname.startsWith('/api/') &&
      !PRIVACY_POLICY_GATE_EXEMPT_API_ROUTES.has(pathname)) {
    throw new HttpError(428, 'Accept the updated Privacy Policy and Terms of Service to continue.');
  }

  if (req.method === 'POST' &&
      (pathname === '/api/privacy/accept' || pathname === '/api/legal/accept')) {
    requireSameOriginMutation(req);
    const user = requireSession(req, true, true);
    const body = await readJSON(req);
    if (body.accepted !== true) {
      throw new HttpError(400, 'Acknowledge the current Privacy Policy and Terms of Service to continue.');
    }
    if (db.acceptLegal(user.id, LEGAL_VERSION, Date.now()) !== 1) {
      throw new HttpError(409, 'Your acceptance could not be saved.');
    }
    const updatedSession = db.findSession(req.session.id);
    if (!updatedSession) throw new HttpError(401, 'Please log in to continue');
    sendJSON(res, 200, {
      ok: true,
      redirect: getPostLoginRedirect(updatedSession.user),
    });
    return;
  }

  if (pathname === '/find-expanding' && req.method === 'GET') {
    if (hasCoordinateQuery(query)) {
      throw new HttpError(405, 'Nearby search coordinates must be sent in a POST body.');
    }
    throw new HttpError(405, 'Use POST for nearby searches.');
  }

  if (pathname === '/find-expanding' && req.method === 'POST') {
    const user = requireBrowseIdentity(req);
    if (hasCoordinateQuery(query)) {
      throw new HttpError(400, 'Coordinates must not be sent in the URL.');
    }
    if (!allowRadarSearch(radarRequestTimes, user.id)) {
      throw new HttpError(429, RADAR_RATE_LIMIT_MESSAGE);
    }
    const body = await readJSON(req);
    const filter = currentRadarFilter(body.filter);
    if (!filter) {
      throw new HttpError(400, 'Choose all, creators, or friends for the nearby filter.');
    }
    // Caller-supplied coordinates are ignored: search from the server's last
    // validated position (socket or REST-published, speed-checked on entry).
    const lastPosition = lastKnownPositionForUser(user.id);
    if (!lastPosition ||
        !Number.isFinite(lastPosition.lat) ||
        !Number.isFinite(lastPosition.lng) ||
        !Number.isFinite(lastPosition.updatedAt) ||
        Date.now() - lastPosition.updatedAt > LOCATION_TTL_MS) {
      throw new HttpError(409, 'LOCATION_REQUIRED: Share your location to search nearby.');
    }
    const { lat, lng } = lastPosition;
    const start = body.start === undefined ? 50 : Number(body.start);
    const max = body.max === undefined ? 200 : Number(body.max);
    if (start !== 50 || max !== 200) {
      throw new HttpError(400, 'Nearby search must expand from 50 m to a maximum of 200 m.');
    }

    const attempts = [];
    let radius = start;
    let found = { creators: [], students: [] };
    const now = Date.now();
    const searchId = startRadarSearch(radarSearches, user.id, now);
    const radarDevices = verifiedRadarDevices();
    while (true) {
      if (radius > 50 && !allowRadarContinuation(
        radarSearches,
        radarContinuationRequestTimes,
        user.id,
        radius,
        searchId,
        now,
      )) {
        throw new HttpError(429, RADAR_RATE_LIMIT_MESSAGE);
      }
      const nearby = nearbyRadarResults({
        user,
        position: { lat, lng },
        radius,
        devices: radarDevices,
        sessionId: req.session.id,
        filter,
        now,
      });
      const nearbyCount = nearby.creators.length + nearby.students.length;
      attempts.push({ radius, count: nearbyCount });
      if (nearbyCount > 0) {
        found = nearby;
        break;
      }
      if (radius >= max) break;
      radius = Math.min(radius * 2, max);
    }

    const hasNearby = found.creators.length > 0 || found.students.length > 0;
    const result = {
      found: hasNearby,
      radiusUsed: hasNearby ? radius : null,
      filter,
      photographers: found.creators,
      students: found.students,
      attempts,
    };
    sendJSON(res, 200, result);
    return;
  }

  if (req.method === 'GET') {
    if (pathname === '/api/friends') {
      const user = requirePersonalIdentity(req);
      sendJSON(res, 200, db.listFriendshipsForAccount(user.id));
      return;
    }

    if (pathname === '/api/app-version') {
      sendJSON(res, 200, { version: APP_VERSION });
      return;
    }

    if (pathname === '/api/public-config') {
      sendJSON(res, 200, {
        supportEmail: SUPPORT_EMAIL,
        faceMatchEnabled: faceMatchFeatureActive(),
        paymentsEnabled: paymentsEnabled(),
        inviteGateEnabled: INVITE_GATE_ENABLED,
      });
      return;
    }

    if (pathname === '/api/saved-creators') {
      const user = requireSession(req);
      const creators = db.listSavedCreators(user.id).map((row) => ({
        creatorIdentityId: row.creator_identity_id,
        userId: row.creator_user_id,
        businessName: row.business_name,
        username: row.username,
        name: row.spot || row.username,
        category: row.category || '',
        hourlyRate: row.hourly_rate ? row.hourly_rate / 100 : null,
        acceptBookings: row.accept_bookings === 1,
        hasPendingBooking: Boolean(
          db.findPendingBookingByClientAndPhotographer(user.id, row.creator_user_id),
        ),
        photoUrl: `/photographer/${row.creator_identity_id}/photo`,
        savedAt: row.saved_at,
      }));
      sendJSON(res, 200, { creators });
      return;
    }

    if (pathname === '/api/suggestions/fellow-creators') {
      if (!fellowCreatorsEnabled()) {
        sendDisabledRoute(res);
        return;
      }
      const user = requireSession(req);
      requireVerifiedEmail(user);
      const creators = db.listFellowCreators(user.id).map((creator) => ({
        creatorIdentityId: creator.creatorIdentityId,
        userId: creator.creatorUserId,
        businessName: creator.businessName,
        username: db.findById(creator.creatorUserId)?.username || '',
        category: creator.category,
        photoUrl: creator.hasProfilePhoto
          ? `/photographer/${creator.creatorIdentityId}/photo`
          : null,
        mutualSavers: creator.mutualSavers,
        saversCount: creator.saversCount,
      }));
      sendJSON(res, 200, { creators });
      return;
    }

    if (pathname === '/api/suggestions/people') {
      const user = requireSession(req);
      requireVerifiedEmail(user);
      throwIfActionRateLimited(
        takeActionRateLimit(req, user.id, 'pymk', { perMinute: 30 }),
        'Too many People you may know requests. Please wait a moment and try again.',
      );
      if (user.hidePeopleYouMayKnow === true || user.role === 'admin') {
        sendJSON(res, 404, { ok: false, error: 'Not found' });
        return;
      }
      const people = db.listPeopleYouMayKnow(user.id).map((person) => ({
        id: person.id,
        identityId: person.identityId ?? null,
        name: person.name,
        username: person.username,
        photoUrl: person.photoUrl ?? null,
        mutualFriends: person.mutualFriends,
      }));
      sendJSON(res, 200, { people });
      return;
    }

    if (pathname === '/api/settings/pairing') {
      const creator = requireActiveCreator(req);
      const active = db.findActivePairingForCreator(creator.id);
      if (!active) {
        sendJSON(res, 200, { pairing: null });
        return;
      }
      const student = active.student_user_id
        ? db.findById(active.student_user_id)
        : null;
      const studentName = student ? (student.spot || student.username) : null;
      sendJSON(res, 200, {
        pairing: {
          id: active.id,
          status: active.claimed_at ? 'claimed' : 'waiting',
          claimedByName: active.claimed_at ? studentName : null,
          studentName,
          bookingId: active.booking_id || null,
          expiresAt: active.expires_at,
          createdAt: active.created_at,
        },
      });
      return;
    }

    const pairPreviewMatch = pathname.match(/^\/api\/pair\/([^/]+)\/preview$/);
    if (pairPreviewMatch) {
      const viewer = requireSession(req);
      requireVerifiedEmail(viewer);
      const hash = crypto.createHash('sha256')
        .update(decodeURIComponent(pairPreviewMatch[1]))
        .digest('hex');
      const pairing = db.findPairingByTokenHash(hash);
      if (!pairing) {
        throw new HttpError(404, 'That QR link was not found.');
      }
      const booking = pairing.booking_id ? db.findBookingById(Number(pairing.booking_id)) : null;
      const isParticipant = viewer.id === pairing.creator_user_id
        || (Number.isSafeInteger(pairing.student_user_id) && viewer.id === pairing.student_user_id)
        || (booking && viewer.id === booking.client_id);
      if (!isParticipant) {
        throw new HttpError(404, 'That QR link was not found.');
      }
      const status = pairing.revoked_at
        ? 'revoked'
        : pairing.claimed_at
          ? 'claimed'
          : pairing.expires_at <= Date.now()
            ? 'expired'
            : 'waiting';
      const creator = pairingCreatorSummary(pairing.creator_user_id);
      const photoCount = Array.isArray(db.listPairedPosts(pairing.creator_user_id, 200))
        ? db.listPairedPosts(pairing.creator_user_id, 200).length
        : 0;
      sendJSON(res, 200, {
        status,
        pairingId: pairing.id,
        expiresAt: pairing.expires_at,
        claimedByMe: viewer.id === pairing.student_user_id,
        creator: { businessName: creator.businessName, photoCount },
      });
      return;
    }

    const pairDeleteMatch = pathname.match(/^\/api\/pair\/([0-9]+)\/delete$/);
    if (pairDeleteMatch && req.method === 'POST') {
      requireSameOriginMutation(req);
      const user = requireSession(req);
      requireVerifiedEmail(user);
      const pairing = db.findPairingById(Number(pairDeleteMatch[1]));
      if (!pairing) throw new HttpError(404, 'Not found');
      const isCreator = user.id === pairing.creator_user_id;
      const isStudent = Number.isSafeInteger(pairing.student_user_id) && user.id === pairing.student_user_id;
      if (!isCreator && !isStudent) throw new HttpError(404, 'Not found');
      const now = Date.now();
      let changes = 0;
      if (isCreator) {
        changes = db.revokePairingForCreator(pairing.id, pairing.creator_user_id, now);
      } else {
        // Student deletes their copy: revoke access immediately.
        changes = db.db.prepare(`
          UPDATE pairing_tokens
          SET revoked_at = ?
          WHERE id = ? AND student_user_id = ? AND revoked_at IS NULL
        `).run(now, pairing.id, user.id).changes;
      }
      if (changes === 1) {
        logAuditEvent('pairing.deleted', user.id, { pairingId: pairing.id, creatorUserId: pairing.creator_user_id, studentUserId: pairing.student_user_id, by: isCreator ? 'creator' : 'student', at: now });
      }
      sendJSON(res, 200, { ok: true, revoked: changes === 1 });
      return;
    }

    const pairPhotosMatch = pathname.match(/^\/api\/pair\/([0-9]+)\/photos$/);
    if (pairPhotosMatch) {
      const user = requireSession(req);
      requireVerifiedEmail(user);
      const pairing = db.findPairingById(Number(pairPhotosMatch[1]));
      if (!pairing || pairing.revoked_at) {
        throw new HttpError(404, 'Paired photos not found.');
      }
      const isParticipant = user.id === pairing.creator_user_id
        || (Number.isSafeInteger(pairing.student_user_id) && user.id === pairing.student_user_id);
      if (!isParticipant) {
        throw new HttpError(404, 'Paired photos not found.');
      }
      if (pairing.student_user_id
        && db.areUsersBlocked(pairing.creator_user_id, pairing.student_user_id)) {
        throw new HttpError(404, 'Paired photos not found.');
      }
      if (db.isAccountSuspended(pairing.creator_user_id)
        || (pairing.student_user_id && db.isAccountSuspended(pairing.student_user_id))) {
        throw new HttpError(404, 'Paired photos not found.');
      }
      const posts = db.listPairedPosts(pairing.creator_user_id, 50);
      sendJSON(res, 200, {
        creator: pairingCreatorSummary(pairing.creator_user_id),
        posts: posts.map((post) => ({
          id: post.id,
          caption: post.caption,
          preset: post.preset,
          createdAt: post.created_at,
          photoUrl: `/api/posts/${post.id}/photo`,
        })),
      });
      return;
    }

    if (pathname === '/api/settings') {
      const user = requireSession(req);
      const creator = db.findCreatorProfileByUserId(user.id);
      const authMethods = db.getAuthMethods(user.id);
      sendJSON(res, 200, {
        email: user.email || null,
        emailVerified: isEmailVerified(user),
        ...authMethods,
        hidePeopleYouMayKnow: user.hidePeopleYouMayKnow === true ||
          user.hide_pymk === 1,
        suggestMe: user.suggestMe === true || user.suggest_me === 1,
        pymkPromptAnswered: user.pymkPromptAnswered === true ||
          user.pymk_prompt_answered === 1,
        faceMatchOptIn: hasCurrentFaceMatchConsent(user.id),
        faceMatchConsentStale: faceMatchConsentState(user.id).stale,
        faceMatchConsentAt: db.getFaceMatchState(user.id)?.consentAt || null,
        faceMatchConsentVersion: db.getFaceMatchState(user.id)?.consentVersion || null,
        faceMatchEnabled: faceMatchFeatureActive(),
        faceMatchScansPerDay: MAX_FACE_MATCH_SCANS_PER_DAY,
        faceMatchPhotosPerSearch: MAX_FACE_MATCH_PHOTOS_PER_SEARCH,
        messagePolicy: creator?.message_policy || 'everyone',
        notifications: db.getNotificationPreferences(user.id),
        blockedUsers: db.listBlockedUsers(user.id),
        supportEmail: SUPPORT_EMAIL,
        appVersion: APP_VERSION,
      });
      return;
    }

    if (pathname === '/api/settings/notifications') {
      const user = requireSession(req);
      sendJSON(res, 200, { notifications: db.getNotificationPreferences(user.id) });
      return;
    }

    if (pathname === '/api/settings/blocks') {
      const user = requireSession(req);
      sendJSON(res, 200, { blockedUsers: db.listBlockedUsers(user.id) });
      return;
    }

    if (pathname === '/api/account/deletion-summary') {
      const user = requireSession(req);
      const futureBooking = db.hasFutureAcceptedBooking(user.id);
      sendJSON(res, 200, {
        canDelete: user.role !== 'admin' && !futureBooking,
        hasAcceptedFutureBooking: futureBooking,
        willDelete: [
          'Your account and profile identities',
          'Your posts and registered photo uploads',
          'Messages you sent — they are removed for the people who received them',
          'Your saved face data and active sessions',
        ],
        retainedEvidence:
          'Account deletion does not delete copied report evidence. Open reports are retained for up to 12 months, dismissed reports for 30 days, and other resolved reports for 90 days.',
        fileScope:
          'Photo files still registered to your account are deleted. Files that were never registered to any account (for example, an interrupted upload) are not linked to you; unregistered leftover uploads older than an hour are removed at the same time.',
        backups:
          'Copies may remain in backups until they expire: nightly backups keep the newest 14 snapshots, and pre-migration .bak copies are deleted after 90 days. These figures are placeholders until the final retention periods are published in the Privacy Policy.',
      });
      return;
    }

    if (pathname === '/home') {
      if (!req.session) {
        redirect(res, '/login');
        return;
      }
      if (!Number.isSafeInteger(req.session.user.age_confirmed_at) ||
          req.session.user.age_confirmed_at <= 0) {
        redirect(res, '/confirm-age');
        return;
      }
      if (needsLegalAcceptance(req.session.user)) {
        redirect(res, '/accept-privacy');
        return;
      }
      if (!req.session.user.role) {
        redirect(res, '/who-are-you');
        return;
      }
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
      requireAdminAccess(req, '/admin');
      await sendFile(res, path.join(__dirname, 'admin.html'), 'text/html; charset=utf-8');
      return;
    }
    if (pathname === '/admin/reports') {
      requireAdminAccess(req, '/admin/reports', true);
      const status = query.get('status');
      const reason = query.get('reason');
      if (status && !['open', 'dismissed', 'actioned', 'escalated'].includes(status)) {
        throw new HttpError(400, 'Invalid report status filter.');
      }
      if (reason && !REPORT_REASONS.has(reason)) {
        throw new HttpError(400, 'Invalid report reason filter.');
      }
      sendJSON(res, 200, { reports: db.listUserReports(status, reason) });
      return;
    }
    if (pathname === '/admin/audit') {
      requireAdminAccess(req, '/admin/audit', true);
      sendJSON(res, 200, { entries: db.listModerationAudit() });
      return;
    }
    if (pathname === '/admin/proxy-diagnostic') {
      requireAdminAccess(req, '/admin/proxy-diagnostic', true);
      sendJSON(res, 200, {
        socketAddress: req.socket.remoteAddress || null,
        xForwardedFor: requestHeaderValue(req, 'x-forwarded-for'),
        cfConnectingIp: requestHeaderValue(req, 'cf-connecting-ip'),
      });
      return;
    }
    const reportEvidenceMatch = pathname.match(
      /^\/admin\/reports\/([0-9]+)\/evidence$/,
    );
    if (reportEvidenceMatch) {
      const admin = requireAdminAccess(req, '/admin/reports/evidence', true);
      const report = db.findUserReport(Number(reportEvidenceMatch[1]));
      if (!report?.evidence_path ||
          !/^evidence_[0-9a-f-]{36}\.jpg$/i.test(report.evidence_path)) {
        throw new HttpError(404, 'Report evidence not found.');
      }
      const evidencePath = path.join(MODERATION_EVIDENCE_DIR, report.evidence_path);
      if (!fs.existsSync(evidencePath)) throw new HttpError(404, 'Report evidence not found.');
      const evidence = await fs.promises.readFile(evidencePath);
      if (report.target_type === 'message') auditAdminMessageRead(admin, report);
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(evidence);
      return;
    }
    const reportDetailMatch = pathname.match(/^\/admin\/reports\/([0-9]+)$/);
    if (reportDetailMatch) {
      const admin = requireAdminAccess(req, '/admin/reports/detail', true);
      const report = db.findUserReport(Number(reportDetailMatch[1]));
      if (!report) throw new HttpError(404, 'Report not found.');
      let snapshot = null;
      if (report.snapshot_json) {
        try {
          snapshot = JSON.parse(report.snapshot_json);
        } catch (error) {
          throw new Error('Stored moderation snapshot is invalid.', { cause: error });
        }
      }
      if (report.target_type === 'message') auditAdminMessageRead(admin, report);
      sendJSON(res, 200, {
        report: {
          id: report.id,
          reporterId: report.reporter_id,
          reporterName: report.reporter_display_name,
          targetType: report.target_type,
          targetId: report.target_id,
          targetUserId: report.target_user_id,
          targetName: report.target_display_name,
          reason: report.reason,
          status: report.status,
          createdAt: report.created_at,
          handledBy: report.handled_by,
          handledAt: report.handled_at,
          resolutionNote: report.resolution_note,
          accountSuspended: db.isAccountSuspended(report.target_user_id),
          snapshot,
          snapshotPurged: report.snapshot_purged_at !== null,
          evidenceUrl: report.evidence_path
            ? `/admin/reports/${report.id}/evidence`
            : null,
        },
      });
      return;
    }
    if (pathname === '/api/registration/pending') {
      db.deleteExpiredPendingRegistrations(Date.now());
      const registration = getPendingRegistration(req);
      if (!registration) {
        throw new HttpError(401, 'Your registration has expired. Please start again.');
      }
      sendJSON(res, 200, {
        ok: true,
        email: registration.email,
        expiresAt: registration.expires_at,
      });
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
          ...toAccountUser(req.session.user),
          hasReferenceImage: db.getReferenceImage(req.session.user.id) !== '',
          hasFaceId: db.getReferenceImage(req.session.user.id) !== '',
        },
      });
      return;
    }

    if (pathname === '/api/posts' && req.method === 'GET') {
      const user = requireSession(req);
      const savedCreatorIds = new Set(db.listSavedCreatorIds(user.id));
      sendJSON(res, 200, {
        posts: db.listPosts(50, Date.now(), user.id).map((post) => ({
          id: post.id,
          identity: publicIdentity(post.identity_id),
          caption: post.caption,
          preset: post.preset,
          savedByViewer: savedCreatorIds.has(post.identity_id),
          createdAt: post.created_at,
          photoUrl: `/api/posts/${post.id}/photo`,
        })),
      });
      return;
    }

    if (pathname === '/api/posts' && req.method === 'DELETE') {
      requireVerifiedEmail(user);
      const body = await readJSON(req, MAX_POST_REQUEST_BYTES);
      const { postId } = body
      if (typeof postId !== 'number' || !Number.isInteger(postId) || postId < 1) {
        throw new HttpError(400, 'Invalid post ID');
      }
      const post = db.findPostById(postId);
      if (!post) throw new HttpError(404, 'Post not found.');
      if (post.owner_id !== user.id) throw new HttpError(403, 'Not your post.');
      const removed = statements.deletePost.run(postId, user.id);
      if (removed !== 1) throw new HttpError(409, 'Post could not be deleted.');
      sendJSON(res, 200, { ok: true });
      return;
    }

    if (pathname === '/api/feed' && req.method === 'GET') {
      const user = requireBrowseIdentity(req);
      const roleFilter = new URL(req.url, 'http://localhost').searchParams.get('role') ?? 'all';
      if (!['all', 'creator', 'student'].includes(roleFilter)) {
        throw new HttpError(400, 'Choose a valid feed role filter.');
      }
      const identityType = roleFilter === 'all'
        ? null
        : roleFilter === 'creator'
          ? 'creator'
          : 'personal';
      const savedCreatorIds = new Set(db.listSavedCreatorIds(user.id));
      const photos = db.listPosts(50, Date.now(), user.id, identityType).map((post) => {
        const interactions = db.getPostInteractionSummary(
          post.id,
          user.id,
          user.activeIdentityId,
        );
        return {
          id: post.id,
          type: 'photo',
          identity: publicIdentity(post.identity_id),
          caption: post.caption,
          preset: post.preset,
          createdAt: post.created_at,
          photoUrl: `/api/posts/${post.id}/photo`,
          likeCount: interactions?.like_count || 0,
          viewerLiked: Boolean(interactions?.viewer_liked),
          commentCount: interactions?.comment_count || 0,
          savedByViewer: savedCreatorIds.has(post.identity_id),
        };
      });
      const events = db.listCampusEvents(user.id, Date.now(), 50, identityType).map((event) => ({
        id: event.id,
        type: 'event',
        identity: publicIdentity(event.identity_id),
        title: event.title,
        details: event.details,
        startsAt: event.starts_at,
        venue: event.venue,
        createdAt: event.created_at,
        goingCount: event.going_count,
        viewerGoing: Boolean(event.viewer_going),
        savedByViewer: savedCreatorIds.has(event.identity_id),
      }));
      const polls = db.listFeedPolls(user.id, Date.now(), 50, identityType).map((poll) => ({
        id: poll.id,
        type: 'poll',
        identity: publicIdentity(poll.identity_id),
        question: poll.question,
        closesAt: poll.closes_at,
        isOpen: poll.closes_at > Date.now(),
        createdAt: poll.created_at,
        viewerVoteOptionId: poll.viewer_vote,
        savedByViewer: savedCreatorIds.has(poll.identity_id),
        options: poll.options.map((option) => ({
          id: option.id,
          label: option.label,
          voteCount: option.vote_count,
        })),
      }));
      const items = [...photos, ...events, ...polls]
        .sort((left, right) =>
          new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime())
        .slice(0, 50);
      sendJSON(res, 200, { items });
      return;
    }

    if (pathname === '/api/profile/posts' && req.method === 'GET') {
      const user = requireSession(req);
      if (!user.activeIdentityId ||
          !['personal', 'creator'].includes(user.activeIdentityType)) {
        throw new HttpError(403, 'Choose a profile identity to view its posts.');
      }
      const posts = db.listPostsForIdentity(user.activeIdentityId, 50);
      sendJSON(res, 200, {
        count: db.countPostsForIdentity(user.activeIdentityId),
        posts: posts.map((post) => ({
          id: post.id,
          identity: publicIdentity(post.identity_id),
          caption: post.caption,
          createdAt: post.created_at,
          photoUrl: `/api/posts/${post.id}/photo`,
        })),
      });
      return;
    }

    const postCommentsMatch = pathname.match(/^\/api\/posts\/([0-9]+)\/comments$/);
    if (postCommentsMatch && req.method === 'GET') {
      const user = requireBrowseIdentity(req);
      const postId = Number(postCommentsMatch[1]);
      const post = isValidId(postId) ? db.findPostById(postId) : null;
      if (!post || post.removed_at !== null ||
          db.isAccountSuspended(post.owner_id) ||
          db.areUsersBlocked(user.id, post.owner_id)) {
        throw new HttpError(404, 'Post not found.');
      }
      sendJSON(res, 200, {
        comments: db.listPostComments(postId, user.id).map((comment) => ({
          id: comment.id,
          identity: publicIdentity(comment.actor_identity_id),
          body: comment.body,
          createdAt: comment.created_at,
          parentId: comment.parent_comment_id,
          pinned: comment.pinned_at !== null,
          likeCount: comment.like_count,
          viewerLiked: comment.viewer_liked === 1,
          canDelete: comment.account_id === user.id ||
            comment.post_owner_id === user.id,
          canPin: comment.post_owner_id === user.id &&
            comment.parent_comment_id === null,
        })),
      });
      return;
    }

    const postPhotoMatch = pathname.match(/^\/api\/posts\/([0-9]+)\/photo$/);
    if (postPhotoMatch) {
      const user = requireSession(req);
      const postId = Number(postPhotoMatch[1]);
      const post = isValidId(postId) ? db.findPostById(postId) : null;
      if (!post || post.removed_at !== null ||
          db.isAccountSuspended(post.owner_id) ||
          db.areUsersBlocked(user.id, post.owner_id) ||
          (post.visibility === 'paired' && post.owner_id !== user.id &&
            !db.hasClaimedPairing(post.owner_id, user.id)) ||
          !/^[a-f0-9-]{36}\.jpg$/.test(post.photo_filename)) {
        throw new HttpError(404, 'Post photo not found');
      }
      await sendFile(res, path.join(POST_UPLOADS_DIR, post.photo_filename), 'image/jpeg');
      return;
    }

    if (pathname === '/active-photographers') {
      const requester = requireBrowseIdentity(req);
      if (requester.role === 'admin') {
        throw new HttpError(403, 'Admin accounts cannot use public Creator discovery.');
      }
      const radarDevices = verifiedRadarDevices();
      const now = Date.now();
      devices.forEach((device) => {
        if (device.creatorProfileId && device.online === true &&
            now - device.lastSeen > LOCATION_TTL_MS) {
          removeAvailablePosition(device.userId);
        }
      });
      const activePhotographers = radarDevices
        .filter((device) =>
          device.creatorProfileId &&
          device.emailVerified === true &&
          device.online === true &&
          device.available === true &&
          Number.isSafeInteger(device.availableUntil) &&
          device.availableUntil > now &&
          availablePositions.has(device.userId) &&
          canViewProfile(requester.id, device.creatorProfileId))
        .map(({ creatorProfileId, businessName, category, availableUntil }) => ({
          id: creatorProfileId,
          businessName,
          category,
          availableUntil,
          photoUrl: `/photographer/${creatorProfileId}/photo`,
        }));
      sendJSON(res, 200, activePhotographers);
      return;
    }

    if (pathname === '/photos') {
      const user = requireBrowseIdentity(req);
      sendJSON(res, 200, {
        photos: db.listCreatorPhotosWithProfiles().flatMap((photo) => {
          if (removedModerationFiles.has(photo.file_name) ||
              db.isAccountSuspended(photo.owner_id) ||
              !canViewProfile(user.id, photo.identity_id) ||
              (user.activeIdentityType === 'creator' && photo.owner_id !== user.id)) {
            return [];
          }
          return [{
            fileName: photo.file_name,
            creatorId: photo.identity_id,
            businessName: photo.business_name,
            category: photo.category,
            creatorPhotoUrl: `/photographer/${photo.identity_id}/photo`,
            time: photo.created_at,
          }];
        }),
      });
      return;
    }

    if (pathname === '/messages') {
      const user = requireMemberIdentity(req);
      if (user.activeIdentityType === 'creator') {
        const photographerId = user.id;
        const messages = db.listMessagesForUser(photographerId, 5000)
          .filter((message) => !db.isMessageHiddenForIdentity(message, user.activeIdentityId))
          .filter((message) => !db.areUsersBlocked(
            photographerId,
            message.fromId === photographerId ? message.toId : message.fromId,
          ));
        const clientIds = new Set(messages
          .filter((message) =>
            message.toId === photographerId &&
            isEmailVerified(db.findById(message.fromId)))
          .map((message) => message.fromId));
        const inbox = messages
          .filter((message) =>
            (message.toId === photographerId && clientIds.has(message.fromId)) ||
            (message.fromId === photographerId && clientIds.has(message.toId)))
          .slice(-500)
          .map((message) => publicMessage(message));
        sendJSON(res, 200, { messages: inbox });
        return;
      }

      if (!query.has('theirId') && !query.has('photographerId') &&
          !query.has('creatorId') && !query.has('identityId')) {
        const conversations = new Map();
        db.listMessagesForUser(user.id, 5000).forEach((message) => {
          if (message.fromId !== user.id && message.toId !== user.id) return;
          if (db.isMessageHiddenForIdentity(message, user.activeIdentityId)) return;
          const peerAccountId = message.fromId === user.id ? message.toId : message.fromId;
          const peerIdentityId = message.fromId === user.id
            ? message.toIdentityId
            : message.fromIdentityId;
          const peerAccount = db.findById(peerAccountId);
          const peerIdentity = db.findIdentityById(peerIdentityId);
          if (!peerIdentity || !peerAccount || !isEmailVerified(peerAccount) ||
              db.areUsersBlocked(user.id, peerAccountId)) return;
          const current = conversations.get(peerIdentityId);
          if (!current || Number(message.id) > Number(current.lastMessage.id)) {
            const identity = publicIdentity(peerIdentityId);
            conversations.set(peerIdentityId, {
              identityId: peerIdentityId,
              identity,
              creatorId: peerIdentity.identity_type === 'creator' ? peerIdentityId : null,
              creator: identity,
              lastMessage: {
                ...publicMessage(message),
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

      if (query.has('identityId')) {
        const identityId = Number(query.get('identityId'));
        const peerIdentity = isValidId(identityId)
          ? db.findIdentityById(identityId)
          : null;
        const peerAccount = peerIdentity && db.findById(peerIdentity.account_id);
        if (!peerIdentity || !peerAccount || peerAccount.id === user.id ||
            !isEmailVerified(peerAccount) ||
            db.isAccountSuspended(peerAccount.id) ||
            db.areUsersBlocked(user.id, peerAccount.id)) {
          throw new HttpError(404, 'Conversation not found.');
        }
        const conversation = db.listMessagesBetween(user.id, peerAccount.id, 200)
          .filter((message) => !db.isMessageHiddenForIdentity(message, user.activeIdentityId))
          .filter((message) =>
            (message.fromIdentityId === user.activeIdentityId &&
              message.toIdentityId === peerIdentity.id) ||
            (message.fromIdentityId === peerIdentity.id &&
              message.toIdentityId === user.activeIdentityId))
          .map((message) => publicMessage(message));
        sendJSON(res, 200, { messages: conversation });
        return;
      }

      const creatorId = Number(query.get('creatorId') || query.get('theirId') ||
        query.get('photographerId'));
      const creatorProfile = isValidId(creatorId)
        ? db.findCreatorProfileByIdentityId(creatorId)
        : null;
      const theirId = creatorProfile?.user_id;
      if (!creatorProfile || theirId === user.id) {
        throw new HttpError(400, 'A valid conversation participant is required');
      }
      const recipient = db.findById(theirId);
      if (!recipient ||
          !isEmailVerified(recipient)) {
        throw new HttpError(404, 'Creator not found');
      }
      if (db.areUsersBlocked(user.id, theirId)) {
        sendJSON(res, 200, { messages: [] });
        return;
      }
      const conversation = db.listMessagesBetween(user.id, theirId, 200)
        .filter((message) => !db.isMessageHiddenForIdentity(message, user.activeIdentityId))
        .map((message) => publicMessage(message));
      sendJSON(res, 200, { messages: conversation });
      return;
    }


    if (pathname === '/ai-matches') {
      const client = requirePersonalIdentity(req);
      const matches = db.listAiMatchMessages(client.id, 50)
        .map((message) => ({
          id: message.id,
          creator: publicIdentity(message.fromIdentityId),
          imageUrl: message.imageUrl,
          text: message.text,
          time: message.time,
        }));
      sendJSON(res, 200, { matches });
      return;
    }

    const photographerProfileMatch = pathname.match(/^\/photographer\/([0-9]+)\/profile$/);
    if (photographerProfileMatch) {
      const requester = requireBrowseIdentity(req);
      const creatorId = Number(photographerProfileMatch[1]);
      if (!isValidId(creatorId)) {
        throw new HttpError(400, 'A valid creatorId is required');
      }
      const creator = db.findCreatorProfileByIdentityId(creatorId);
      const creatorUser = creator && db.findById(creator.user_id);
      if (!creator || !isEmailVerified(creatorUser) ||
          db.isAccountSuspended(creator.user_id) ||
          !canViewProfile(requester.id, creatorId)) {
        throw new HttpError(404, 'Creator not found');
      }
      sendJSON(res, 200, {
        creator: publicIdentity(creator.identity_id),
      });
      return;
    }

    const photographerPhotoMatch = pathname.match(/^\/photographer\/([0-9]+)\/photo$/);
    if (photographerPhotoMatch) {
      const requester = requireBrowseIdentity(req);
      const creatorId = Number(photographerPhotoMatch[1]);
      const creator = isValidId(creatorId)
        ? db.findCreatorProfileByIdentityId(creatorId)
        : null;
      const photo = creator && !db.isAccountSuspended(creator.user_id) &&
          canViewProfile(requester.id, creatorId)
        ? await readAvatarValue(creator.profile_photo, UPLOADS_DIR)
        : null;
      if (!photo) throw new HttpError(404, 'Profile photo not found');
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(photo);
      return;
    }

    const identityPhotoMatch = pathname.match(/^\/identity\/([0-9]+)\/photo$/);
    if (identityPhotoMatch) {
      const requester = requireSession(req);
      const identityId = Number(identityPhotoMatch[1]);
      const identity = isValidId(identityId) ? db.findIdentityById(identityId) : null;
      const target = identity?.identity_type === 'personal'
        ? db.findById(identity.account_id)
        : null;
      const otherOptedInPersonalPhoto = target &&
        target.id !== requester.id &&
        target.suggest_me === 1 &&
        target.role !== 'admin' &&
        target.email_verified === 1 &&
        Number.isSafeInteger(target.age_confirmed_at) &&
        target.age_confirmed_at > 0 &&
        !db.isAccountSuspended(target.id) &&
        !db.areUsersBlocked(requester.id, target.id);
      if (!identity || identity.identity_type !== 'personal' ||
          db.isAccountSuspended(identity.account_id) ||
          (identity.account_id !== requester.id && !otherOptedInPersonalPhoto)) {
        throw new HttpError(404, 'Profile photo not found');
      }
      const photo = await readAvatarValue(identity.profile_photo, UPLOADS_DIR);
      if (!photo) throw new HttpError(404, 'Profile photo not found');
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(photo);
      return;
    }

    if (pathname === '/bookings') {
      const user = requireMemberIdentity(req);
      const includePairing = new URL(req.url, 'http://localhost')
        .searchParams.get('includePairing') === '1';
      const withPairing = (row) => (includePairing
        ? {
            pairing: bookingPairingSummary(row.id, user.id),
            paymentStatus: row.payment_status || 'unpaid',
            paidAt: row.paid_at || null,
            hourlyRate: bookingHourlyRate(row),
          }
        : {});
      const bookings = user.activeIdentityType === 'creator'
        ? db.listBookingsForPhotographer(user.id).map((row) => ({
            ...publicBooking(row),
            ...withPairing(row),
            clientName: row.client_spot || row.client_username || 'Client',
            clientUsername: row.client_username,
          }))
        : db.listBookingsForClient(user.id).map((row) => ({
            ...publicBooking(row),
            ...withPairing(row),
            photographerName: row.photographer_spot || row.photographer_username || 'Photographer',
            photographerUsername: row.photographer_username,
          }));
      sendJSON(res, 200, { bookings });
      return;
    }

    const photographerMatch = pathname.match(/^\/photographer\/([0-9]+)$/);
    if (photographerMatch) {
      const requester = requireBrowseIdentity(req);
      const creatorId = Number(photographerMatch[1]);
      const creatorProfile = isValidId(creatorId)
        ? db.findCreatorProfileByIdentityId(creatorId)
        : null;
      const creatorDevice = creatorProfile && getDevice(creatorProfile.user_id);
      if (!creatorProfile || db.isAccountSuspended(creatorProfile.user_id) ||
          !canViewProfile(requester.id, creatorId) ||
          !creatorDevice ||
          creatorDevice.available !== true ||
          !availablePositions.has(creatorProfile.user_id)) {
        throw new HttpError(404, 'Online creator not found');
      }
      sendJSON(res, 200, {
        creator: publicIdentity(creatorId),
      });
      return;
    }

    if (pathname.startsWith('/uploads/')) {
      const user = requireBrowseIdentity(req);
      const fileName = pathname.slice('/uploads/'.length);
      if (!PORTFOLIO_FILENAME_PATTERN.test(fileName)) {
        throw new HttpError(404, 'Photo not found');
      }
      const photo = db.findCreatorPhotoByFileName(fileName);
      const chatUpload = db.findChatUploadByFileName(fileName);
      const chatOwnerId = chatUpload?.owner_id;
      const imageUrl = `/uploads/${fileName}`;
      if (removedModerationFiles.has(fileName)) {
        throw new HttpError(404, 'Photo not found');
      }
      const imageMessages = db.listMessagesWithImageForUser(imageUrl, user.id);
      const relatedChat = imageMessages.length > 0;
      const accessibleChat = imageMessages.some((message) => {
        const otherUserId = message.fromId === user.id
          ? message.toId
          : message.fromId;
        return !db.areUsersBlocked(user.id, otherUserId);
      });
      if (!photo && chatOwnerId !== user.id && !relatedChat) {
        throw new HttpError(404, 'Photo not found');
      }
      if ((photo && !canViewProfile(user.id, photo.identity_id)) ||
          (chatOwnerId !== undefined &&
            db.areUsersBlocked(user.id, chatOwnerId)) ||
          (relatedChat && !accessibleChat)) {
        throw new HttpError(404, 'Photo not found');
      }
      if (photo &&
          user.activeIdentityType !== 'personal' &&
          !(user.activeIdentityType === 'creator' && photo.owner_id === user.id)) {
        throw new HttpError(404, 'Photo not found');
      }
      if ((chatOwnerId !== undefined || relatedChat) && !isEmailVerified(user)) {
        throw new HttpError(403, 'Verify your email to view chat attachments.');
      }

      const isChatUploadOwner = chatOwnerId === user.id;
      if (!photo && !isChatUploadOwner && !relatedChat) {
        throw new HttpError(404, 'Photo not found');
      }
      await sendFile(res, path.join(UPLOADS_DIR, fileName), 'image/jpeg');
      return;
    }

  }

  if (req.method === 'POST' && pathname === '/api/auth/google/start') {
    requireSameOriginMutation(req);
    googleOAuthConfiguration();
    const body = await readJSON(req);
    if (!['login', 'link', 'unlink', 'delete', 'export', 'set-password'].includes(body.purpose)) {
      throw new HttpError(400, 'Google sign-in purpose is invalid.');
    }

    let user = null;
    if (['link', 'unlink', 'delete', 'export', 'set-password'].includes(body.purpose)) {
      user = requireVerifiedEmail(requireSession(req));
      const methods = db.getAuthMethods(user.id);
      if (body.purpose === 'link' && !user.email) {
        throw new HttpError(409, 'Add and verify an email before linking Google.');
      }
      if (body.purpose === 'unlink' && !methods.googleLinked) {
        throw new HttpError(409, 'Google is not linked to this account.');
      }
      if (body.purpose === 'delete' && methods.passwordLoginEnabled) {
        throw new HttpError(409, 'Enter your password to delete this account.');
      }
      if (body.purpose === 'delete' && !methods.googleLinked) {
        throw new HttpError(409, 'This account does not use Google sign-in.');
      }
      if (body.purpose === 'export' && !methods.googleLinked) {
        throw new HttpError(409, 'This account does not use Google sign-in.');
      }
      if (body.purpose === 'set-password' && !methods.googleLinked) {
        throw new HttpError(409, 'Link Google sign-in before setting a password.');
      }
      if (body.purpose === 'set-password' && methods.passwordLoginEnabled) {
        throw new HttpError(409, 'Password login is already enabled for this account.');
      }
      enforceGoogleAuthRateLimit(req, user.id);
    } else {
      if (req.session) throw new HttpError(409, 'Log out before starting Google sign-in.');
      enforceGoogleAuthRateLimit(req);
    }

    const timestamp = Date.now();
    const state = crypto.randomBytes(32).toString('base64url');
    const browserBinding = crypto.randomBytes(32).toString('base64url');
    db.createGoogleAuthState({
      state_hash: crypto.createHash('sha256').update(state).digest('hex'),
      browser_hash: crypto.createHash('sha256').update(browserBinding).digest('hex'),
      purpose: body.purpose,
      user_id: user?.id || null,
      expires_at: timestamp + GOOGLE_AUTH_STATE_TTL_MS,
      created_at: timestamp,
    });
    setGoogleAuthBindingCookie(res, browserBinding);
    sendJSON(res, 200, {
      ok: true,
      clientId: process.env.GOOGLE_CLIENT_ID.trim(),
      state,
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/auth/google/complete') {
    clearGoogleAuthBindingCookie(res);
    requireSameOriginMutation(req);
    const { clientId, clientSecret } = googleOAuthConfiguration();
    const body = await readJSON(req, 16 * 1024);
    if (typeof body.state !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.state) ||
        typeof body.code !== 'string' || body.code.length < 1 || body.code.length > 8192) {
      throw new HttpError(400, 'Google sign-in response is invalid. Please retry.');
    }
    const browserBinding = getGoogleAuthBinding(req);
    if (!browserBinding) {
      throw new HttpError(400, 'Google sign-in expired or was already used. Please retry.');
    }
    if (body.remember !== undefined && typeof body.remember !== 'boolean') {
      throw new HttpError(400, 'remember must be a boolean.');
    }

    const stateHash = crypto.createHash('sha256').update(body.state).digest('hex');
    const browserHash = crypto.createHash('sha256').update(browserBinding).digest('hex');
    const googleState = db.consumeGoogleAuthState(stateHash, browserHash);
    if (!googleState) {
      throw new HttpError(400, 'Google sign-in expired or was already used. Please retry.');
    }
    let actionUser = null;
    let actionMethods = null;
    if (googleState.purpose === 'link' ||
        googleState.purpose === 'unlink' ||
        googleState.purpose === 'delete' ||
        googleState.purpose === 'export' ||
        googleState.purpose === 'set-password') {
      actionUser = requireVerifiedEmail(requireSession(req));
      if (actionUser.id !== googleState.user_id) {
        throw new HttpError(403, 'Google account changes must be completed by the account that started them.');
      }
      actionMethods = db.getAuthMethods(actionUser.id);
      enforceGoogleAuthRateLimit(req, actionUser.id);
      if (googleState.purpose === 'link' && actionMethods.passwordLoginEnabled) {
        await verifyGoogleActionPassword(actionUser, body);
      }
      if (googleState.purpose === 'unlink' && actionMethods.passwordLoginEnabled) {
        await verifyGoogleActionPassword(actionUser, body);
      }
      if (googleState.purpose === 'delete' && actionMethods.passwordLoginEnabled) {
        throw new HttpError(409, 'Enter your password to delete this account.');
      }
    } else {
      if (req.session) throw new HttpError(409, 'Log out before starting Google sign-in.');
      enforceGoogleAuthRateLimit(req);
    }

    let googleIdentity;
    try {
      googleIdentity = await verifyGoogleAuthorizationCode({
        code: body.code,
        clientId,
        clientSecret,
      });
    } catch (error) {
      if (!(error instanceof GoogleAuthenticationError)) throw error;
      if (error.message === 'Google sign-in is not configured.') {
        throw new HttpError(503, error.message);
      }
      throw new HttpError(401, 'Google sign-in could not be verified. Please retry.');
    }
    if (!isValidEmail(googleIdentity.email)) {
      throw new HttpError(401, 'Google sign-in could not be verified. Please retry.');
    }
    enforceGoogleAuthRateLimit(req, crypto.createHash('sha256')
      .update(googleIdentity.subject)
      .digest('hex'));

    if (googleState.purpose === 'link') {
      const result = db.linkGoogleAccount(
        actionUser.id,
        googleIdentity.subject,
        googleIdentity.email,
      );
      if (result.status === 'email_mismatch') {
        throw new HttpError(409, 'The verified Google email must match your account email.');
      }
      if (result.status === 'already_linked') {
        throw new HttpError(409, 'This Google account is linked to another account.');
      }
      if (result.status !== 'linked') {
        throw new HttpError(409, 'Google could not be linked to this account.');
      }
      endOtherAccountSessions(actionUser.id, req.session.id);
      sendJSON(res, 200, { ok: true, linked: true });
      return;
    }

    if (googleState.purpose === 'unlink') {
      const linkDetails = db.getGoogleLinkDetails(actionUser.id);
      if (!linkDetails?.googleSubject ||
          linkDetails.googleSubject !== googleIdentity.subject) {
        throw new HttpError(401, 'Could not verify account credentials. Please retry.');
      }
      const result = db.unlinkGoogleAccount(actionUser.id);
      if (result.status === 'password_required') {
        throw new HttpError(409, 'Set a password before unlinking Google.');
      }
      if (result.status !== 'unlinked') {
        throw new HttpError(409, 'Google could not be unlinked.');
      }
      endOtherAccountSessions(actionUser.id, req.session.id);
      sendJSON(res, 200, { ok: true, googleLinked: false });
      return;
    }

    if (googleState.purpose === 'export') {
      const linkDetails = db.getGoogleLinkDetails(actionUser.id);
      if (!linkDetails?.googleSubject ||
          linkDetails.googleSubject !== googleIdentity.subject) {
        throw new HttpError(401, 'Could not verify account credentials. Please retry.');
      }
      db.grantAccountExport(
        actionUser.id,
        Date.now() + ACCOUNT_EXPORT_GRANT_TTL_MS,
      );
      sendJSON(res, 200, { ok: true, exportAuthorized: true });
      return;
    }

    if (googleState.purpose === 'set-password') {
      const linkDetails = db.getGoogleLinkDetails(actionUser.id);
      if (!linkDetails?.googleSubject ||
          linkDetails.googleSubject !== googleIdentity.subject) {
        throw new HttpError(401, 'Could not verify account credentials. Please retry.');
      }
      if (linkDetails.passwordLoginEnabled) {
        throw new HttpError(409, 'Password login is already enabled for this account.');
      }
      if (typeof body.newPassword !== 'string' ||
          body.newPassword.length < 8 || body.newPassword.length > 128) {
        throw new HttpError(400, 'Choose a password between 8 and 128 characters.');
      }
      const passwordHash = await hashPassword(body.newPassword);
      endOtherAccountSessions(actionUser.id, req.session.id);
      if (!db.updatePasswordAndDeleteOtherSessions(
        actionUser.id,
        req.session.id,
        passwordHash,
      )) {
        throw new HttpError(409, 'Your password could not be set.');
      }
      sendJSON(res, 200, { ok: true, passwordLoginEnabled: true });
      return;
    }

    if (googleState.purpose === 'delete') {
      if (body.confirmed !== true) {
        throw new HttpError(400, 'Confirm account deletion to continue.');
      }
      const linkDetails = db.getGoogleLinkDetails(actionUser.id);
      if (!linkDetails?.googleSubject ||
          linkDetails.googleSubject !== googleIdentity.subject) {
        throw new HttpError(401, 'Could not verify account credentials. Please retry.');
      }
      if (linkDetails.passwordLoginEnabled) {
        throw new HttpError(409, 'Enter your password to delete this account.');
      }
      await performAccountDeletion(actionUser, res);
      return;
    }

    const accountResolution = classifyGoogleAccount(db, googleIdentity);
    if (accountResolution.type === 'linked') {
      const existingGoogleAccount = accountResolution.account;
      if (db.isAccountSuspended(existingGoogleAccount.id)) {
        throw new HttpError(403, ACCOUNT_UNAVAILABLE_MESSAGE);
      }
      createSession(res, existingGoogleAccount, body.remember === true);
      sendJSON(res, 200, {
        ok: true,
        redirect: getPostLoginRedirect(existingGoogleAccount),
      });
      return;
    }

    if (accountResolution.type === 'different_google_account') {
      throw new HttpError(
        409,
        'This email is linked to a different Google account. Use the linked Google account or contact support.',
      );
    }
    if (accountResolution.type === 'password_account') {
      throw new HttpError(
        409,
        'An account with this email already uses a password. Log in with your password first, then link Google from Settings.',
      );
    }

    const onboardingToken = crypto.randomBytes(32).toString('base64url');
    const timestamp = Date.now();
    db.createGoogleOnboardingToken({
      token_hash: crypto.createHash('sha256').update(onboardingToken).digest('hex'),
      google_subject: googleIdentity.subject,
      email: googleIdentity.email,
      expires_at: timestamp + GOOGLE_ONBOARDING_TTL_MS,
      created_at: timestamp,
    });
    sendJSON(res, 200, {
      ok: true,
      requiresOnboarding: true,
      onboardingToken,
      email: googleIdentity.email,
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/auth/google/onboarding') {
    requireSameOriginMutation(req);
    if (req.session) throw new HttpError(409, 'Log out before creating another account.');
    enforceGoogleAuthRateLimit(req);
    const body = await readJSON(req, 16 * 1024);
    if (typeof body.onboardingToken !== 'string' ||
        !/^[A-Za-z0-9_-]{43}$/.test(body.onboardingToken)) {
      throw new HttpError(400, 'Google onboarding expired. Start Google sign-in again.');
    }
    if (body.ageConsent !== true) {
      throw new HttpError(400, 'Confirm that you are 18 or older to create an account.');
    }
    if (body.termsAccepted !== true && body.privacyAccepted !== true) {
      throw new HttpError(400, 'Agree to the Terms of Service and Privacy Policy to create an account.');
    }
    const usernameInput = typeof body.username === 'string' ? body.username : '';
    const usernameCheck = validateUsername(usernameInput);
    const username = usernameCheck.normalized;
    if (!usernameCheck.ok) {
      throw new HttpError(400, usernameCheck.error);
    }
    const displayName = normalizeProfileDisplayName(body.displayName);
    const timestamp = Date.now();
    const tokenHash = crypto.createHash('sha256')
      .update(body.onboardingToken)
      .digest('hex');
    const passwordHash = await hashPassword(crypto.randomBytes(48).toString('base64url'));
    let result;
    try {
      result = db.completeGoogleOnboarding(tokenHash, {
        username,
        spot: displayName,
        password_hash: passwordHash,
        privacy_policy_version: PRIVACY_POLICY_VERSION,
        terms_version: LEGAL_VERSION,
      }, timestamp);
    } catch (error) {
      if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
        throw new HttpError(409, 'That username is already taken. Choose another one.');
      }
      throw error;
    }
    if (result.status === 'missing' || result.status === 'expired') {
      throw new HttpError(400, 'Google onboarding expired. Start Google sign-in again.');
    }
    if (result.status === 'account_exists') {
      throw new HttpError(409, 'An account with this Google identity or email already exists.');
    }
    const user = db.findByLoginIdentifier(username);
    if (!user || user.id !== result.userId) {
      throw new Error('New Google account could not be loaded.');
    }
    createSession(res, user, body.remember === true);
    sendJSON(res, 200, { ok: true, redirect: '/who-are-you' });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/auth/google/unlink') {
    requireSameOriginMutation(req);
    const user = requireSession(req);
    enforceGoogleAuthRateLimit(req, user.id);
    const body = await readJSON(req);
    const account = db.getGoogleLinkDetails(user.id);
    if (!account?.passwordLoginEnabled) {
      throw new HttpError(409, 'Set a password before unlinking Google.');
    }
    await verifyGoogleActionPassword(user, body);
    const result = db.unlinkGoogleAccount(user.id);
    if (result.status === 'password_required') {
      throw new HttpError(409, 'Set a password before unlinking Google.');
    }
    if (result.status === 'not_linked') {
      throw new HttpError(409, 'Google is not linked to this account.');
    }
    if (result.status !== 'unlinked') {
      throw new HttpError(409, 'Google could not be unlinked.');
    }
    endOtherAccountSessions(user.id, req.session.id);
    sendJSON(res, 200, { ok: true, googleLinked: false });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/admin/feature-flags') {
    requireAdminAccess(req, '/api/admin/feature-flags', true);
    sendJSON(res, 200, { flags: db.listFeatureFlags() });
    return;
  }

  const featureFlagToggleMatch = pathname.match(/^\/api\/admin\/feature-flags\/([a-zA-Z0-9_-]+)$/);
  if (req.method === 'POST' && featureFlagToggleMatch) {
    const admin = requireAdminAccess(req, '/api/admin/feature-flags', true);
    const name = featureFlagToggleMatch[1];
    const body = await readJSON(req);
    if (typeof body.reason !== 'string' || !body.reason.trim()) {
      throw new HttpError(400, 'reason is required.');
    }
    if (name !== 'faceMatchEnabled' && name !== 'paywallUnlocksEnabled') {
      throw new HttpError(404, 'Unknown feature flag.');
    }
    const enabled = (body.enabled === 0 || body.enabled === false || body.enabled === '0' || body.enabled === 'false') ? 0 : 1;
    const now = Date.now();
    db.setFeatureFlag({ name, enabled, updated_by: admin.id, updated_at: now });
    db.insertModerationAudit({
      admin_id: admin.id,
      report_id: null,
      action: 'feature_flag_toggled',
      target_type: 'feature_flag',
      target_id: name,
      reason: body.reason.trim(),
      created_at: now,
    });
    const flag = db.getFeatureFlag(name);
    sendJSON(res, 200, { ok: true, flag });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/username-availability') {
    const ip = requestIp(req);
    if (!takeRateLimit(usernameAvailabilityIpTimes, ip, MAX_USERNAME_AVAILABILITY_REQUESTS, USERNAME_AVAILABILITY_RATE_WINDOW_MS)) {
      throw new HttpError(429, 'Too many username checks. Try again later.');
    }
    const rawName = query.get('name') || '';
    const normalized = normalizeUsername(rawName);
    const validation = validateUsername(rawName);
    const takenByUser = validation.ok ? Boolean(db.findByUsername(validation.normalized)) : false;
    const takenByPending = validation.ok ? Boolean(db.findPendingRegistrationByUsername(validation.normalized)) : false;
    const available = validation.ok && !takenByUser && !takenByPending;
    const suggestions = available ? [] : suggestUsernames(validation.ok ? validation.normalized : normalized, (candidate) => {
      return Boolean(db.findByUsername(candidate)) || Boolean(db.findPendingRegistrationByUsername(candidate)) || isReservedUsername(candidate);
    });
    sendJSON(res, 200, { available, suggestions: suggestions.slice(0, 3) });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/waitlist') {
    const ip = requestIp(req);
    if (!takeRateLimit(waitlistRequestTimes, ip, 10, RATE_WINDOW_MS)) {
      throw new HttpError(429, 'Too many waitlist requests. Please try again later.');
    }
    const body = await readJSON(req);
    const email = normalizeEmail(body.email);
    if (!isValidEmail(email)) {
      throw new HttpError(400, 'Enter a valid email address.');
    }
    const roleIntent = body.roleIntent === 'creator' ? 'creator' : 'student';
    const campusTag = typeof body.campusTag === 'string' ? body.campusTag : '';
    const referralCode = typeof body.referralCode === 'string' ? body.referralCode : '';
    db.insertWaitlistEntry({ email, roleIntent, campusTag, referralCode });
    sendJSON(res, 200, { ok: true, message: "You're on the waitlist. We'll email you when the next wave opens." });
    return;
  }

  if (req.method === 'POST' && pathname === '/register') {
    if (req.session) {
      throw new HttpError(409, 'Log out before creating another account.');
    }
    const ip = requestIp(req);
    if (!takeRateLimit(registerRequestTimes, ip, MAX_REGISTER_REQUESTS, RATE_WINDOW_MS)) {
      throw new HttpError(429, 'Too many registration attempts. Try again later.');
    }
    if (!emailVerificationSecretConfigured()) {
      throw new HttpError(
        503,
        'Email verification is not configured. Set EMAIL_VERIFICATION_HMAC_KEY in .env.',
      );
    }
    const body = await readJSON(req);
    if (body.ageConsent !== true) {
      throw new HttpError(400, 'Confirm that you are 18 or older to create an account.');
    }
    if (body.termsAccepted !== true && body.privacyAccepted !== true) {
      throw new HttpError(400, 'Agree to the Terms of Service and Privacy Policy to create an account.');
    }
    const usernameInput = typeof body.username === 'string' ? body.username : '';
    const usernameCheck = validateUsername(usernameInput);
    const username = usernameCheck.normalized;
    const email = normalizeEmail(body.email);
    const password = body.password;
    const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
    const displayName = normalizeProfileDisplayName(body.displayName);
    const inviteCode = typeof body.inviteCode === 'string' ? body.inviteCode.trim().toUpperCase() : '';
    if (!usernameCheck.ok) {
      throw new HttpError(400, usernameCheck.error);
    }
    if (!isValidEmail(email)) {
      throw new HttpError(400, 'Enter a valid email address.');
    }
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
      throw new HttpError(400, 'Password must be between 8 and 128 characters.');
    }
    if (body.phone !== undefined && typeof body.phone !== 'string') {
      throw new HttpError(400, 'Phone must be a string.');
    }
    if (!isValidPhone(phone)) {
      throw new HttpError(400, 'Phone must contain 7 to 15 digits and use only common phone-number punctuation.');
    }
    if (body.role !== undefined) {
      throw new HttpError(400, 'Choose your role after creating your account.');
    }
    if (INVITE_GATE_ENABLED && !inviteCode) {
      throw new HttpError(403, 'An invite code is required during this wave. Join the waitlist for the next drop.');
    }
    if (db.findByUsername(username)) {
      throw new HttpError(409, 'That username is already taken.');
    }
    if (INVITE_GATE_ENABLED) {
      const inviteResult = db.redeemInviteCode({ code: inviteCode, email });
      if (!inviteResult.ok) {
        throw new HttpError(inviteResult.status || 403, inviteResult.error || 'Invalid invite code.');
      }
    }

    const passwordHash = await hashPassword(password);
    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const timestamp = Date.now();
    db.deleteExpiredPendingRegistrations(timestamp);
    const existingEmail = Boolean(db.findByEmail(email));
    try {
      db.upsertPendingRegistration({
        email,
        username,
        spot: displayName,
        password_hash: passwordHash,
        phone,
        flow_token_hash: tokenHash,
        existing_email: existingEmail ? 1 : 0,
        age_confirmed_at: timestamp,
        privacy_policy_accepted_at: timestamp,
        privacy_policy_version: PRIVACY_POLICY_VERSION,
        terms_accepted_at: timestamp,
        terms_version: LEGAL_VERSION,
        code_hash: null,
        salt: null,
        code_expires_at: null,
        attempts: 0,
        last_sent_at: null,
        expires_at: timestamp + PENDING_REGISTRATION_TTL_MS,
        created_at: timestamp,
      });
    } catch (error) {
      if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
        throw new HttpError(409, 'That username is already taken.');
      }
      throw error;
    }
    setPendingRegistrationCookie(res, token);
    const registration = db.findPendingRegistrationByFlowTokenHash(tokenHash);
    if (!registration) throw new Error('Pending registration could not be loaded.');
    try {
      await emailVerification.sendPendingRegistrationCode(registration, ip);
    } catch (error) {
      if (error instanceof EmailVerificationError &&
          ['EMAIL_SEND_RATE_LIMITED', 'EMAIL_RESEND_COOLDOWN'].includes(error.code)) {
        sendJSON(res, 202, {
          ok: true,
          redirect: '/verify-email',
          verificationEmailMessage: 'If this address can be used, check your inbox for next steps.',
          resendCooldownSeconds: 60,
        });
        return;
      }
      if (existingEmail && process.env.NODE_ENV === 'development' &&
          error instanceof EmailServiceError && error.code === 'EMAIL_NOT_CONFIGURED') {
        sendJSON(res, 202, {
          ok: true,
          redirect: '/verify-email',
          verificationEmailMessage: 'If this address can be used, check your inbox for next steps.',
          resendCooldownSeconds: 60,
        });
        return;
      }
      const failure = emailVerificationFailure(error);
      if (!failure) throw error;
      sendJSON(res, failure.status, {
        ok: false,
        error: 'We could not send email instructions. Please try again later.',
      });
      return;
    }

    sendJSON(res, 202, {
      ok: true,
      redirect: '/verify-email',
      verificationEmailMessage: 'If this address can be used, check your inbox for next steps.',
      resendCooldownSeconds: 60,
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/role') {
    const user = requireSession(req);
    requireVerifiedEmail(user);
    if (user.role === 'admin') {
      throw new HttpError(403, 'Admin accounts cannot select a user role.');
    }
    if (user.role !== null) {
      throw new HttpError(409, 'Your role has already been selected.');
    }

    const body = await readJSON(req);
    if (body.role !== 'student' && body.role !== 'creator') {
      throw new HttpError(400, 'Role must be student or creator.');
    }

    const storedRole = body.role === 'student' ? 'client' : 'photographer';
    if (db.setUserRole(user.id, storedRole) !== 1) {
      throw new HttpError(409, 'Your role could not be saved.');
    }

    sendJSON(res, 200, {
      ok: true,
      user: toAccountUser(db.findSession(req.session.id)?.user),
      next: body.role === 'creator' ? 'creator-setup' : 'personal-profile',
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/creator-profile') {
    const user = requireVerifiedEmail(requireSession(req));
    if (user.role === 'admin' || user.role === null) {
      throw new HttpError(403, 'Choose Student or Digital Creator before creator setup.');
    }
    const body = await readJSON(req, MAX_PROFILE_PHOTO_BYTES);
    const profileName = normalizeProfileDisplayName(body.businessName);
    const { businessName, key: businessNameKey } =
      normalizeCreatorBusinessName(profileName);
    const existing = db.findCreatorProfileByUserId(user.id);
    const category = normalizeCreatorCategory(body.category, existing?.category || '');
    const bio = body.bio === undefined
      ? (existing?.bio || '')
      : typeof body.bio === 'string'
        ? body.bio.trim()
        : null;
    if (bio === null || bio.length > 500) {
      throw new HttpError(400, 'Bio must be text no longer than 500 characters.');
    }
    const hourlyRateMinor = parseHourlyRateMinor(
      body,
      existing?.hourly_rate ?? null,
      category,
    );
    const gear = JSON.stringify(parseCreatorGear(body.gear, existing?.gear || '[]'));
    let acceptBookings = existing?.accept_bookings === 1;
    if (body.acceptBookings !== undefined) {
      if (typeof body.acceptBookings !== 'boolean') {
        throw new HttpError(400, 'acceptBookings must be a boolean.');
      }
      acceptBookings = body.acceptBookings;
    }
    let profilePhoto = existing?.profile_photo || '';
    if (body.profilePhoto !== undefined) {
      profilePhoto = await storeAvatarPhoto(body.profilePhoto);
    }
    if (!profilePhoto) {
      throw new HttpError(400, 'A Creator profile photo is required.');
    }
    let creatorProfile;
    try {
      creatorProfile = db.saveCreatorProfile({
        user_id: user.id,
        business_name: businessName,
        business_name_key: businessNameKey,
        profile_photo: profilePhoto,
        category,
        bio,
        hourly_rate: hourlyRateMinor,
        accept_bookings: acceptBookings ? 1 : 0,
        gear,
      });
    } catch (error) {
      if (error.code === 'PROFILE_NAME_DAILY_LIMIT') {
        throw new HttpError(
          429,
          'You can change your display name up to 3 times per UTC day. Try again tomorrow.',
        );
      }
      if (error.code === 'SQLITE_CONSTRAINT_UNIQUE' &&
          String(error.message).includes('business_name_key')) {
        throw new HttpError(409, 'That business name is already in use.');
      }
      throw error;
    }
    if (!creatorProfile ||
        db.setSessionIdentity(req.session.id, user.id, creatorProfile.identity_id) !== 1) {
      throw new Error('Creator profile could not be activated for this session.');
    }
    removeStudentPosition(user.id);

    const device = getDevice(user.id);
    if (device) {
      device.creatorProfileId = creatorProfile.identity_id;
      device.businessName = creatorProfile.business_name;
      device.category = creatorProfile.category;
      device.hasProfilePhoto = true;
      device.hourlyRate = creatorProfile.hourly_rate
        ? creatorProfile.hourly_rate / 100
        : 0;
      device.acceptBookings = creatorProfile.accept_bookings === 1;
      device.available = isCreatorAvailabilityActive(creatorProfile);
      device.availableUntil = device.available
        ? creatorProfile.available_until
        : null;
      if (!device.available) {
        device.online = false;
        removeAvailablePosition(user.id);
      }
    }
    broadcastRadarUpdates();
    sendJSON(res, 200, {
      ok: true,
      creator: publicIdentity(creatorProfile.identity_id),
      activeIdentity: {
        id: creatorProfile.identity_id,
        type: 'creator',
      },
      available: isCreatorAvailabilityActive(creatorProfile),
      availableUntil: isCreatorAvailabilityActive(creatorProfile)
        ? creatorProfile.available_until
        : null,
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/creator-profile/name-availability') {
    const user = requireVerifiedEmail(requireSession(req));
    if (user.role === 'admin' || user.role === null) {
      throw new HttpError(403, 'Choose Student or Digital Creator before creator setup.');
    }
    const accountAllowed = takeRateLimit(
      creatorNameCheckTimes,
      `user:${user.id}`,
      CREATOR_NAME_CHECK_LIMIT,
      CREATOR_NAME_CHECK_WINDOW_MS,
    );
    const ipAllowed = takeRateLimit(
      creatorNameCheckTimes,
      `ip:${requestIp(req)}`,
      CREATOR_NAME_CHECK_LIMIT,
      CREATOR_NAME_CHECK_WINDOW_MS,
    );
    if (!accountAllowed || !ipAllowed) {
      throw new HttpError(429, 'Too many business-name checks. Try again shortly.');
    }
    const body = await readJSON(req);
    sendJSON(res, 200, {
      ok: true,
      available: creatorBusinessNameAvailable(
        body.businessName,
        user.id,
        (key, userId) => db.isCreatorBusinessNameAvailable(key, userId),
      ),
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/creator-profile/bookings') {
    const user = requireActiveCreator(req);
    const body = await readJSON(req);
    if (typeof body.acceptBookings !== 'boolean') {
      throw new HttpError(400, 'acceptBookings must be a boolean.');
    }
    const creatorProfile = db.findCreatorProfileByUserId(user.id);
    if (!creatorProfile) {
      throw new HttpError(409, 'Complete Creator setup before changing bookings.');
    }
    if (db.updateCreatorBookingAcceptance(user.id, body.acceptBookings) !== 1) {
      throw new Error('Creator booking settings could not be saved.');
    }
    const device = getDevice(user.id);
    if (device) device.acceptBookings = body.acceptBookings;
    sendJSON(res, 200, { ok: true, acceptBookings: body.acceptBookings });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/identity') {
    const user = requireSession(req);
    if (!user.role || user.role === 'admin') {
      throw new HttpError(403, 'This account cannot switch profile identities.');
    }
    const body = await readJSON(req);
    if (body.identityType !== 'personal' && body.identityType !== 'creator') {
      throw new HttpError(400, 'identityType must be personal or creator.');
    }
    if (body.identityType === 'creator') requireVerifiedEmail(user);
    const identity = body.identityType === 'personal'
      ? db.findPersonalIdentityByAccountId(user.id)
      : db.findCreatorProfileByUserId(user.id);
    if (!identity) {
      throw new HttpError(409, 'Complete Creator setup before switching to Creator.');
    }
    const identityId = body.identityType === 'personal'
      ? identity.id
      : identity.identity_id;
    const identityChanged = user.activeIdentityId !== identityId;
    if (db.setSessionIdentity(req.session.id, user.id, identityId) !== 1) {
      throw new HttpError(409, 'The requested profile identity is unavailable.');
    }
    if (identityChanged) {
      hidePersonalSharing(user.id);
      removeStudentPosition(user.id);
      if (body.identityType === 'personal' &&
          user.activeIdentityType === 'creator') {
        resetCreatorLocationForPersonalSwitch({
          userId: user.id,
          sessionId: req.session.id,
          devices,
          availablePositions,
          socketsByUserId,
          io,
          radarSearches,
          radarContinuationRequestTimes,
          disconnectSessionSockets,
          broadcastRadarUpdates,
        });
      } else {
        disconnectSessionSockets(req.session.id);
        for (const [searchId, search] of radarSearches) {
          if (search.userId === user.id) radarSearches.delete(searchId);
        }
        radarContinuationRequestTimes.delete(user.id);
      }
    }
    if (identityChanged) broadcastRadarUpdates();
    const activeIdentity = publicIdentity(identityId);
    const creatorProfile = db.findCreatorProfileByUserId(user.id);
    sendJSON(res, 200, {
      ok: true,
      activeIdentity,
      available: body.identityType === 'creator' &&
        isCreatorAvailabilityActive(creatorProfile),
      availableUntil: body.identityType === 'creator' &&
        isCreatorAvailabilityActive(creatorProfile)
        ? creatorProfile.available_until
        : null,
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/email-verification/resend') {
    if (!req.session) {
      if (!emailVerificationSecretConfigured()) {
        throw new HttpError(503, 'Email verification is not configured. Please try again later.');
      }
      db.deleteExpiredPendingRegistrations(Date.now());
      const registration = getPendingRegistration(req);
      if (!registration) {
        throw new HttpError(401, 'Your registration has expired. Please start again.');
      }
      if (!Number.isSafeInteger(registration.age_confirmed_at) ||
          registration.age_confirmed_at <= 0) {
        throw new HttpError(
          409,
          'This registration needs age confirmation. Please create a new account request.',
        );
      }
      try {
        await emailVerification.sendPendingRegistrationCode(registration, requestIp(req));
      } catch (error) {
        if (registration.existing_email === 1 &&
            process.env.NODE_ENV === 'development' &&
            error instanceof EmailServiceError &&
            error.code === 'EMAIL_NOT_CONFIGURED') {
          sendJSON(res, 200, {
            ok: true,
            emailVerified: false,
            cooldownSeconds: 60,
            message: 'If this address can be used, check your inbox for next steps.',
          });
          return;
        }
        if (!respondEmailVerificationError(res, error)) throw error;
        return;
      }
      sendJSON(res, 200, {
        ok: true,
        emailVerified: false,
        cooldownSeconds: 60,
        message: 'If this address can be used, check your inbox for next steps.',
      });
      return;
    }

    const user = requireSession(req);
    if (!user.email) throw new HttpError(409, 'Add an email address before verifying it.');
    if (isEmailVerified(user)) {
      sendJSON(res, 200, { ok: true, emailVerified: true, cooldownSeconds: 0 });
      return;
    }
    try {
      const result = await emailVerification.sendCode(user, requestIp(req));
      sendJSON(res, 200, {
        ok: true,
        emailVerified: false,
        cooldownSeconds: result.cooldownSeconds,
      });
    } catch (error) {
      if (!respondEmailVerificationError(res, error)) throw error;
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/api/email-verification/verify') {
    const body = await readJSON(req);
    if (!req.session) {
      if (!emailVerificationSecretConfigured()) {
        throw new HttpError(503, 'Email verification is not configured. Please try again later.');
      }
      const registration = getPendingRegistration(req);
      if (!registration) {
        throw new HttpError(401, 'Your registration has expired. Please start again.');
      }
      try {
        const userId = await emailVerification.verifyPendingRegistration(
          parseCookies(req.headers.cookie)[REGISTRATION_COOKIE],
          body.code,
        );
        const user = db.findById(userId);
        if (!user) throw new Error('Verified registration user could not be loaded.');
        createSession(res, user, false);
        clearPendingRegistrationCookie(res);
        sendJSON(res, 200, {
          ok: true,
          emailVerified: true,
          registered: true,
          redirect: '/who-are-you',
        });
      } catch (error) {
        if (error instanceof EmailVerificationError) {
          const failure = emailVerificationFailure(error);
          if (!failure) throw error;
          sendJSON(res, error.code === 'EMAIL_CODE_ATTEMPTS_EXCEEDED' ? 429 : failure.status, {
            ok: false,
            error: error.code === 'EMAIL_CODE_ATTEMPTS_EXCEEDED'
              ? 'Too many incorrect attempts. Request a new code.'
              : 'That code is invalid or expired. Request a new code or start again.',
          });
          return;
        }
        throw error;
      }
      return;
    }

    const user = requireSession(req);
    if (!user.email) throw new HttpError(409, 'Add an email address before verifying it.');
    if (isEmailVerified(user)) {
      sendJSON(res, 200, { ok: true, emailVerified: true });
      return;
    }
    try {
      await emailVerification.verifyCode(user.id, body.code);
    } catch (error) {
      if (!respondEmailVerificationError(res, error)) throw error;
      return;
    }

    const device = getDevice(user.id);
    if (device) device.emailVerified = true;
    broadcastRadarUpdates();
    sendJSON(res, 200, { ok: true, emailVerified: true });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/registration/email') {
    if (req.session) throw new HttpError(409, 'This registration flow has already completed.');
    if (!emailVerificationSecretConfigured()) {
      throw new HttpError(503, 'Email verification is not configured. Please try again later.');
    }
    const registration = getPendingRegistration(req);
    if (!registration) {
      throw new HttpError(401, 'Your registration has expired. Please start again.');
    }
    const body = await readJSON(req);
    const email = normalizeEmail(body.email);
    if (!isValidEmail(email)) throw new HttpError(400, 'Enter a valid email address.');
    if (email === registration.email.toLowerCase()) {
      throw new HttpError(400, 'Enter a different email address.');
    }
    try {
      await emailVerification.changePendingRegistrationEmail(
        registration,
        email,
        requestIp(req),
      );
    } catch (error) {
      if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
        throw new HttpError(409, 'That email address cannot be used.');
      }
      if (error instanceof EmailVerificationError &&
          ['EMAIL_SEND_RATE_LIMITED', 'EMAIL_RESEND_COOLDOWN'].includes(error.code)) {
        if (!respondEmailVerificationError(res, error)) throw error;
        return;
      }
      if (getPendingRegistration(req)?.existing_email === 1 &&
          process.env.NODE_ENV === 'development' &&
          error instanceof EmailServiceError &&
          error.code === 'EMAIL_NOT_CONFIGURED') {
        sendJSON(res, 200, {
          ok: true,
          emailChanged: true,
          cooldownSeconds: 60,
          message: 'If this address can be used, check your inbox for next steps.',
        });
        return;
      }
      const failure = emailVerificationFailure(error);
      if (!failure) throw error;
      sendJSON(res, failure.status, {
        ok: false,
        error: 'We could not send email instructions. Please try again later.',
      });
      return;
    }
    sendJSON(res, 200, {
      ok: true,
      emailChanged: true,
      cooldownSeconds: 60,
      message: 'If this address can be used, check your inbox for next steps.',
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/login') {
    const ip = requestIp(req);
    if (!takeRateLimit(loginRequestTimes, ip, MAX_LOGIN_REQUESTS, RATE_WINDOW_MS)) {
      throw new HttpError(429, 'Too many login attempts. Try again later.');
    }
    const body = await readJSON(req);
    const identifierRaw = typeof body.username === 'string' ? body.username : '';
    const identifier = normalizeUsername(identifierRaw);
    const identifierKey = crypto.createHash('sha256').update(identifier).digest('hex');
    if (!takeRateLimit(
      loginIdentifierRequestTimes,
      identifierKey,
      MAX_LOGIN_IDENTIFIER_REQUESTS,
      RATE_WINDOW_MS,
    )) {
      throw new HttpError(429, 'Too many login attempts. Try again later.');
    }
    const password = body.password;
    if (typeof password !== 'string' || password.length > 128 || identifier.length > 254) {
      throw new HttpError(401, 'Username or password is wrong.');
    }
    if (body.remember !== undefined && typeof body.remember !== 'boolean') {
      throw new HttpError(400, 'remember must be a boolean');
    }
    const user = db.findByLoginIdentifier(identifier);
    if (!user || user.password_auth_enabled !== 1 ||
        !(await verifyPassword(password, user.password_hash))) {
      throw new HttpError(401, 'Username or password is wrong.');
    }
    if (db.isAccountSuspended(user.id)) {
      throw new HttpError(403, ACCOUNT_UNAVAILABLE_MESSAGE);
    }
    createSession(res, user, body.remember === true);
    sendJSON(res, 200, {
      ok: true,
      redirect: getPostLoginRedirect(user),
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/account/age-confirm') {
    requireSameOriginMutation(req);
    const user = requireSession(req, true, true);
    const body = await readJSON(req);
    if (body.confirmed !== true) {
      throw new HttpError(400, 'Confirm that you are 18 or older to continue.');
    }
    if (!Number.isSafeInteger(user.age_confirmed_at) || user.age_confirmed_at <= 0) {
      db.confirmUserAge(user.id, Date.now());
    }
    const updatedSession = db.findSession(req.session.id);
    if (!updatedSession) throw new HttpError(401, 'Please log in to continue');
    const updatedUser = updatedSession.user;
    if (!Number.isSafeInteger(updatedUser.age_confirmed_at) ||
        updatedUser.age_confirmed_at <= 0) {
      throw new HttpError(409, 'Your age confirmation could not be saved. Please try again.');
    }
    sendJSON(res, 200, {
      ok: true,
      redirect: getPostLoginRedirect(updatedUser),
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/logout') {
    if (req.session) db.deleteSession(req.session.id);
    const user = req.session?.user;
    if (req.session) disconnectSessionSockets(req.session.id);
    if (user) {
      hidePersonalSharing(user.id);
      clearUserLocations(user.id);
      for (const [searchId, search] of radarSearches) {
        if (search.userId === user.id) radarSearches.delete(searchId);
      }
    }
    broadcastRadarUpdates();
    clearSessionCookie(res);
    sendJSON(res, 200, { ok: true, redirect: '/' });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/password-reset') {
    const body = await readJSON(req);
    const email = normalizeEmail(body.email);
    if (!isValidEmail(email)) {
      throw new HttpError(400, 'Enter a valid email address.');
    }

    const ipAllowed = takeRateLimit(
      passwordResetIpRequestTimes,
      requestIp(req),
      MAX_PASSWORD_RESET_REQUESTS_PER_HOUR,
      PASSWORD_RESET_WINDOW_MS,
    );
    const emailKey = crypto.createHash('sha256').update(email).digest('hex');
    const emailAllowed = takeRateLimit(
      passwordResetEmailRequestTimes,
      emailKey,
      MAX_PASSWORD_RESET_REQUESTS_PER_HOUR,
      PASSWORD_RESET_WINDOW_MS,
    );
    if (!ipAllowed || !emailAllowed) {
      sendJSON(res, 200, passwordResetResponse());
      return;
    }

    queuePasswordResetEmail(email);
    sendJSON(res, 200, passwordResetResponse());
    return;
  }

  if (req.method === 'POST' && pathname === '/api/password-reset/confirm') {
    const body = await readJSON(req);
    const token = typeof body.token === 'string' ? body.token : '';
    const newPassword = body.newPassword;
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
      throw new HttpError(400, 'This reset link is invalid or has expired.');
    }
    if (typeof newPassword !== 'string' ||
        newPassword.length < 8 || newPassword.length > 128) {
      throw new HttpError(400, 'Password must be between 8 and 128 characters.');
    }

    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    if (!db.findValidPasswordResetToken(tokenHash, Date.now())) {
      throw new HttpError(400, 'This reset link is invalid or has expired.');
    }
    const passwordHash = await hashPassword(newPassword);
    const resetUserId = db.consumePasswordReset(tokenHash, passwordHash, Date.now());
    if (!resetUserId) {
      throw new HttpError(400, 'This reset link is invalid or has expired.');
    }
    hidePersonalSharing(resetUserId);
    broadcastRadarUpdates();

    clearSessionCookie(res);
    sendJSON(res, 200, { ok: true });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/reports') {
    requireSameOriginMutation(req);
    const reporter = requireSession(req);
    if (!reporter.role || reporter.role === 'admin' ||
        !reporter.activeIdentityId ||
        !['personal', 'creator'].includes(reporter.activeIdentityType)) {
      throw new HttpError(403, 'Choose a profile identity before reporting content.');
    }
    await submitUserReport(req, reporter);
    sendJSON(res, 200, { ok: true, message: "Thanks, we'll review this" });
    return;
  }

  const adminUserActionMatch = pathname.match(
    /^\/admin\/users\/([0-9]+)\/(suspend|unsuspend)$/,
  );
  if (req.method === 'POST' && adminUserActionMatch) {
    const route = `/admin/users/${adminUserActionMatch[2]}`;
    const admin = requireAdminAccess(req, route, true);
    requireSameOriginAdminMutation(req);
    const body = await readJSON(req);
    if (body.confirmed !== true) {
      throw new HttpError(400, 'Confirm this moderation action before continuing.');
    }
    const reason = moderationReason(body.reason);
    const targetId = Number(adminUserActionMatch[1]);
    const targetUser = isValidId(targetId) ? db.findById(targetId) : null;
    if (!targetUser) throw new HttpError(404, 'User not found.');
    if (targetUser.role === 'admin') {
      throw new HttpError(403, 'Admin accounts cannot be suspended.');
    }
    if (adminUserActionMatch[2] === 'suspend') {
      suspendAccount(admin, targetUser, reason, parseSuspensionEnd(body.endsAt));
    } else {
      unsuspendAccount(admin, targetUser, reason);
    }
    sendJSON(res, 200, { ok: true });
    return;
  }

  const adminCloseUnderageMatch = pathname.match(
    /^\/admin\/users\/([0-9]+)\/close-underage$/,
  );
  if (req.method === 'POST' && adminCloseUnderageMatch) {
    const admin = requireAdminAccess(req, '/admin/users/close-underage', true);
    requireSameOriginAdminMutation(req);
    const body = await readJSON(req);
    if (body.confirmed !== true) {
      throw new HttpError(400, 'Confirm this moderation action before continuing.');
    }
    const targetId = Number(adminCloseUnderageMatch[1]);
    const targetUser = isValidId(targetId) ? db.findById(targetId) : null;
    if (!targetUser) throw new HttpError(404, 'User not found.');
    if (targetUser.role === 'admin') {
      throw new HttpError(403, 'Admin accounts cannot be closed this way.');
    }
    const { filesDeleted, orphansDeleted, noticeSent } = await deleteAccountForUser(targetId);
    db.insertModerationAudit({
      admin_id: admin.id,
      report_id: null,
      action: 'account.close_underage',
      target_type: 'account',
      target_id: String(targetId),
      reason: 'Account closed: confirmed under 18.',
      created_at: Date.now(),
    });
    sendJSON(res, 200, { ok: true, filesDeleted, orphansDeleted, noticeSent });
    return;
  }

  const adminReportActionMatch = pathname.match(
    /^\/admin\/reports\/([0-9]+)\/action$/,
  );
  if (req.method === 'POST' && adminReportActionMatch) {
    const admin = requireAdminAccess(req, '/admin/reports/action', true);
    requireSameOriginAdminMutation(req);
    const reportId = Number(adminReportActionMatch[1]);
    const report = isValidId(reportId) ? db.findUserReport(reportId) : null;
    if (!report) throw new HttpError(404, 'Report not found.');
    if (!['open', 'escalated'].includes(report.status)) {
      throw new HttpError(409, 'This report has already been resolved.');
    }
    const body = await readJSON(req);
    if (body.confirmed !== true) {
      throw new HttpError(400, 'Confirm this moderation action before continuing.');
    }
    const reason = moderationReason(body.reason);
    const now = Date.now();
    const action = body.action;
    if (!['dismiss', 'remove_content', 'suspend', 'escalate'].includes(action)) {
      throw new HttpError(400, 'Choose a valid moderation action.');
    }
    const resolved = action !== 'escalate';
    const reportAction = {
      id: report.id,
      status: action === 'dismiss'
        ? 'dismissed'
        : action === 'escalate'
          ? 'escalated'
          : 'actioned',
      handled_by: admin.id,
      handled_at: now,
      resolution_note: reason,
      resolved_at: resolved ? now : null,
      snapshot_expires_at: resolved
        ? now + (action === 'dismiss'
          ? REPORT_DISMISSED_RETENTION_MS
          : REPORT_RESOLVED_RETENTION_MS)
        : report.snapshot_expires_at || report.created_at + REPORT_OPEN_RETENTION_MS,
      removed_file_path: null,
    };

    if (action === 'suspend') {
      const targetUser = db.findById(report.target_user_id);
      if (!targetUser) throw new HttpError(404, 'Reported user not found.');
      suspendAccount(
        admin,
        targetUser,
        reason,
        parseSuspensionEnd(body.endsAt, now),
        now,
        reportAction,
      );
    } else {
      let removePost = null;
      let removeComment = null;
      let removedMessageImage = null;
      if (action === 'remove_content') {
        if (report.target_type === 'post') {
          const postId = Number(report.target_id);
          const post = isValidId(postId) ? db.findPostById(postId) : null;
          if (!post || post.removed_at !== null) {
            throw new HttpError(409, 'The reported post is no longer available.');
          }
          removePost = {
            id: postId,
            removed_at: now,
            removed_reason: reason,
          };
        } else if (report.target_type === 'comment') {
          const commentId = Number(report.target_id);
          const comment = isValidId(commentId) ? db.findPostComment(commentId) : null;
          if (!comment || comment.post_removed_at !== null) {
            throw new HttpError(409, 'The reported comment is no longer available.');
          }
          removeComment = { id: commentId };
        } else if (report.target_type === 'message') {
          const message = db.findMessageById(Number(report.target_id));
          const imageName = typeof message?.imageUrl === 'string'
            ? message.imageUrl.match(/^\/uploads\/([^/]+)$/)?.[1]
            : null;
          if (imageName && PORTFOLIO_FILENAME_PATTERN.test(imageName)) {
            removedMessageImage = imageName;
            reportAction.removed_file_path = imageName;
          }
        } else {
          throw new HttpError(409, 'This report does not contain removable content.');
        }
      }

      const audit = {
        admin_id: admin.id,
        report_id: report.id,
        action: `report.${action}`,
        target_type: report.target_type,
        target_id: report.target_id,
        reason,
        created_at: now,
      };
      try {
        const updated = db.recordUserReportAction({
          reportAction,
          audit,
          removePost,
          removeComment,
        });
        if (!updated) throw new HttpError(409, 'The reported content is no longer available.');
      } catch (error) {
        if (error.code === 'MODERATION_CONFLICT') {
          throw new HttpError(409, 'The report changed. Refresh and try again.');
        }
        throw error;
      }

      if (action === 'remove_content' && report.target_type === 'message') {
        const messageId = Number(report.target_id);
        const removedMessage = db.findMessageById(messageId);
        if (removedMessage) {
          db.deleteMessage(messageId);
          const imageName = typeof removedMessage.imageUrl === 'string'
            ? removedMessage.imageUrl.match(/^\/uploads\/([^/]+)$/)?.[1]
            : null;
          if (imageName && imageName === removedMessageImage) {
            removedModerationFiles.add(removedMessageImage);
            db.deleteChatUpload(removedMessageImage);
            db.deleteCreatorPhoto(removedMessageImage);
          }
        }
      }
    }
    broadcastRadarUpdates();
    sendJSON(res, 200, { ok: true });
    return;
  }

  const postLikeMatch = pathname.match(/^\/api\/posts\/([0-9]+)\/likes$/);
  if ((req.method === 'POST' || req.method === 'DELETE') && postLikeMatch) {
    requireSameOriginMutation(req);
    const actor = requireMemberIdentity(req);
    const postId = Number(postLikeMatch[1]);
    const post = isValidId(postId) ? db.findPostById(postId) : null;
    if (!post || post.removed_at !== null ||
        db.isAccountSuspended(post.owner_id) ||
        db.areUsersBlocked(actor.id, post.owner_id)) {
      throw new HttpError(404, 'Post not found.');
    }
    db.setPostLike(
      postId,
      actor.activeIdentityId,
      actor.activeIdentityType,
      req.method === 'POST',
    );
    const summary = db.getPostInteractionSummary(
      postId,
      actor.id,
      actor.activeIdentityId,
    );
    sendJSON(res, 200, {
      ok: true,
      liked: req.method === 'POST',
      likeCount: summary.like_count,
    });
    return;
  }

  const postCommentCreateMatch = pathname.match(/^\/api\/posts\/([0-9]+)\/comments$/);
  if (req.method === 'POST' && postCommentCreateMatch) {
    requireSameOriginMutation(req);
    const actor = requireMemberIdentity(req);
    const postId = Number(postCommentCreateMatch[1]);
    const post = isValidId(postId) ? db.findPostById(postId) : null;
    if (!post || post.removed_at !== null ||
        db.isAccountSuspended(post.owner_id) ||
        db.areUsersBlocked(actor.id, post.owner_id)) {
      throw new HttpError(404, 'Post not found.');
    }
    const body = await readJSON(req);
    const commentBody = typeof body.body === 'string' ? body.body.trim() : '';
    if (commentBody.length < 1 || commentBody.length > 1000) {
      throw new HttpError(400, 'Comment must be between 1 and 1000 characters.');
    }
    let parentCommentId = null;
    if (body.parentId !== undefined && body.parentId !== null) {
      const requestedParent = Number(body.parentId);
      const parent = isValidId(requestedParent)
        ? db.findPostComment(requestedParent)
        : null;
      if (!parent || parent.post_id !== postId || parent.post_removed_at !== null) {
        throw new HttpError(404, 'The comment you are replying to is not available.');
      }
      if (parent.parent_comment_id !== null) {
        throw new HttpError(400, 'Replies can only be added to top-level comments.');
      }
      parentCommentId = parent.id;
    }
    const commentId = db.insertPostComment({
      post_id: postId,
      identity_id: actor.activeIdentityId,
      identity_type: actor.activeIdentityType,
      body: commentBody,
      parent_comment_id: parentCommentId,
    });
    const comment = db.findPostComment(commentId);
    sendJSON(res, 201, {
      ok: true,
      comment: {
        id: comment.id,
        identity: publicIdentity(comment.actor_identity_id),
        body: comment.body,
        createdAt: comment.created_at,
        parentId: comment.parent_comment_id,
        pinned: false,
        likeCount: 0,
        viewerLiked: false,
        canDelete: true,
        canPin: post.owner_id === actor.id && comment.parent_comment_id === null,
      },
    });
    return;
  }

  const postCommentDeleteMatch = pathname.match(
    /^\/api\/posts\/([0-9]+)\/comments\/([0-9]+)$/,
  );
  if (req.method === 'DELETE' && postCommentDeleteMatch) {
    requireSameOriginMutation(req);
    const actor = requireMemberIdentity(req);
    const postId = Number(postCommentDeleteMatch[1]);
    const commentId = Number(postCommentDeleteMatch[2]);
    const post = isValidId(postId) ? db.findPostById(postId) : null;
    const comment = isValidId(commentId) ? db.findPostComment(commentId) : null;
    if (!post || post.removed_at !== null || !comment || comment.post_id !== postId ||
        comment.post_removed_at !== null) {
      throw new HttpError(404, 'Comment not found.');
    }
    // The comment author and the post owner can both remove a comment.
    if (comment.comment_owner_id !== actor.id && post.owner_id !== actor.id) {
      throw new HttpError(404, 'Comment not found.');
    }
    if (comment.parent_comment_id === null) {
      db.deletePostCommentThread(commentId);
    } else {
      db.deletePostComment(commentId);
    }
    sendJSON(res, 200, { ok: true });
    return;
  }

  const postCommentLikeMatch = pathname.match(
    /^\/api\/posts\/([0-9]+)\/comments\/([0-9]+)\/like$/,
  );
  if ((req.method === 'POST' || req.method === 'DELETE') && postCommentLikeMatch) {
    requireSameOriginMutation(req);
    const actor = requireMemberIdentity(req);
    const postId = Number(postCommentLikeMatch[1]);
    const commentId = Number(postCommentLikeMatch[2]);
    const post = isValidId(postId) ? db.findPostById(postId) : null;
    const comment = isValidId(commentId) ? db.findPostComment(commentId) : null;
    if (!post || post.removed_at !== null ||
        db.isAccountSuspended(post.owner_id) ||
        db.areUsersBlocked(actor.id, post.owner_id) ||
        !comment || comment.post_id !== postId || comment.post_removed_at !== null) {
      throw new HttpError(404, 'Comment not found.');
    }
    db.setPostCommentLike(commentId, actor.id, req.method === 'POST');
    sendJSON(res, 200, {
      ok: true,
      liked: req.method === 'POST',
      likeCount: db.countPostCommentLikes(commentId),
    });
    return;
  }

  const postCommentPinMatch = pathname.match(
    /^\/api\/posts\/([0-9]+)\/comments\/([0-9]+)\/pin$/,
  );
  if ((req.method === 'POST' || req.method === 'DELETE') && postCommentPinMatch) {
    requireSameOriginMutation(req);
    const actor = requireMemberIdentity(req);
    const postId = Number(postCommentPinMatch[1]);
    const commentId = Number(postCommentPinMatch[2]);
    const post = isValidId(postId) ? db.findPostById(postId) : null;
    if (!post || post.removed_at !== null || post.owner_id !== actor.id) {
      throw new HttpError(404, 'Comment not found.');
    }
    const comment = isValidId(commentId) ? db.findPostComment(commentId) : null;
    if (!comment || comment.post_id !== postId ||
        comment.post_removed_at !== null ||
        comment.parent_comment_id !== null) {
      throw new HttpError(404, 'Comment not found.');
    }
    db.pinPostComment(postId, commentId, req.method === 'POST');
    sendJSON(res, 200, { ok: true, pinned: req.method === 'POST' });
    return;
  }

  if (req.method === 'POST' && pathname === '/match-photo' && !faceMatchFeatureActive()) {
    sendDisabledRoute(res);
    return;
  }

  if (req.method === 'POST' || req.method === 'PATCH') {
    const user = requireSession(req);
    if (pathname === '/api/events') {
      requireSameOriginMutation(req);
      const author = requireMemberIdentity(req);
      const body = await readJSON(req);
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const details = typeof body.details === 'string' ? body.details.trim() : '';
      const venue = typeof body.venue === 'string' ? body.venue.trim() : '';
      const startsAt = typeof body.startsAt === 'string'
        ? Date.parse(body.startsAt)
        : NaN;
      if (title.length < 1 || title.length > 120) {
        throw new HttpError(400, 'Event title must be between 1 and 120 characters.');
      }
      if (details.length > 1000) {
        throw new HttpError(400, 'Event details must be 1000 characters or fewer.');
      }
      if (!Number.isFinite(startsAt) || startsAt <= Date.now()) {
        throw new HttpError(400, 'Choose a future event date and time.');
      }
      if (venue.length < 1 || venue.length > 160) {
        throw new HttpError(400, 'Event venue must be between 1 and 160 characters.');
      }
      throwIfActionRateLimited(
        takeActionRateLimit(req, author.id, 'post-creation', {
          perMinute: 3,
          perHour: MAX_POSTS_PER_HOUR,
        }),
        'Too many posts. Please wait a moment and try again.',
      );
      const eventId = db.insertCampusEvent({
        owner_id: author.id,
        identity_id: author.activeIdentityId,
        identity_type: author.activeIdentityType,
        title,
        details,
        starts_at: startsAt,
        venue,
        created_at: Date.now(),
      });
      sendJSON(res, 201, { ok: true, eventId });
      return;
    }

    const eventRsvpMatch = pathname.match(/^\/api\/events\/([0-9]+)\/rsvp$/);
    if (eventRsvpMatch) {
      requireSameOriginMutation(req);
      const attendee = requireMemberIdentity(req);
      const eventId = Number(eventRsvpMatch[1]);
      const event = isValidId(eventId) ? db.findCampusEvent(eventId) : null;
      if (!event || db.areUsersBlocked(attendee.id, event.owner_id)) {
        throw new HttpError(404, 'Event not found.');
      }
      const body = await readJSON(req);
      if (typeof body.going !== 'boolean') {
        throw new HttpError(400, 'going must be a boolean.');
      }
      db.setCampusEventRsvp(eventId, attendee.id, body.going);
      const updated = db.listCampusEvents(attendee.id)
        .find((item) => item.id === eventId);
      sendJSON(res, 200, {
        ok: true,
        going: Boolean(updated?.viewer_going),
        goingCount: updated?.going_count ?? 0,
      });
      return;
    }

    if (pathname === '/api/polls') {
      requireSameOriginMutation(req);
      const author = requireMemberIdentity(req);
      const body = await readJSON(req);
      const question = typeof body.question === 'string' ? body.question.trim() : '';
      const options = Array.isArray(body.options)
        ? body.options.map((option) => typeof option === 'string' ? option.trim() : '')
        : [];
      const closesAt = typeof body.closesAt === 'string'
        ? Date.parse(body.closesAt)
        : NaN;
      if (question.length < 1 || question.length > 280) {
        throw new HttpError(400, 'Poll question must be between 1 and 280 characters.');
      }
      if (options.length < 2 || options.length > 6 ||
          options.some((option) => option.length < 1 || option.length > 100) ||
          new Set(options.map((option) => option.toLocaleLowerCase())).size !== options.length) {
        throw new HttpError(400, 'Add 2 to 6 unique poll options, each up to 100 characters.');
      }
      if (!Number.isFinite(closesAt) || closesAt <= Date.now()) {
        throw new HttpError(400, 'Choose a future poll closing time.');
      }
      throwIfActionRateLimited(
        takeActionRateLimit(req, author.id, 'post-creation', {
          perMinute: 3,
          perHour: MAX_POSTS_PER_HOUR,
        }),
        'Too many posts. Please wait a moment and try again.',
      );
      const pollId = db.createFeedPoll({
        owner_id: author.id,
        identity_id: author.activeIdentityId,
        identity_type: author.activeIdentityType,
        question,
        closes_at: closesAt,
        created_at: Date.now(),
      }, options);
      sendJSON(res, 201, { ok: true, pollId });
      return;
    }

    const pollVoteMatch = pathname.match(/^\/api\/polls\/([0-9]+)\/votes$/);
    if (pollVoteMatch) {
      requireSameOriginMutation(req);
      const voter = requireMemberIdentity(req);
      const pollId = Number(pollVoteMatch[1]);
      const poll = isValidId(pollId) ? db.findFeedPoll(pollId) : null;
      if (!poll || db.areUsersBlocked(voter.id, poll.owner_id)) {
        throw new HttpError(404, 'Poll not found.');
      }
      if (poll.closes_at <= Date.now()) {
        throw new HttpError(409, 'Voting is closed for this poll.');
      }
      const body = await readJSON(req);
      const optionId = Number(body.optionId);
      if (!isValidId(optionId) || !db.findFeedPollOption(optionId, pollId)) {
        throw new HttpError(400, 'Choose an option from this poll.');
      }
      db.voteFeedPoll(pollId, optionId, voter.id);
      sendJSON(res, 200, { ok: true });
      return;
    }

    if (pathname === '/api/settings/notifications') {
      requireSameOriginMutation(req);
      const body = await readJSON(req);
      const current = db.getNotificationPreferences(user.id);
      const next = { ...current };
      for (const key of ['messages', 'bookings', 'likes', 'comments']) {
        if (body[key] === undefined) continue;
        if (typeof body[key] !== 'boolean') {
          throw new HttpError(400, `${key} must be a boolean.`);
        }
        next[key] = body[key];
      }
      if (db.saveNotificationPreferences(user.id, next) !== 1) {
        throw new Error('Notification preferences could not be saved.');
      }
      sendJSON(res, 200, { ok: true, notifications: next });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/friends/requests') {
      requireSameOriginMutation(req);
      const user = requirePersonalIdentity(req);
      const accountAllowed = takeRateLimit(
        friendRequestUserTimes,
        user.id,
        MAX_FRIEND_REQUESTS_PER_ACCOUNT,
        FRIEND_REQUEST_RATE_WINDOW_MS,
      );
      const ipAllowed = takeRateLimit(
        friendRequestIpTimes,
        requestIp(req),
        MAX_FRIEND_REQUESTS_PER_IP,
        FRIEND_REQUEST_RATE_WINDOW_MS,
      );
      if (!accountAllowed || !ipAllowed) {
        throw new HttpError(429, 'Too many friend requests. Try again later.');
      }

      const body = await readJSON(req);
      const usernameRaw = typeof body.username === 'string' ? body.username : '';
      const username = normalizeUsername(usernameRaw);
      if (username) {
        const targetAllowed = takeRateLimit(
          friendRequestTargetTimes,
          `${user.id}:${username}`,
          MAX_FRIEND_REQUESTS_PER_TARGET,
          FRIEND_REQUEST_RATE_WINDOW_MS,
        );
        if (!targetAllowed) {
          throw new HttpError(429, 'Too many friend requests. Try again later.');
        }
        db.sendFriendRequestByUsername(user.id, username);
      }
      sendJSON(res, 200, {
        ok: true,
        message: FRIEND_REQUEST_GENERIC_MESSAGE,
      });
      return;
    }

    const friendRequestActionMatch =
      pathname.match(/^\/api\/friends\/requests\/([0-9]+)\/(accept|decline|cancel)$/);
    if (req.method === 'POST' && friendRequestActionMatch) {
      requireSameOriginMutation(req);
      const user = requirePersonalIdentity(req);
      const otherUserId = Number(friendRequestActionMatch[1]);
      const action = friendRequestActionMatch[2];
      if (!isValidId(otherUserId) ||
          !db.updateFriendshipForAccount(user.id, otherUserId, action)) {
        throw new HttpError(404, 'Friend request not found.');
      }
      sendJSON(res, 200, {
        ok: true,
        ...db.listFriendshipsForAccount(user.id),
      });
      return;
    }

    const removeFriendMatch = pathname.match(/^\/api\/friends\/([0-9]+)\/remove$/);
    if (req.method === 'POST' && removeFriendMatch) {
      requireSameOriginMutation(req);
      const user = requirePersonalIdentity(req);
      const otherUserId = Number(removeFriendMatch[1]);
      if (!isValidId(otherUserId) ||
          !db.updateFriendshipForAccount(user.id, otherUserId, 'remove')) {
        throw new HttpError(404, 'Friendship not found.');
      }
      removeStudentPosition(user.id);
      removeStudentPosition(otherUserId);
      broadcastRadarUpdates();
      sendJSON(res, 200, {
        ok: true,
        ...db.listFriendshipsForAccount(user.id),
      });
      return;
    }

    if (pathname === '/api/settings/privacy') {
      requireSameOriginMutation(req);
      const body = await readJSON(req);
      if (body.faceMatchOptIn !== undefined) {
        if (typeof body.faceMatchOptIn !== 'boolean') {
          throw new HttpError(400, 'faceMatchOptIn must be a boolean.');
        }
        if (db.setFaceMatchOptIn(
          user.id,
          body.faceMatchOptIn,
          Date.now(),
          LEGAL_VERSION,
        ) !== 1) {
          throw new HttpError(404, 'Your account could not be updated.');
        }
        if (body.faceMatchOptIn === false) {
          db.deleteAiMatchMessagesForUser(user.id);
          faceMatchScanTimes.delete(user.id);
        }
      }
      if (body.messagePolicy !== undefined) {
        if (typeof body.messagePolicy !== 'string' ||
            !CREATOR_MESSAGE_POLICIES.has(body.messagePolicy)) {
          throw new HttpError(400, 'Choose a valid Creator message policy.');
        }
        if (!db.findCreatorProfileByUserId(user.id) ||
            db.setCreatorMessagePolicy(user.id, body.messagePolicy) !== 1) {
          throw new HttpError(409, 'Complete Creator setup before changing message policy.');
        }
      }
      sendJSON(res, 200, {
        ok: true,
        faceMatchOptIn: hasCurrentFaceMatchConsent(user.id),
        faceMatchConsentStale: faceMatchConsentState(user.id).stale,
        faceMatchConsentAt: db.getFaceMatchState(user.id)?.consentAt || null,
        faceMatchConsentVersion: db.getFaceMatchState(user.id)?.consentVersion || null,
        faceMatchEnabled: faceMatchFeatureActive(),
        faceMatchScansPerDay: MAX_FACE_MATCH_SCANS_PER_DAY,
        faceMatchPhotosPerSearch: MAX_FACE_MATCH_PHOTOS_PER_SEARCH,
        messagePolicy: db.findCreatorProfileByUserId(user.id)?.message_policy || 'everyone',
      });
      return;
    }

    if (pathname === '/api/settings/blocks') {
      requireSameOriginMutation(req);
      const body = await readJSON(req);
      let targetId = Number(body.userId);
      let target = isValidId(targetId) ? db.findById(targetId) : null;
      if (!target && body.identityId !== undefined) {
        // The Map friend peek knows the personal identity id, not the
        // account id. Resolve it server-side and block at account level
        // through the same blocks system.
        const identityId = Number(body.identityId);
        const identity = isValidId(identityId)
          ? db.findIdentityById(identityId)
          : null;
        if (identity) {
          targetId = identity.account_id;
          target = db.findById(targetId);
        }
      }
      if (!target || targetId === user.id || target.role === 'admin') {
        throw new HttpError(400, 'Choose a valid user to block.');
      }
      db.addUserBlock(user.id, targetId);
      removeStudentPosition(user.id);
      removeStudentPosition(targetId);
      clearUserRadarSearches(user.id);
      clearUserRadarSearches(targetId);
      broadcastRadarUpdates();
      sendJSON(res, 200, { ok: true, blockedUsers: db.listBlockedUsers(user.id) });
      return;
    }

    const unblockMatch = pathname.match(/^\/api\/settings\/blocks\/([0-9]+)\/remove$/);
    if (unblockMatch) {
      requireSameOriginMutation(req);
      const targetId = Number(unblockMatch[1]);
      if (!isValidId(targetId)) throw new HttpError(400, 'Invalid blocked user.');
      db.removeUserBlock(user.id, targetId);
      clearUserRadarSearches(user.id);
      clearUserRadarSearches(targetId);
      broadcastRadarUpdates();
      sendJSON(res, 200, { ok: true, blockedUsers: db.listBlockedUsers(user.id) });
      return;
    }

    if (pathname === '/api/account/export') {
      requireSameOriginMutation(req);
      const exportUser = requireSession(req);
      if (!takeRateLimit(
        accountExportUserRequestTimes,
        exportUser.id,
        MAX_ACCOUNT_EXPORTS_PER_DAY,
        ACCOUNT_EXPORT_RATE_WINDOW_MS,
      )) {
        throw new HttpError(429, 'Too many data exports. Try again tomorrow.');
      }
      // The password travels only in this JSON body: never a header or URL,
      // and the body is never logged.
      const exportBody = await readJSON(req, 16 * 1024);
      let authorized = db.consumeAccountExportGrant(exportUser.id, Date.now());
      if (!authorized) {
        const methods = db.getAuthMethods(exportUser.id);
        const suppliedPassword = typeof exportBody?.password === 'string'
          ? exportBody.password
          : null;
        const passwordHash = methods.passwordLoginEnabled
          ? db.findPasswordHash(exportUser.id)
          : null;
        authorized = Boolean(passwordHash &&
          suppliedPassword !== null &&
          suppliedPassword.length >= 1 &&
          suppliedPassword.length <= 128 &&
          await verifyPassword(suppliedPassword, passwordHash));
      }
      if (!authorized) {
        throw new HttpError(
          401,
          'Confirm your password or your linked Google account to download your data.',
        );
      }
      const exportData = db.buildAccountExport(exportUser.id);
      if (!exportData) throw new HttpError(404, 'Your account could not be loaded.');
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': 'attachment; filename="theunigallery-account-export.json"',
        'Cache-Control': 'no-store',
        'Pragma': 'no-cache',
      });
      res.end(JSON.stringify(exportData));
      return;
    }

    if (pathname === '/api/settings/password') {
      requireSameOriginMutation(req);
      const ip = requestIp(req);
      const userAllowed = takeRateLimit(
        passwordChangeUserRequestTimes,
        user.id,
        MAX_PASSWORD_CHANGES_PER_HOUR,
        ACCOUNT_SETTINGS_RATE_WINDOW_MS,
      );
      const ipAllowed = takeRateLimit(
        passwordChangeIpRequestTimes,
        ip,
        MAX_PASSWORD_CHANGES_PER_IP_PER_HOUR,
        ACCOUNT_SETTINGS_RATE_WINDOW_MS,
      );
      if (!userAllowed || !ipAllowed) {
        throw new HttpError(429, 'Too many password changes. Try again later.');
      }
      const body = await readJSON(req);
      const currentPassword = body.currentPassword;
      const newPassword = body.newPassword;
      if (typeof currentPassword !== 'string' || currentPassword.length > 128 ||
          typeof newPassword !== 'string' || newPassword.length < 8 ||
          newPassword.length > 128) {
        throw new HttpError(400, 'Enter your current password and a new password of 8 to 128 characters.');
      }
      const passwordHash = db.findPasswordHash(user.id);
      if (!passwordHash || !(await verifyPassword(currentPassword, passwordHash))) {
        throw new HttpError(401, 'Current password is incorrect.');
      }
      const nextPasswordHash = await hashPassword(newPassword);
      if (!db.updatePasswordAndDeleteOtherSessions(
        user.id,
        req.session.id,
        nextPasswordHash,
      )) {
        throw new HttpError(404, 'Your account could not be updated.');
      }
      const noticeAccount = db.findById(user.id);
      hidePersonalSharing(user.id);
      broadcastRadarUpdates();
      const noticeSent = await sendAccountNotice(
        isEmailVerified(noticeAccount) ? noticeAccount.email : null,
        'Your TheUniGallery password was changed',
        'Your TheUniGallery password was changed. If you did not make this change, contact support.',
        'Password change',
      );
      sendJSON(res, 200, { ok: true, noticeSent });
      return;
    }

    if (pathname === '/api/settings/face-data/delete') {
      requireSameOriginMutation(req);
      if (db.setFaceMatchOptIn(user.id, false) !== 1 ||
          db.setReferenceImage(user.id, '') !== 1) {
        throw new HttpError(404, 'Your face data could not be updated.');
      }
      db.deleteAiMatchMessagesForUser(user.id);
      faceMatchScanTimes.delete(user.id);
      sendJSON(res, 200, { ok: true, faceMatchOptIn: false, hasFaceData: false });
      return;
    }

    if (pathname === '/api/account/delete') {
      requireSameOriginMutation(req);
      const ip = requestIp(req);
      const userAllowed = takeRateLimit(
        accountDeletionUserRequestTimes,
        user.id,
        MAX_ACCOUNT_DELETIONS_PER_HOUR,
        ACCOUNT_SETTINGS_RATE_WINDOW_MS,
      );
      const ipAllowed = takeRateLimit(
        accountDeletionIpRequestTimes,
        ip,
        MAX_ACCOUNT_DELETIONS_PER_IP_PER_HOUR,
        ACCOUNT_SETTINGS_RATE_WINDOW_MS,
      );
      if (!userAllowed || !ipAllowed) {
        throw new HttpError(429, 'Too many deletion attempts. Try again later.');
      }
      if (user.role === 'admin') {
        throw new HttpError(403, 'Admin accounts cannot be deleted here.');
      }
      const body = await readJSON(req);
      if (body.confirmed !== true) {
        throw new HttpError(400, 'Confirm account deletion to continue.');
      }
      const accountDetails = db.getGoogleLinkDetails(user.id);
      if (!accountDetails) {
        throw new HttpError(404, 'Your account could not be loaded.');
      }
      if (!accountDetails.passwordLoginEnabled) {
        throw new HttpError(
          400,
          'Authorize with the linked Google account to delete this account.',
        );
      }
      if (typeof body.password !== 'string' || body.password.length > 128) {
        throw new HttpError(400, 'Enter your password to delete your account.');
      }
      if (!accountDetails.passwordHash ||
          !(await verifyPassword(body.password, accountDetails.passwordHash))) {
        throw new HttpError(401, 'Password is incorrect.');
      }
      await performAccountDeletion(user, res);
      return;
    }

    if (pathname === '/api/profile') {
      requireSameOriginMutation(req);
      const profileUser = requireBrowseIdentity(req);
      const body = await readJSON(req);
      if (typeof body.bio !== 'string') {
        throw new HttpError(400, 'Bio must be text.');
      }
      const displayName = normalizeProfileDisplayName(body.displayName);
      const bio = body.bio.trim();
      if (Array.from(bio).length > 200) {
        throw new HttpError(400, 'Bio must be 200 characters or fewer.');
      }

      let updated;
      try {
        if (profileUser.activeIdentityType === 'creator') {
          const creatorProfile = db.findCreatorProfileByUserId(profileUser.id);
          if (!creatorProfile) {
            throw new HttpError(409, 'Complete Creator setup before editing this profile.');
          }
          const normalized = normalizeCreatorBusinessName(displayName);
          if (!db.isCreatorBusinessNameAvailable(normalized.key, profileUser.id)) {
            throw new HttpError(409, 'That business name is already in use.');
          }
          updated = db.updateProfileWithDailyNameLimit({
            identity_type: 'creator',
            user_id: profileUser.id,
            display_name: normalized.businessName,
            business_name_key: normalized.key,
            bio,
          });
        } else {
          updated = db.updateProfileWithDailyNameLimit({
            identity_type: 'personal',
            user_id: profileUser.id,
            display_name: displayName,
            bio,
          });
        }
      } catch (error) {
        if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
          throw new HttpError(409, 'That display name is already in use.');
        }
        throw error;
      }
      if (updated.dailyLimitReached) {
        throw new HttpError(
          429,
          'You can change your display name up to 3 times per UTC day. Try again tomorrow.',
        );
      }
      if (updated.changes !== 1) {
        throw new HttpError(404, 'Your profile could not be updated.');
      }
      sendJSON(res, 200, { ok: true });
      return;
    }

    if (pathname === '/api/map-sharing') {
      requireSameOriginMutation(req);
      const personal = requirePersonalIdentity(req);
      const body = await readJSON(req);
      if (body.mode !== 'ghost' && body.mode !== 'friends') {
        throw new HttpError(400, 'Choose Hidden or Friends sharing.');
      }
      if (body.mode === 'friends') requireVerifiedEmail(personal);
      const expiresAt = body.mode === 'friends'
        ? personalSharingExpiry(body.duration)
        : null;
      if (db.setPersonalSharing(
        personal.activeIdentityId,
        personal.id,
        body.mode,
        expiresAt,
      ) !== 1) {
        throw new HttpError(404, 'Personal profile not found.');
      }
      const device = ensureDevice(personal.id);
      device.personalSharingMode = body.mode;
      device.personalSharingExpiresAt = expiresAt;
      if (body.mode === 'ghost') {
        removeStudentPosition(personal.id);
      } else {
        syncStudentPositionFromSockets(personal.id);
      }
      broadcastRadarUpdates();
      sendJSON(res, 200, {
        ok: true,
        sharingMode: body.mode,
        sharingExpiresAt: expiresAt,
      });
      return;
    }

    if (pathname === '/api/map-visibility') {
      requireSameOriginMutation(req);
      const personal = requireVerifiedEmail(requirePersonalIdentity(req));
      const body = await readJSON(req);
      if (typeof body.visible !== 'boolean') {
        throw new HttpError(400, 'visible must be a boolean');
      }
      if (body.visible) {
        throw new HttpError(403, 'Student map visibility is disabled.');
      }
      const changed = db.setPersonalMapVisibility(
        personal.activeIdentityId,
        personal.id,
        body.visible,
      );
      if (changed !== 1) {
        throw new HttpError(404, 'Personal profile not found.');
      }
      const device = ensureDevice(personal.id);
      device.personalMapVisible = body.visible;
      if (!body.visible) {
        db.setPersonalSharing(
          personal.activeIdentityId,
          personal.id,
          'ghost',
        );
        device.personalSharingMode = 'ghost';
        device.personalSharingExpiresAt = null;
        removeStudentPosition(personal.id);
      }
      broadcastRadarUpdates();
      sendJSON(res, 200, { ok: true, visible: body.visible });
      return;
    }

    if (pathname === '/api/availability') {
      const creator = requireActiveCreator(req);
      const body = await readJSON(req);
      if (typeof body.available !== 'boolean') {
        throw new HttpError(400, 'available must be a boolean');
      }
      if (body.extend !== undefined && typeof body.extend !== 'boolean') {
        throw new HttpError(400, 'extend must be a boolean');
      }
      if (body.duration !== undefined &&
          !['1_hour', '3_hours', '8_hours'].includes(body.duration)) {
        throw new HttpError(400, 'Choose a Creator availability duration of 1, 3, or 8 hours.');
      }
      if (body.extend === true && body.available !== true) {
        throw new HttpError(400, 'Availability can only be extended while Available.');
      }
      const device = ensureDevice(creator.id);
      if (body.available) {
        const creatorProfile = db.findCreatorProfileByUserId(creator.id);
        const now = Date.now();
        if (body.extend === true && !isCreatorAvailabilityActive(creatorProfile, now)) {
          throw new HttpError(409, 'Creator availability is no longer active. Start a new timed session.');
        }
        const availableUntil = creatorAvailabilityExpiry(body.duration, now);
        if (db.setCreatorAvailability(creator.id, true, availableUntil) !== 1) {
          throw new HttpError(409, 'Complete Creator setup before changing availability.');
        }
        db.setCreatorAvailabilityToggleRequired(creator.id, false);
        device.available = true;
        device.availableUntil = availableUntil;
        device.online = true;
        device.lastSeen = now;
        syncAvailablePositionFromSockets(creator.id);
      } else {
        if (body.extend === true) {
          throw new HttpError(400, 'Availability can only be extended while Available.');
        }
        if (db.setCreatorAvailability(creator.id, false) !== 1) {
          throw new HttpError(409, 'Complete Creator setup before changing availability.');
        }
        db.setCreatorAvailabilityToggleRequired(creator.id, true);
        clearCreatorAvailability(creator.id);
      }
      broadcastRadarUpdates();
      sendJSON(res, 200, {
        ok: true,
        available: device.available,
        availableUntil: device.availableUntil,
      });
      return;
    }

    if (pathname === '/api/settings/gemini-matching') {
      const creator = requireActiveCreator(req);
      const body = await readJSON(req);
      if (typeof body.allowGeminiPhotoMatching !== 'boolean') {
        throw new HttpError(400, 'allowGeminiPhotoMatching must be a boolean');
      }
      db.updateUserAllowGemini(creator.id, body.allowGeminiPhotoMatching);
      ensureDevice(creator.id).allowGeminiPhotoMatching =
        body.allowGeminiPhotoMatching;
      sendJSON(res, 200, {
        ok: true,
        allowGeminiPhotoMatching: body.allowGeminiPhotoMatching,
      });
      return;
    }

    if (pathname === '/api/settings/pairing') {
      const creator = requireActiveCreator(req);
      const body = await readJSON(req).catch(() => ({}));
      const bookingId = Number(body.bookingId);
      const booking = Number.isSafeInteger(bookingId) && bookingId > 0
        ? db.findBookingById(bookingId)
        : null;
      if (!booking || booking.photographer_id !== creator.id) {
        throw new HttpError(404, 'Booking not found.');
      }
      if (booking.status !== 'accepted') {
        throw new HttpError(409, 'Only accepted bookings can be paired.');
      }
      const existing = db.findPairingByBookingId(booking.id);
      if (existing?.claimed_at && !existing.revoked_at) {
        throw new HttpError(409, 'This student is already connected.');
      }
      const now = Date.now();
      const token = crypto.randomBytes(32).toString('base64url');
      const code = String(crypto.randomInt(100000, 1000000));
      const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
      const expiresAt = now + PAIRING_TOKEN_EXPIRY_MS;
      const pairingId = db.createPairingToken({
        creatorUserId: creator.id,
        studentUserId: booking.client_id,
        bookingId: booking.id,
        tokenHash: hash(token),
        codeHash: hash(code),
        createdAt: now,
        expiresAt,
      });
      logAuditEvent('pairing.created', creator.id, { pairingId, bookingId: booking.id, creatorUserId: creator.id, studentUserId: booking.client_id, at: now });
      sendJSON(res, 200, { ok: true, pairingId, token, code, expiresAt, bookingId: booking.id });
      return;
    }

    if (pathname === '/api/settings/pairing/revoke') {
      const creator = requireActiveCreator(req);
      const body = await readJSON(req);
      const now = Date.now();
      let changes = 0;
      let pairingId = Number(body.pairingId);
      if (!(Number.isSafeInteger(pairingId) && pairingId > 0)) {
        const active = db.findActivePairingForCreator(creator.id);
        pairingId = active ? active.id : 0;
      }
      if (Number.isSafeInteger(pairingId) && pairingId > 0) {
        changes = db.revokePairingForCreator(pairingId, creator.id, now);
        if (changes === 1) {
          logAuditEvent('pairing.revoked', creator.id, { pairingId, creatorUserId: creator.id, at: now });
        }
      }
      sendJSON(res, 200, { ok: true, revoked: changes === 1 });
      return;
    }

    if (pathname === '/api/pair/claim') {
      requireSameOriginMutation(req);
      const user = requireSession(req);
      requireVerifiedEmail(user);
      if (user.role === 'admin') {
        throw new HttpError(403, 'Admin accounts cannot pair with a creator.');
      }
      const ip = requestIp(req);
      if (!takeRateLimit(pairingClaimAttemptTimes, user.id, 10, 15 * 60 * 1000)
        || !takeRateLimit(pairingClaimAttemptIpTimes, ip || 'unknown-ip', 20, 15 * 60 * 1000)) {
        throw new HttpError(429, 'Too many pairing attempts. Try again later.');
      }
      const body = await readJSON(req);
      const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
      let pairing = null;
      const claimBookingId = Number(body.bookingId);
      if (Number.isSafeInteger(claimBookingId) && claimBookingId > 0) {
        pairing = db.findPairingByBookingId(claimBookingId);
      } else if (typeof body.token === 'string' && body.token) {
        pairing = db.findPairingByTokenHash(hash(body.token));
      } else if (typeof body.code === 'string' && /^\d{6}$/.test(body.code.trim())) {
        pairing = db.findPairingByCodeHash(hash(body.code.trim()));
      } else {
        throw new HttpError(400, 'Scan the QR code or enter the 6-digit code.');
      }
      if (!pairing) {
        throw new HttpError(404, 'That code or QR link was not found.');
      }
      if (!Number.isSafeInteger(pairing.booking_id) || pairing.booking_id <= 0) {
        throw new HttpError(403, 'This pairing must be linked to an accepted booking.');
      }
      const booking = db.findBookingById(pairing.booking_id);
      if (!booking || booking.status !== 'accepted' || booking.photographer_id !== pairing.creator_user_id) {
        throw new HttpError(403, 'This pairing is not available for claiming.');
      }
      if (booking.client_id !== user.id) {
        throw new HttpError(403, 'Only the booked student can claim this pairing.');
      }
      if (db.isAccountSuspended(pairing.creator_user_id) || db.isAccountSuspended(user.id)) {
        throw new HttpError(403, 'This pairing is not available.');
      }
      if (db.areUsersBlocked(pairing.creator_user_id, user.id)) {
        throw new HttpError(403, 'This pairing is not available.');
      }
      if (pairing.revoked_at) {
        throw new HttpError(400, 'This QR code was cancelled by the creator.');
      }
      if (pairing.claimed_at) {
        if (pairing.student_user_id === user.id) {
          sendJSON(res, 200, {
            ok: true,
            alreadyClaimed: true,
            pairingId: pairing.id,
            creator: pairingCreatorSummary(pairing.creator_user_id),
          });
          return;
        }
        throw new HttpError(400, 'This QR code has already been used by another student.');
      }
      if (pairing.student_user_id && pairing.student_user_id !== user.id) {
        throw new HttpError(403, 'This QR code is for a different student.');
      }
      if (pairing.expires_at <= Date.now()) {
        throw new HttpError(400, 'This code has expired. Ask the creator for a new QR code.');
      }
      if (pairing.creator_user_id === user.id) {
        throw new HttpError(400, 'You cannot pair with your own QR code.');
      }
      if (db.claimPairing(pairing.id, user.id) !== 1) {
        throw new HttpError(409, 'This QR code was just used. Try again.');
      }
      logAuditEvent('pairing.claimed', user.id, { pairingId: pairing.id, bookingId: pairing.booking_id, creatorUserId: pairing.creator_user_id, studentUserId: user.id, at: Date.now() });
      sendJSON(res, 200, {
        ok: true,
        alreadyClaimed: false,
        pairingId: pairing.id,
        creator: pairingCreatorSummary(pairing.creator_user_id),
      });
      return;
    }

    if (pathname === '/api/settings/pairing/booking') {
      const creator = requireActiveCreator(req);
      const body = await readJSON(req);
      const bookingId = Number(body.bookingId);
      const booking = Number.isSafeInteger(bookingId) && bookingId > 0
        ? db.findBookingById(bookingId)
        : null;
      if (!booking || booking.photographer_id !== creator.id) {
        throw new HttpError(404, 'Booking not found.');
      }
      const existing = db.findPairingByBookingId(booking.id);
      if (existing?.claimed_at && !existing.revoked_at) {
        throw new HttpError(409, 'This student is already connected.');
      }
      const now = Date.now();
      const token = crypto.randomBytes(32).toString('base64url');
      const code = String(crypto.randomInt(100000, 1000000));
      const hash = (value) => crypto.createHash('sha256').update(value).digest('hex');
      const expiresAt = now + PAIRING_TOKEN_EXPIRY_MS;
      const pairingId = db.createPairingToken({
        creatorUserId: creator.id,
        studentUserId: booking.client_id,
        bookingId: booking.id,
        tokenHash: hash(token),
        codeHash: hash(code),
        createdAt: now,
        expiresAt,
      });
      logAuditEvent('pairing.created', creator.id, { pairingId, bookingId: booking.id, creatorUserId: creator.id, studentUserId: booking.client_id, at: now });
      sendJSON(res, 200, { ok: true, pairingId, token, code, expiresAt, bookingId: booking.id });
      return;
    }

    if (pathname === '/api/settings/people-you-may-know') {
      requireSameOriginMutation(req);
      const body = await readJSON(req);
      const valid = (value) => value === undefined || typeof value === 'boolean';
      const promptChoice = body.promptChoice ?? body.choice;
      const hasToggle = body.hidePeopleYouMayKnow !== undefined ||
        body.suggestMe !== undefined;
      if (!valid(body.hidePeopleYouMayKnow) || !valid(body.suggestMe)) {
        throw new HttpError(400, 'Choose a People you may know setting to update.');
      }
      if (promptChoice !== undefined) {
        if (hasToggle || !['turn_on', 'not_now'].includes(promptChoice)) {
          throw new HttpError(400, 'Choose whether to turn on People you may know.');
        }
        db.updatePeopleYouMayKnowPrefs(user.id, promptChoice === 'turn_on'
          ? { hidePeopleYouMayKnow: false, suggestMe: true }
          : { hidePeopleYouMayKnow: true, suggestMe: false });
      } else {
        if (!hasToggle) {
          throw new HttpError(400, 'Choose a People you may know setting to update.');
        }
        db.updatePeopleYouMayKnowPrefs(user.id, {
          hidePeopleYouMayKnow: body.hidePeopleYouMayKnow,
          suggestMe: body.suggestMe,
        });
      }
      const updated = db.findById(user.id);
      sendJSON(res, 200, {
        ok: true,
        hidePeopleYouMayKnow: updated?.hide_pymk === 1,
        suggestMe: updated?.suggest_me === 1,
        pymkPromptAnswered: updated?.pymk_prompt_answered === 1,
      });
      return;
    }

    if (pathname === '/api/suggestions/people/reroll') {
      requireSameOriginMutation(req);
      requireVerifiedEmail(user);
      if (user.role === 'admin') {
        throw new HttpError(403, 'Admin accounts cannot use People you may know.');
      }
      throwIfActionRateLimited(
        takeActionRateLimit(req, user.id, 'pymk', { perMinute: 30 }),
        'Too many People you may know requests. Please wait a moment and try again.',
      );
      if (user.hidePeopleYouMayKnow === true) {
        throw new HttpError(409, 'Turn on People you may know before re-rolling.');
      }
      const result = db.rerollPeopleYouMayKnow(user.id);
      if (!result.allowed) {
        throw new HttpError(429, 'You can re-roll People you may know once per day.');
      }
      sendJSON(res, 200, {
        people: result.people.map((person) => ({
          id: person.id,
          identityId: person.identityId ?? null,
          name: person.name,
          username: person.username,
          photoUrl: person.photoUrl ?? null,
          mutualFriends: person.mutualFriends,
        })),
      });
      return;
    }

    if (pathname === '/api/suggestions/people/not-interested') {
      requireSameOriginMutation(req);
      requireVerifiedEmail(user);
      if (user.role === 'admin') {
        throw new HttpError(403, 'Admin accounts cannot use People you may know.');
      }
      throwIfActionRateLimited(
        takeActionRateLimit(req, user.id, 'pymk', { perMinute: 30 }),
        'Too many People you may know requests. Please wait a moment and try again.',
      );
      const body = await readJSON(req);
      const candidateUserId = Number(body.userId ?? body.candidateId ?? body.id);
      if (!isValidId(candidateUserId) || candidateUserId === user.id) {
        throw new HttpError(400, 'Choose a valid suggestion.');
      }
      if (!db.findById(candidateUserId)) {
        throw new HttpError(404, 'That person could not be found.');
      }
      db.hidePymkCandidateForViewer(user.id, candidateUserId);
      sendJSON(res, 200, { ok: true });
      return;
    }

    if (pathname === '/api/saved-creators') {
      requireVerifiedEmail(user);
      throwIfActionRateLimited(
        takeActionRateLimit(req, user.id, 'save-creator', { perMinute: 60 }),
        'Too many saves. Please wait a moment and try again.',
      );
      const body = await readJSON(req);
      const creatorIdentityId = Number(body.creatorIdentityId);
      const profile = Number.isSafeInteger(creatorIdentityId) && creatorIdentityId > 0
        ? db.findCreatorProfileByIdentityId(creatorIdentityId)
        : null;
      if (!profile) {
        throw new HttpError(404, 'Creator not found.');
      }
      if (profile.user_id === user.id) {
        throw new HttpError(400, 'You cannot save your own Creator profile.');
      }
      if (db.isAccountSuspended(profile.user_id) ||
          db.areUsersBlocked(user.id, profile.user_id)) {
        throw new HttpError(403, 'This creator is not available.');
      }
      db.saveCreator(user.id, creatorIdentityId);
      sendJSON(res, 200, { ok: true, saved: true, creatorIdentityId });
      return;
    }

    if (pathname === '/api/saved-creators/remove') {
      requireVerifiedEmail(user);
      throwIfActionRateLimited(
        takeActionRateLimit(req, user.id, 'save-creator', { perMinute: 60 }),
        'Too many saves. Please wait a moment and try again.',
      );
      const body = await readJSON(req);
      const creatorIdentityId = Number(body.creatorIdentityId);
      if (!Number.isSafeInteger(creatorIdentityId) || creatorIdentityId <= 0) {
        throw new HttpError(400, 'A valid creator is required.');
      }
      db.unsaveCreator(user.id, creatorIdentityId);
      sendJSON(res, 200, { ok: true, saved: false, creatorIdentityId });
      return;
    }

    if (pathname === '/api/account/email') {
      const body = await readJSON(req);
      const email = normalizeEmail(body.email);
      if (!isValidEmail(email)) {
        throw new HttpError(400, 'Enter a valid email address.');
      }
      const currentUser = db.findById(user.id);
      if (currentUser?.email) {
        if (isEmailVerified(currentUser)) {
          throw new HttpError(409, 'A verified email address cannot be changed here.');
        }
        if (currentUser.email.toLowerCase() === email) {
          throw new HttpError(400, 'Enter a different email address.');
        }

        let verificationEmailSent = false;
        let verificationEmailMessage = '';
        let emailChanged = false;
        try {
          const result = await emailVerification.changeEmail(
            currentUser,
            email,
            requestIp(req),
          );
          emailChanged = true;
          verificationEmailSent = !result.alreadyVerified;
        } catch (error) {
          if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
            throw new HttpError(409, 'That email is already in use.');
          }
          if (error instanceof EmailVerificationError &&
              ['EMAIL_RESEND_COOLDOWN', 'EMAIL_SEND_RATE_LIMITED'].includes(error.code)) {
            respondEmailVerificationError(res, error);
            return;
          }
          if (error instanceof EmailVerificationError) {
            respondEmailVerificationError(res, error);
            return;
          }
          const failure = emailVerificationFailure(error);
          if (!failure) throw error;
          verificationEmailMessage = failure.message;
          emailChanged = db.findById(user.id)?.email === email;
        }
        const verificationRecord = emailChanged
          ? db.findEmailVerificationCode(user.id)
          : null;
        const resendCooldownSeconds = verificationEmailSent
          ? 60
          : verificationRecord
            ? Math.max(0, Math.ceil(
              (verificationRecord.last_sent_at + 60 * 1000 - Date.now()) / 1000,
            ))
            : 0;
        sendJSON(res, 200, {
          ok: true,
          emailChanged,
          verificationEmailSent,
          verificationEmailMessage,
          resendCooldownSeconds,
        });
        return;
      }

      let updated;
      try {
        updated = db.setUserEmail(user.id, email);
      } catch (error) {
        if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
          throw new HttpError(409, 'That email is already in use.');
        }
        throw error;
      }
      if (updated !== 1) {
        throw new HttpError(404, 'Your account could not be updated.');
      }
      const updatedUser = db.findById(user.id);
      let verificationEmailSent = false;
      let verificationEmailMessage = '';
      try {
        const result = await emailVerification.sendCode(updatedUser, requestIp(req));
        verificationEmailSent = !result.alreadyVerified;
      } catch (error) {
        const failure = emailVerificationFailure(error);
        if (!failure) throw error;
        verificationEmailMessage = failure.message;
      }
      sendJSON(res, 200, {
        ok: true,
        redirect: '/verify-email',
        verificationEmailSent,
        verificationEmailMessage,
        resendCooldownSeconds: verificationEmailSent ? 60 : 0,
      });
      return;
    }

    if (pathname === '/api/posts') {
      requireVerifiedEmail(user);
      const body = await readJSON(req, MAX_POST_REQUEST_BYTES);
      if (!user.role || user.role === 'admin' ||
          !user.activeIdentityId ||
          !['personal', 'creator'].includes(user.activeIdentityType)) {
        throw new HttpError(403, 'Choose a profile identity before posting.');
      }
      if (typeof body.photo !== 'string') {
        throw new HttpError(400, 'A post photo is required');
      }
      if (body.caption !== undefined && typeof body.caption !== 'string') {
        throw new HttpError(400, 'Caption must be text');
      }
      if (body.preset !== undefined &&
          (typeof body.preset !== 'string' || !PHOTO_PRESET_IDS.has(body.preset))) {
        throw new HttpError(400, 'Choose a valid photo preset.');
      }
      const visibility = body.visibility === undefined ? 'public' : body.visibility;
      if (!['public', 'paired'].includes(visibility)) {
        throw new HttpError(400, 'Choose who can see this photo.');
      }
      if (visibility === 'paired' && user.activeIdentityType !== 'creator') {
        throw new HttpError(400, 'Only creators can share photos with a paired student.');
      }
      const caption = typeof body.caption === 'string' ? body.caption.trim() : '';
      const preset = typeof body.preset === 'string' ? body.preset : '';
      if (caption.length > 280) {
        throw new HttpError(400, 'Caption must be 280 characters or fewer');
      }
      throwIfActionRateLimited(
        takeActionRateLimit(req, user.id, 'post-creation', {
          perMinute: 3,
          perHour: MAX_POSTS_PER_HOUR,
        }),
        'Too many posts. Please wait a moment and try again.',
      );

      const normalizedPhoto = await normalizePostPhoto(body.photo);
      const photoFilename = `${crypto.randomUUID()}.jpg`;
      await fs.promises.mkdir(POST_UPLOADS_DIR, { recursive: true });
      await fs.promises.writeFile(
        path.join(POST_UPLOADS_DIR, photoFilename),
        normalizedPhoto,
        { flag: 'wx' }
      );

      let postId;
      try {
        postId = db.insertPost({
          owner_id: user.id,
          identity_id: user.activeIdentityId,
          identity_type: user.activeIdentityType,
          photo_filename: photoFilename,
          caption,
          preset,
          visibility,
        });
      } catch (error) {
        try {
          await fs.promises.unlink(path.join(POST_UPLOADS_DIR, photoFilename));
        } catch (cleanupError) {
          console.error('[POSTS] Could not remove an unsaved post photo:', cleanupError);
        }
        throw error;
      }

      const post = db.findPostById(postId);
      if (!post) throw new Error('Saved post could not be read back');
      sendJSON(res, 201, {
        ok: true,
        post: {
          id: post.id,
          identity: publicIdentity(post.identity_id),
          caption: post.caption,
          preset: post.preset,
          visibility: post.visibility || 'public',
          createdAt: post.created_at,
          photoUrl: `/api/posts/${post.id}/photo`,
        },
      });
      return;
    }
    if (pathname === '/profile/photo') {
      requireSameOriginMutation(req);
      const photoUser = requireBrowseIdentity(req);
      if (photoUser.activeIdentityType === 'creator') {
        requireActiveCreator(req);
      } else {
        requirePersonalIdentity(req);
      }
      const body = await readJSON(req, MAX_PROFILE_PHOTO_BYTES);
      const profilePhoto = await storeAvatarPhoto(body.profilePhoto);
      const updated = photoUser.activeIdentityType === 'creator'
        ? db.setCreatorProfilePhoto(photoUser.id, profilePhoto)
        : db.setProfilePhoto(photoUser.id, profilePhoto);
      if (updated !== 1) {
        throw new HttpError(404, 'Profile photo could not be updated.');
      }
      sendJSON(res, 200, { ok: true, hasProfilePhoto: true });
      return;
    }
    if (pathname === '/device') {
      const creatorUser = requireActiveCreator(req);
      const body = await readJSON(req, MAX_PROFILE_PHOTO_BYTES);
      if (typeof body.online !== 'boolean') {
        throw new HttpError(400, 'online must be a boolean');
      }
      for (const field of ['spot', 'phone', 'bio', 'category']) {
        if (body[field] !== undefined && typeof body[field] !== 'string') {
          throw new HttpError(400, `${field} must be a string`);
        }
      }
      const currentCreator = db.findCreatorProfileByUserId(creatorUser.id);
      if (!currentCreator) {
        throw new HttpError(409, 'Complete Creator setup before changing availability.');
      }
      if (body.online && !isCreatorAvailabilityActive(currentCreator)) {
        throw new HttpError(409, 'Choose a timed availability before sharing your location.');
      }
      const { businessName, key: businessNameKey } = body.spot === undefined
        ? normalizeCreatorBusinessName(currentCreator.business_name)
        : normalizeCreatorBusinessName(normalizeProfileDisplayName(body.spot));
      const category = body.category === undefined
        ? currentCreator.category
        : normalizeCreatorCategory(body.category, currentCreator.category);
      const phone = typeof body.phone === 'string'
        ? body.phone.trim()
        : (creatorUser.phone || '');
      if (!isValidPhone(phone)) {
        throw new HttpError(400, 'Phone must contain 7 to 15 digits and use only common phone-number punctuation.');
      }
      const bio = body.bio === undefined
        ? currentCreator.bio
        : body.bio.trim();
      if (bio.length > 500) {
        throw new HttpError(400, 'Bio must be 500 characters or fewer.');
      }
      if (body.allowGeminiPhotoMatching !== undefined &&
          typeof body.allowGeminiPhotoMatching !== 'boolean') {
        throw new HttpError(400, 'allowGeminiPhotoMatching must be a boolean');
      }
      let accuracy;
      try {
        accuracy = Math.min(
          parseReportedAccuracy(body.accuracy),
          MAX_SPEED_CHECK_ACCURACY_METERS,
        );
      } catch (error) {
        throw new HttpError(400, error.message);
      }
      const coordinates = body.online
        ? parseCoordinates(body.lat, body.lng)
        : null;
      const locationUpdateAt = Date.now();
      const nextPosition = coordinates
        ? { ...coordinates, accuracy, updatedAt: locationUpdateAt }
        : null;
      if (coordinates && hasImpossibleLocationJump(
        lastKnownPositionForUser(creatorUser.id),
        nextPosition,
      )) {
        if (!allowRejectedLocationUpdate(creatorUser.id, locationUpdateAt)) {
          throw new HttpError(429, 'Too many rejected location updates. Try again later.');
        }
        throw new HttpError(400, 'Impossible location jump detected.');
      }
      if (coordinates && !allowPositionUpdate(
        positionUpdateTimes,
        creatorUser.id,
        locationUpdateAt,
      )) {
        throw new HttpError(429, 'Location updates are limited to once every five seconds.');
      }
      if (body.acceptBookings !== undefined && typeof body.acceptBookings !== 'boolean') {
        throw new HttpError(400, 'acceptBookings must be a boolean');
      }
      const hourlyRateMinor = parseHourlyRateMinor(
        body,
        currentCreator.hourly_rate,
        category,
      );
      const gear = JSON.stringify(parseCreatorGear(body.gear, currentCreator.gear || '[]'));
      const acceptBookings = body.acceptBookings === undefined
        ? currentCreator.accept_bookings === 1
        : body.acceptBookings;
      if (typeof acceptBookings !== 'boolean') {
        throw new HttpError(400, 'acceptBookings must be a boolean');
      }
      let profilePhoto = currentCreator.profile_photo;
      if (body.profilePhoto !== undefined) {
        profilePhoto = await storeAvatarPhoto(body.profilePhoto);
      }
      try {
        db.saveCreatorProfile({
          user_id: creatorUser.id,
          business_name: businessName,
          business_name_key: businessNameKey,
          profile_photo: profilePhoto,
          category,
          bio,
          hourly_rate: hourlyRateMinor,
          accept_bookings: acceptBookings ? 1 : 0,
          gear,
        });
      } catch (error) {
        if (error.code === 'PROFILE_NAME_DAILY_LIMIT') {
          throw new HttpError(
            429,
            'You can change your display name up to 3 times per UTC day. Try again tomorrow.',
          );
        }
        throw error;
      }
      if (body.phone !== undefined) db.updateUserPhone(creatorUser.id, phone);
      if (body.allowGeminiPhotoMatching !== undefined) {
        db.updateUserAllowGemini(
          creatorUser.id,
          body.allowGeminiPhotoMatching,
        );
      }
      if (!body.online) {
        db.setCreatorAvailability(creatorUser.id, false);
        db.setCreatorAvailabilityToggleRequired(creatorUser.id, true);
      }
      const updatedUser = db.findById(creatorUser.id);
      const updatedCreator = db.findCreatorProfileByUserId(creatorUser.id);
      const device = ensureDevice(creatorUser.id);
      device.username = updatedUser.username;
      device.role = updatedUser.role;
      device.spot = updatedCreator.business_name;
      device.phone = updatedUser.phone;
      device.bio = updatedCreator.bio;
      device.verified = updatedUser.verified === 1;
      device.emailVerified = isEmailVerified(updatedUser);
      device.allowGeminiPhotoMatching = updatedUser.allow_gemini === 1;
      device.hourlyRate = updatedCreator.hourly_rate
        ? updatedCreator.hourly_rate / 100
        : 0;
      device.acceptBookings = updatedCreator.accept_bookings === 1;
      device.creatorProfileId = updatedCreator.identity_id;
      device.businessName = updatedCreator.business_name;
      device.category = updatedCreator.category;
      device.hasProfilePhoto = Boolean(updatedCreator.profile_photo);
      device.available = body.online;
      device.availableUntil = body.online ? updatedCreator.available_until : null;
      device.online = device.available;
      device.lastSeen = Date.now();
      if (device.available && coordinates) {
        db.setCreatorAvailabilityToggleRequired(creatorUser.id, false);
        updateAvailablePosition(creatorUser.id, nextPosition);
      } else {
        clearCreatorAvailability(creatorUser.id);
      }
      broadcastRadarUpdates();
      sendJSON(res, 200, {
        ok: true,
        creator: publicIdentity(updatedCreator.identity_id),
        available: device.available,
        availableUntil: device.availableUntil,
      });
      return;
    }

    if (pathname === '/save-face') {
      if (!faceMatchFeatureActive()) {
        sendDisabledRoute(res);
        return;
      }
      requireSameOriginMutation(req);
      const client = requirePersonalIdentity(req);
      const consentState = faceMatchConsentState(client.id);
      if (!consentState.current) {
        throw new HttpError(
          403,
          consentState.stale
            ? 'Agree to the current Find my photos consent before saving face data.'
            : 'Turn on face-match opt-in before saving face data.',
        );
      }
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
      // Check for exactly one face at save time (not on every scan).
      const referenceImageJpeg = decodeReferenceImage(referenceImage);
      const faceModel = geminiModel({
        generationConfig: { responseMimeType: 'application/json' },
      });
      let faceCountGenerated;
      try {
        faceCountGenerated = await faceModel.generateContent([
          {
            text: 'Count the faces in the following image. Return only JSON in the form {"faceCount":<number>}.',
          },
          { inlineData: { mimeType: 'image/jpeg', data: referenceImageJpeg.toString('base64') } },
        ]);
      } catch (error) {
        console.error('[SAVE-FACE] Face check failed:', error instanceof Error ? error.name : 'Unknown error');
        throw new HttpError(502, 'Face check failed. Please try again later.');
      }
      if (parseFaceCount(faceCountGenerated.response.text()) !== 1) {
        throw new HttpError(400, 'Use a selfie that shows exactly one face.');
      }
      storeFaceReference(client.id, referenceImage);
      sendJSON(res, 200, {
        ok: true,
        hasReferenceImage: true,
        hasFaceId: true,
      });
      return;
    }

    if (pathname === '/remove-face') {
      requireSameOriginMutation(req);
      const client = requirePersonalIdentity(req);
      if (db.setFaceMatchOptIn(client.id, false) !== 1 ||
          db.setReferenceImage(client.id, '') !== 1) {
        throw new HttpError(404, 'Your saved reference image could not be deleted.');
      }
      db.deleteAiMatchMessagesForUser(client.id);
      faceMatchScanTimes.delete(client.id);
      sendJSON(res, 200, {
        ok: true,
        hasReferenceImage: false,
        hasFaceId: false,
      });
      return;
    }

    if (pathname === '/chat-upload') {
      requireSameOriginMutation(req);
      const client = requireMemberIdentity(req);
      if (!takeRateLimit(
        chatUploadRequestTimes,
        client.id,
        MAX_CLIENT_CHAT_UPLOADS,
        RATE_WINDOW_MS
      )) {
        throw new HttpError(429, 'Too many photo uploads. Please try again later.');
      }
      const body = await readJSON(req, MAX_PORTFOLIO_REQUEST_BYTES);
      if (typeof body.image !== 'string') throw new HttpError(400, 'image is required');
      // Re-encode through Sharp (10MB decode cap, 40MP pixel limit): strips
      // EXIF/GPS metadata and guarantees a clean JPEG on disk.
      let normalizedImage;
      try {
        normalizedImage = await normalizePortfolioImage(body.image);
      } catch (error) {
        if (error instanceof ImageUploadError) {
          throw new HttpError(error.status, error.message);
        }
        throw error;
      }

      const fileName = await saveJpegUpload(normalizedImage);
      try {
        db.insertChatUpload({
          file_name: fileName,
          owner_id: client.id,
          created_at: Date.now(),
        });
      } catch (error) {
        await fs.promises.unlink(path.join(UPLOADS_DIR, fileName));
        throw error;
      }
      sendJSON(res, 201, { ok: true, imageUrl: `/uploads/${fileName}` });
      return;
    }

    if (pathname === '/upload') {
      requireSameOriginMutation(req);
      const creatorUser = requireActiveCreator(req);
      throwIfActionRateLimited(
        takeActionRateLimit(req, creatorUser.id, 'post-creation', {
          perMinute: 3,
          perHour: MAX_POSTS_PER_HOUR,
        }),
        'Too many photo uploads. Please wait a moment and try again.',
      );
      const body = await readJSON(req, MAX_PORTFOLIO_REQUEST_BYTES);
      const photographer = ensureDevice(creatorUser.id);
      if (!photographer.creatorProfileId) {
        throw new HttpError(409, 'Complete Creator setup before uploading photos.');
      }
      if (typeof body.image !== 'string') throw new HttpError(400, 'image is required');
      const fileName = await storePortfolioPhoto(body.image);
      const createdAt = Date.now();
      const photo = {
        fileName,
        photographerId: creatorUser.id,
        creatorProfileId: photographer.creatorProfileId,
        time: createdAt,
      };
      try {
        db.insertCreatorPhoto({
          file_name: fileName,
          owner_id: creatorUser.id,
          identity_id: photographer.creatorProfileId,
          created_at: createdAt,
        });
      } catch (error) {
        await fs.promises.unlink(path.join(UPLOADS_DIR, fileName));
        throw error;
      }

      const referenceImageClients =
        db.listClientsWithReferenceImage(MAX_AUTO_MATCH_CLIENTS + 1, LEGAL_VERSION);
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
        photo: {
          fileName: photo.fileName,
          creatorId: photo.creatorProfileId,
          businessName: photographer.businessName,
          category: photographer.category,
          creatorPhotoUrl: `/photographer/${photo.creatorProfileId}/photo`,
          time: photo.time,
        },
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
      if (!faceMatchFeatureActive()) {
        sendDisabledRoute(res);
        return;
      }
      requireSameOriginMutation(req);
      const personal = requirePersonalIdentity(req);
      if (!Number.isSafeInteger(personal.age_confirmed_at) ||
          personal.age_confirmed_at <= 0) {
        throw new HttpError(403, 'Confirm you are 18 or older to use Find My Photos.');
      }
      const body = await readJSON(req, 5 * 1024 * 1024);
      const creatorId = Number(body.creatorId);
      if (body.consent !== true) throw new HttpError(400, 'Consent is required before matching photos');
      const clientId = personal.id;
      const client = ensureDevice(clientId);
      const creatorProfile = isValidId(creatorId)
        ? db.findCreatorProfileByIdentityId(creatorId)
        : null;
      const photographer = creatorProfile && ensureDevice(creatorProfile.user_id);
      if (!client) throw new HttpError(400, 'Save your personal profile before matching photos');
      if (body.useSavedReference !== undefined && typeof body.useSavedReference !== 'boolean') {
        throw new HttpError(400, 'useSavedReference must be a boolean');
      }
      if (!hasCurrentFaceMatchConsent(clientId)) {
        throw new HttpError(
          403,
          'Turn on Find my photos in Settings > Privacy and agree to the current consent before scanning.',
        );
      }
      if (!creatorProfile || !photographer || creatorProfile.user_id === clientId) {
        throw new HttpError(400, 'A valid Creator profile is required');
      }
      if (db.isAccountSuspended(creatorProfile.user_id) ||
          db.areUsersBlocked(clientId, creatorProfile.user_id)) {
        throw new HttpError(409, 'Photo matching is currently unavailable.');
      }
      if (photographer.allowGeminiPhotoMatching !== true) {
        throw new HttpError(403, 'This photographer has not enabled Gemini photo matching');
      }
      if (!process.env.GEMINI_API_KEY) {
        throw new HttpError(503, 'Photo matching is not configured. Set GEMINI_API_KEY on the server.');
      }
      const billingBlock = geminiBillingBlock();
      if (billingBlock) throw new HttpError(503, billingBlock);

      if (body.referenceImage !== undefined || body.selfie !== undefined) {
        throw new HttpError(400, 'New images are not accepted. Save a reference image via /save-face first.');
      }
      const referenceImageData = db.getReferenceImage(clientId);
      if (!referenceImageData) {
        throw new HttpError(400, 'Save a reference image before using it for photo matching.');
      }
      const referenceImage = decodeReferenceImage(referenceImageData);
      let referenceImageJpeg;
      try {
        // Re-encoding through sharp strips EXIF/GPS metadata and downscales.
        referenceImageJpeg = await normalizeMatchImage(referenceImage);
      } catch {
        throw new HttpError(400, 'The reference image could not be decoded');
      }

      const photographerPhotos = db.listCreatorPhotosForOwner(creatorProfile.user_id)
        .filter((photo) => PORTFOLIO_FILENAME_PATTERN.test(photo.file_name) &&
          !removedModerationFiles.has(photo.file_name))
        .map((photo) => ({ fileName: photo.file_name }))
        .slice(0, MAX_FACE_MATCH_PHOTOS_PER_SEARCH);
      if (photographerPhotos.length === 0) {
        sendJSON(res, 200, { ok: true, matches: [], results: [], scannedCount: 0 });
        return;
      }

      const now = Date.now();
      let dailyScanTimes = pruneScanTimes(faceMatchScanTimes.get(clientId) || [], now);
      if (dailyScanTimes.length >= MAX_FACE_MATCH_SCANS_PER_DAY) {
        throw new HttpError(
          429,
          `You can run up to ${MAX_FACE_MATCH_SCANS_PER_DAY} Find My Photos scans per day. Please try again later.`,
        );
      }
      dailyScanTimes = [...dailyScanTimes, now];
      faceMatchScanTimes.set(clientId, dailyScanTimes);
      const releaseDailyScanSlot = () => {
        const current = pruneScanTimes(faceMatchScanTimes.get(clientId) || [], now);
        const reservedIndex = current.lastIndexOf(now);
        if (reservedIndex >= 0) current.splice(reservedIndex, 1);
        faceMatchScanTimes.set(clientId, current);
      };

      const model = geminiModel({
        generationConfig: { responseMimeType: 'application/json' },
      });

      let faceCountGenerated;
      try {
        faceCountGenerated = await model.generateContent([
          {
            text: 'Count the faces in the following image. Return only JSON in the form {"faceCount":<number>}.',
          },
          { inlineData: { mimeType: 'image/jpeg', data: referenceImageJpeg.toString('base64') } },
        ]);
      } catch (error) {
        console.error('[MATCH] Face check failed:', error instanceof Error ? error.name : 'Unknown error');
        throw new HttpError(502, 'Gemini photo matching failed. Please try again later.');
      }
      const matches = [];
      for (let index = 0; index < photographerPhotos.length; index += 4) {
        const batch = photographerPhotos.slice(index, index + 4);
        const normalizedPhotos = (await Promise.all(batch.map(async (photo) => {
          try {
            const imagePath = path.join(UPLOADS_DIR, photo.fileName);
            const image = await fs.promises.readFile(imagePath);
            return { fileName: photo.fileName, image: await normalizeMatchImage(image) };
          } catch {
            return null;
          }
        }))).filter(Boolean);
        if (normalizedPhotos.length === 0) continue;
        const allowedNames = new Set(normalizedPhotos.map((photo) => photo.fileName));
        const parts = [
          {
            text: 'You are an AI visual search assistant. The first image is a selfie of the person searching. ' +
              'Compare that person with the following gallery images. Return a JSON array ' +
              'of filenames where the exact same person is clearly visible. Do not match based on ' +
              'general similarity. Use only ' +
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
          console.error('[MATCH] Gemini request failed:', error instanceof Error ? error.name : 'Unknown error');
          throw new HttpError(502, 'Gemini photo matching failed. Please try again later.');
        }
        matches.push(...parseGeminiMatches(generated.response.text(), allowedNames));
      }
      const uniqueMatches = [...new Set(matches)];
      sendJSON(res, 200, {
        ok: true,
        matches: uniqueMatches,
        results: uniqueMatches.map((fileName) => ({
          fileName,
          imageUrl: `/uploads/${fileName}`,
          creatorId,
        })),
        scannedCount: photographerPhotos.length,
      });
      return;
    }

    if (pathname === '/unlock-photo') {
      throw new HttpError(410, 'Photo unlocking is not available.');
    }

    if (pathname === '/book') {
      const client = requirePersonalIdentity(req);
      const body = await readJSON(req);
      const creatorId = Number(body.creatorId);
      const date = typeof body.date === 'string' ? body.date.trim() : '';
      const time = typeof body.time === 'string' ? body.time.trim() : '';
      const details = typeof body.details === 'string' ? body.details.trim() : '';
      if (!isValidId(creatorId)) {
        throw new HttpError(400, 'A valid creatorId is required');
      }
      const creatorProfile = db.findCreatorProfileByIdentityId(creatorId);
      const creatorUser = creatorProfile && db.findById(creatorProfile.user_id);
      if (!creatorProfile || !creatorUser || !isEmailVerified(creatorUser)) {
        throw new HttpError(404, 'Creator not found');
      }
      if (db.isAccountSuspended(creatorUser.id)) {
        throw new HttpError(409, 'This booking is currently unavailable.');
      }
      if (db.areUsersBlocked(client.id, creatorUser.id)) {
        throw new HttpError(409, 'This interaction is currently unavailable.');
      }
      if (creatorUser.id === client.id) {
        throw new HttpError(403, 'You cannot book your own Creator profile.');
      }
      if (creatorProfile.accept_bookings !== 1) {
        throw new HttpError(403, 'This Creator is not accepting bookings.');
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
      throwIfActionRateLimited(
        takeActionRateLimit(req, client.id, 'booking-request', {
          perMinute: 3,
          perHour: MAX_BOOKINGS_PER_CLIENT_PER_HOUR,
        }),
        'Too many booking requests. Please wait a moment and try again.',
      );
      if (db.findPendingBookingByClientAndPhotographer(client.id, creatorUser.id)) {
        throw new HttpError(409, 'You already have a booking request with this photographer.');
      }

      const amountMinorRaw = body.amountMinor;
      const amountMinor = Number.isFinite(Number(amountMinorRaw)) && Number(amountMinorRaw) >= 0
        ? Math.round(Number(amountMinorRaw))
        : 0;
      const { platformFeeMinor, creatorNetMinor } = calculateCommission(amountMinor);

      const bookingId = db.insertBooking({
        client_id: client.id,
        photographer_id: creatorUser.id,
        event_date: date,
        event_time: time,
        details,
        amount_minor: amountMinor,
        platform_fee_minor: platformFeeMinor,
        creator_net_minor: creatorNetMinor,
        payment_status: 'unpaid',
        payment_reference: null,
      });
      const booking = db.findBookingById(Number(bookingId));
      // The booking's pairing QR/code is auto-generated when the student
      // pays (see POST /bookings/:id/pay-demo). Real payments will plug
      // into that same point (provider webhook marks the booking paid).
      const clientUser = db.findById(client.id);
      const clientName = clientUser?.spot || clientUser?.username || 'Client';
      pushMessage({
        fromId: client.id,
        fromIdentityId: client.activeIdentityId,
        senderName: clientName,
        fromName: clientName,
        toId: creatorUser.id,
        toIdentityId: creatorId,
        toName: creatorProfile.business_name,
        text: `📅 Booking request: ${date} at ${time} — ${details.slice(0, 200)}`,
      });
      sendJSON(res, 201, { ok: true, booking: publicBooking(booking) });
      return;
    }

    const bookingPayDemoMatch = pathname.match(/^\/bookings\/([0-9]+)\/pay-demo$/);
    if (bookingPayDemoMatch) {
      const client = requirePersonalIdentity(req);
      requireVerifiedEmail(client);
      const bookingId = Number(bookingPayDemoMatch[1]);
      const booking = isValidId(bookingId) ? db.findBookingById(bookingId) : null;
      if (!booking || booking.client_id !== client.id) {
        throw new HttpError(404, 'Booking not found.');
      }
      if (db.isAccountSuspended(booking.client_id) ||
          db.isAccountSuspended(booking.photographer_id)) {
        throw new HttpError(409, 'This booking is currently unavailable.');
      }
      // Demo payment: no real money moves and no provider is charged.
      // Real payments plug in here (provider webhook marks the booking paid).
      if (booking.payment_status !== 'paid') {
        if (db.markBookingPaid(booking.id, client.id) !== 1) {
          throw new HttpError(409, 'This booking could not be marked paid.');
        }
        if (!db.findPairingByBookingId(booking.id)) {
          try {
            createBookingPairing(booking);
          } catch (pairingError) {
            console.error('[BOOKINGS] Could not create pairing token:', pairingError);
          }
        }
      }
      sendJSON(res, 200, {
        ok: true,
        demo: true,
        paymentStatus: 'paid',
        pairing: bookingPairingSummary(booking.id, client.id),
      });
      return;
    }

    const bookingResponseMatch = pathname.match(/^\/bookings\/([0-9]+)\/respond$/);
    if (bookingResponseMatch) {
      const photographer = requireActiveCreator(req);
      const bookingId = Number(bookingResponseMatch[1]);
      const body = await readJSON(req);
      if (body.status !== 'accepted' && body.status !== 'declined') {
        throw new HttpError(400, 'status must be accepted or declined');
      }
      const booking = isValidId(bookingId) ? db.findBookingById(bookingId) : null;
      if (!booking || booking.photographer_id !== photographer.id) {
        throw new HttpError(404, 'Booking not found');
      }
      const clientUser = db.findById(booking.client_id);
      if (!isEmailVerified(clientUser)) {
        throw new HttpError(403, 'The client must verify their email before booking actions.');
      }
      if (db.isAccountSuspended(booking.client_id) ||
          db.isAccountSuspended(booking.photographer_id)) {
        throw new HttpError(409, 'This booking is currently unavailable.');
      }
      if (booking.status !== 'pending') {
        throw new HttpError(409, 'This booking has already been answered');
      }
      db.updateBookingStatus(bookingId, photographer.id, body.status);
      const updated = db.findBookingById(bookingId);
      // Free launch: create the booking pairing on acceptance so QR/connect works without payment.
      if (body.status === 'accepted' && !paymentsEnabled() && !db.findPairingByBookingId(bookingId)) {
        try {
          createBookingPairing(updated || booking);
        } catch (pairingError) {
          console.error('[BOOKINGS] Could not create free pairing token:', pairingError);
        }
      }
      const photographerUser = db.findById(photographer.id);
      const photographerName = photographerUser?.spot || photographerUser?.username || 'Photographer';
      if (clientUser) {
        const clientIdentity = db.findPersonalIdentityByAccountId(clientUser.id);
        pushMessage({
          fromId: photographer.id,
          fromIdentityId: photographer.activeIdentityId,
          senderName: photographerName,
          fromName: photographerName,
          toId: booking.client_id,
          toIdentityId: clientIdentity?.id || null,
          toName: clientUser.spot || clientUser.username,
          text: body.status === 'accepted'
            ? `📅 Booking accepted for ${booking.event_date} at ${booking.event_time}. See you there!`
            : `📅 Booking declined for ${booking.event_date} at ${booking.event_time}.`,
        });
      }
      sendJSON(res, 200, { ok: true, booking: publicBooking(updated) });
      return;
    }

    const bookingCompletionMatch = pathname.match(/^\/bookings\/([0-9]+)\/complete$/);
    if (bookingCompletionMatch) {
      requireSameOriginMutation(req);
      const creator = requireActiveCreator(req);
      const bookingId = Number(bookingCompletionMatch[1]);
      const booking = isValidId(bookingId) ? db.findBookingById(bookingId) : null;
      if (!booking || booking.photographer_id !== creator.id) {
        throw new HttpError(404, 'Booking not found.');
      }
      if (booking.status !== 'accepted' || booking.completed_at !== null) {
        throw new HttpError(409, 'Only accepted, incomplete bookings can be completed.');
      }
      if (db.isAccountSuspended(booking.client_id) ||
          db.isAccountSuspended(booking.photographer_id)) {
        throw new HttpError(409, 'This booking is currently unavailable.');
      }
      if (!hasBookingTimePassed(booking.event_date, booking.event_time)) {
        throw new HttpError(409, 'This booking can be completed after its scheduled time in Ghana.');
      }
      if (db.completeBooking(bookingId, creator.id) !== 1) {
        throw new HttpError(409, 'This booking has already been completed.');
      }
      sendJSON(res, 200, {
        ok: true,
        booking: publicBooking(db.findBookingById(bookingId)),
      });
      return;
    }

    const editMessageMatch = pathname.match(/^\/messages\/([0-9]+)\/edit$/);
    if (editMessageMatch) {
      if (req.method !== 'PATCH') {
        sendJSON(res, 404, { ok: false, error: 'Not found' });
        return;
      }
      const user = requireMemberIdentity(req);
      const messageId = Number(editMessageMatch[1]);
      if (!isValidId(messageId)) {
        throw new HttpError(400, 'Invalid message id.');
      }
      const message = db.findMessageById(messageId);
      if (!message) {
        throw new HttpError(404, 'Message not found.');
      }
      if (message.fromIdentityId !== user.activeIdentityId) {
        throw new HttpError(403, 'Only the sender can edit this message.');
      }
      if (Date.now() - Number(message.time) > 15 * 60 * 1000) {
        throw new HttpError(409, 'Messages can only be edited within 15 minutes.');
      }
      const body = await readJSON(req);
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text || text.length > 1000) {
        throw new HttpError(400, 'Message must be between 1 and 1000 characters');
      }
      const updated = db.updateMessageText(messageId, text);
      broadcastChatMessage(updated);
      sendJSON(res, 200, {
        ok: true,
        message: publicMessage(updated),
      });
      return;
    }

    const reactionMessageMatch = pathname.match(/^\/messages\/([0-9]+)\/reactions$/);
    if (reactionMessageMatch) {
      if (req.method !== 'PATCH') {
        sendJSON(res, 404, { ok: false, error: 'Not found' });
        return;
      }
      requireSameOriginMutation(req);
      const user = requireMemberIdentity(req);
      const messageId = Number(reactionMessageMatch[1]);
      if (!isValidId(messageId)) {
        throw new HttpError(400, 'Invalid message id.');
      }
      const message = db.findMessageById(messageId);
      if (!message) {
        throw new HttpError(404, 'Message not found.');
      }
      if (message.fromId !== user.id && message.toId !== user.id) {
        throw new HttpError(403, 'You are not part of this conversation.');
      }
      const peerAccountId = message.fromId === user.id ? message.toId : message.fromId;
      if (db.areUsersBlocked(user.id, peerAccountId)) {
        throw new HttpError(403, 'You cannot react in this conversation.');
      }
      const body = await readJSON(req);
      const emoji = typeof body.emoji === 'string' ? body.emoji.trim() : '';
      if (!emoji || emoji.length > 32 || Array.from(emoji).length > 16 || /\s/.test(emoji)) {
        throw new HttpError(400, 'A single valid emoji is required.');
      }
      const updated = db.toggleMessageReaction(messageId, user.activeIdentityId, emoji);
      broadcastChatMessage(updated);
      sendJSON(res, 200, {
        ok: true,
        message: publicMessage(updated),
      });
      return;
    }

    const deleteForMeMatch = pathname.match(/^\/messages\/([0-9]+)\/delete-for-me$/);
    if (deleteForMeMatch) {
      if (req.method !== 'POST') {
        sendJSON(res, 404, { ok: false, error: 'Not found' });
        return;
      }
      requireSameOriginMutation(req);
      const user = requireMemberIdentity(req);
      const messageId = Number(deleteForMeMatch[1]);
      if (!isValidId(messageId)) {
        throw new HttpError(400, 'Invalid message id.');
      }
      const message = db.findMessageById(messageId);
      if (!message) {
        throw new HttpError(404, 'Message not found.');
      }
      if (message.fromId !== user.id && message.toId !== user.id) {
        throw new HttpError(403, 'You are not part of this conversation.');
      }
      db.hideMessageForIdentity(messageId, user.activeIdentityId);
      if (io) {
        io.to(`user:${user.id}`).emit('chat:hidden', {
          id: messageId,
          identityId: user.activeIdentityId,
        });
      }
      sendJSON(res, 200, { ok: true, id: messageId });
      return;
    }


    if (pathname === '/send-message') {
      const senderSessionUser = requireMemberIdentity(req);
      const body = await readJSON(req);
      const fromId = senderSessionUser.id;
      const toIdentityId = Number(body.toIdentityId ?? body.toId);
      const recipientIdentity = isValidId(toIdentityId)
        ? db.findIdentityById(toIdentityId)
        : null;
      const toId = recipientIdentity?.account_id;
      const sender = db.findById(fromId);
      const recipient = db.findById(toId);
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!recipientIdentity || !sender || !recipient || toId === fromId ||
          (senderSessionUser.activeIdentityType === 'creator' &&
            recipientIdentity.identity_type === 'creator')) {
        throw new HttpError(400, 'A valid conversation recipient is required');
      }
      if (!isEmailVerified(recipient)) {
        throw new HttpError(403, 'The recipient must verify their email before chatting.');
      }
      if (db.isAccountSuspended(recipient.id)) {
        throw new HttpError(409, 'This conversation is currently unavailable.');
      }
      if (db.areUsersBlocked(fromId, toId)) {
        throw new HttpError(409, 'This interaction is currently unavailable.');
      }
      if (recipientIdentity.identity_type === 'creator') {
        const messagePolicy =
          db.findCreatorProfileByUserId(recipient.id)?.message_policy || 'everyone';
        if (messagePolicy === 'nobody' ||
            (messagePolicy === 'accepted_booking_clients' &&
              !db.hasAcceptedBookingBetween(fromId, toId))) {
          throw new HttpError(409, 'This interaction is currently unavailable.');
        }
      }
      if ((!text && body.imageUrl === undefined) || text.length > 1000) {
        throw new HttpError(400, 'Message must be between 1 and 1000 characters');
      }
      const senderIdentity = publicIdentity(senderSessionUser.activeIdentityId);
      const senderName = senderIdentity?.businessName || senderIdentity?.name ||
        sender.username;
      let imageUrl = null;
      if (body.imageUrl !== undefined) {
        if (typeof body.imageUrl !== 'string') {
          throw new HttpError(400, 'imageUrl must be a string');
        }
        const imageMatch = body.imageUrl.trim().match(/^\/uploads\/([^/]+)$/);
        if (!imageMatch || !PORTFOLIO_FILENAME_PATTERN.test(imageMatch[1])) {
          throw new HttpError(400, 'A valid uploaded imageUrl is required');
        }
        const photo = db.findCreatorPhotoByFileName(imageMatch[1]);
        const validCreatorPhoto =
          senderSessionUser.activeIdentityType === 'creator' &&
          photo && photo.owner_id === fromId;
        const chatUpload = db.findChatUploadByFileName(imageMatch[1]);
        const validClientAttachment = chatUpload?.owner_id === fromId;
        if (!validCreatorPhoto && !validClientAttachment) {
          throw new HttpError(400, 'The uploaded photo cannot be sent in this conversation');
        }
        imageUrl = `/uploads/${imageMatch[1]}`;
      }
      let replyToId = null;
      if (body.replyToId !== undefined && body.replyToId !== null) {
        const requestedReplyToId = Number(body.replyToId);
        if (!Number.isSafeInteger(requestedReplyToId) || requestedReplyToId <= 0) {
          throw new HttpError(400, 'A valid reply target is required.');
        }
        const replyTarget = db.findMessageById(requestedReplyToId);
        if (!replyTarget) {
          throw new HttpError(404, 'The quoted message was not found.');
        }
        const senderIdentityId = senderSessionUser.activeIdentityId;
        const replyInConversation = (
          (replyTarget.fromIdentityId === senderIdentityId &&
            replyTarget.toIdentityId === toIdentityId) ||
          (replyTarget.fromIdentityId === toIdentityId &&
            replyTarget.toIdentityId === senderIdentityId)
        );
        if (!replyInConversation) {
          throw new HttpError(400, 'The quoted message must be in this conversation.');
        }
        replyToId = requestedReplyToId;
      }
      const message = db.insertMessage({
        fromId,
        fromIdentityId: senderSessionUser.activeIdentityId,
        senderName,
        fromName: senderName,
        toId,
        toIdentityId,
        toName: recipientIdentity.business_name ||
          recipientIdentity.username || recipient.username,
        text: text || (imageUrl ? '📷 Photo' : ''),
        ...(imageUrl ? { imageUrl } : {}),
        replyToId: replyToId,
        time: Date.now(),
      });
      broadcastChatMessage(message);
      sendJSON(res, 201, {
        ok: true,
        message: publicMessage(message),
      });
      return;
    }
  }

  // Single-port deployment: every API, upload, admin and legacy backend route
  // above has had its chance to handle the request. What is left is the React
  // production build in react-client/dist:
  //   1. an existing build file (JS, CSS, fonts, images, etc.) is sent as-is;
  //   2. any other non-backend GET/HEAD client-side route falls back to
  //      index.html so refreshes and deep links work.
  if (req.method === 'GET' || req.method === 'HEAD') {
    const isBackendPath =
      pathname === '/api' || pathname.startsWith('/api/') ||
      pathname === '/uploads' || pathname.startsWith('/uploads/') ||
      pathname === '/admin' || pathname.startsWith('/admin/') ||
      pathname === '/socket.io' || pathname.startsWith('/socket.io/') ||
      pathname === '/device' || pathname.startsWith('/device/');
    if (!isBackendPath) {
      if (await trySendReactDistFile(res, pathname)) return;
      if (isSpaRoutePath(pathname)) {
        await sendFile(
          res,
          path.join(REACT_DIST_DIR, 'index.html'),
          'text/html; charset=utf-8',
          pathname === '/reset-password'
            ? { 'Referrer-Policy': 'no-referrer' }
            : undefined
        );
        return;
      }
    }
  }

  // --- Creator Drive routes ---
  if (pathname === '/api/drive' || pathname.startsWith('/api/drive/')) {
    if (!driveEnabled()) {
      sendDisabledRoute(res);
      return;
    }
  }

  if (req.method === 'POST' && pathname === '/api/drive/upload') {
    requireSameOriginMutation(req);
    const user = requireSession(req);
    const body = await readJSON(req, 10 * 1024 * 1024);
    const dataUrl = typeof body.dataUrl === 'string' ? body.dataUrl : '';
    const m = dataUrl.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,(.+)$/i);
    if (!m) throw new HttpError(400, 'A valid image dataUrl is required.');
    const mime = m[1].toLowerCase();
    const ext = mime.includes('png') ? 'png' : (mime.includes('webp') ? 'webp' : 'jpg');
    const input = Buffer.from(m[2], 'base64');
    if (!input.length) throw new HttpError(400, 'Image data is empty.');

    // EXIF stripping (remove GPS/camera serial/identifying metadata)
    let output;
    try {
      let pipeline = sharp(input, { limitInputPixels: 40_000_000 }).rotate();
      // Strip identifying EXIF by re-encoding without metadata
      output = await pipeline.jpeg({ quality: 90 }).toBuffer();
    } catch (err) {
      throw new HttpError(400, 'Image could not be processed.');
    }

    const fileName = `drive_${user.id}_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.jpg`;
    const uploadsDir = process.env.GPC_UPLOADS_DIR
      ? path.resolve(process.env.GPC_UPLOADS_DIR)
      : path.join(__dirname, 'uploads');
    fs.mkdirSync(uploadsDir, { recursive: true });
    fs.writeFileSync(path.join(uploadsDir, fileName), output);

    const identityId = Number(req.session?.active_identity_id || user.active_identity_id || 0) || 0;
    const result = db.insertDriveItem({
      owner_id: user.id,
      identity_id: identityId,
      file_name: fileName,
      folder: 'root',
      exif_stripped_at: Date.now(),
      face_match_eligible: 0,
      published_at: null,
    });
    const id = Number(result?.lastInsertRowid || result?.id || 0);
    sendJSON(res, 201, { ok: true, id, file_name: fileName });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/drive') {
    const user = requireSession(req);
    const items = db.listDriveItems(user.id);
    sendJSON(res, 200, { items });
    return;
  }

  const drivePublishMatch = pathname.match(/^\/api\/drive\/(\d+)\/publish$/);
  if (req.method === 'POST' && drivePublishMatch) {
    requireSameOriginMutation(req);
    const user = requireSession(req);
    const id = Number(drivePublishMatch[1]);
    const item = db.getDriveItem(id);
    if (!item) throw new HttpError(404, 'Drive item not found.');
    if (Number(item.owner_id) !== Number(user.id)) throw new HttpError(403, 'Forbidden.');
    db.publishDriveItem({ id, published_at: Date.now() });
    sendJSON(res, 200, { ok: true });
    return;
  }

  const driveFaceMatchMatch = pathname.match(/^\/api\/drive\/(\d+)\/face-match-eligible$/);
  if (req.method === 'POST' && driveFaceMatchMatch) {
    requireSameOriginMutation(req);
    const user = requireSession(req);
    const id = Number(driveFaceMatchMatch[1]);
    const item = db.getDriveItem(id);
    if (!item) throw new HttpError(404, 'Drive item not found.');
    if (Number(item.owner_id) !== Number(user.id)) throw new HttpError(403, 'Forbidden.');
    const next = Number(item.face_match_eligible) === 1 ? 0 : 1;
    db.setFaceMatchEligible({ id, eligible: next });
    sendJSON(res, 200, { ok: true, face_match_eligible: next === 1 });
    return;
  }

  // --- Feature-gated / restore-missing routes (minimal) ---
  function requireEntitlement(userId, itemType, itemId, creatorId) {
    const entitlement = typeof db.getUnlockEntitlement === 'function'
      ? db.getUnlockEntitlement(userId, itemType, itemId, creatorId)
      : null;
    if (entitlement && entitlement.paid_at) return entitlement;
    if (db.db && typeof db.db.prepare === 'function') {
      const row = db.db.prepare(
        "SELECT * FROM unlock_entitlements WHERE user_id = ? AND item_type = ? AND item_id = ? AND paid_at IS NOT NULL LIMIT 1"
      ).get(userId, itemType, itemId);
      if (row) return row;
    }
    return null;
  }

  if (req.method === 'POST' && pathname === '/api/unlock/matched-photo') {
    requireSameOriginMutation(req);
    const user = requirePersonalIdentity(req);
    const body = await readJSON(req);
    const itemId = Number(body.itemId);
    if (!Number.isFinite(itemId)) throw new HttpError(400, 'itemId is required.');
    if (!driveEnabled()) {
      sendJSON(res, 404, { ok: false, error: 'Not found' });
      return;
    }
    const item = db.db.prepare('SELECT id, file_name, owner_id FROM creator_drive_items WHERE id = ?').get(itemId);
    if (!item) throw new HttpError(404, 'Photo not found.');
    const booking = db.findAcceptedBookingByClientAndPhotographer(user.id, item.owner_id);
    const pairing = db.findPairingByBookingId(booking ? booking.id : 0);
    const hasVerifiedMatch = !!(booking && booking.status === 'accepted') || !!(pairing && pairing.student_user_id === user.id && pairing.claimed_at);
    if (!hasVerifiedMatch) {
      sendJSON(res, 404, { ok: false, error: 'Not found' });
      return;
    }
    sendJSON(res, 200, { ok: true, file_name: item.file_name, locked: false, preview_url: `/uploads/${item.file_name}` });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/unlock/shoot') {
    requireSameOriginMutation(req);
    const user = requirePersonalIdentity(req);
    const body = await readJSON(req);
    const shootId = Number(body.shootId);
    if (!Number.isFinite(shootId)) throw new HttpError(400, 'shootId is required.');
    if (!driveEnabled()) {
      sendJSON(res, 404, { ok: false, error: 'Not found' });
      return;
    }
    const items = db.db.prepare('SELECT id, file_name FROM creator_drive_items WHERE owner_id = ? ORDER BY id ASC').all(shootId);
    if (items.length === 0) throw new HttpError(404, 'Shoot not found.');
    const booking = db.findAcceptedBookingByClientAndPhotographer(user.id, shootId);
    const pairing = db.findPairingByBookingId(booking ? booking.id : 0);
    const hasVerifiedMatch = !!(booking && booking.status === 'accepted') || !!(pairing && pairing.student_user_id === user.id && pairing.claimed_at);
    if (!hasVerifiedMatch) {
      sendJSON(res, 404, { ok: false, error: 'Not found' });
      return;
    }
    sendJSON(res, 200, { ok: true, shoot_id: shootId, locked: false, items: items.map((it) => ({ ...it, preview_url: `/uploads/${it.file_name}` })) });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/receipts') {
    if (!paymentsEnabled()) {
      sendDisabledRoute(res);
      return;
    }
    requireSameOriginMutation(req);
    const user = requireSession(req);
    const body = await readJSON(req);
    const referenceId = typeof body.referenceId === 'string' && body.referenceId ? body.referenceId : ('rcpt_' + crypto.randomBytes(8).toString('hex'));
    const amountMinor = Number(body.amountMinor || 0);
    const creatorId = Number(body.creatorId || 0);
    const itemType = typeof body.itemType === 'string' ? body.itemType : 'unknown';
    const itemId = Number(body.itemId || 0);
    const paymentMethod = typeof body.paymentMethod === 'string' ? body.paymentMethod : 'demo';
    const { platformFeeMinor, creatorNetMinor } = calculateCommission(amountMinor);
    const receipt = db.insertReceipt({
      reference_id: referenceId,
      user_id: user.id,
      creator_id: creatorId,
      item_type: itemType,
      item_id: itemId,
      amount_minor: amountMinor,
      currency: 'USD',
      payment_method: paymentMethod,
      payment_status: 'pending',
      paid_at: null,
      created_at: Date.now(),
    });
    sendJSON(res, 201, { ok: true, receipt: { ...receipt, platform_fee_minor: platformFeeMinor, creator_net_minor: creatorNetMinor } });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/receipts') {
    if (!paymentsEnabled()) {
      sendDisabledRoute(res);
      return;
    }
    const user = requireSession(req);
    const receipts = db.listReceiptsForUser(user.id);
    sendJSON(res, 200, { receipts });
    return;
  }

  const receiptDetailMatch = pathname.match(/^\/api\/receipts\/([^/]+)$/);
  if (req.method === 'GET' && receiptDetailMatch) {
    if (!paymentsEnabled()) {
      sendDisabledRoute(res);
      return;
    }
    const user = requireSession(req);
    const receipt = db.findReceiptByReferenceId(receiptDetailMatch[1]);
    if (!receipt || Number(receipt.user_id) !== Number(user.id)) {
      throw new HttpError(404, 'Receipt not found.');
    }
    sendJSON(res, 200, { receipt });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/creator/ledger') {
    if (!paymentsEnabled()) {
      sendDisabledRoute(res);
      return;
    }
    const user = requireSession(req);
    let entries = [];
    if (db.db && typeof db.db.prepare === 'function') {
      entries = db.db.prepare('SELECT * FROM creator_ledger WHERE creator_id = ? ORDER BY created_at DESC, id DESC').all(user.id);
    }
    sendJSON(res, 200, { entries });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/face-match/scan') {
    if (!faceMatchFeatureActive()) {
      sendDisabledRoute(res);
      return;
    }
    requireSameOriginMutation(req);
    const user = requirePersonalIdentity(req);
    const body = await readJSON(req, 10 * 1024 * 1024);
    const consents = typeof db.listFaceMatchConsents === 'function' ? db.listFaceMatchConsents(user.id) : [];
    const hasActiveConsent = consents.some((c) => c && c.consent_version === 'v1' && !c.revoked_at);
    if (!hasActiveConsent) {
      throw new HttpError(403, 'FACE_MATCH_CONSENT_REQUIRED');
    }
    if (body?.image || body?.referenceImage || body?.selfie) {
      throw new HttpError(400, 'New images are not accepted. Save a reference image via /save-face first.');
    }
    const referenceImageData = db.getReferenceImage(user.id);
    if (!referenceImageData) {
      throw new HttpError(400, 'Save a reference image before using it for photo matching.');
    }
    const referenceImage = decodeReferenceImage(referenceImageData);
    let referenceJpeg;
    try {
      referenceJpeg = await sharp(referenceImage, { limitInputPixels: 40000000 })
        .rotate()
        .resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 72 })
        .toBuffer();
    } catch {
      throw new HttpError(400, 'The reference image could not be decoded');
    }

    // Eligible drive items (per spec): face_match_eligible = 1 and published_at IS NULL
    const candidates = db.db.prepare(
      "SELECT id, owner_id, file_name FROM creator_drive_items WHERE face_match_eligible = 1 AND published_at IS NULL ORDER BY id DESC"
    ).all();

    const uploadsDir = process.env.GPC_UPLOADS_DIR
      ? path.resolve(process.env.GPC_UPLOADS_DIR)
      : path.join(__dirname, 'uploads');

    const matches = [];
    let scanned = 0;
    const model = geminiModel({ generationConfig: { responseMimeType: 'application/json' } });

    for (const item of candidates) {
      const ownerId = Number(item.owner_id);
      if (ownerId === Number(user.id)) continue;
      if (typeof db.areUsersBlocked === 'function' && db.areUsersBlocked(user.id, ownerId)) {
        continue; // blocking both directions enforced by db.areUsersBlocked
      }
      const filePath = path.join(uploadsDir, item.file_name);
      if (!fs.existsSync(filePath)) continue;
      let candidateJpeg;
      try {
        candidateJpeg = await sharp(fs.readFileSync(filePath), { limitInputPixels: 40000000 })
          .rotate()
          .resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: 72 })
          .toBuffer();
      } catch {
        continue;
      }
      scanned += 1;
      try {
        const generated = await model.generateContent([
          { text: 'Compare the reference image (first) to the candidate image (second). Do they show the same person, pet, clothing item, vehicle, building, or other object? Return only JSON: {"match":true|false,"confidence":0-1,"reason":"short"}.' },
          { inlineData: { mimeType: 'image/jpeg', data: referenceJpeg.toString('base64') } },
          { inlineData: { mimeType: 'image/jpeg', data: candidateJpeg.toString('base64') } },
        ]);
        const text = generated?.response?.text?.() || '';
        let parsed = null;
        try { parsed = JSON.parse(text); } catch {
          const m = text.match(/\{[\s\S]*\}/);
          if (m) { try { parsed = JSON.parse(m[0]); } catch {} }
        }
        const isMatch = parsed && (parsed.match === true || parsed.match === 'true');
        if (isMatch) {
          matches.push({
            itemId: item.id,
            ownerId,
            fileName: item.file_name,
            locked: true,
            previewUrl: `/uploads/locked/${item.file_name}`,
            confidence: typeof parsed.confidence === 'number' ? parsed.confidence : null,
          });
        }
      } catch (err) {
        console.error('[FACE-MATCH] Gemini compare failed:', err instanceof Error ? err.name : 'Error');
      }
    }

    sendJSON(res, 200, { ok: true, matches, scanned });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/face-match/consent') {
    requireSameOriginMutation(req);
    const user = requirePersonalIdentity(req);
    const body = await readJSON(req);
    const now = Date.now();
    db.insertFaceMatchConsent({
      user_id: user.id,
      consent_version: String(body.consentVersion || 'v1'),
      consented_at: now,
      revoked_at: null,
    });
    sendJSON(res, 200, { ok: true });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/face-match/revoke') {
    requireSameOriginMutation(req);
    const user = requirePersonalIdentity(req);
    const now = Date.now();
    if (db.db && typeof db.db.prepare === 'function') {
      db.db.prepare("UPDATE face_match_consents SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL").run(now, user.id);
    }
    sendJSON(res, 200, { ok: true });
    return;
  }

  if (req.method === 'GET' && pathname === '/api/blocks') {
    const user = requireSession(req);
    const blocked = typeof db.listBlockedUsers === 'function' ? db.listBlockedUsers(user.id) : [];
    sendJSON(res, 200, { blocked });
    return;
  }

  throw new HttpError(404, 'Not found');
}

const server = http.createServer((req, res) => {
  res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (process.env.NODE_ENV === 'production') {
    res.setHeader(
      'Strict-Transport-Security',
      'max-age=31536000',
    );
  }
  handleRequest(req, res).catch((error) => {
    if (res.headersSent) {
      res.destroy(error);
      return;
    }
    if (error instanceof HttpError) {
      if (error.retryAfterSeconds) {
        res.setHeader('Retry-After', String(error.retryAfterSeconds));
      }
      sendJSON(res, error.status, {
        ok: false,
        error: error.message,
        ...(error.retryAfterSeconds
          ? { retryAfterSeconds: error.retryAfterSeconds }
          : {}),
      });
      return;
    }
    console.error('[SERVER] Request failed:', error instanceof Error ? `${error.name}: ${error.message}` : 'Unknown error');
    sendJSON(res, 500, { ok: false, error: 'Internal server error' });
  });
});

io = new SocketServer(server, {
  cors: {
    origin: [...socketAllowedOrigins],
    credentials: true,
  },
  allowRequest: (req, callback) => {
    const origin = req.headers.origin;
    const sameOriginFetch = origin === undefined &&
      req.headers['sec-fetch-site'] === 'same-origin';
    callback(null, sameOriginFetch ||
      (typeof origin === 'string' &&
        (socketAllowedOrigins.has(origin) || isAllowedRequestOrigin(origin, req))));
  },
});
io.use(createSocketAuthMiddleware({
  parseCookies,
  sessionCookie: SESSION_COOKIE,
  findSession: (sessionId) => {
    const session = db.findSession(sessionId);
    return session && !needsLegalAcceptance(session.user)
      ? session
      : null;
  },
}));
io.on('connection', (socket) => {
  registerSocketForUser(socket);

  socket.on('location:update', (payload, acknowledge) => {
    const user = getCurrentSocketUser(socket);
    if (!user) {
      if (typeof acknowledge === 'function') {
        acknowledge({ ok: false, code: 'UNAUTHENTICATED', error: 'Please log in again.' });
      }
      return;
    }
    if (user.role === 'admin' || !user.activeIdentityId) {
      if (typeof acknowledge === 'function') {
        acknowledge({
          ok: false,
          code: 'FORBIDDEN',
          error: 'Choose a personal or Creator profile to use nearby radar.',
        });
      }
      return;
    }
    if (user.activeIdentityType === 'creator' &&
        db.creatorAvailabilityToggleRequired(user.id)) {
      if (typeof acknowledge === 'function') {
        acknowledge({
          ok: false,
          code: 'AVAILABILITY_REQUIRES_OPT_IN',
          error: 'Turn Available on again before sharing location.',
        });
      }
      return;
    }

    let position;
    try {
      const parsedPosition = parseSocketPosition(payload);
      position = {
        ...parsedPosition,
        accuracy: Math.min(parsedPosition.accuracy, MAX_SPEED_CHECK_ACCURACY_METERS),
      };
    } catch (error) {
      if (typeof acknowledge === 'function') {
        acknowledge({ ok: false, code: 'INVALID_POSITION', error: error.message });
      }
      return;
    }

    const now = Date.now();
    const nextPosition = { ...position, updatedAt: now };
    if (hasImpossibleLocationJump(lastKnownPositionForUser(user.id), nextPosition)) {
      const withinRejectionLimit = allowRejectedLocationUpdate(user.id, now);
      if (typeof acknowledge === 'function') {
        acknowledge({
          ok: false,
          code: withinRejectionLimit ? 'IMPOSSIBLE_LOCATION_JUMP' : 'RATE_LIMITED',
          error: withinRejectionLimit
            ? 'Impossible location jump detected.'
            : 'Too many rejected location updates. Try again later.',
        });
      }
      return;
    }
    if (!allowPositionUpdate(positionUpdateTimes, user.id, now)) {
      if (typeof acknowledge === 'function') {
        acknowledge({
          ok: false,
          code: 'RATE_LIMITED',
          error: 'Location updates are limited to once every five seconds.',
        });
      }
      return;
    }

    socket.data.location = nextPosition;
    const device = ensureDevice(user.id);
    if (isEmailVerified(user) && canSetAvailability(user) &&
        device?.available === true &&
        Number.isSafeInteger(device.availableUntil) &&
        device.availableUntil > now) {
      device.online = true;
      updateAvailablePosition(user.id, socket.data.location, socket.id);
    } else if (user.activeIdentityType === 'creator') {
      removeAvailablePosition(user.id);
    }
    if (isEmailVerified(user) && user.activeIdentityType === 'personal' &&
        isPersonalSharingActive(device)) {
      updateStudentPosition(user.id, socket.data.location, socket.id);
    } else if (user.activeIdentityType === 'personal') {
      removeStudentPosition(user.id);
    }

    if (typeof acknowledge === 'function') acknowledge({ ok: true });
    broadcastRadarUpdates();
  });

  socket.on('radar:query', (payload) => {
    const user = getCurrentSocketUser(socket);
    if (!user) return;
    if (user.role === 'admin' || !user.activeIdentityId) {
      socket.emit('radar:error', {
        code: 'FORBIDDEN',
        error: 'Choose a personal or Creator profile to use nearby radar.',
      });
      return;
    }
    const filter = currentRadarFilter(payload?.filter);
    if (!filter) {
      socket.emit('radar:error', {
        code: 'INVALID_FILTER',
        error: 'Choose all, creators, or friends for the nearby filter.',
      });
      return;
    }
    const radius = payload && typeof payload === 'object' ? payload.radius : null;
    if (!RADAR_RADII.includes(radius)) {
      socket.emit('radar:error', {
        code: 'INVALID_RADIUS',
        error: 'Choose a 50, 100, or 200 meter radius.',
      });
      return;
    }
    if (radius === 50) {
      if (!allowRadarSearch(radarRequestTimes, user.id)) {
        socket.emit('radar:error', {
          code: 'RATE_LIMITED',
          error: RADAR_RATE_LIMIT_MESSAGE,
        });
        return;
      }

      socket.data.radarFilter = filter;
      const result = radarPayload(socket, radius, filter);
      if (!result) {
        socket.emit('radar:error', {
          code: 'LOCATION_REQUIRED',
          error: 'Share your location to search nearby.',
        });
        return;
      }
      const searchId = startRadarSearch(radarSearches, user.id);
      socket.data.radarRadius = radius;
      socket.data.radarSearchId = searchId;
      result.searchId = searchId;
      socket.emit('radar:results', result);
      return;
    }

    if (socket.data.radarFilter && filter !== socket.data.radarFilter) {
      socket.emit('radar:error', {
        code: 'INVALID_FILTER',
        error: 'Start a new nearby search to change its filter.',
      });
      return;
    }
    const searchId = payload.searchId;
    if (!allowRadarContinuation(
      radarSearches,
      radarContinuationRequestTimes,
      user.id,
      radius,
      searchId,
    )) {
      socket.emit('radar:error', {
        code: 'RATE_LIMITED',
        error: RADAR_RATE_LIMIT_MESSAGE,
      });
      return;
    }
    socket.data.radarRadius = radius;
    socket.data.radarSearchId = searchId;
    const result = radarPayload(socket, radius, socket.data.radarFilter || filter);
    if (result) socket.emit('radar:results', result);
    else socket.emit('radar:error', {
      code: 'LOCATION_REQUIRED',
      error: 'Share your location to search nearby.',
    });
  });

  socket.on('location:pause', () => {
    if (getCurrentSocketUser(socket)) pauseSocketLocation(socket);
  });
  socket.on('radar:stop', () => {
    if (getCurrentSocketUser(socket)) pauseSocketLocation(socket);
  });
  socket.on('disconnect', () => unregisterSocketForUser(socket));
});

const liveLocationCleanupTimer = setInterval(() => {
  const now = Date.now();
  const expiredUserIds = pruneStalePositions(availablePositions, now);
  const expiredStudentIds = pruneStalePositions(studentPositions, now);
  const expiredSharingUserIds = db.expirePersonalSharingModes(now);
  const expiredCreatorIds = db.expireCreatorAvailability(now);
  let expiredSocketLocation = false;
  for (const userId of expiredUserIds) removeAvailablePosition(userId);
  for (const userId of expiredSharingUserIds) removeStudentPosition(userId);
  for (const userId of expiredCreatorIds) {
    clearCreatorAvailability(userId);
    for (const socketId of socketsByUserId.get(userId) || []) {
      const socket = io.sockets.sockets.get(socketId);
      if (socket &&
          getCurrentSocketUser(socket)?.activeIdentityType === 'creator') {
        socket.emit('availability:expired');
      }
    }
  }

  for (const socket of io.sockets.sockets.values()) {
    if (socket.data.location &&
        (!Number.isFinite(socket.data.location.updatedAt) ||
          now - socket.data.location.updatedAt > LOCATION_TTL_MS)) {
      socket.data.location = null;
      socket.data.radarRadius = null;
      socket.data.radarSearchId = null;
      socket.emit('radar:error', {
        code: 'LOCATION_REQUIRED',
        error: 'Your location has expired. Share it again to search nearby.',
      });
      expiredSocketLocation = true;
    }
    if (!db.findSession(socket.data.sessionId)) socket.disconnect(true);
  }
  for (const [userId, updatedAt] of positionUpdateTimes) {
    if (Date.now() - updatedAt > LOCATION_TTL_MS) positionUpdateTimes.delete(userId);
  }
  if (expiredUserIds.length || expiredStudentIds.length ||
      expiredSharingUserIds.length || expiredCreatorIds.length ||
      expiredSocketLocation) broadcastRadarUpdates();
}, 15 * 1000);
liveLocationCleanupTimer.unref();

const sessionCleanupTimer = setInterval(cleanupExpiredSessions, 60 * 60 * 1000);
sessionCleanupTimer.unref();
cleanupExpiredSessions();
const rateLimitCleanupTimer = setInterval(cleanupRateLimitBuckets, 60 * 60 * 1000);
rateLimitCleanupTimer.unref();
const moderationRetentionTimer = setInterval(() => {
  void cleanupModerationRetention().catch((error) => {
    console.error('[MODERATION] Retention cleanup failed.', {
      name: error instanceof Error ? error.name : 'Error',
    });
  });
}, 60 * 60 * 1000);
moderationRetentionTimer.unref();
void cleanupModerationRetention().catch((error) => {
  console.error('[MODERATION] Retention cleanup failed.', {
    name: error instanceof Error ? error.name : 'Error',
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.info(`[DB] Database file: ${db.databasePath}`);
  console.log(`TheUniGallery server running on port ${PORT}`);
  console.log(`Home:         http://localhost:${PORT}/`);
  console.log(`Log in:       http://localhost:${PORT}/login`);
  console.log(`Photographer: http://localhost:${PORT}/photographer`);
  console.log(`Client:       http://localhost:${PORT}/client`);
  if (!process.env.ADMIN_TOKEN) {
    console.warn('[WARN] ADMIN_TOKEN is not set; /admin and admin data routes are disabled.');
  } else {
    console.log(`Admin:        http://localhost:${PORT}/admin  (enter the token in the page)`);
  }
  if (process.env.NODE_ENV === 'production' && faceMatchEnabled()) {
    if (!process.env.GEMINI_API_KEY) {
      console.warn('[WARN] FACE_MATCH_ENABLED is on but GEMINI_API_KEY is not set; Find My Photos is unavailable.');
    }
    if (process.env.GEMINI_BILLING_CONFIRMED !== 'true') {
      console.warn('[WARN] FACE_MATCH_ENABLED is on but GEMINI_BILLING_CONFIRMED is not true. Confirm Cloud Billing is enabled for the Gemini API key project before launch.');
    }
  }
});
