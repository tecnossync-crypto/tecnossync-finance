const router = require('express').Router();
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { query, tx } = require('../db');
const { allow } = require('../middleware/auth');
const { normalize } = require('../middleware/perms');
const { upload, resolveFile, relPath } = require('../lib/upload');

const FIELDS = ['name', 'trade_name', 'is_formal', 'rnc', 'charges_itbis', 'itbis_rate', 'address', 'phone', 'email',
  'website', 'currency', 'invoice_prefix', 'next_invoice_no', 'quote_prefix', 'next_quote_no', 'invoice_footer', 'accent_color', 'payment_instructions', 'usd_rate'];

router.put('/', allow('admin'), async (req, res) => {
  const sets = []; const vals = [];
  for (const f of FIELDS) if (f in req.body) { vals.push(req.body[f] === '' ? null : req.body[f]); sets.push(`${f}=$${vals.length}`); }
  if (!sets.length) return res.json({ ok: true });
  vals.push(req.cid);
  const { rows: [co] } = await query(`UPDATE companies SET ${sets.join(',')} WHERE id=$${vals.length} RETURNING *`, vals);
  res.json(co);
});

router.post('/logo', allow('admin'), upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Archivo no válido' });
  await query('UPDATE companies SET logo_path=$1 WHERE id=$2', [relPath(req.cid, req.file), req.cid]);
  res.json({ ok: true });
});

router.get('/logo', async (req, res) => {
  const file = resolveFile(req.cid, req.company.logo_path);
  if (!file) return res.status(404).end();
  res.sendFile(file);
});

// --- Secuencias NCF ---
router.get('/ncf', async (req, res) => {
  const { rows } = await query('SELECT * FROM ncf_sequences WHERE company_id=$1 ORDER BY ncf_type', [req.cid]);
  res.json(rows);
});

router.post('/ncf', allow('admin'), async (req, res) => {
  const { ncf_type, next_no, end_no, expires_at, active = true } = req.body;
  if (!/^[BE]\d{2}$/.test(ncf_type || '')) return res.status(400).json({ error: 'Tipo de NCF inválido (ej. B01, B02, E31)' });
  const { rows: [s] } = await query(
    `INSERT INTO ncf_sequences (company_id, ncf_type, next_no, end_no, expires_at, active) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (company_id, ncf_type) DO UPDATE SET next_no=EXCLUDED.next_no, end_no=EXCLUDED.end_no, expires_at=EXCLUDED.expires_at, active=EXCLUDED.active
     RETURNING *`,
    [req.cid, ncf_type, next_no || 1, end_no, expires_at || null, active]
  );
  res.json(s);
});

router.delete('/ncf/:id', allow('admin'), async (req, res) => {
  await query('DELETE FROM ncf_sequences WHERE id=$1 AND company_id=$2', [req.params.id, req.cid]);
  res.json({ ok: true });
});

// --- Usuarios de la empresa ---
router.get('/users', allow('admin'), async (req, res) => {
  const { rows } = await query(
    `SELECT u.id, u.name, u.email, m.role, m.created_at, m.permissions,
            COALESCE((SELECT array_agg(contact_id) FROM membership_contacts mc WHERE mc.company_id=m.company_id AND mc.user_id=u.id), '{}') AS contact_ids
       FROM memberships m JOIN users u ON u.id=m.user_id
      WHERE m.company_id=$1 ORDER BY m.created_at`, [req.cid]
  );
  res.json(rows);
});

// Guarda permisos de módulos y los clientes/proveedores que puede ver (solo de esta empresa)
async function savePermissions(client, cid, userId, permissions, contactIds) {
  const p = normalize(permissions);
  await client.query('UPDATE memberships SET permissions=$3 WHERE user_id=$1 AND company_id=$2', [userId, cid, p]);
  await client.query('DELETE FROM membership_contacts WHERE company_id=$1 AND user_id=$2', [cid, userId]);
  if (p && Array.isArray(contactIds) && contactIds.length) {
    await client.query(
      `INSERT INTO membership_contacts (company_id, user_id, contact_id)
       SELECT $1, $2, id FROM contacts WHERE company_id=$1 AND id = ANY($3::int[])`, [cid, userId, contactIds.map(Number)]);
  }
}

router.put('/users/:id', allow('admin'), async (req, res) => {
  const { role, permissions, contact_ids } = req.body;
  if (Number(req.params.id) === req.user.id) return res.status(400).json({ error: 'No puedes cambiar tus propios permisos' });
  if (role && !['admin', 'accountant', 'operator', 'viewer'].includes(role)) return res.status(400).json({ error: 'Rol inválido' });
  await tx(async (client) => {
    const { rows: [m] } = await client.query('SELECT role FROM memberships WHERE user_id=$1 AND company_id=$2', [req.params.id, req.cid]);
    if (!m) throw Object.assign(new Error('Usuario no encontrado'), { status: 404 });
    if (m.role === 'owner') throw Object.assign(new Error('Los permisos del dueño no se pueden limitar'), { status: 400 });
    if (role) await client.query('UPDATE memberships SET role=$3 WHERE user_id=$1 AND company_id=$2', [req.params.id, req.cid, role]);
    await savePermissions(client, req.cid, req.params.id, permissions, contact_ids);
  });
  res.json({ ok: true });
});

// Agrega un usuario existente (por correo) o lo crea con una contraseña temporal.
router.post('/users', allow('admin'), async (req, res) => {
  const { email, name, password, role } = req.body;
  if (!['admin', 'accountant', 'operator', 'viewer'].includes(role)) return res.status(400).json({ error: 'Rol inválido' });
  let { rows: [user] } = await query('SELECT id FROM users WHERE lower(email)=lower($1)', [email || '']);
  if (!user) {
    if (!name || !password || password.length < 8) return res.status(400).json({ error: 'Usuario nuevo: nombre y contraseña (mín. 8) requeridos' });
    ({ rows: [user] } = await query(
      'INSERT INTO users (email, password_hash, name) VALUES (lower($1),$2,$3) RETURNING id', [email, await bcrypt.hash(password, 10), name]
    ));
  }
  await tx(async (client) => {
    const { rowCount } = await client.query(
      `INSERT INTO memberships (user_id, company_id, role) VALUES ($1,$2,$3)
       ON CONFLICT (user_id, company_id) DO UPDATE SET role=EXCLUDED.role WHERE memberships.role <> 'owner'`,
      [user.id, req.cid, role]
    );
    if (rowCount && req.body.permissions !== undefined) await savePermissions(client, req.cid, user.id, req.body.permissions, req.body.contact_ids);
  });
  res.json({ ok: true });
});

// El dueño o un administrador le pone una contraseña nueva a un usuario de su equipo (cierra sus sesiones).
// Si esa persona también entra a otras empresas donde tú no administras, no se puede: debe cambiarla ella misma.
async function assertCanManagePassword(req, uid) {
  const fail = (status, error) => { throw Object.assign(new Error(error), { status }); };
  if (uid === req.user.id) fail(400, 'Para tu propia contraseña usa "Cambiar mi contraseña"');
  const { rows: [m] } = await query('SELECT role FROM memberships WHERE user_id=$1 AND company_id=$2', [uid, req.cid]);
  if (!m) fail(404, 'Usuario no encontrado');
  if (m.role === 'owner') fail(400, 'No se puede cambiar la contraseña del dueño');
  const { rows: [other] } = await query(
    `SELECT count(*)::int AS n FROM memberships WHERE user_id=$1 AND company_id NOT IN
       (SELECT company_id FROM memberships WHERE user_id=$2 AND role IN ('owner','admin'))`, [uid, req.user.id]);
  if (other.n) fail(403, 'Este usuario también usa otras empresas; debe cambiar su contraseña él mismo');
}

router.put('/users/:id/password', allow('admin'), async (req, res) => {
  const { password } = req.body || {};
  const uid = Number(req.params.id);
  await assertCanManagePassword(req, uid);
  if (!password || password.length < 8) return res.status(400).json({ error: 'La contraseña debe tener al menos 8 caracteres' });
  await query('UPDATE users SET password_hash=$2, password_changed_at=now() WHERE id=$1', [uid, await bcrypt.hash(password, 10)]);
  res.json({ ok: true });
});

// Enlace de un solo uso (24 h) para que la persona elija su contraseña. Anula enlaces anteriores sin usar.
router.post('/users/:id/reset-link', allow('admin'), async (req, res) => {
  const uid = Number(req.params.id);
  await assertCanManagePassword(req, uid);
  const token = crypto.randomBytes(32).toString('base64url');
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  await tx(async (client) => {
    await client.query('DELETE FROM password_resets WHERE user_id=$1 AND used_at IS NULL', [uid]);
    await client.query(`INSERT INTO password_resets (token_hash, user_id, company_id, created_by, expires_at)
                        VALUES ($1,$2,$3,$4, now() + interval '24 hours')`, [hash, uid, req.cid, req.user.id]);
  });
  res.json({ token, hours: 24 });
});

router.delete('/users/:id', allow('admin'), async (req, res) => {
  if (Number(req.params.id) === req.user.id) return res.status(400).json({ error: 'No puedes quitarte a ti mismo' });
  await query(`DELETE FROM memberships WHERE user_id=$1 AND company_id=$2 AND role <> 'owner'`, [req.params.id, req.cid]);
  res.json({ ok: true });
});

module.exports = router;
