# GPC — Get Photo Content

GPC is a campus photo network with client and photographer portals, photographer profiles and event bookings, messaging, photo uploads, and optional Gemini photo matching.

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
confirmation timestamp is stored with the account. The server currently
supports Resend; set `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, and `EMAIL_FROM` in the
server-only `.env.local` file. The server loads `.env.local` before `.env`; keep the API
key out of the client build and source control.
When `NODE_ENV=development` and all email provider settings are empty, the verification
code is printed to the server terminal in the format
`[EMAIL] Verification code for <email>: <code>`. This console fallback is disabled outside
development; partial or production Resend configuration fails with a clear configuration
error.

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

## Creator profiles & bookings

- **Separate identity:** Accounts stay personal by default and can create one optional Creator profile. Personal and Creator posts are stored against the active identity; only a completed Creator profile can appear on the map or accept bookings.
- **Creator setup:** Business name and profile photo are required. Categories are Photographer, Videographer, Event, Portrait, and Landscape. Bio and equipment (Camera body, Prime lens, Zoom lens, Lighting, Tripod, Drone) are optional.
- **Public identity:** Creator cards, map results, and Creator posts expose the Creator business name, Creator photo, category, and separate Creator-profile ID—not personal account details.
- **Booking requests:** When a Creator accepts bookings, students can submit an event date, time, and details. Requests appear in the Creator profile, where they can be accepted or declined. After an accepted booking's scheduled time in Ghana, the Creator can mark it complete; both parties then see the completed status. The server enforces verified-email, active-Creator, ownership, and timing requirements.
- **Payments:** Payments are intentionally disabled for now. Gallery photos are served cleanly without preview overlays.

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

A client can open a photographer's gallery and search it using a photo of a person, pet, clothing item, vehicle, building, or other object. Gemini checks for the exact reference rather than general visual similarity. It requires `GEMINI_API_KEY` on the server and a photographer who enabled **Gemini photo matching** in their profile.

## Saved reference image auto-matching

- **Client:** **Setup Visual Search (Face, Pet, or Item)** saves a reference image through `POST /save-face`. The server normalizes it to a small JPEG and stores it in the existing `users.face_id` column for compatibility.
- **Creator upload:** after `POST /upload` writes the file to `uploads/`, Gemini checks whether each saved reference is the exact same person or object in the new photo. A match queues a chat message (`🤖 AI found a match!`) for the client, shown on their client page and in the conversation with that Creator.
- **Limits:** one Gemini call per saved reference per upload, capped at 25 clients. The scan starts after the upload response so the photographer is not blocked.
- **Requirements:** auto-matching runs only when the uploading photographer has enabled **Gemini photo matching** and `GEMINI_API_KEY` is configured. Otherwise the `/upload` response reports the reason in `autoMatch.skipped`.
- **Photo access:** original portfolio images are available without preview overlays. Personal identities can browse Creator portfolios; an active Creator identity can view its own portfolio. Chat attachments remain limited to conversation participants.
- **Privacy:** a saved reference image may be sent to Google Gemini with eligible Creator uploads while matching is enabled. Turning matching off or using **Remove saved image** (`POST /remove-face`) deletes the saved reference. One-time searches require separate per-search consent and do not save a newly selected image.

Set the optional `GEMINI_API_BASE_URL` environment variable to route Gemini calls through a proxy or a regional endpoint.
#   t h e u n i g a l l e r y  
 #   t h e u n i g a l l e r y  
 #   t h e u n i g a l l e r y  
 #   t h e u n i g a l l e r y  
 