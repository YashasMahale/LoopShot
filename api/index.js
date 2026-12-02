const express = require('express');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const Stripe = require('stripe');
const { MongoClient } = require('mongodb');
const crypto = require('crypto');
const { registerSocialAuth } = require('./social-auth');
const { isUsernameAllowed } = require('./moderation');
const { GAME_CONFIG } = require('./game-config');

// Every mode with a leaderboard. Free play is ranked by the longest streak before a miss.
const GAME_MODES = ['easy', 'hard', 'nightmare', 'free'];

// Names that fail the filter are never shown to other players
const publicName = (name) => (isUsernameAllowed(name) ? name : 'Player');

// Automatically load local .env / .env.local if present (for local testing)
['.env.local', '.env'].forEach(file => {
  const envPath = path.join(__dirname, '..', file);
  if (fs.existsSync(envPath)) {
    try {
      const lines = fs.readFileSync(envPath, 'utf8').split('\n');
      lines.forEach(line => {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) return;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx !== -1) {
          const key = trimmed.slice(0, eqIdx).trim();
          let val = trimmed.slice(eqIdx + 1).trim();
          if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
          }
          if (!process.env[key]) {
            process.env[key] = val;
          }
        }
      });
    } catch (e) {
      // Ignore env read issues locally
    }
  }
});

const app = express();

// Never fall back to a secret that is written in the source code: anyone could
// forge login tokens with it. Without JWT_SECRET, derive one from the private
// database URI; locally (no DB) use a random per-process secret.
const IS_PRODUCTION = Boolean(process.env.VERCEL) || process.env.NODE_ENV === 'production';
const JWT_SECRET = (() => {
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.trim()) return process.env.JWT_SECRET.trim();
  const dbUri = (process.env.MONGODB_URI || process.env.MONGODB_URL || process.env.STORAGE_URL ||
    process.env.DATABASE_URL || process.env.MONGO_URL || process.env.MONGODB_CONNECTION_STRING || '').trim();
  if (dbUri) {
    console.warn('JWT_SECRET is not set; deriving one from the database URI. Set JWT_SECRET in your environment.');
    return crypto.createHash('sha256').update('loopshot-jwt:' + dbUri).digest('hex');
  }
  return crypto.randomBytes(32).toString('hex');
})();

// Admin-only routes require ADMIN_SECRET sent as the "x-admin-secret" header
function isAdminRequest(req) {
  const secret = (process.env.ADMIN_SECRET || '').trim();
  const given = String(req.headers['x-admin-secret'] || '');
  if (!secret || !given) return false;
  const a = Buffer.from(secret), b = Buffer.from(given);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Support multiple Stripe key environment variable names
function getStripeKey() {
  return (
    process.env.STRIPE_SECRET_KEY ||
    process.env.STRIPE_API_KEY ||
    process.env.STRIPE_SECRET ||
    process.env.STRIPE_KEY ||
    process.env.STRIPE_PRIVATE_KEY ||
    ''
  ).trim();
}

function getStripeWebhookSecret() {
  return (
    process.env.STRIPE_WEBHOOK_SECRET ||
    process.env.STRIPE_SIGNING_SECRET ||
    process.env.STRIPE_ENDPOINT_SECRET ||
    ''
  ).trim();
}

function getStripeClient() {
  const key = getStripeKey();
  if (!key || key === 'sk_test_placeholder') return null;
  return new Stripe(key);
}

// Lemon Squeezy configuration helpers
function getLemonSqueezyApiKey() {
  return (
    process.env.LEMONSQUEEZY_API_KEY ||
    process.env.LEMON_SQUEEZY_API_KEY ||
    process.env.LEMONSQUEEZY_KEY ||
    process.env.LEMON_API_KEY ||
    ''
  ).trim();
}

function getLemonSqueezyStoreId() {
  return (
    process.env.LEMONSQUEEZY_STORE_ID ||
    process.env.LEMON_SQUEEZY_STORE_ID ||
    process.env.LEMON_STORE_ID ||
    ''
  ).trim();
}

function getLemonSqueezyVariantId() {
  const directId = (
    process.env.LEMONSQUEEZY_VARIANT_ID ||
    process.env.LEMON_SQUEEZY_VARIANT_ID ||
    process.env.LEMON_VARIANT_ID ||
    ''
  ).trim();
  if (directId) return directId;

  const prodId = (
    process.env.LEMONSQUEEZY_PRODUCT_ID ||
    process.env.LEMON_SQUEEZY_PRODUCT_ID ||
    ''
  ).trim();
  if (prodId === '1473335') return '2297232';

  return '2297232';
}

function getLemonSqueezyWebhookSecret() {
  return (
    process.env.LEMONSQUEEZY_WEBHOOK_SECRET ||
    process.env.LEMON_SQUEEZY_WEBHOOK_SECRET ||
    process.env.LEMON_WEBHOOK_SECRET ||
    ''
  ).trim();
}

function isLemonSqueezyConfigured() {
  return Boolean(getLemonSqueezyApiKey() && getLemonSqueezyStoreId() && getLemonSqueezyVariantId());
}

function getOptionalUser(req) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) return null;
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    // Only real login tokens carry a username (sign-up tokens don't)
    return decoded && typeof decoded.username === 'string' && !decoded.typ ? decoded : null;
  } catch (e) {
    return null;
  }
}

function getBaseUrl(req) {
  if (process.env.NEXT_PUBLIC_SITE_URL) return process.env.NEXT_PUBLIC_SITE_URL.replace(/\/$/, '');
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, '');
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL.replace(/\/$/, '')}`;
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL.replace(/\/$/, '')}`;
  if (req && req.headers && req.headers.host) {
    const proto = req.headers['x-forwarded-proto'] || 'http';
    return `${proto}://${req.headers.host}`;
  }
  return 'http://localhost:3000';
}

// CORS for the Android/iOS apps: their pages are served from the device
// (https://localhost on Android, capacitor://localhost on iOS), so they call
// this API cross-origin. Auth uses a Bearer token, not cookies.
const APP_ORIGINS = new Set(['capacitor://localhost', 'https://localhost', 'http://localhost', 'ionic://localhost']);
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && APP_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Max-Age', '86400');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
  }
  next();
});

// Middleware: Use raw body for Stripe & Lemon Squeezy Webhooks, JSON for other routes
app.use((req, res, next) => {
  const url = req.originalUrl || req.url;
  if (
    url === '/api/webhook' ||
    url === '/api/lemonsqueezy/webhook' ||
    url.startsWith('/api/webhook') ||
    url.startsWith('/api/lemonsqueezy/webhook')
  ) {
    express.raw({ type: '*/*' })(req, res, next);
  } else {
    express.json()(req, res, next);
  }
});

// Serve static files from the public folder
app.use(express.static(path.join(__dirname, '../public')));

// Global High Score in-memory storage fallback
let globalScores = {
  easy: { score: 0, username: 'Guest' },
  hard: { score: 0, username: 'Guest' },
  nightmare: { score: 0, username: 'Guest' },
  free: { score: 0, username: 'Guest' }
};

// Support multiple environment variable names injected by Vercel integrations / marketplaces
function getMongoUri() {
  return (
    process.env.MONGODB_URI ||
    process.env.MONGODB_URL ||
    process.env.STORAGE_URL ||
    process.env.DATABASE_URL ||
    process.env.MONGO_URL ||
    process.env.MONGODB_CONNECTION_STRING ||
    ''
  ).trim();
}

function isDatabaseConfigured() {
  return Boolean(getMongoUri());
}

// Check database name configuration
function resolveDatabaseName(client) {
  if (process.env.MONGODB_DATABASE) {
    return process.env.MONGODB_DATABASE.trim();
  }
  try {
    const defaultDb = client.db();
    if (defaultDb.databaseName && defaultDb.databaseName !== 'test') {
      return defaultDb.databaseName;
    }
  } catch (e) {
    // fallback
  }
  return 'loopshot';
}

// Serverless-optimized MongoDB connection caching
let cachedClient = null;
let cachedDb = null;
let clientPromise = null;

async function connectToDatabase() {
  const uri = getMongoUri();
  if (!uri) {
    throw new Error('MongoDB connection string is missing');
  }

  if (cachedClient && cachedDb) {
    return { client: cachedClient, db: cachedDb };
  }

  if (!clientPromise) {
    const client = new MongoClient(uri, {
      maxPoolSize: 10,
      serverSelectionTimeoutMS: 5000,
      connectTimeoutMS: 10000
    });

    clientPromise = client.connect().then(connectedClient => {
      const dbName = resolveDatabaseName(connectedClient);
      const db = connectedClient.db(dbName);
      cachedClient = connectedClient;
      cachedDb = db;
      return { client: connectedClient, db };
    }).catch(err => {
      clientPromise = null; // Clear so subsequent requests can retry
      cachedClient = null;
      cachedDb = null;
      throw err;
    });
  }

  return clientPromise;
}

// Helper to fetch global high scores
async function getGlobalScores() {
  if (isDatabaseConfigured()) {
    try {
      const { db } = await connectToDatabase();
      const collection = db.collection('scores');
      const docs = await collection.find({}).toArray();
      const scores = {
        easy: { score: 0, username: 'Guest' },
        hard: { score: 0, username: 'Guest' },
        nightmare: { score: 0, username: 'Guest' },
        free: { score: 0, username: 'Guest' }
      };
      docs.forEach(doc => {
        if (doc._id && scores[doc._id]) {
          scores[doc._id] = { score: doc.score, username: doc.username };
        }
      });
      return scores;
    } catch (e) {
      console.error('Failed to get scores from MongoDB, using local fallback:', e.message);
    }
  }
  return globalScores;
}

// Helper to save a global high score
async function updateGlobalScore(mode, score, username) {
  const cleanUsername = (username || 'Guest').substring(0, 15).trim() || 'Guest';
  const cleanMode = GAME_MODES.includes(mode) ? mode : 'easy';
  const cleanScore = parseInt(score, 10) || 0;

  const updatedRecord = { score: cleanScore, username: cleanUsername, timestamp: Date.now() };

  if (isDatabaseConfigured()) {
    try {
      const { db } = await connectToDatabase();
      const collection = db.collection('scores');
      // Only replace the record if this score is higher. Done in one atomic step so two
      // players finishing at the same moment can't overwrite a higher score with a lower one.
      const r = await collection.updateOne(
        { _id: cleanMode, $or: [{ score: { $lt: cleanScore } }, { score: { $exists: false } }] },
        { $set: updatedRecord },
        { upsert: true }
      ).catch(err => {
        if (err && err.code === 11000) return { modifiedCount: 0, upsertedCount: 0 }; // a higher record already exists
        throw err;
      });
      const updated = Boolean(r.modifiedCount || r.upsertedCount);
      if (updated) globalScores[cleanMode] = updatedRecord;
      const doc = updated ? updatedRecord : await collection.findOne({ _id: cleanMode });
      return { updated, globalBest: { score: doc ? doc.score : cleanScore, username: publicName(doc ? doc.username : cleanUsername) } };
    } catch (e) {
      console.error('Failed to save score to MongoDB:', e.message);
    }
  }

  const current = globalScores[cleanMode];
  if (!current || cleanScore > current.score) {
    globalScores[cleanMode] = updatedRecord;
    return { updated: true, globalBest: updatedRecord };
  }
  return { updated: false, globalBest: current };
}

// Route for the Main Menu
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/index.html'));
});

// Route for the Game Arena
app.get('/play', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/game.html'));
});

// Clean URLs for the store listings (privacy policy, terms, account deletion)
app.get('/privacy', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/privacy.html'));
});
app.get('/terms', (req, res) => {
  res.sendFile(path.join(__dirname, '../public/terms.html'));
});
app.get(['/delete-account', '/account/delete'], (req, res) => {
  res.sendFile(path.join(__dirname, '../public/delete-account.html'));
});

// GET high scores
app.get('/api/scores', async (req, res) => {
  try {
    const scores = await getGlobalScores();
    const out = {};
    Object.keys(scores).forEach(m => { out[m] = { score: scores[m].score, username: publicName(scores[m].username) }; });
    res.json(out);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Difficulty settings for every mode. The game downloads these, so changing
// api/game-config.js and deploying changes the game without a new app version.
app.get('/api/config', (req, res) => {
  res.set('Cache-Control', 'public, max-age=60');
  res.json(GAME_CONFIG);
});

// GET /api/leaderboard - Top 10 players in each mode, plus (when signed in) where you rank.
// Below the top 10 a player sees a band like "Top 20%" instead of an exact position.
const LB_MODES = GAME_MODES;
const PERCENT_BANDS = [1, 5, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
function percentBand(rank, total) {
  if (!total) return null;
  const pct = (rank / total) * 100;
  return PERCENT_BANDS.find(b => pct <= b) || 100;
}

app.get('/api/leaderboard', async (req, res) => {
  try {
    const authUser = getOptionalUser(req);
    const me = authUser ? authUser.username : null;
    const leaderboard = { easy: [], hard: [], nightmare: [], free: [], me: {} };
    const row = (username, score, isSupporter, rank) => ({
      rank,
      username: publicName(username),
      score,
      isSupporter: Boolean(isSupporter),
      isMe: Boolean(me && username === me)
    });

    if (isDatabaseConfigured()) {
      try {
        const { db } = await connectToDatabase();
        await ensureUserIndexes(db);
        const usersCol = db.collection('users');
        const meDoc = me ? await usersCol.findOne({ _id: me }, { projection: { bestScores: 1 } }) : null;

        await Promise.all(LB_MODES.map(async (mode) => {
          const field = `bestScores.${mode}`;
          const top = await usersCol
            .find({ [field]: { $gt: 0 } }, { projection: { _id: 1, bestScores: 1, isSupporter: 1 } })
            .sort({ [field]: -1, _id: 1 })
            .limit(10)
            .toArray();
          // Players with the same score share a rank
          leaderboard[mode] = top.map(u => u.bestScores[mode]).map((score, i, arr) => {
            const u = top[i];
            const rank = arr.indexOf(score) + 1;
            return row(u._id, score, u.isSupporter, rank);
          });

          const mine = meDoc && meDoc.bestScores ? (meDoc.bestScores[mode] || 0) : 0;
          if (me) {
            if (mine > 0) {
              const [above, total] = await Promise.all([
                usersCol.countDocuments({ [field]: { $gt: mine } }),
                usersCol.countDocuments({ [field]: { $gt: 0 } })
              ]);
              const rank = above + 1;
              leaderboard.me[mode] = { score: mine, rank, total, inTop10: rank <= 10, topPercent: percentBand(rank, total) };
            } else {
              leaderboard.me[mode] = { score: 0, rank: null, total: null, inTop10: false, topPercent: null };
            }
          }
        }));
        res.set('Cache-Control', 'no-store');
        return res.json(leaderboard);
      } catch (dbErr) {
        console.error('Failed to query leaderboard from MongoDB:', dbErr.message);
      }
    }

    // In-memory fallback (local development)
    const all = global.localUsers || {};
    LB_MODES.forEach(mode => {
      const list = Object.keys(all)
        .map(u => ({ u, score: (all[u].bestScores && all[u].bestScores[mode]) || 0, sup: all[u].isSupporter }))
        .filter(x => x.score > 0)
        .sort((a, b) => b.score - a.score || a.u.localeCompare(b.u));
      const scores = list.map(x => x.score);
      leaderboard[mode] = list.slice(0, 10).map((x, i) => row(x.u, x.score, x.sup, scores.indexOf(x.score) + 1));
      if (me) {
        const mine = (all[me] && all[me].bestScores && all[me].bestScores[mode]) || 0;
        if (mine > 0) {
          const rank = scores.filter(v => v > mine).length + 1;
          leaderboard.me[mode] = { score: mine, rank, total: list.length, inTop10: rank <= 10, topPercent: percentBand(rank, list.length) };
        } else {
          leaderboard.me[mode] = { score: 0, rank: null, total: null, inTop10: false, topPercent: null };
        }
      }
    });
    res.set('Cache-Control', 'no-store');
    res.json(leaderboard);
  } catch (e) {
    res.status(500).json({ error: 'Could not load the leaderboard' });
  }
});

// Reset all high scores in database like the game is new
app.post('/api/admin/reset-scores', async (req, res) => {
  if (!isAdminRequest(req)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  try {
    let dbReset = false;
    let usersResetCount = 0;

    if (isDatabaseConfigured()) {
      const { db } = await connectToDatabase();

      // Reset scores collection
      await db.collection('scores').deleteMany({});
      const defaultRecords = [
        { _id: 'easy', score: 0, username: 'None', timestamp: Date.now() },
        { _id: 'hard', score: 0, username: 'None', timestamp: Date.now() },
        { _id: 'nightmare', score: 0, username: 'None', timestamp: Date.now() },
        { _id: 'free', score: 0, username: 'None', timestamp: Date.now() }
      ];
      await db.collection('scores').insertMany(defaultRecords);

      // Reset all users' personal best scores
      const result = await db.collection('users').updateMany(
        {},
        { $set: { bestScores: { easy: 0, hard: 0, nightmare: 0, free: 0 } } }
      );
      usersResetCount = result.modifiedCount;
      dbReset = true;
    }

    // Reset local in-memory fallback scores
    globalScores = {
      easy: { score: 0, username: 'Guest' },
      hard: { score: 0, username: 'Guest' },
      nightmare: { score: 0, username: 'Guest' },
      free: { score: 0, username: 'Guest' }
    };
    if (global.localUsers) {
      Object.keys(global.localUsers).forEach(uname => {
        global.localUsers[uname].bestScores = { easy: 0, hard: 0, nightmare: 0, free: 0 };
      });
    }

    res.json({
      success: true,
      message: 'All scores have been reset to 0 like a brand new game.',
      dbReset,
      usersResetCount,
      timestamp: new Date().toISOString()
    });
  } catch (e) {
    console.error('Reset scores error:', e);
    res.status(500).json({ error: e.message });
  }
});

// POST high score - REQUIRES AUTHENTICATION (Scores are only saved when logged in)
app.post('/api/scores', async (req, res) => {
  try {
    const { mode, score } = req.body || {};

    if (typeof score !== 'number' || !Number.isInteger(score) || score < 0 || score > 100000) {
      return res.status(400).json({ error: 'Score must be a whole number between 0 and 100000' });
    }

    // Only logged in players can save high scores
    const authUser = getOptionalUser(req);
    if (!authUser) {
      return res.status(401).json({ 
        error: 'High scores can only be saved when logged in. Please log in or register to record your score.',
        requiresLogin: true
      });
    }

    const username = authUser.username;
    const cleanMode = GAME_MODES.includes(mode) ? mode : 'easy';

    // Update the player's personal best. $max only ever raises it, in one atomic step, so
    // two scores saved at the same time (or from two devices) can't overwrite each other.
    let personalBest = score;
    if (isDatabaseConfigured()) {
      const { db } = await connectToDatabase();
      const usersCol = db.collection('users');
      const r = await usersCol.findOneAndUpdate(
        { _id: username },
        { $max: { [`bestScores.${cleanMode}`]: score } },
        { returnDocument: 'after', projection: { bestScores: 1 } }
      );
      const doc = r && (r.value !== undefined ? r.value : r);
      if (!doc) {
        // The account no longer exists (deleted or renamed): make the client sign in again
        return res.status(401).json({ error: 'Your session has ended. Sign in again to save this score.', requiresLogin: true });
      }
      personalBest = (doc.bestScores && doc.bestScores[cleanMode]) || score;
    } else {
      if (!global.localUsers) global.localUsers = {};
      if (global.localUsers[username]) {
        const userBests = global.localUsers[username].bestScores || { easy: 0, hard: 0, nightmare: 0, free: 0 };
        if (score > (userBests[cleanMode] || 0)) {
          userBests[cleanMode] = score;
        }
        global.localUsers[username].bestScores = userBests;
        personalBest = userBests[cleanMode];
      }
    }

    const result = await updateGlobalScore(cleanMode, score, username);
    res.json({ ...result, saved: true, mode: cleanMode, personalBest });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Custom Authentication Routes
// ---------- Account validation rules ----------
const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

function validateUsername(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return { error: 'Username is required' };
  const u = raw.trim().toLowerCase();
  if (u.length < 3 || u.length > 15) return { error: 'Username must be between 3 and 15 characters' };
  if (!/^[a-z0-9_.-]+$/.test(u)) return { error: 'Username can only use letters, numbers, _ . and -' };
  if (!/[a-z0-9]/.test(u)) return { error: 'Username needs at least one letter or number' };
  if (!isUsernameAllowed(u)) return { error: "That username isn't allowed. Please choose a different one.", blocked: true };
  return { value: u };
}

function validatePassword(pw) {
  if (typeof pw !== 'string' || !pw) return { error: 'Password is required' };
  if (pw.length < 8) return { error: 'Password must be at least 8 characters' };
  if (pw.length > 72) return { error: 'Password must be at most 72 characters' };
  if (!/[A-Z]/.test(pw)) return { error: 'Password must contain at least one uppercase letter' };
  if (!/[^A-Za-z0-9]/.test(pw)) return { error: 'Password must contain at least one special character (e.g. ! @ # $)' };
  return { value: pw };
}

// Checks the address format, then that the domain can actually receive mail (MX/A record)
async function validateEmail(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return { error: 'Email is required' };
  const email = raw.trim().toLowerCase();
  if (email.length > 254 || !EMAIL_RE.test(email)) return { error: 'Please enter a valid email address' };
  const domain = email.split('@')[1];
  try {
    const dns = require('dns').promises;
    const withTimeout = (p) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'ETIMEOUT' })), 3000))]);
    let ok = false;
    try { ok = (await withTimeout(dns.resolveMx(domain))).length > 0; } catch (e) {
      if (e.code !== 'ENODATA' && e.code !== 'ENOTFOUND') throw e;
    }
    if (!ok) {
      try { ok = (await withTimeout(dns.resolve(domain))).length > 0; } catch (e) {
        if (e.code !== 'ENODATA' && e.code !== 'ENOTFOUND') throw e;
      }
    }
    if (!ok) return { error: `The email domain "${domain}" can't receive mail. Please check your email.` };
  } catch (e) {
    // DNS unavailable or slow: don't block signups because of our own network issue
    console.warn('Email domain check skipped:', e.code || e.message);
  }
  return { value: email };
}

// Unique indexes so two people can never share an email (usernames are the _id)
let userIndexesReady = null;
function ensureUserIndexes(db) {
  if (!userIndexesReady) {
    const users = db.collection('users');
    userIndexesReady = Promise.all([
      users.createIndex(
        { email: 1 },
        { unique: true, name: 'email_unique', partialFilterExpression: { email: { $type: 'string' } } }
      ),
      // leaderboard sorting and rank counting
      users.createIndex({ 'bestScores.easy': -1 }, { name: 'best_easy' }),
      users.createIndex({ 'bestScores.hard': -1 }, { name: 'best_hard' }),
      users.createIndex({ 'bestScores.nightmare': -1 }, { name: 'best_nightmare' }),
      users.createIndex({ 'bestScores.free': -1 }, { name: 'best_free' })
    ]).catch(err => {
      userIndexesReady = null;
      console.error('Failed to create users indexes:', err.message);
    });
  }
  return userIndexesReady;
}

app.post('/api/auth/register', async (req, res) => {
  try {
    const body = req.body || {};
    const u = validateUsername(body.username);
    if (u.error) return res.status(400).json({ error: u.error, field: 'username' });
    const p = validatePassword(body.password);
    if (p.error) return res.status(400).json({ error: p.error, field: 'password' });
    const em = await validateEmail(body.email);
    if (em.error) return res.status(400).json({ error: em.error, field: 'email' });

    const cleanUsername = u.value;
    const email = em.value;
    const passwordHash = await bcrypt.hash(p.value, 10);
    const bestScores = { easy: 0, hard: 0, nightmare: 0, free: 0 };

    if (isDatabaseConfigured()) {
      const { db } = await connectToDatabase();
      await ensureUserIndexes(db);
      const collection = db.collection('users');

      if (await collection.findOne({ _id: cleanUsername }, { projection: { _id: 1 } })) {
        return res.status(400).json({ error: 'Username is already taken', field: 'username' });
      }
      if (await collection.findOne({ email }, { projection: { _id: 1 } })) {
        return res.status(400).json({ error: 'An account with this email already exists', field: 'email' });
      }

      try {
        await collection.insertOne({
          _id: cleanUsername,
          email,
          passwordHash,
          bestScores,
          isSupporter: false,
          createdAt: new Date()
        });
      } catch (err) {
        if (err && err.code === 11000) {
          const emailClash = err.keyPattern && err.keyPattern.email;
          return res.status(400).json(emailClash
            ? { error: 'An account with this email already exists', field: 'email' }
            : { error: 'Username is already taken', field: 'username' });
        }
        throw err;
      }
    } else {
      if (!global.localUsers) global.localUsers = {};
      if (global.localUsers[cleanUsername]) {
        return res.status(400).json({ error: 'Username is already taken', field: 'username' });
      }
      if (Object.values(global.localUsers).some(x => x.email === email)) {
        return res.status(400).json({ error: 'An account with this email already exists', field: 'email' });
      }
      global.localUsers[cleanUsername] = { email, passwordHash, bestScores, isSupporter: false };
    }

    const token = jwt.sign({ username: cleanUsername }, JWT_SECRET, { expiresIn: '30d' });
    return res.json({ token, username: cleanUsername, bestScores });
  } catch (e) {
    console.error('Registration error:', e);
    res.status(500).json({ error: 'Registration failed. Please try again.' });
  }
});

// Log in with either username or email
// Sign in with Google / Apple (switched off until configured; see api/social-auth.js)
registerSocialAuth(app, { jwt, JWT_SECRET, isDatabaseConfigured, connectToDatabase, ensureUserIndexes, validateUsername });

app.post('/api/auth/login', async (req, res) => {
  try {
    const body = req.body || {};
    const identifier = typeof body.username === 'string' ? body.username : body.identifier;
    const password = body.password;
    if (typeof identifier !== 'string' || typeof password !== 'string' || !identifier.trim() || !password) {
      return res.status(400).json({ error: 'Username/email and password are required' });
    }
    const id = identifier.trim().toLowerCase();
    const byEmail = id.includes('@');
    const invalid = () => res.status(400).json({ error: 'Invalid username/email or password' });

    let username = null;
    let user = null;
    if (isDatabaseConfigured()) {
      const { db } = await connectToDatabase();
      user = await db.collection('users').findOne(byEmail ? { email: id } : { _id: id });
      if (user) username = user._id;
    } else if (global.localUsers) {
      if (byEmail) {
        const entry = Object.entries(global.localUsers).find(([, v]) => v.email === id);
        if (entry) { username = entry[0]; user = entry[1]; }
      } else if (global.localUsers[id]) {
        username = id; user = global.localUsers[id];
      }
    }

    if (user && !user.passwordHash && (user.googleSub || user.appleSub)) {
      return res.status(400).json({ error: `This account uses ${user.googleSub ? 'Google' : 'Apple'} sign-in. Use the "Continue with ${user.googleSub ? 'Google' : 'Apple'}" button.` });
    }
    if (!user || !user.passwordHash || !(await bcrypt.compare(password, user.passwordHash))) {
      return invalid();
    }

    const token = jwt.sign({ username }, JWT_SECRET, { expiresIn: '30d' });
    return res.json({
      token,
      username,
      bestScores: user.bestScores || { easy: 0, hard: 0, nightmare: 0, free: 0 },
      isSupporter: user.isSupporter || false,
      needsEmail: !user.email,
      needsRename: !isUsernameAllowed(username)
    });
  } catch (e) {
    console.error('Login error:', e);
    res.status(500).json({ error: 'Login failed. Please try again.' });
  }
});

// Lets older accounts (created before emails were required) add an email
app.post('/api/auth/email', async (req, res) => {
  try {
    const authUser = getOptionalUser(req);
    if (!authUser) return res.status(401).json({ error: 'Please log in first' });
    const em = await validateEmail((req.body || {}).email);
    if (em.error) return res.status(400).json({ error: em.error, field: 'email' });

    if (isDatabaseConfigured()) {
      const { db } = await connectToDatabase();
      await ensureUserIndexes(db);
      const users = db.collection('users');
      const clash = await users.findOne({ email: em.value, _id: { $ne: authUser.username } }, { projection: { _id: 1 } });
      if (clash) return res.status(400).json({ error: 'An account with this email already exists', field: 'email' });
      try {
        await users.updateOne({ _id: authUser.username }, { $set: { email: em.value } });
      } catch (err) {
        if (err && err.code === 11000) return res.status(400).json({ error: 'An account with this email already exists', field: 'email' });
        throw err;
      }
    } else {
      const all = global.localUsers || {};
      if (Object.entries(all).some(([k, v]) => k !== authUser.username && v.email === em.value)) {
        return res.status(400).json({ error: 'An account with this email already exists', field: 'email' });
      }
      if (all[authUser.username]) all[authUser.username].email = em.value;
    }
    res.json({ success: true });
  } catch (e) {
    console.error('Add email error:', e);
    res.status(500).json({ error: 'Could not save email. Please try again.' });
  }
});

// ---------- Google Play tips (Android app) ----------
// The app buys a consumable tip product through Google Play Billing, then sends the purchase
// token here. We check it with the Google Play Developer API (so fake requests can't earn the
// supporter badge), record it once, and mark the signed-in player as a supporter.
// Needs GOOGLE_PLAY_SERVICE_ACCOUNT = the service account JSON key (whole file contents).
const PLAY_PACKAGE = process.env.GOOGLE_PLAY_PACKAGE || 'com.yashasmahale.loopshot';
const TIP_PRODUCTS = ['tip_small', 'tip_medium', 'tip_large'];
let playAccessToken = null;

function getPlayServiceAccount() {
  const raw = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT;
  if (!raw) return null;
  try {
    const sa = JSON.parse(raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8'));
    return sa.client_email && sa.private_key ? sa : null;
  } catch (e) {
    console.error('GOOGLE_PLAY_SERVICE_ACCOUNT is not valid JSON');
    return null;
  }
}

async function getPlayAccessToken() {
  if (playAccessToken && playAccessToken.exp > Date.now() + 60000) return playAccessToken.token;
  const sa = getPlayServiceAccount();
  if (!sa) return null;
  const now = Math.floor(Date.now() / 1000);
  const assertion = jwt.sign(
    { iss: sa.client_email, scope: 'https://www.googleapis.com/auth/androidpublisher', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 },
    sa.private_key,
    { algorithm: 'RS256' }
  );
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString()
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || !data.access_token) throw new Error('Google auth failed: ' + (data.error_description || data.error || r.status));
  playAccessToken = { token: data.access_token, exp: Date.now() + (data.expires_in || 3600) * 1000 };
  return playAccessToken.token;
}

app.post('/api/store/tip', async (req, res) => {
  try {
    const { platform, productId, purchaseToken } = req.body || {};
    if (!TIP_PRODUCTS.includes(productId)) return res.status(400).json({ error: 'Unknown product' });
    const authUser = getOptionalUser(req);

    if (platform !== 'android' || typeof purchaseToken !== 'string' || purchaseToken.length < 10 || purchaseToken.length > 4096) {
      // iOS tips are thanked in the app but not verified here yet
      return res.json({ ok: true, verified: false });
    }

    const accessToken = await getPlayAccessToken();
    if (!accessToken) return res.json({ ok: true, verified: false, reason: 'not_configured' });

    const url = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(PLAY_PACKAGE)}/purchases/products/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(purchaseToken)}`;
    const r = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
    const p = await r.json().catch(() => ({}));
    if (!r.ok) return res.status(400).json({ error: 'Purchase could not be verified' });
    if (p.purchaseState !== 0) return res.status(400).json({ error: 'Purchase is not complete' });

    if (isDatabaseConfigured()) {
      const { db } = await connectToDatabase();
      try {
        await db.collection('store_tips').insertOne({
          _id: purchaseToken,
          platform: 'android',
          productId,
          orderId: p.orderId || null,
          username: authUser ? authUser.username : null,
          test: p.purchaseType === 0,
          createdAt: new Date()
        });
      } catch (err) {
        if (err && err.code === 11000) return res.json({ ok: true, verified: true, duplicate: true });
        throw err;
      }
      if (authUser) await db.collection('users').updateOne({ _id: authUser.username }, { $set: { isSupporter: true } });
    } else if (authUser && global.localUsers && global.localUsers[authUser.username]) {
      global.localUsers[authUser.username].isSupporter = true;
    }
    res.json({ ok: true, verified: true });
  } catch (e) {
    console.error('Store tip error:', e.message);
    res.status(500).json({ error: 'Could not record the tip' });
  }
});

// Change username. Required for accounts whose name breaks the rules, allowed for everyone.
// Usernames are the database _id, so the account is copied to the new name and the old one removed.
app.post('/api/auth/username', async (req, res) => {
  try {
    const authUser = getOptionalUser(req);
    if (!authUser) return res.status(401).json({ error: 'Please sign in first' });
    const u = validateUsername((req.body || {}).username);
    if (u.error) return res.status(400).json({ error: u.error, field: 'username' });
    const oldName = authUser.username;
    const newName = u.value;
    const sign = (name) => jwt.sign({ username: name }, JWT_SECRET, { expiresIn: '30d' });
    if (newName === oldName) return res.json({ token: sign(oldName), username: oldName });

    if (isDatabaseConfigured()) {
      const { db } = await connectToDatabase();
      await ensureUserIndexes(db);
      const users = db.collection('users');
      const old = await users.findOne({ _id: oldName });
      if (!old) return res.status(404).json({ error: 'Account not found. Please sign in again.' });
      if (await users.findOne({ _id: newName }, { projection: { _id: 1 } })) {
        return res.status(400).json({ error: 'That username is taken. Try another one.', field: 'username' });
      }
      const { _id, ...rest } = old;
      // The email must be unique, so move it off the old record first
      if (old.email) await users.updateOne({ _id: oldName }, { $unset: { email: '' } });
      try {
        await users.insertOne({ _id: newName, ...rest, renamedFrom: oldName, renamedAt: new Date() });
      } catch (err) {
        if (old.email) await users.updateOne({ _id: oldName }, { $set: { email: old.email } });
        if (err && err.code === 11000) return res.status(400).json({ error: 'That username is taken. Try another one.', field: 'username' });
        throw err;
      }
      await users.deleteOne({ _id: oldName });
      await db.collection('scores').updateMany({ username: oldName }, { $set: { username: newName } });
    } else {
      const all = global.localUsers || {};
      if (!all[oldName]) return res.status(404).json({ error: 'Account not found. Please sign in again.' });
      if (all[newName]) return res.status(400).json({ error: 'That username is taken. Try another one.', field: 'username' });
      all[newName] = all[oldName];
      delete all[oldName];
    }
    Object.keys(globalScores).forEach(m => {
      if (globalScores[m] && globalScores[m].username === oldName) globalScores[m].username = newName;
    });
    res.json({ token: sign(newName), username: newName });
  } catch (e) {
    console.error('Rename error:', e);
    res.status(500).json({ error: 'Could not change your username. Please try again.' });
  }
});

// Permanently delete the logged-in user's account (required by the App Store).
// The password is re-checked so a stolen/left-open session can't wipe an account.
app.delete('/api/auth/account', async (req, res) => {
  try {
    const authUser = getOptionalUser(req);
    if (!authUser) return res.status(401).json({ error: 'Please log in first' });
    const body = req.body || {};
    const password = body.password;
    const username = authUser.username;
    // Accounts made with Google/Apple have no password: they confirm by typing their username
    const confirmOk = (user) => user && !user.passwordHash
      ? (typeof body.confirm === 'string' && body.confirm.trim().toLowerCase() === username)
      : null;

    if (isDatabaseConfigured()) {
      const { db } = await connectToDatabase();
      const users = db.collection('users');
      const user = await users.findOne({ _id: username });
      if (!user) return res.status(404).json({ error: 'Account not found' });
      const c = confirmOk(user);
      if (c === false) return res.status(400).json({ error: 'Type your username exactly to confirm.' });
      if (c === null && (typeof password !== 'string' || !password || !(await bcrypt.compare(password, user.passwordHash)))) {
        return res.status(400).json({ error: 'Incorrect password' });
      }
      await users.deleteOne({ _id: username });
      // Keep global-best scores but drop the deleted player's name from them
      await db.collection('scores').updateMany({ username }, { $set: { username: 'Guest' } });
    } else {
      const user = global.localUsers && global.localUsers[username];
      if (!user) return res.status(404).json({ error: 'Account not found' });
      const c = confirmOk(user);
      if (c === false) return res.status(400).json({ error: 'Type your username exactly to confirm.' });
      if (c === null && (typeof password !== 'string' || !password || !(await bcrypt.compare(password, user.passwordHash)))) {
        return res.status(400).json({ error: 'Incorrect password' });
      }
      delete global.localUsers[username];
    }
    Object.keys(globalScores).forEach(mode => {
      if (globalScores[mode] && globalScores[mode].username === username) globalScores[mode].username = 'Guest';
    });
    res.json({ success: true });
  } catch (e) {
    console.error('Delete account error:', e);
    res.status(500).json({ error: 'Could not delete account. Please try again.' });
  }
});

app.get('/api/auth/me', async (req, res) => {
  try {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    if (!token) return res.status(401).json({ error: 'No token provided' });

    jwt.verify(token, JWT_SECRET, async (err, decoded) => {
      if (err || !decoded || typeof decoded.username !== 'string' || decoded.typ) return res.status(401).json({ error: 'Invalid or expired token' });
      
      const cleanUsername = decoded.username;
      if (isDatabaseConfigured()) {
        try {
          const { db } = await connectToDatabase();
          const collection = db.collection('users');
          const user = await collection.findOne({ _id: cleanUsername });
          if (!user) return res.status(404).json({ error: 'User not found' });
          
          return res.json({ username: cleanUsername, bestScores: user.bestScores || { easy: 0, hard: 0, nightmare: 0, free: 0 }, isSupporter: user.isSupporter || false, hasEmail: Boolean(user.email), hasPassword: Boolean(user.passwordHash), google: Boolean(user.googleSub), apple: Boolean(user.appleSub), needsRename: !isUsernameAllowed(cleanUsername) });
        } catch (dbErr) {
          return res.status(500).json({ error: dbErr.message });
        }
      } else {
        if (!global.localUsers || !global.localUsers[cleanUsername]) {
          return res.status(404).json({ error: 'User not found' });
        }
        const user = global.localUsers[cleanUsername];
        return res.json({ username: cleanUsername, bestScores: user.bestScores || { easy: 0, hard: 0, nightmare: 0, free: 0 }, isSupporter: user.isSupporter || false, hasEmail: Boolean(user.email), hasPassword: Boolean(user.passwordHash), google: Boolean(user.googleSub), apple: Boolean(user.appleSub), needsRename: !isUsernameAllowed(cleanUsername) });
      }
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Supporter Badge Test Helper (allows logged in players to toggle test supporter status)
app.post('/api/auth/dev-supporter', async (req, res) => {
  // Testing helper only: never lets players give themselves the badge on the live site
  if (IS_PRODUCTION && !isAdminRequest(req)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  try {
    const authUser = getOptionalUser(req);
    if (!authUser) {
      return res.status(401).json({ error: 'You must be logged in to test supporter status' });
    }
    const username = authUser.username;
    if (isDatabaseConfigured()) {
      const { db } = await connectToDatabase();
      const collection = db.collection('users');
      const user = await collection.findOne({ _id: username });
      const newStatus = !(user && user.isSupporter);
      await collection.updateOne(
        { _id: username },
        { $set: { isSupporter: newStatus } },
        { upsert: true }
      );
      return res.json({ success: true, isSupporter: newStatus, username });
    } else {
      if (!global.localUsers) global.localUsers = {};
      if (!global.localUsers[username]) global.localUsers[username] = { bestScores: {} };
      global.localUsers[username].isSupporter = !global.localUsers[username].isSupporter;
      return res.json({ success: true, isSupporter: global.localUsers[username].isSupporter, username });
    }
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Creator Support Checkout Session (Lemon Squeezy as primary with Stripe fallback)
app.post('/api/create-checkout-session', async (req, res) => {
  try {
    const authUser = getOptionalUser(req);
    if (!authUser) {
      return res.status(401).json({ error: 'You must be logged in to support the creator' });
    }

    // Determine amount in cents (default $2.99 = 299 cents)
    let amountInCents = 299;
    if (req.body && req.body.amount !== undefined) {
      const parsed = parseFloat(req.body.amount);
      if (isNaN(parsed) || parsed < 1.0) {
        return res.status(400).json({ error: 'Minimum support amount is $1.00 USD' });
      }
      if (parsed > 1000.0) {
        return res.status(400).json({ error: 'Maximum support amount is $1,000.00 USD' });
      }
      amountInCents = Math.round(parsed * 100);
    } else if (req.body && req.body.amountInCents !== undefined) {
      const parsed = parseInt(req.body.amountInCents, 10);
      if (isNaN(parsed) || parsed < 100) {
        return res.status(400).json({ error: 'Minimum support amount is $1.00 USD' });
      }
      if (parsed > 100000) {
        return res.status(400).json({ error: 'Maximum support amount is $1,000.00 USD' });
      }
      amountInCents = parsed;
    }

    const formattedAmount = (amountInCents / 100).toFixed(2);
    const baseUrl = getBaseUrl(req);

    // 1. Check Lemon Squeezy first (preferred provider)
    if (isLemonSqueezyConfigured()) {
      const apiKey = getLemonSqueezyApiKey();
      const storeId = getLemonSqueezyStoreId();
      const variantId = getLemonSqueezyVariantId();

      // Handle subunit pricing for Lemon Squeezy (cents for USD/EUR, paise for INR)
      // If store is in INR and amount is under 50 (e.g. $2.99), convert to INR paise (>= 10000 paise / ₹100 min)
      let customPriceUnit = amountInCents;
      let displayDesc = `A contribution of $${formattedAmount} USD to support LoopShot game development.`;
      if (amountInCents < 5000) {
        const inrEquivalent = Math.max(100, Math.round((amountInCents / 100) * 85));
        customPriceUnit = inrEquivalent * 100;
        displayDesc = `A contribution of ₹${inrEquivalent} (~$${formattedAmount} USD) to support LoopShot game development.`;
      }

      const lsPayload = {
        data: {
          type: 'checkouts',
          attributes: {
            custom_price: customPriceUnit,
            product_options: {
              name: 'Support LoopShot Creator',
              description: displayDesc,
              redirect_url: `${baseUrl}/?payment=success&amt=${formattedAmount}`
            },
            checkout_data: {
              custom: {
                user_id: authUser.username
              }
            }
          },
          relationships: {
            store: {
              data: {
                type: 'stores',
                id: storeId.toString()
              }
            },
            variant: {
              data: {
                type: 'variants',
                id: variantId.toString()
              }
            }
          }
        }
      };

      const lsResponse = await fetch('https://api.lemonsqueezy.com/v1/checkouts', {
        method: 'POST',
        headers: {
          'Accept': 'application/vnd.api+json',
          'Content-Type': 'application/vnd.api+json',
          'Authorization': `Bearer ${apiKey}`
        },
        body: JSON.stringify(lsPayload)
      });

      const lsData = await lsResponse.json();

      if (!lsResponse.ok) {
        console.error('Lemon Squeezy API Error:', lsData);
        const errMsg = (lsData.errors && lsData.errors[0] && lsData.errors[0].detail) ||
                       lsData.message ||
                       'Failed to generate Lemon Squeezy checkout';
        return res.status(lsResponse.status).json({ error: errMsg });
      }

      const checkoutUrl = lsData.data && lsData.data.attributes && lsData.data.attributes.url;
      if (!checkoutUrl) {
        return res.status(500).json({ error: 'No checkout URL returned from Lemon Squeezy' });
      }

      return res.json({ url: checkoutUrl, amount: formattedAmount, provider: 'lemonsqueezy' });
    }

    // 2. Stripe Fallback if configured
    const stripeClient = getStripeClient();
    if (stripeClient) {
      const session = await stripeClient.checkout.sessions.create({
        line_items: [
          {
            price_data: {
              currency: 'usd',
              product_data: {
                name: 'Support LoopShot Creator',
                description: `A donation of $${formattedAmount} USD to support the development of LoopShot.`,
              },
              unit_amount: amountInCents,
            },
            quantity: 1,
          },
        ],
        mode: 'payment',
        success_url: `${baseUrl}/?payment=success&amt=${formattedAmount}`,
        cancel_url: `${baseUrl}/?payment=cancelled`,
        metadata: {
          userId: authUser.username,
          amountInCents: amountInCents.toString(),
        },
      });

      return res.json({ url: session.url, amount: formattedAmount, provider: 'stripe' });
    }

    // 3. Neither configured
    return res.status(503).json({
      error: 'Lemon Squeezy payments are not configured yet. Please configure LEMONSQUEEZY_API_KEY, LEMONSQUEEZY_STORE_ID, and LEMONSQUEEZY_VARIANT_ID in Vercel settings.',
      provider: 'none'
    });
  } catch (e) {
    console.error('Checkout Session Error:', e);
    res.status(500).json({ error: e.message });
  }
});

// Unified Webhook Handler (supports both Lemon Squeezy and Stripe)
const handleUnifiedWebhook = async (req, res) => {
  const lemonSignature = req.headers['x-signature'];
  const stripeSignature = req.headers['stripe-signature'];

  // Helper to mark supporter in DB
  const grantSupporter = async (userId) => {
    if (!userId) return;
    if (isDatabaseConfigured()) {
      try {
        const { db } = await connectToDatabase();
        await db.collection('users').updateOne(
          { _id: userId },
          { $set: { isSupporter: true } }
        );
      } catch (dbErr) {
        console.error('Failed to update supporter in MongoDB:', dbErr.message);
      }
    } else {
      if (global.localUsers && global.localUsers[userId]) {
        global.localUsers[userId].isSupporter = true;
      }
    }
  };

  // Case 1: Lemon Squeezy Webhook
  if (lemonSignature) {
    const rawBodyBuffer = Buffer.isBuffer(req.body)
      ? req.body
      : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body), 'utf8');

    const lemonSecret = getLemonSqueezyWebhookSecret();
    if (!lemonSecret && IS_PRODUCTION) {
      return res.status(503).send('Webhook secret not configured');
    }
    if (lemonSecret) {
      try {
        const hmac = crypto.createHmac('sha256', lemonSecret);
        const digest = Buffer.from(hmac.update(rawBodyBuffer).digest('hex'), 'utf8');
        const sigBuffer = Buffer.from(lemonSignature, 'utf8');

        if (digest.length !== sigBuffer.length || !crypto.timingSafeEqual(digest, sigBuffer)) {
          console.warn('Lemon Squeezy signature mismatch');
          return res.status(401).send('Invalid signature');
        }
      } catch (err) {
        console.error('Lemon Squeezy signature verification error:', err);
        return res.status(400).send('Webhook signature verification error');
      }
    }

    try {
      const payload = JSON.parse(rawBodyBuffer.toString('utf8'));
      const eventName = payload.meta && payload.meta.event_name;
      
      if (eventName === 'order_created') {
        const userId =
          (payload.meta && payload.meta.custom_data && payload.meta.custom_data.user_id) ||
          (payload.data && payload.data.attributes && payload.data.attributes.checkout_data &&
           payload.data.attributes.checkout_data.custom && payload.data.attributes.checkout_data.custom.user_id);
        
        if (userId) {
          await grantSupporter(userId);
        }
      }
      return res.json({ received: true, provider: 'lemonsqueezy' });
    } catch (parseErr) {
      console.error('Lemon Squeezy webhook parse error:', parseErr);
      return res.status(400).send('Malformed JSON');
    }
  }

  // Case 2: Stripe Webhook
  if (stripeSignature) {
    const webhookSecret = getStripeWebhookSecret();
    const stripeClient = getStripeClient();
    let event;

    try {
      if (webhookSecret && stripeSignature && stripeClient) {
        event = stripeClient.webhooks.constructEvent(req.body, stripeSignature, webhookSecret);
      } else if (IS_PRODUCTION) {
        // Unsigned events could grant the supporter badge for free
        return res.status(503).send('Stripe webhook secret not configured');
      } else {
        event = Buffer.isBuffer(req.body)
          ? JSON.parse(req.body.toString('utf8'))
          : (typeof req.body === 'string' ? JSON.parse(req.body) : req.body);
      }
    } catch (err) {
      console.error(`Stripe webhook error: ${err.message}`);
      return res.status(400).send(`Webhook Error: ${err.message}`);
    }

    if (event && event.type === 'checkout.session.completed') {
      const session = event.data && event.data.object;
      const userId = session && session.metadata && session.metadata.userId;
      if (userId) {
        await grantSupporter(userId);
      }
    }

    return res.json({ received: true, provider: 'stripe' });
  }

  // Case 3: Raw JSON event fallback, local development only
  if (IS_PRODUCTION) {
    return res.status(400).send('Missing webhook signature');
  }
  try {
    const parsed = Buffer.isBuffer(req.body)
      ? JSON.parse(req.body.toString('utf8'))
      : (typeof req.body === 'string' ? JSON.parse(req.body) : req.body);
    
    if (parsed && parsed.meta && parsed.meta.event_name === 'order_created') {
      const userId =
        (parsed.meta.custom_data && parsed.meta.custom_data.user_id) ||
        (parsed.data && parsed.data.attributes && parsed.data.attributes.checkout_data &&
         parsed.data.attributes.checkout_data.custom && parsed.data.attributes.checkout_data.custom.user_id);
      if (userId) await grantSupporter(userId);
      return res.json({ received: true, provider: 'lemonsqueezy_unsigned' });
    }
  } catch (e) {
    // ignore
  }

  res.json({ received: true });
};

app.post('/api/webhook', handleUnifiedWebhook);
app.post('/api/lemonsqueezy/webhook', handleUnifiedWebhook);

// Comprehensive Status and Health Check API
const handleHealthCheck = async (req, res) => {
  const uri = getMongoUri();
  const configured = Boolean(uri);

  let dbStatus = {
    configured,
    connected: false,
    mode: configured ? 'mongodb' : 'in-memory-fallback',
    databaseName: null,
    latencyMs: null,
    error: null
  };

  if (configured) {
    const start = Date.now();
    try {
      const { db } = await connectToDatabase();
      const ping = await db.command({ ping: 1 });
      const latencyMs = Date.now() - start;
      dbStatus.connected = Boolean(ping && (ping.ok === 1 || ping.ok === true));
      dbStatus.databaseName = db.databaseName;
      dbStatus.latencyMs = latencyMs;
    } catch (err) {
      dbStatus.connected = false;
      dbStatus.error = err.message;
    }
  }

  // Safe environment audit (booleans only - no secret exposure)
  const envStatus = {
    hasMongoUri: Boolean(process.env.MONGODB_URI),
    hasMongoUrl: Boolean(process.env.MONGODB_URL),
    hasStorageUrl: Boolean(process.env.STORAGE_URL),
    hasDatabaseUrl: Boolean(process.env.DATABASE_URL),
    hasCustomMongoDb: Boolean(process.env.MONGODB_DATABASE),
    hasStripeKey: Boolean(getStripeKey()),
    hasStripeWebhookSecret: Boolean(getStripeWebhookSecret()),
    hasLemonApiKey: Boolean(getLemonSqueezyApiKey()),
    hasLemonStoreId: Boolean(getLemonSqueezyStoreId()),
    hasLemonVariantId: Boolean(getLemonSqueezyVariantId()),
    hasLemonWebhookSecret: Boolean(getLemonSqueezyWebhookSecret()),
    isLemonConfigured: isLemonSqueezyConfigured(),
    hasJwtSecret: Boolean(process.env.JWT_SECRET)
  };

  res.json({
    status: (dbStatus.connected || !configured) ? 'ok' : 'database_error',
    game: 'LoopShot',
    timestamp: new Date().toISOString(),
    database: dbStatus,
    environment: envStatus
  });
};

app.get('/api/status', handleHealthCheck);
app.get('/api/health', handleHealthCheck);

// ===== Direct UPI + Ko-fi support (no gateway, no platform fee) =====
// The payee name shown in the UPI link is a public display name, never the
// account holder's legal name.
function getUpiConfig() {
  const id = (process.env.UPI_ID || 'yashasmahale@okicici').trim();
  const name = (process.env.UPI_DISPLAY_NAME || 'LoopShot').trim();
  return { id, name };
}

function getKofiUsername() {
  return (process.env.KOFI_USERNAME || '').trim().replace(/^@/, '');
}

function maskUpiId(id) {
  const [handle, bank] = id.split('@');
  if (!handle || !bank) return '';
  const visible = handle.slice(0, 2);
  return `${visible}${'•'.repeat(Math.max(3, handle.length - 2))}@${bank}`;
}

function parseInrAmount(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1 || n > 100000) return NaN;
  return Math.round(n * 100) / 100;
}

function buildUpiLink(amount) {
  const { id, name } = getUpiConfig();
  // Encode values but keep '@' literal; some UPI apps reject '%40' in the VPA
  const enc = (v) => encodeURIComponent(v).replace(/%40/g, '@');
  const parts = [`pa=${enc(id)}`, `pn=${enc(name)}`];
  if (amount) parts.push(`am=${amount.toFixed(2)}`);
  parts.push('cu=INR', `tn=${enc('LoopShot support')}`);
  return `upi://pay?${parts.join('&')}`;
}

app.get('/api/support/config', (req, res) => {
  const { id } = getUpiConfig();
  const kofi = getKofiUsername();
  res.json({
    upi: id ? { enabled: true, maskedId: maskUpiId(id), displayName: getUpiConfig().name } : { enabled: false },
    kofi: kofi ? { enabled: true, url: `https://ko-fi.com/${encodeURIComponent(kofi)}` } : { enabled: false },
    card: { enabled: isLemonSqueezyConfigured() || Boolean(getStripeKey()) }
  });
});

// Returns the UPI deep link for the mobile "open app" button
app.get('/api/support/upi-link', (req, res) => {
  const amount = parseInrAmount(req.query.amount);
  if (Number.isNaN(amount)) return res.status(400).json({ error: 'Amount must be between ₹1 and ₹1,00,000' });
  res.json({ link: buildUpiLink(amount) });
});

// Returns a clean QR (SVG) without the account holder's name or photo
app.get('/api/support/upi-qr.svg', async (req, res) => {
  const amount = parseInrAmount(req.query.amount);
  if (Number.isNaN(amount)) return res.status(400).send('Invalid amount');
  try {
    const QRCode = require('qrcode');
    const svg = await QRCode.toString(buildUpiLink(amount), {
      type: 'svg',
      errorCorrectionLevel: 'M',
      margin: 1,
      color: { dark: '#16121f', light: '#ffffff' }
    });
    res.set('Content-Type', 'image/svg+xml');
    res.set('Cache-Control', 'public, max-age=3600');
    res.send(svg);
  } catch (err) {
    res.status(500).send('QR generation failed');
  }
});

// Export the app for Vercel serverless function execution
module.exports = app;

// Listen locally if run directly
if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => {
    console.log(`LoopShot local server listening on port ${PORT}`);
    console.log(`Open http://localhost:${PORT} in your browser`);
  });
}
