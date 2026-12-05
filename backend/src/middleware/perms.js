// Permisos por usuario, encima del rol: qué módulos ve o edita y qué clientes/proveedores puede ver.
// Dueño y administrador nunca se limitan. permissions NULL = sin límites (manda solo el rol).
const { query } = require('../db');
const { AppError } = require('../lib/accounting');

const MODULES = ['resumen', 'ventas', 'gastos', 'contactos', 'bancos', 'nomina', 'contabilidad', 'impuestos'];
const FULL = Object.fromEntries(MODULES.map((m) => [m, 'edit']));

// Normaliza lo que se guarda: módulos válidos y el alcance de contactos
function normalize(p) {
  if (!p) return null;
  const modules = {};
  for (const m of MODULES) modules[m] = ['none', 'view', 'edit'].includes(p.modules?.[m]) ? p.modules[m] : 'edit';
  return { modules, all_customers: p.all_customers !== false, all_suppliers: p.all_suppliers !== false };
}

// Se llama después de requireAuth: deja en req.perms los permisos efectivos y en req.allowedContacts
// la lista de contactos visibles (null = todos)
async function loadPerms(req, res, next) {
  const unrestricted = ['owner', 'admin'].includes(req.role);
  let p = null;
  if (!unrestricted) {
    const { rows: [m] } = await query('SELECT permissions FROM memberships WHERE user_id=$1 AND company_id=$2', [req.user.id, req.cid]);
    p = normalize(m?.permissions);
  }
  req.perms = p || { modules: { ...FULL }, all_customers: true, all_suppliers: true };
  req.allowedContacts = null;
  if (p && (!p.all_customers || !p.all_suppliers)) {
    const { rows } = await query(
      `SELECT c.id FROM contacts c
        WHERE c.company_id=$1 AND (
          c.id IN (SELECT contact_id FROM membership_contacts WHERE company_id=$1 AND user_id=$2)
          OR ($3 AND c.kind IN ('customer','both')) OR ($4 AND c.kind IN ('supplier','both')))`,
      [req.cid, req.user.id, p.all_customers, p.all_suppliers]);
    req.allowedContacts = rows.map((r) => r.id);
  }
  next();
}

const level = (req, mod) => req.perms?.modules?.[mod] || 'edit';

// Módulo requerido para una ruta: 'none' bloquea todo; 'view' solo deja consultar
const mod = (name, opts = {}) => (req, res, next) => {
  const l = level(req, name);
  const reading = req.method === 'GET';
  if (l === 'edit' || (l === 'view' && reading)) return next();
  if (reading && opts.readIf?.(req)) return next();
  res.status(403).json({ error: l === 'none' ? 'No tienes acceso a este módulo' : 'Solo tienes permiso para consultar este módulo' });
};

// Filtro SQL para una columna de contacto (los documentos sin contacto, p. ej. consumidor final, siempre se ven)
function contactScope(req, col, vals) {
  if (!req.allowedContacts) return 'TRUE';
  vals.push(req.allowedContacts);
  return `(${col} IS NULL OR ${col} = ANY($${vals.length}::int[]))`;
}

function canSeeContact(req, id) {
  return !id || !req.allowedContacts || req.allowedContacts.includes(Number(id));
}
function assertContact(req, id) {
  if (!canSeeContact(req, id)) throw new AppError(403, 'No tienes acceso a ese cliente o proveedor');
}

// router.param: el documento :id debe ser de un contacto visible para el usuario
const guardDoc = (table) => async (req, res, next, id) => {
  if (!req.allowedContacts || !/^\d+$/.test(String(id))) return next();
  const { rows: [r] } = await query(`SELECT contact_id FROM ${table} WHERE id=$1 AND company_id=$2`, [id, req.cid]);
  if (r && !canSeeContact(req, r.contact_id)) return res.status(403).json({ error: 'No tienes acceso a ese cliente o proveedor' });
  next();
};

module.exports = { MODULES, normalize, loadPerms, mod, level, contactScope, canSeeContact, assertContact, guardDoc };
