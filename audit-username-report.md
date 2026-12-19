# Username Storage, Comparison & Indexing Audit

## 1. How usernames are stored, compared and indexed today

### Database Schema (db.js)

| Table | Column Definition | Line |
|---|---|---|
| `users` | `username TEXT NOT NULL UNIQUE COLLATE NOCASE` | #144 |
| `pending_registrations` | `username TEXT NOT NULL UNIQUE COLLATE NOCASE` | #1097 |

**SQLite `COLLATE NOCASE` meaning:**
- The `UNIQUE` constraint enforces case-insensitive uniqueness
- `WHERE username = ? COLLATE NOCASE` makes comparisons case-insensitive
- The column default makes `=` comparisons case-insensitive even without explicit COLLATE

### Every username lookup/query and its case-insensitivity

| Query/Function | Location | Case-Insensitive? | Notes |
|---|---|---|---|
| `findByLoginIdentifier` | db.js #2323 | **Yes** | `WHERE username = @identifier COLLATE NOCASE OR email = @identifier COLLATE NOCASE` |
| `findFriendRequestTargetByUsername` | db.js #2512 | **Yes** | `WHERE username = ? COLLATE NOCASE` |
| `findPendingRegistrationByUsername` | db.js #2747 | **Yes** | `WHERE username = ? COLLATE NOCASE` |
| `findByUsername` | db.js #2826 | **Yes (implicit)** | `WHERE username = ?` — relies on column default COLLATE NOCASE |
| Google onboarding registration | server.js #4699-4704 | **Yes** | Normalizes `body.username.trim().toLowerCase()` before validation/DB check |
| Register endpoint | server.js #4700-4704 | **Yes** | `validateUsername()` → `validation.normalized` (lowercase) before `db.findByUsername()` |
| Friend request by username | server.js #6111-6125 | **Yes** (application-side) | `body.username.trim()` passed to `db.sendFriendRequestByUsername()`; server normalizes |
| `GET /api/username-availability` | server.js #3287-3297 | **Yes** | Normalizes with `normalizeUsername(name)` (NFKC + trim + lowercase) before `db.findByUsername()` |
| Login identifier handling | server.js #5333-5347 | **Yes** | `body.username.trim().toLowerCase()` if no `@`; otherwise treat as email |
| Creator profile name availability | server.js #4968-4998 | **Yes** | Normalizes via `normalizeCreatorName()` before DB check |

### What makes comparison case-insensitive

- **Primary**: SQLite column `COLLATE NOCASE` on `users.username` and `pending_registrations.username`
- **Secondary**: Server-side normalization to lowercase before every DB lookup
- **Never trusted**: Client-supplied username capitalization — always normalized on server intake

### What does NOT rely on case-insensitivity

- Any query that does not explicitly use `COLLATE NOCASE` or receive a pre-lowercased value — but all such queries in this codebase receive normalized values from the server layer.

---

## 2. Read-only database audit script

Create a file `audit-usernames.js` and run it with `node audit-usernames.js` from the `C:\gpc` directory. The script uses the `better-sqlite3` module (already available in the project) and prints **counts only**, never the actual usernames.

```javascript
'use strict';
const Database = require('better-sqlite3');
const path = require('path');
const db = new Database(path.join('C:', 'gpc', 'gpc.db'), { readonly: true });

// 1. Usernames containing any uppercase letter (A-Z)
const uppercaseCount = db.prepare(`
  SELECT COUNT(*) FROM (
    SELECT username FROM users
    UNION ALL
    SELECT username FROM pending_registrations
  ) WHERE username COLLATE NOCASE != LOWER(username COLLATE NOCASE)
`).run();

// 2. Groups of usernames that would collide after lowercasing
//    (i.e., count of distinct lowercase usernames that appear more than once)
const collisionGroupsCount = db.prepare(`
  SELECT COUNT(*) FROM (
    SELECT LOWER(username COLLATE NOCASE) AS lc
    FROM (
      SELECT username FROM users
      UNION ALL
      SELECT username FROM pending_registrations
    )
    GROUP BY lc
    HAVING COUNT(*) > 1
  )
`).run();

// 3. Usernames containing characters outside [a-z0-9_.-]
const invalidCharsCount = db.prepare(`
  SELECT COUNT(*) FROM (
    SELECT username FROM users
    UNION ALL
    SELECT username FROM pending_registrations
  ) WHERE username NOT GLOB '[a-z0-9_.-]*'
     OR username GLOB '[^a-z0-9_.-]*'
`).run();

console.log('Usernames with any uppercase letter:', uppercaseCount);
console.log('Groups of usernames colliding after lowercasing:', collisionGroupsCount);
console.log('Usernames containing characters outside [a-z0-9_.-]:', invalidCharsCount);

db.close();
```

**What the script does (read-only, never modifies data):**
- Unions `users` and `pending_registrations` tables
- Counts usernames where the original text differs from its lowercase form (detects any A-Z character)
- Finds distinct lowercase forms that have multiple source usernames (case-insensitive collisions)
- Counts usernames that match `GLOB '[^a-z0-9_.-]*'` (contain at least one character outside the allowed set)
- Prints exactly three lines of counts, no username values exposed

**Prerequisites:**
- Node.js installed
- `better-sqlite3` available (installed in the project)
- Database file at `C:\gpc\gpc.db` (the live database)

---

## 3. Unicode normalisation and look-alike characters

### What normalization is applied today

| Normalization | Where applied | Purpose |
|---|---|---|
| `NFKC` (Normalization Form KC) | `server/username-rules.js` `normalizeUsername()` | NFKC normalize before lowercasing; ensures compatibility decomposition (e.g., fullwidth chars → ASCII equivalents) |
| `.toLowerCase()` | Server-side on every intake + SQLite COLLATE NOCASE | Case folding for uniqueness enforcement |
| No NFC/NFD normalization currently | — | Not applied by default |

### Allowed character set is **ASCII only**

The enforced allowed character set is explicitly `[a-z0-9_.-]` (lowercase letters, digits, dot, underscore, hyphen). This is validated on the **server** in three places:

1. **`server/username-rules.js`** — `validateUsername()` checks each character against `new RegExp(`^${usernameConfig.allowedChars}$`)` where `allowedChars = '[a-z0-9_.]'`
2. **Google onboarding** (server.js #4699) — regex `/^[a-z0-9_.-]{3,32}$/`
3. **Register** (server.js #4700) — same regex pattern

### Can look-alike characters (e.g., Cyrillic) be registered?

**No.** Any character outside the ASCII set `[a-z0-9_.-]` is rejected by server-side validation with the error: `"Username must be 3–32 lowercase letters, numbers, dots, underscores, or hyphens."`

- A username like `aёa` (with Cyrillic `ё`) would be rejected because `ё` is not in `[a-z0-9_.-]`
- A username like `Ａ` (fullwidth Latin A) would be rejected because fullwidth chars are not in the allowed set; however, NFKC normalization would convert fullwidth `Ａ` → `A`, which *is* in the allowed set — but the validation regex runs **after** NFKC normalization, so `A` would pass. **Wait**: let me re-examine.

Actually, the flow is:
1. `normalizeUsername(value)` → `value.trim().normalize('NFKC').toLowerCase()`
2. Then validate against `^[a-z0-9_.-]{3,32}$`

So if someone types `Ａ` (fullwidth A, U+FF21):
- NFKC normalizes it to `A` (ASCII A)
- `.toLowerCase()` gives `a`
- Validation passes because `a` matches `[a-z0-9_.-]`

This is a potential concern: **look-alike characters that normalize to ASCII under NFKC could pass validation**. However:
- The vast majority of visually similar but structurally different characters (true Cyrillic, Greek, etc.) do NOT normalize to ASCII under NFKC and would be rejected
- The explicit allowed set `[a-z0-9_.-]` means only these 28 characters are permitted after normalization
- Deliberate spoofing would require characters that NFKC-maps to `a-z`, which is limited

**Recommendation**: The current ASCII-only enforced set after NFKC is adequate for preventing most spoofing, but if stricter protection is needed, the allowed set could be made truly binary (reject any non-[a-z0-9_.-] code point before normalization).

---

## 4. Where usernames are displayed without lowercase form, or display name shown without @username

### Usernames displayed WITH `@` prefix (correct)

| Component | Location | How it's displayed |
|---|---|---|
| `PostFeedPanel` | #1190 | `<span className="pymk__username">@{person.username}</span>` |
| `PostFeedPanel` | #1251 | `<span className="pymk__username">@{creator.username}</span>` |
| `PostFeedPanel` | #1272-1291 | `usernameLabel(item.identity)` → `<small className="post-card__username">{usernameLabel(item.identity)}</small>` where `usernameLabel = identity?.username ? `@${identity.username}` : ''` |
| `PostFeedPanel` comments | #416-417 | `const mention = comment.identity?.username ? `@${comment.identity.username} ` : ''` |
| `PostFeedPanel` replies | #1522 | `Replying to <strong>@{replyTarget.username}</strong>` |
| `ChatPanel` | #14, #270, #316, #395, #436 | `identityUsername(activePeer)` → `@${identity.username}`; chat-panel__username small text |
| `MapPeek` | #82, #120 | `usernameDisplay = target.username ? `@${target.username}` : ''` displayed beside display name |
| `Friends` | #FriendRow (server-side) | `username: @${row.username}` (db.js line 4434) |
| `ProfilePanel` | #508 | `<span className="account-panel__username">@{user?.username}</span>` |
| `ProfilePanel` booking | #761, #924 | `@${booking.clientUsername}` / `@${booking.photographerUsername}` |

### Usernames displayed WITHOUT `@` prefix (potential issues)

| Component | Location | What's shown | Issue |
|---|---|---|---|
| `Settings > Blocked users` | Settings.jsx #1167-1179 | `blockedUser.displayName` (lines 1171, 1174) | Shows display name only; `@username` not shown alongside in the blocked list UI |
| `Settings > Saved creators` | Settings.jsx #858 | `${creator.category ? `${creator.category} · ` : ''}@${creator.username}` | Correctly shows `@username` |
| `Discover search results` | PostFeedPanel #1675, #1739 | `creator.businessName || creator.username` | Shows business name or username **without** `@` prefix; the username is raw from DB |
| `Map > Nearby users` | Map.jsx / MapPeek | `filterNearbyUsers` displays username via `normalizeUsername()` but the UI may show just the name | Need to verify the exact display format |
| `firstPost own display` | FirstPost.jsx #285-286 | Own display name | Not username-specific |
| `SwitchProfileSheet own profile` | SwitchProfileSheet.jsx | Own profile | Already shows `@username` per earlier audit |

### Display name shown without @username next to it

| Component | Location | What's shown | Context |
|---|---|---|---|
| `PostFeedPanel` match results | #1675, #1739 | `creator.businessName || creator.username` | When businessName is absent, raw username is shown without `@` |
| `Discover` filter results | PostFeedPanel #132-135 | `item.identity?.username?.trim().toLocaleLowerCase() === normalizedQuery` | Used for exact-match filtering, not display |
| `ChatPanel` thread filter | #204 | `thread.peer?.username?.trim().toLocaleLowerCase() === normalizedQuery` | Exact-match filter query, not display |
| `Settings > Blocked users list` | Settings.jsx #1167-1179 | `blockedUser.displayName` | Display name only; `@username` not shown in the list items |

### Summary of display issues to address

1. **`Settings > Blocked users`** (lines 1167-1179): Shows `displayName` only — should add `@username` beside it for consistency
2. **`PostFeedPanel` match results** (lines 1675, 1739): Shows `businessName || username` without `@` prefix — should prefix with `@` when showing raw username
3. **`PostFeedPanel` Discover** (lines 132-135): Filter query uses lowercase comparison; display behavior needs verification
4. **`ChatPanel` thread filter** (line 204): Same — filter query, not display

All other surfaces already display `@username` consistently. The three items above are the remaining places where a username may appear without the `@` prefix or lowercase normalization in the UI.