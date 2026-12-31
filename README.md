# TheUniGallery — Campus Social Network

TheUniGallery is a campus social network with client and photographer portals, photographer profiles and event bookings, messaging, photo uploads, and optional Gemini photo matching.

## Setup

Requires Node.js 20.9 or newer.

```sh
npm install
```

Copy `.env.example` to `.env`, set a long random `ADMIN_TOKEN`, and optionally configure `GEMINI_API_KEY` to enable Find My Photos. Start the server with:

```sh
npm start
```

SQLite uses `gpc.db` in the project directory by default. Set `GPC_DB_PATH` to
an absolute path or a path relative to the project directory to use another
database file. The server logs the resolved database file path at startup and
rejects `:memory:` outside test mode so runtime messages are not lost on restart.

## Persistent messages and Creator galleries

The `messaging_gallery_v1` startup migration creates SQLite-backed `messages`,
`creator_photos`, and `chat_uploads` tables. On an existing database, startup
creates a timestamped `.bak` backup before applying this schema, then checks
foreign-key integrity. Messages, Creator gallery metadata, and chat-upload
ownership are stored for subsequent restarts. The migration starts the gallery
registry empty; it does not scan or import existing files from `uploads/`.
Unregistered files are not accessible through the application.

## Email verification

Registration requires an 18+ confirmation and sends a 6-digit verification code before role onboarding.
Existing accounts are asked to confirm their age at their next sign-in; protected
HTTP and socket actions remain unavailable until confirmation is saved. The
confirmation timestamp is stored with the account. The server supports Resend. Keep
`RESEND_API_KEY` and `EMAIL_FROM` in the server-only `.env.local` file. The server loads
`.env.local` before `.env`; never put the API key in the client build or source control.
In non-production, Resend is used when both settings are present and
`EMAIL_PROVIDER` is blank or `resend`. The sender is fixed to Resend's
`onboarding@resend.dev` test sender. To test Resend without a domain, set
`EMAIL_FROM=onboarding@resend.dev`; Resend's test sender can deliver only to the email
address that owns the Resend account. If either setting is missing, verification codes
and password-reset links are printed to the local server terminal only; email bodies
are never logged.

Production refuses to start if the Resend key or sender is missing, if
`EMAIL_PROVIDER` is set to something other than `resend`, or if `EMAIL_FROM` uses
Resend's test domain, a reserved test domain, or a known free-mail domain. Set
`EMAIL_FROM` to a sender on a verified domain before deploying. Production never logs
verification codes, reset links, credentials, or email bodies.

Existing accounts are migrated as unverified, not silently grandfathered. They can still
browse, and the app offers verification and resend; radar, availability, chat, bookings, and
password-reset email remain unavailable until verification succeeds.

## React authentication preview

The React migration is isolated in `react-client/`; the existing HTML application remains the demo version. Start the Node server on port 3000, then in a second terminal run:

```sh
cd react-client
npm install
npm run dev
```

Open `http://localhost:5173/login`, `/register`, `/client`, or `/photographer`. Vite proxies API requests to the existing Node server. React serves the dashboard routes through a compatibility adapter; the original HTML pages remain intact for the demo.

### Automated checks

Run the server test suite from the project root:

```sh
npm test
```

Run the headless UI smoke test from the project root (build the React client first if you changed it):

```sh
cd react-client && npm run build && cd ..
npm run test:ui
```

`npm run test:ui` (`test/ui-smoke.cjs`) starts its own isolated server on a free localhost port with a temporary SQLite database and uploads folder, so the real `gpc.db`, `uploads/`, and `.env` files are not touched. It creates a student account through the real registration → email verification → role selection UI (mock email provider, test-only verification code read from server output), then opens every route in `react-client/src/App.jsx` at 390 px wide in both the dark and light themes, signed out and signed in. It also checks the CSP header and that the saved theme is applied before the first frame. The test fails on any console error, uncaught exception, blank page, missing/mismatched theme, or route navigation failure. It uses the system Microsoft Edge or Google Chrome; set `UI_BROWSER_PATH` to another Chromium-based browser executable if neither is installed. Temporary files are removed when the test exits. `playwright-core` is the only extra dev dependency; no browser download is required.

### Google sign-in

The React app uses the server-managed session system. Create a Google OAuth
client with application type **Web application**, and add each app origin to its
**Authorized JavaScript origins** (for local development, `http://localhost:5173`).
Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in the server-only `.env.local`
file at the project root, then restart the Node server. Do not expose the client
secret through a `VITE_` variable or include it in the frontend.

The browser sends a one-time authorization code to the Node server, which
exchanges it and verifies the ID token before creating or linking a session.
Native Android Google sign-in is not implemented; see the `TODO(android)` marker
in the web OAuth client.

## Capacitor Android builds

Set `CAPACITOR_SERVER_URL` in `.env` to the deployed HTTPS app/API origin before running
`npx cap sync android` or `npx cap open android`. Capacitor embeds this URL into the
Android app, so do not use temporary preview tunnels or commit deployment-specific URLs.
The config rejects non-HTTPS URLs and the `trycloudflare.com` tunnel domain; cleartext
traffic is disabled.

Before the Android build step, verify the WebView's exact origin (`https://localhost` or
`capacitor://localhost`, depending on the scheme) is allowed by the server's HTTP and
Socket.IO origin checks. The session cookie currently uses `SameSite=Lax`; cross-site
WebView requests to a remote API may omit it. Test authenticated API and WebSocket
requests before release, and decide whether to use a same-site API origin or an explicitly
reviewed cookie-policy change.

## Accounts & Login

- **Register → verify → role selection:** Create an account, verify the email code, choose Student or Digital Creator, and continue to the app. Verification can be deferred; browsing remains available.
- **Create the first admin:** Register the account normally, then stop the server. Using a trusted SQLite administration tool, run `UPDATE users SET role = 'admin' WHERE username = 'your-username' COLLATE NOCASE;` and verify exactly one row changed. Restart the server and sign in with that account. Public role selection cannot grant admin access.
- **Admin access:** Open `/admin` while signed in as an admin, then enter `ADMIN_TOKEN` in the password field. The page sends it in the `X-Admin-Token` header and keeps it only in JavaScript memory; it is not placed in the URL or saved to browser storage. Use HTTPS in production.
- **Reset:** Stop the server and delete the configured database file (default
  `gpc.db`) to wipe all accounts and sessions.
- **Session expiry:** Sessions expire after 1 day, or 30 days when “Remember me” is selected.

## Production reverse proxy

When running behind a reverse proxy, set `TRUSTED_PROXY_IPS` to the exact IP address or comma-separated addresses of the proxy peers that connect directly to Node. The server honors `X-Forwarded-For` only from those peers; do not use a wildcard. The actual production value depends on the hosting provider and must be configured in its environment.

### Render

Render's proxy peers use dynamic internal addresses, so `TRUSTED_PROXY_IPS` cannot be pinned there. Render routes public traffic through Cloudflare, which adds `CF-Connecting-IP` and rejects client-supplied copies of it. On Render:

- Set `TRUST_PROXY_HEADER=cf-connecting-ip` and leave `TRUSTED_PROXY_IPS` empty.
- Do not trust `X-Forwarded-For` on Render: callers can forge its leftmost entries.
- Keep `NODE_ENV=production` (Render sets this automatically) so session cookies carry the `Secure` flag. Render terminates TLS at its edge, so the browser always sees HTTPS and accepts the cookies.

The `CF-Connecting-IP` header is trustworthy only for requests that arrived through Cloudflare. If the app is also called over Render's private network, those callers can set the header themselves; do not expose IP-scoped limits to them.

### Railway

Railway's public HTTP edge overwrites `X-Real-IP` on every request it forwards (caller-supplied copies are replaced, not appended). Railway's proxy peers have no stable published range, so `TRUSTED_PROXY_IPS` cannot be pinned there. On Railway:

- Set `TRUST_PROXY_HEADER=x-real-ip` and leave `TRUSTED_PROXY_IPS` empty.
- Keep one replica only, attach a persistent volume, and point `GPC_DATA_DIR`, `GPC_DB_PATH`, and `GPC_UPLOADS_DIR` at it (for example `/data`, `/data/gpc.db`, `/data/uploads`).
- Treat the Railway environment as the trust boundary: private-network callers (`*.railway.internal`) skip the edge and can set their own forwarding headers, so do not put untrusted services in the same environment or expose the listener through a raw TCP proxy.
- Keep `NODE_ENV=production` so session cookies carry `Secure`, and set `APP_BASE_URL` to the exact public HTTPS origin.

## Disk-backed deployment (render.yaml)

`render.yaml` is a proposal only; it is not deployed from this repository. It defines a web service on a paid compute plan (persistent disks require a paid plan), with `numInstances: 1`, a disk mounted at `/var/data`, and the environment variables `GPC_DATA_DIR=/var/data`, `GPC_DB_PATH=/var/data/gpc.db`, and `GPC_UPLOADS_DIR=/var/data/uploads`.

A persistent disk is accessible only to a single instance, and adding a disk disables zero-downtime deploys and horizontal scaling. In production the server refuses to start unless `GPC_DATA_DIR` is set and both `GPC_DB_PATH` and `GPC_UPLOADS_DIR` resolve under it; otherwise it exits with a message naming the offending variable. In production the server also sends `Strict-Transport-Security: max-age=31536000` (no `includeSubDomains`).

## Nightly backups

`backup-database.cjs` (run with `npm run backup`) creates a timestamped backup folder under `GPC_BACKUP_DIR` (default `<project>/backups`). Each backup folder contains:

- `gpc.db`: the SQLite database, copied with SQLite's online backup API so committed WAL content is included (not a plain file copy).
- `uploads/`: a copy of the uploads folder.

Store `GPC_BACKUP_DIR` outside the Render filesystem (for example a mounted volume or object storage) and run the backup nightly (for example with cron).

To restore a backup into the configured paths:

```sh
node backup-database.cjs --restore <backup-dir>
```

This overwrites the configured database file (and its WAL sidecars) and copies the uploads back. After a restore, check `PRAGMA integrity_check` (it must return `ok`) before serving traffic.

A test (`test/backup-database.test.cjs`) creates a backup, restores it into a temporary folder, and passes `PRAGMA integrity_check`.

Rotation: each successful backup deletes older backup folders so only the newest `GPC_BACKUP_KEEP` (default 14) remain. Pre-migration `.bak` copies next to the database are deleted after 90 days, including the newest copy once it passes 90 days. Deleted data therefore survives in backups for at most 90 days in `.bak` copies and at most the newest `GPC_BACKUP_KEEP` nightly snapshots.

## Proxy header diagnostic

The server does not trust `CF-Connecting-IP`, `X-Real-IP`, or `X-Forwarded-For` unless `TRUST_PROXY_HEADER=cf-connecting-ip` (Render), `TRUST_PROXY_HEADER=x-real-ip` (Railway), or `TRUSTED_PROXY_IPS` (exact proxy peers) is set.

For the diagnostic, open `/admin` while signed in as an admin, then enter `ADMIN_TOKEN` in the password field. Call `GET /admin/proxy-diagnostic` with the admin session cookie and the `X-Admin-Token` header. The response contains only:

- `socketAddress`: the socket address of the request.
- `xForwardedFor`: the `X-Forwarded-For` header the server received for that request.
- `cfConnectingIp`: the `CF-Connecting-IP` header the server received for that request.

No other request or user data is returned. To test what Render/Cloudflare pass through, send a request with forged headers, for example `X-Forwarded-For: 203.0.113.9` and `CF-Connecting-IP: 198.51.100.7`; the diagnostic echoes those values if Render passes them to the app. The endpoint requires an admin session and the admin token; without both it returns 401 or 403.

## Creator profiles & bookings

- **Separate identity:** Accounts stay personal by default and can create one optional Creator profile. Personal and Creator posts are stored against the active identity; only a completed Creator profile can appear on the map or accept bookings.
- **Creator setup:** Business name and profile photo are required. Categories are Photographer, Videographer, Event, Portrait, and Landscape. Bio and equipment (Camera body, Prime lens, Zoom lens, Lighting, Tripod, Drone) are optional.
- **Public identity:** Creator cards, map results, and Creator posts expose the Creator business name, Creator photo, category, and separate Creator-profile ID—not personal account details.
- **Booking requests:** When a Creator accepts bookings, students can submit an event date, time, and details. Requests appear in the Creator profile, where they can be accepted or declined. After an accepted booking's scheduled time in Ghana, the Creator can mark it complete; both parties then see the completed status. The server enforces verified-email, active-Creator, ownership, and timing requirements.
- **Free launch (payments off):** Creator gallery photos and bookings are free to use right now. Booking requests are arranged directly between student and creator (no in-app payment step). Payment/paywall infrastructure (Paystack webhook/checkout, receipts/ledger/entitlements/commission) remains in the code behind the `paymentsEnabled` feature flag for a future paid launch; keep provider secrets in environment variables only.

## Community feed

The React Discover feed supports photo posts, campus events, and single-choice polls.
Email-verified members can like and comment on photos; comment authors can delete their
comments, and members can report comments for moderation. Only email-verified members can
create events or polls, RSVP, or vote. Events include a title, details, date/time, venue, and
an optional Going RSVP. Poll authors choose a future closing time; each account has one
vote, may change it before closing, and sees aggregate counts rather than a voter list.
Blocked accounts' posts and comments are hidden, and blocked accounts cannot interact with
each other's posts, events, or polls.

## Visual Search (Gemini)

A signed-in, email-verified personal-profile user who is 18+ and has turned on **Find my photos** in Settings > Privacy can open a photographer's gallery and search it with a selfie that shows exactly one face. The `/match-photo` route stays off unless the server flag `FACE_MATCH_ENABLED=true` is set; when it is off the route returns "not available" and sends no image anywhere. Matching requires `GEMINI_API_KEY`, a photographer who enabled **Gemini photo matching**, and — in production — `GEMINI_BILLING_CONFIRMED=true`. Before anything is sent to Gemini, images are re-encoded and downscaled (EXIF/GPS metadata is stripped) and image data is never logged. Limits: 5 scans per account per rolling 24 hours, and at most 40 gallery photos scanned per search. A newly supplied selfie is stored as the user's reference photo (in `users.face_id`, with `face_reference_updated_at`); it can change at most once every 30 days unless the user deletes their face data. Consent is recorded in `face_match_consent_at` when the switch is turned on. Turning the switch off or using **Delete my face data** deletes the stored reference photo and any AI-match results. One-time scan results are returned to the requester only and are not stored server-side.

### Launch checklist

- [ ] Before launch, confirm the Gemini API key belongs to a Google Cloud project with Cloud Billing enabled (paid tier), then set `GEMINI_BILLING_CONFIRMED=true`; keep `FACE_MATCH_ENABLED` unset/false until this is verified. In production the server warns at startup when face matching is enabled without billing confirmation.

## Saved reference image auto-matching

- **Client:** **Setup Visual Search (Face, Pet, or Item)** saves a reference image through `POST /save-face`. The server normalizes it to a small JPEG and stores it in the existing `users.face_id` column for compatibility.
- **Creator upload:** after `POST /upload` writes the file to `uploads/`, Gemini checks whether each saved reference is the exact same person or object in the new photo. A match queues a chat message (`🤖 AI found a match!`) for the client, shown on their client page and in the conversation with that Creator.
- **Limits:** one Gemini call per saved reference per upload, capped at 25 clients. The scan starts after the upload response so the photographer is not blocked.
- **Requirements:** auto-matching runs only when the uploading photographer has enabled **Gemini photo matching** and `GEMINI_API_KEY` is configured. Otherwise the `/upload` response reports the reason in `autoMatch.skipped`.
- **Photo access:** original portfolio images are available without preview overlays. Personal identities can browse Creator portfolios; an active Creator identity can view its own portfolio. Chat attachments remain limited to conversation participants.
- **Privacy:** a saved reference image may be sent to Google Gemini with eligible Creator uploads while matching is enabled. Turning matching off or using **Remove saved image** (`POST /remove-face`) deletes the saved reference and AI-match results. Find My Photos one-time searches also require per-search consent; a newly supplied selfie becomes the stored reference photo and can change at most once every 30 days.

Set the optional `GEMINI_API_BASE_URL` environment variable to route Gemini calls through a proxy or a regional endpoint.
