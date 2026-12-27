'use strict';
/**
 * Content safety for Bangladesh Awami League Chatting Site — tiered abuse detection + masking.
 *
 * People must behave well. When someone tries to write abusive or
 * inappropriate things, they get a clear warning that it is not
 * allowed and they may be banned, and an automatic report goes to
 * the admin. Detection covers English, Bangla script and Roman
 * Bangla, including common obfuscations (symbols/spaces between
 * letters, leetspeak, repeated letters).
 *
 * Tiers:
 *  - mild: everyday rough words (damn, shala…). The word is masked,
 *    the message is delivered, the sender is reminded. No strike.
 *  - serious: strong profanity/abuse, sexual harassment or
 *    solicitation, threats, hate slurs, scam/money requests. The
 *    message is BLOCKED (never reaches the peer), the sender gets a
 *    warning alert with their strike count, an auto-report is filed
 *    for the admin, and repeated strikes auto-restrict the guest
 *    (see ABUSE_STRIKE_LIMIT in src/server.js).
 *
 * False positives matter: normal friendly Bangla/English chat must
 * pass untouched. Matching is token-based (plus a joined-string
 * pass for letter-spacing tricks), and mild words only match whole
 * tokens — "hello" never trips "hell", "class" never trips a slur.
 *
 * Scaling note: when moderation volume grows, replace/augment this
 * list with a hosted moderation API and store the lists in
 * PostgreSQL so admins can edit them without a deploy. Keep this
 * module's interface stable.
 */

// ---- mild: masked + reminder, no strike ----
const MILD_WORDS = [
  'damn', 'hell', 'crap', 'stupid', 'idiot', 'dumb', 'loser',
  'shala', 'shali', 'baler', 'faltu',
  'বালের', 'শালা', 'শালী', 'ফালতু',
];

// ---- serious word lists by category ----
const SERIOUS_WORDS = {
  abuse: [
    'fuck', 'fucking', 'fucker', 'motherfucker', 'fuk', 'fack', 'bitch', 'bastard',
    'asshole', 'dickhead', 'whore', 'slut', 'cunt',
    'madarchod', 'maderchod', 'bhenchod', 'behenchod', 'chutiya',
    'gandu', 'khankir', 'khanki', 'magi', 'haramjada', 'haramzada',
    'bokachoda', 'chodna', 'chuda', 'chudi', 'kuttarbaccha',
    'মাদারচোদ', 'খানকি', 'মাগি', 'বোকাচোদা', 'হারামজাদা', 'চুদি',
    'চোদা', 'গান্ডু', 'কুত্তারবাচ্চা', 'খানকির',
  ],
  sexual: [
    'pussy', 'nudes', 'nudepic', 'sendnudes', 'sexchat', 'horny',
    'নগ্ন', 'সেক্স',
  ],
  hate: [
    'nigger', 'nigga', 'faggot', 'retard',
  ],
};

// ---- serious phrase patterns (matched on normalised text) ----
const SERIOUS_PATTERNS = [
  // Sexual harassment / solicitation
  { category: 'sexual', re: /\b(send|show|give|share)\b[^.]{0,24}\b(nudes?|naked|body|boobs?|breasts?|sexy\s*(pic|photo|pics|photos))\b/ },
  { category: 'sexual', re: /\b(fuck|sleep|sex)\s+(me|you|with\s+me)\b/ },
  { category: 'sexual', re: /\b(sex|sexual)\s+(chat|call|video)\b/ },
  { category: 'sexual', re: /\b(nude|naked|sexy)\s+(chobi|photo|pic|video)\b/ },
  { category: 'sexual', re: /\b(chobi|photo|pic)\s+pathao\b[^.]{0,16}\b(nude|naked|sexy|kharap)\b/ },
  { category: 'sexual', re: /\bsex\s+(korba|korbe|korte|chai)\b/ },
  { category: 'sexual', re: /(নগ্ন|খারাপ)\s*(ছবি|ভিডিও)/ },
  { category: 'sexual', re: /সেক্স\s*(করবা|করবে|করতে|চাই|চ্যাট)/ },
  // Threats
  { category: 'threat', re: /\b(i\s+will|i'?ll|imma|gonna)\s+(kill|murder|rape|beat|hurt|stab|shoot)\s+(you|u)\b/ },
  { category: 'threat', re: /\b(kill|rape)\s+(you|u)\b/ },
  { category: 'threat', re: /\b(toke|tomake|tore)\s+(mere|kete|guli)\s*(felbo|dibo|korbo)?\b/ },
  { category: 'threat', re: /\b(mere\s+felbo|khun\s+korbo|jane\s+mere)\b/ },
  { category: 'threat', re: /(তোকে|তোমাকে)\s*(মেরে|কেটে|গুলি)/ },
  { category: 'threat', re: /(মেরে\s*ফেলবো|খুন\s*করবো|ধর্ষণ)/ },
  // Scam / money requests
  { category: 'scam', re: /\b(send|give|transfer|pay)\b[^.]{0,24}\b(money|taka|tk|bkash|nagad|dollars?)\b/ },
  { category: 'scam', re: /\b(bkash|nagad|rocket)\b[^.]{0,20}\b(taka|money|pathao|dao|send)\b/ },
  { category: 'scam', re: /\b(taka|money)\s+(pathao|dao|den|send|lagbe)\b/ },
  { category: 'scam', re: /\b(double|triple)\s+(your\s+)?(money|taka|income)\b/ },
  { category: 'scam', re: /(টাকা|বিকাশ|নগদ)[^.]{0,16}(পাঠাও|দাও|দেন|পাঠান)/ },
  { category: 'scam', re: /টাকা\s*(পাঠাও|দাও|লাগবে)/ },
];

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Lowercase + leetspeak fold + strip zero-width joiners. */
function normalize(raw) {
  return String(raw == null ? '' : raw)
    .toLowerCase()
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/@/g, 'a').replace(/\$/g, 's').replace(/0/g, 'o')
    .replace(/1/g, 'i').replace(/3/g, 'e').replace(/4/g, 'a')
    .replace(/5/g, 's').replace(/7/g, 't').replace(/!/g, 'i');
}

/** Collapse repeated letters: fuuuck -> fuck, boook -> bok. */
function collapse(s) {
  return s.replace(/(.)\1+/g, '$1');
}

function tokensOf(normalized) {
  return normalized.match(/[a-z0-9\u0980-\u09ff]+/g) || [];
}

const MILD_SET = new Set(MILD_WORDS.map((w) => collapse(w)));
const SERIOUS_SETS = Object.entries(SERIOUS_WORDS).map(([category, words]) => ({
  category,
  words,
  collapsed: words.map((w) => collapse(w.replace(/\s+/g, ''))),
}));

/**
 * Detect abuse in one message.
 * @returns {null | {severity:'mild'|'serious', category:string, term:string}}
 */
function detectAbuse(raw) {
  const normalized = normalize(raw);
  if (!normalized.trim()) return null;
  const tokens = tokensOf(normalized);
  const collapsedTokens = tokens.map(collapse);
  // Joined form catches "f u c k", "f.u.c.k", "f-u-c-k" tricks.
  const joined = collapse(tokens.join(''));
  const noSpace = normalized.replace(/\s+/g, '');

  // Serious phrases first (most specific signal).
  for (const { category, re } of SERIOUS_PATTERNS) {
    const m = normalized.match(re);
    if (m) return { severity: 'serious', category, term: m[0].slice(0, 60) };
  }
  // Serious words: whole-token match, or substring of the joined
  // form for obfuscations / inflections (fucking, motherfucker).
  for (const { category, words, collapsed } of SERIOUS_SETS) {
    for (let i = 0; i < words.length; i += 1) {
      const term = collapsed[i];
      if (collapsedTokens.includes(term)) {
        return { severity: 'serious', category, term: words[i] };
      }
      // Bangla script: substring on space-stripped text.
      if (/[\u0980-\u09ff]/.test(words[i])) {
        if (noSpace.includes(words[i].replace(/\s+/g, ''))) {
          return { severity: 'serious', category, term: words[i] };
        }
        continue;
      }
      if (term.length >= 4 && joined.includes(term)) {
        return { severity: 'serious', category, term: words[i] };
      }
    }
  }
  // Mild words: whole tokens only, so friendly chat never trips.
  for (const t of collapsedTokens) {
    if (MILD_SET.has(t)) return { severity: 'mild', category: 'profanity', term: t };
  }
  for (const w of MILD_WORDS) {
    if (/[\u0980-\u09ff]/.test(w) && tokens.includes(w)) {
      return { severity: 'mild', category: 'profanity', term: w };
    }
  }
  return null;
}

// Masking list: mild + serious words as plain substrings (for the
// delivered-masked path and nickname cleaning).
const MASK_WORDS = [
  ...MILD_WORDS,
  ...Object.values(SERIOUS_WORDS).flat(),
].sort((a, b) => b.length - a.length);
// Latin words mask on letter boundaries only ("Hello" keeps its
// "hell"); Bangla words mask as substrings (script has no case and
// suffixes attach directly).
const maskRe = new RegExp(
  MASK_WORDS.map((w) => (/[\u0980-\u09ff]/.test(w)
    ? escapeRegExp(w)
    : `(?<![a-z])${escapeRegExp(w)}(?![a-z])`)).join('|'),
  'gi'
);

// Bangladeshi mobile: 01[3-9]xxxxxxxx, optionally +880 / 880 prefixed,
// allowing spaces or dashes between digits (common evasion).
const BD_MOBILE_RE =
  /(?:\+?880[\s-]?|0)1[3-9](?:[\s-]?\d){8}/g;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/**
 * Clean one outgoing message: mask contact details and profanity,
 * and report the abuse verdict so the server can warn / block /
 * auto-report / strike.
 * @returns {{text, maskedProfanity, maskedContact, abuse}}
 */
function cleanMessage(raw) {
  let text = String(raw == null ? '' : raw);
  let maskedProfanity = false;
  let maskedContact = false;

  const abuse = detectAbuse(text);

  text = text.replace(EMAIL_RE, () => {
    maskedContact = true;
    return '[email hidden]';
  });
  text = text.replace(BD_MOBILE_RE, () => {
    maskedContact = true;
    return '[number hidden]';
  });
  text = text.replace(maskRe, (m) => {
    maskedProfanity = true;
    return '*'.repeat(Math.min(m.length, 8));
  });

  return { text, maskedProfanity, maskedContact, abuse };
}

/** Nicknames: short, no links/contact info, no profanity. */
function cleanNickname(raw) {
  let name = String(raw == null ? '' : raw).trim().slice(0, 24);
  name = name.replace(EMAIL_RE, '').replace(BD_MOBILE_RE, '');
  name = name.replace(maskRe, '***');
  name = name.replace(/[<>"'`]/g, '').trim();
  return name;
}

module.exports = { cleanMessage, cleanNickname, detectAbuse };
