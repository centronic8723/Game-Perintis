'use strict';
/* Merintis: server akun + simpanan.
   Menyajikan game (folder public) dan API di /api. Database: PostgreSQL (DATABASE_URL). */
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');

const PORT = process.env.PORT || 3000;
const DATABASE_URL = process.env.DATABASE_URL;
const ADMIN_KEY = process.env.ADMIN_KEY || '';
let JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  JWT_SECRET = crypto.randomBytes(32).toString('hex');
  console.warn('[PERINGATAN] JWT_SECRET belum diisi. Semua pemain harus login ulang tiap server restart.');
}
if (!DATABASE_URL) {
  console.error('[GAGAL] DATABASE_URL belum diisi. Tambahkan variabel DATABASE_URL = ${{Postgres.DATABASE_URL}} di Railway.');
  process.exit(1);
}

/* Jaringan internal Railway tidak pakai SSL; alamat publik pakai. */
const internal = /railway\.internal|localhost|127\.0\.0\.1|\/var\/run|host=\//.test(DATABASE_URL);
const pool = new Pool({ connectionString: DATABASE_URL, ssl: internal ? false : { rejectUnauthorized: false }, max: 8 });

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS players (
      id SERIAL PRIMARY KEY,
      username TEXT NOT NULL,
      uname TEXT NOT NULL UNIQUE,
      pass_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      last_seen TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS saves (
      player_id INTEGER PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
      data TEXT NOT NULL,
      rev INTEGER NOT NULL DEFAULT 1,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE saves ADD COLUMN IF NOT EXISTS rev INTEGER NOT NULL DEFAULT 1;`);
}

/* Pembatas sederhana di memori: maksimal `max` permintaan per `windowMs` untuk tiap kunci. */
function limiter(max, windowMs, keyFn) {
  const hits = new Map();
  setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.reset < now) hits.delete(k); }, 60000).unref();
  return (req, res, next) => {
    const key = keyFn(req), now = Date.now();
    let h = hits.get(key);
    if (!h || h.reset < now) { h = { n: 0, reset: now + windowMs }; hits.set(key, h); }
    if (++h.n > max) return res.status(429).json({ error: 'Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.' });
    next();
  };
}

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '100kb' }));

const USER_RE = /^[a-zA-Z0-9_]{3,16}$/;
const sign = p => jwt.sign({ id: p.id, u: p.username }, JWT_SECRET, { expiresIn: '90d' });
function validCreds(b) {
  if (!b || typeof b.username !== 'string' || typeof b.password !== 'string') return 'Isi username dan password.';
  if (!USER_RE.test(b.username)) return 'Username 3-16 karakter, hanya huruf, angka, dan garis bawah.';
  if (b.password.length < 6 || b.password.length > 72) return 'Password minimal 6 karakter.';
  return null;
}
function auth(req, res, next) {
  const h = req.headers.authorization || '';
  const t = h.startsWith('Bearer ') ? h.slice(7) : '';
  try { const p = jwt.verify(t, JWT_SECRET); req.pid = p.id; req.uname = p.u; next(); }
  catch (e) { res.status(401).json({ error: 'Sesi habis. Silakan masuk lagi.' }); }
}
const wrap = fn => (req, res) => fn(req, res).catch(e => { console.error(e); res.status(500).json({ error: 'Server bermasalah. Coba lagi sebentar.' }); });

const authLimit = limiter(20, 10 * 60 * 1000, req => 'a:' + req.ip);
const saveLimit = limiter(90, 60 * 1000, req => 's:' + req.pid);

app.post('/api/daftar', authLimit, wrap(async (req, res) => {
  const err = validCreds(req.body); if (err) return res.status(400).json({ error: err });
  const { username, password } = req.body;
  const hash = await bcrypt.hash(password, 10);
  try {
    const r = await pool.query('INSERT INTO players(username, uname, pass_hash) VALUES($1,$2,$3) RETURNING id, username', [username, username.toLowerCase(), hash]);
    res.json({ token: sign(r.rows[0]), username: r.rows[0].username });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'Username itu sudah dipakai. Pilih yang lain.' });
    throw e;
  }
}));

app.post('/api/masuk', authLimit, wrap(async (req, res) => {
  const err = validCreds(req.body); if (err) return res.status(400).json({ error: err });
  const { username, password } = req.body;
  const r = await pool.query('SELECT id, username, pass_hash FROM players WHERE uname=$1', [username.toLowerCase()]);
  const p = r.rows[0];
  if (!p || !(await bcrypt.compare(password, p.pass_hash))) return res.status(401).json({ error: 'Username atau password salah.' });
  pool.query('UPDATE players SET last_seen=now() WHERE id=$1', [p.id]).catch(() => {});
  res.json({ token: sign(p), username: p.username });
}));

app.get('/api/simpan', auth, wrap(async (req, res) => {
  const r = await pool.query('SELECT data, rev FROM saves WHERE player_id=$1', [req.pid]);
  res.json(r.rows[0] ? { json: r.rows[0].data, rev: r.rows[0].rev } : { json: null, rev: 0 });
}));

app.put('/api/simpan', auth, saveLimit, wrap(async (req, res) => {
  const j = req.body && req.body.json;
  if (typeof j !== 'string' || j.length > 60000) return res.status(400).json({ error: 'Data simpanan tidak valid.' });
  try { const g = JSON.parse(j); if (!g || g.v !== 1) throw 0; } catch (e) { return res.status(400).json({ error: 'Data simpanan tidak valid.' }); }
  /* rev = nomor versi simpanan yang dipegang perangkat ini. Kalau server sudah lebih maju
     (akun dimainkan di perangkat lain), tolak dengan 409 supaya progres tidak saling menimpa. */
  const rev = Number.isInteger(req.body.rev) ? req.body.rev : -1;
  const up = await pool.query('UPDATE saves SET data=$2, rev=rev+1, updated_at=now() WHERE player_id=$1 AND rev=$3 RETURNING rev', [req.pid, j, rev]);
  if (up.rowCount) return res.json({ ok: true, rev: up.rows[0].rev });
  if (rev === 0) {
    const ins = await pool.query(
      `INSERT INTO saves(player_id, data, rev) SELECT id, $2, 1 FROM players WHERE id=$1
       ON CONFLICT (player_id) DO NOTHING RETURNING rev`, [req.pid, j]);
    if (ins.rowCount) return res.json({ ok: true, rev: 1 });
  }
  const cur = await pool.query('SELECT s.rev FROM players p LEFT JOIN saves s ON s.player_id=p.id WHERE p.id=$1', [req.pid]);
  if (!cur.rowCount) return res.status(401).json({ error: 'Akun tidak ditemukan. Silakan masuk lagi.' });
  res.status(409).json({ error: 'Akun ini baru dimainkan di perangkat lain.', rev: cur.rows[0].rev || 0 });
}));

app.delete('/api/simpan', auth, wrap(async (req, res) => {
  await pool.query('DELETE FROM saves WHERE player_id=$1', [req.pid]);
  res.json({ ok: true });
}));

/* Admin: ganti password pemain yang lupa. Butuh header x-admin-key = ADMIN_KEY. */
const adminLimit = limiter(10, 10 * 60 * 1000, req => 'adm:' + req.ip);
function admin(req, res, next) {
  const k = String(req.headers['x-admin-key'] || '');
  if (!ADMIN_KEY || k.length !== ADMIN_KEY.length || !crypto.timingSafeEqual(Buffer.from(k), Buffer.from(ADMIN_KEY))) return res.status(403).json({ error: 'Ditolak.' });
  next();
}
app.post('/api/admin/reset', adminLimit, admin, wrap(async (req, res) => {
  const err = validCreds(req.body); if (err) return res.status(400).json({ error: err });
  const hash = await bcrypt.hash(req.body.password, 10);
  const r = await pool.query('UPDATE players SET pass_hash=$2 WHERE uname=$1', [req.body.username.toLowerCase(), hash]);
  res.json({ ok: r.rowCount > 0, pesan: r.rowCount ? 'Password diganti.' : 'Username tidak ditemukan.' });
}));
app.get('/api/admin/pemain', adminLimit, admin, wrap(async (req, res) => {
  const r = await pool.query(`SELECT p.username, p.created_at, p.last_seen, s.updated_at AS simpanan_terakhir
    FROM players p LEFT JOIN saves s ON s.player_id=p.id ORDER BY p.last_seen DESC LIMIT 500`);
  res.json({ jumlah: r.rowCount, pemain: r.rows });
}));

app.get('/healthz', (req, res) => res.json({ ok: true }));
app.use('/api', (req, res) => res.status(404).json({ error: 'Tidak ditemukan.' }));

/* Game + mesin 3D disajikan dari server ini sendiri. */
app.get('/three.min.js', (req, res) => res.sendFile(path.join(__dirname, 'node_modules', 'three', 'build', 'three.min.js'), { maxAge: '30d' }));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: 0, etag: true }));

initDb().then(() => app.listen(PORT, '0.0.0.0', () => console.log('Merintis jalan di port ' + PORT)))
  .catch(e => { console.error('[GAGAL] Tidak bisa menyiapkan database:', e.message); process.exit(1); });
