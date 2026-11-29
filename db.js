'use strict';

const path = require('node:path');
const Database = require('better-sqlite3');

const db = new Database(path.join(__dirname, 'gpc.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('photographer', 'client')),
    spot TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    bio TEXT NOT NULL DEFAULT '',
    verified INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0, 1)),
    allow_gemini INTEGER NOT NULL DEFAULT 0 CHECK (allow_gemini IN (0, 1)),
    face_id TEXT NOT NULL DEFAULT '',
    hourly_rate INTEGER NOT NULL DEFAULT 0,
    profile_photo TEXT NOT NULL DEFAULT '',
    accept_bookings INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    photographer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    event_date TEXT NOT NULL,
    event_time TEXT NOT NULL,
    details TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending', 'accepted', 'declined')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions(expires_at);
  CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS bookings_photographer_id_idx ON bookings(photographer_id);
  CREATE INDEX IF NOT EXISTS bookings_client_id_idx ON bookings(client_id);
`);

// Databases created before a column existed need it added in place.
function ensureColumn(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all()
    .map((entry) => entry.name);
  if (!columns.includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

ensureColumn('users', 'face_id', "TEXT NOT NULL DEFAULT ''");
ensureColumn('users', 'hourly_rate', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('users', 'profile_photo', "TEXT NOT NULL DEFAULT ''");
ensureColumn('users', 'accept_bookings', 'INTEGER NOT NULL DEFAULT 0');

const statements = {
  insertUser: db.prepare(`
    INSERT INTO users (username, password_hash, role, spot, phone)
    VALUES (@username, @password_hash, @role, @spot, @phone)
  `),
  findByUsername: db.prepare(`
    SELECT id, username, password_hash, role, spot, phone, bio,
           verified, allow_gemini, hourly_rate, accept_bookings,
           (profile_photo <> '') AS has_profile_photo, created_at
    FROM users
    WHERE username = ?
  `),
  findById: db.prepare(`
    SELECT id, username, role, spot, phone, bio, verified, allow_gemini,
           hourly_rate, accept_bookings, (profile_photo <> '') AS has_profile_photo,
           created_at
    FROM users
    WHERE id = ?
  `),
  updateProfile: db.prepare(`
    UPDATE users
    SET spot = @spot,
        phone = @phone,
        bio = @bio,
        allow_gemini = @allow_gemini,
        hourly_rate = @hourly_rate,
        accept_bookings = @accept_bookings
    WHERE id = @id
  `),
  setProfilePhoto: db.prepare('UPDATE users SET profile_photo = @profile_photo WHERE id = @id'),
  getProfilePhoto: db.prepare('SELECT profile_photo FROM users WHERE id = ?'),
  insertSession: db.prepare(`
    INSERT INTO sessions (id, user_id, expires_at)
    VALUES (@id, @user_id, @expires_at)
  `),
  findSession: db.prepare(`
    SELECT s.id, s.user_id, s.expires_at,
           u.id AS user_id_value, u.username, u.role, u.spot, u.phone,
           u.bio, u.verified, u.allow_gemini, u.hourly_rate, u.accept_bookings,
           (u.profile_photo <> '') AS has_profile_photo, u.created_at
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.id = ? AND s.expires_at > ?
  `),
  deleteSession: db.prepare('DELETE FROM sessions WHERE id = ?'),
  deleteExpiredSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
  setReferenceImage: db.prepare('UPDATE users SET face_id = @reference_image WHERE id = @id'),
  getReferenceImage: db.prepare('SELECT face_id AS reference_image FROM users WHERE id = ?'),
  listClientsWithReferenceImage: db.prepare(`
    SELECT id, username, spot, face_id AS reference_image
    FROM users
    WHERE role = 'client' AND face_id <> ''
    ORDER BY id
    LIMIT ?
  `),
  insertBooking: db.prepare(`
    INSERT INTO bookings (client_id, photographer_id, event_date, event_time, details)
    VALUES (@client_id, @photographer_id, @event_date, @event_time, @details)
  `),
  findBookingById: db.prepare(`
    SELECT id, client_id, photographer_id, event_date, event_time, details,
           status, created_at
    FROM bookings
    WHERE id = ?
  `),
  listBookingsForPhotographer: db.prepare(`
    SELECT b.id, b.client_id, b.photographer_id, b.event_date, b.event_time,
           b.details, b.status, b.created_at,
           c.spot AS client_spot, c.username AS client_username
    FROM bookings b
    JOIN users c ON c.id = b.client_id
    WHERE b.photographer_id = ?
    ORDER BY b.created_at DESC, b.id DESC
    LIMIT 100
  `),
  listBookingsForClient: db.prepare(`
    SELECT b.id, b.client_id, b.photographer_id, b.event_date, b.event_time,
           b.details, b.status, b.created_at,
           p.spot AS photographer_spot, p.username AS photographer_username
    FROM bookings b
    JOIN users p ON p.id = b.photographer_id
    WHERE b.client_id = ?
    ORDER BY b.created_at DESC, b.id DESC
    LIMIT 100
  `),
  updateBookingStatus: db.prepare(`
    UPDATE bookings
    SET status = @status
    WHERE id = @id AND photographer_id = @photographer_id AND status = 'pending'
  `),
};

function findSession(sessionId, now = Date.now()) {
  const row = statements.findSession.get(sessionId, now);
  if (!row) return null;
  return {
    id: row.id,
    user_id: row.user_id,
    expires_at: row.expires_at,
    user: {
      id: row.user_id_value,
      username: row.username,
      role: row.role,
      spot: row.spot,
      phone: row.phone,
      bio: row.bio,
      verified: row.verified === 1,
      allowGemini: row.allow_gemini === 1,
      hourly_rate: row.hourly_rate,
      accept_bookings: row.accept_bookings,
      has_profile_photo: row.has_profile_photo,
      created_at: row.created_at,
    },
  };
}

function insertUser(user) {
  return statements.insertUser.run(user).lastInsertRowid;
}

function findByUsername(username) {
  return statements.findByUsername.get(username);
}

function findById(id) {
  return statements.findById.get(id);
}

function updateProfile(profile) {
  return statements.updateProfile.run(profile).changes;
}

function insertSession(session) {
  return statements.insertSession.run(session);
}

function deleteSession(sessionId) {
  return statements.deleteSession.run(sessionId).changes;
}

function deleteExpiredSessions(now = Date.now()) {
  return statements.deleteExpiredSessions.run(now).changes;
}

function setReferenceImage(userId, referenceImage) {
  return statements.setReferenceImage.run({ id: userId, reference_image: referenceImage }).changes;
}

function getReferenceImage(userId) {
  const row = statements.getReferenceImage.get(userId);
  return row && typeof row.reference_image === 'string' ? row.reference_image : '';
}

function listClientsWithReferenceImage(limit = 26) {
  return statements.listClientsWithReferenceImage.all(limit);
}

function setProfilePhoto(userId, profilePhoto) {
  return statements.setProfilePhoto.run({ id: userId, profile_photo: profilePhoto }).changes;
}

function getProfilePhoto(userId) {
  const row = statements.getProfilePhoto.get(userId);
  return row && typeof row.profile_photo === 'string' ? row.profile_photo : '';
}

function insertBooking(booking) {
  return statements.insertBooking.run(booking).lastInsertRowid;
}

function findBookingById(id) {
  return statements.findBookingById.get(id);
}

function listBookingsForPhotographer(photographerId) {
  return statements.listBookingsForPhotographer.all(photographerId);
}

function listBookingsForClient(clientId) {
  return statements.listBookingsForClient.all(clientId);
}

function updateBookingStatus(id, photographerId, status) {
  return statements.updateBookingStatus.run({ id, photographer_id: photographerId, status }).changes;
}

module.exports = {
  db,
  insertUser,
  findByUsername,
  findById,
  updateProfile,
  insertSession,
  findSession,
  deleteSession,
  deleteExpiredSessions,
  setReferenceImage,
  getReferenceImage,
  listClientsWithReferenceImage,
  setProfilePhoto,
  getProfilePhoto,
  insertBooking,
  findBookingById,
  listBookingsForPhotographer,
  listBookingsForClient,
  updateBookingStatus,
};
