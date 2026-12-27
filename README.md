# Bangladesh Awami League Chatting Site — Live Chat & Private UID Chat

Website-first, English-only one-to-one chat. Homepage has exactly two
options, no sign-up:

1. **Direct Live Chat** — tap and auto-connect one-to-one with another
   person who enters at the same time (waiting state if alone,
   Next / Leave anytime). Each side shows a random pseudonym user ID.
   Ephemeral; nothing is saved.
2. **Search UID** — both people enter the **same UID** and land in the
   same private chat. **Generate UID** on the homepage creates a
   shareable UID (e.g. `blue-tiger-4821`) to give to the other person,
   who searches/enters the same UID. Strictly one-to-one: the first
   two distinct devices claim the two sides, returning on the same
   device resumes its side with full history (persisted in the
   database, never lost), and a third distinct device gets
   "This UID already has two people." Admin can reset a room's
   members (e.g. after a phone change) without deleting history.

Identity is a random device token in `localStorage`; only its SHA-256
hash is stored server-side. Small scale is fine (~20+ concurrent; no
hard cap — free hosting handles more).

Design (user-specified 2026-12-18): Minimalist Technical UI +
Professional Security Dashboard — dark navy panels, thin 1px borders,
mono status readouts, one premium blue/cyan accent, no gradients,
glow, glass or lime. Chat stays warm and readable; chat fonts render
Bangla, Hindi, Arabic and other scripts beautifully (UI is English).

## Run locally

```bash
npm install
ADMIN_TOKEN=choose-a-long-secret npm start   # http://localhost:3000
npm test                                     # end-to-end tests
```

## What's built

- **Direct Live Chat**: waiting queue, random one-to-one pairing
  (never with yourself, never with a blocked device pair), Next
  rematches, Leave disconnects. Pseudonym user ID per device.
- **Search UID rooms**: Generate UID + Copy on the homepage before
  entering; enter a UID to join/create that room; exactly two device
  sides; recent UID chats listed on the homepage for one-tap re-entry
  on the same device; full history (text/image/voice, reply/quote,
  reactions, Seen, call consent) reloads on every entry.
- **Chat features** (both modes): text, image (client downscale to
  1600px JPEG, 5 MB cap, magic-byte type check), voice messages
  (max 2 min), reply/quote, reactions (❤️ 😂 😮 😢 😡 👍, one per
  person), Seen, typing indicator. Send works by click and Enter.
- **Audio calls with mutual consent**: "Allow audio call" must be ON
  for BOTH sides (per live pair / per UID room, persisted for rooms).
  The server enforces it on every signaling event — without mutual
  consent an offer is rejected server-side and never reaches the
  other person. WebRTC audio-only, public Google STUN; add a TURN
  server for restrictive NATs in production (`RTC_CONFIG` in
  `public/app.js`).
- **Block / report**: live block disconnects immediately and that
  device pair is never rematched; UID-room block stops messaging
  both ways (blocker or admin can remove). Report sends recent
  messages to the admin as evidence and also blocks.
- **Tiered abuse system** (`src/filter.js`): English, Bangla script
  and Roman Bangla, including obfuscations, token-based so friendly
  chat passes untouched. Mild words are masked. Serious abuse is
  blocked (never reaches the other person), the sender gets a
  warning alert ("This kind of language is not allowed on Bangladesh Awami League Chatting Site.
  Continuing may get you banned. (Warning N of 3)"), an auto-report
  lands in the admin inbox, and 3 strikes auto-restrict the device.
- **Ban = restriction, not exile**: a restricted device can enter the
  site but cannot chat; they talk to the **Help Center** (admin team)
  to appeal, and the admin can reply and unban (strike counter
  resets). Admin dashboard at `/admin`: stat cards (Appeals /
  Reports / Blocks / Restricted / UID Rooms / Live Online), UID room
  list with member reset, appeals inbox, reports, blocks, restricted
  devices. Guarded by `ADMIN_TOKEN` (timing-safe compare).

## Storage

`src/db.js` is one async repository over two backends:

- **PostgreSQL** when `DATABASE_URL` is set — Neon free tier works.
  This is the production choice: devices, UID rooms/members/messages
  (incl. media), blocks, reports, appeals and strikes all survive
  restarts and redeploys. New tables are created with
  `CREATE TABLE IF NOT EXISTS`, so it migrates cleanly onto the
  existing live database; old ID-account tables stay unused, nothing
  is dropped.
- **SQLite** fallback for local dev (Node's built-in `node:sqlite`,
  file `./data/soulmate.db` or `SOULMATE_DB_FILE`; tests use
  `:memory:`). No extra dependency.

Note on hosting: the realtime Socket.IO server needs a host that runs
a long-lived Node process (Render / Railway / Fly / VPS). Vercel
serverless alone cannot hold the WebSocket server.

## Architecture

```
server.js                 entry point (PORT env)
src/server.js             Express + Socket.IO: live pairing, UID rooms,
                          chat, calls, safety, admin API
src/db.js                 PostgreSQL / SQLite repository
src/filter.js             profanity + contact-info masking, abuse tiers
src/dormant/              previous random-stranger version (not loaded)
public/                   mobile-first PWA front end (vanilla JS)
test/e2e.js               real-client end-to-end tests (npm test)
```

## Environment

| Var | Purpose |
| --- | --- |
| `PORT` | HTTP port (default 3000; hosts inject their own) |
| `ADMIN_TOKEN` | Secret for moderation API. If unset, admin API is disabled. Never commit it. |
| `DATABASE_URL` | PostgreSQL connection string (Neon). Unset = SQLite fallback. |
| `SOULMATE_DB_FILE` | Optional SQLite file path (local dev). |
| `TRUST_PROXY` | `1` only behind a trusted proxy (Render/Railway/Cloudflare). |
| `MAX_SOCKETS_PER_IP` | Per-IP socket cap (default 30). |

## Honest caveats

- Real microphone/WebRTC audio needs live HTTPS phone testing
  (signaling + consent are fully tested). Image/voice *content*
  cannot be scanned for abuse — report/block covers those paths.
- A UID room side belongs to a device/browser: clearing browser data
  or changing phone loses that side until the admin resets the room
  members (history is kept). Anyone who knows a UID can claim a free
  side, so share UIDs only with the intended person.
