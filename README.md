# Soulmate — Private Chat by ID

Website-first, English-only private one-to-one chat (pivot 2026-12-18).
Each person creates their own **ID + password** (no email, no phone
number), shares the ID with the person they want to talk to, and the
other side searches that ID and sends a connect request. When the
request is **accepted, the two automatically become friends** — a
permanent conversation both sides can always reopen from the Friends
list, never needing to search by ID again. Search-by-ID is only for
adding a new friend. Built for a specific few / 100–200 people first;
the previous random-stranger matching version is kept dormant in
`src/dormant/` in case a stranger version is wanted later (e.g. after
paid hosting is bought).

Design (user-specified 2026-12-18): Minimalist Technical UI +
Professional Security Dashboard — dark navy panels, thin 1px borders,
mono status readouts, one premium blue/cyan accent, no gradients,
glow, glass or lime. Chat stays warm and readable; chat fonts render
Bangla, Hindi, Arabic and other scripts beautifully (UI is English).

## Run locally

```bash
npm install
ADMIN_TOKEN=<long-random-string> npm start   # http://localhost:3000
npm test                                     # end-to-end tests
```

## What's built

- **Accounts**: create ID (3–24 letters/numbers/underscore, unique
  case-insensitively) + password (min 6). Passwords are scrypt-hashed
  (Node crypto), session tokens are stored hashed, neither is visible
  to the admin. Session persists on the device; log out any time.
  Clear English errors (ID taken, wrong ID or password). No email or
  phone — so there is no password recovery; keep the password safe.
- **My ID** panel with Copy button — the ID you share.
- **Search by ID → connect request → Accept/Decline.** Handles: ID not
  found, request to self, duplicate request, already friends (opens
  the existing conversation), pending both ways (sending back accepts),
  decline then re-request, cancel request.
- **Friends list** (Messenger-style inbox): friend ID, online dot,
  last message, time, unread count. Tap a friend to open the
  conversation directly. Friends persist across logins/restarts.
- **Persistent conversations**: full history reloads every time,
  including images and voice messages (stored with the message record,
  existing 5 MB + magic-byte type checks). Offline messages are stored
  and delivered on next login. Seen ticks and reactions persist.
- **Chat features**: text, image (client downscale to 1600px JPEG),
  voice messages (max 2 min), reply/quote, reactions
  (❤️ 😂 😮 😢 😡 👍, one per person), Seen, typing indicator.
- **Audio calls with mutual consent**: "Allow audio call" must be ON
  for BOTH friends (per conversation, persisted). The server enforces
  it on every signaling event — without mutual consent an offer is
  rejected server-side and never reaches the other person. WebRTC
  audio-only, public Google STUN; add a TURN server for restrictive
  NATs in production (`RTC_CONFIG` in `public/app.js`).
- **Block / report / unfriend**: block stops messaging both ways
  (admin can see and remove blocks; the blocker can also unblock).
  Report also blocks and sends the last messages to the admin as
  evidence. Unfriend deletes the friendship and conversation for both.
- **Tiered abuse system** (`src/filter.js`): English, Bangla script
  and Roman Bangla, including obfuscations, token-based so friendly
  chat passes untouched. Mild words are masked. Serious abuse is
  blocked (never reaches the friend), the sender gets a warning alert
  ("This kind of language is not allowed on Soulmate. Continuing may
  get you banned. (Warning N of 3)"), an auto-report lands in the
  admin inbox, and 3 strikes auto-restrict the account.
- **Ban = restriction, not exile**: a restricted user can log in and
  enter the site but cannot chat or send requests; they talk to the
  **Help Center** (admin team) to appeal, and the admin can reply and
  unban (strike counter resets). Admin dashboard at `/admin`:
  stat cards (Appeals / Reports / Blocks / Restricted / Users /
  Conversations), appeals inbox, reports, blocks, restricted users.
  Guarded by `ADMIN_TOKEN` (timing-safe compare).

## Storage

`src/db.js` is one async repository over two backends:

- **PostgreSQL** when `DATABASE_URL` is set — Neon free tier works
  (same pattern as SWP). This is the production choice: accounts,
  friends, conversations, messages/media, blocks, reports, appeals
  and strikes all survive restarts and redeploys.
- **SQLite** fallback for local dev (Node's built-in `node:sqlite`,
  file `./data/soulmate.db` or `SOULMATE_DB_FILE`; tests use
  `:memory:`). No extra dependency.

Note on hosting: the realtime Socket.IO server still needs a host
that runs a long-lived Node process (Railway / Render / Fly / VPS).
Vercel serverless alone cannot hold the WebSocket server; with
`DATABASE_URL` on Neon, the data layer is already production-ready
for whichever host is chosen.

## Architecture

```
server.js                 entry point (PORT env)
src/server.js             Express + Socket.IO: auth, requests, friends,
                          chat, calls, safety, admin API
src/db.js                 PostgreSQL / SQLite repository
src/filter.js             profanity + contact-info masking, abuse tiers
src/dormant/              previous random-stranger version (not loaded)
public/                   mobile-first PWA front end (vanilla JS)
test/e2e.js               real-client end-to-end tests (npm test)
preview-widget.html       in-chat sample preview of the flow
```

## Environment

| Var | Purpose |
| --- | --- |
| `PORT` | HTTP port (default 3000; hosts inject their own) |
| `ADMIN_TOKEN` | Secret for moderation API. If unset, admin API is disabled. Never commit it. |
| `DATABASE_URL` | PostgreSQL connection string (Neon). Unset = SQLite fallback. |
| `SOULMATE_DB_FILE` | Optional SQLite file path (local dev). |
| `TRUST_PROXY` | `1` only behind a trusted proxy (Railway/Cloudflare). |
| `MAX_SOCKETS_PER_IP` | Per-IP socket cap (default 30). |

## Honest caveats

- Not deployed yet; no domain/hosting bought. Real microphone/WebRTC
  audio needs live HTTPS phone testing (signaling + consent are fully
  tested). Image/voice *content* cannot be scanned for abuse —
  report/block covers those paths. No password recovery (no email).
