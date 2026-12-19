process.env.TZ = 'America/Santo_Domingo'; // fechas locales del servidor en hora de RD (el servidor está en UTC)
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const rateLimit = require('express-rate-limit');
const { requireAuth } = require('./middleware/auth');
const { loadPerms, mod, level } = require('./middleware/perms');
const { migrate } = require('./db/migrate');

const app = express();
// Confía en los proxies de la red privada (Caddy propio y, en servidor compartido, el Caddy
// de la otra app): así req.ip es el cliente real y el límite de intentos de login es por usuario.
app.set('trust proxy', 'loopback, linklocal, uniquelocal');
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(cors({ origin: process.env.CORS_ORIGIN?.split(',') || true }));
app.use(express.json({ limit: '2mb' }));
app.use(morgan('dev'));

app.get('/api/health', (req, res) => res.json({ ok: true }));
// Freno a fuerza bruta solo en login/registro y contando solo intentos fallidos: /auth/me se llama en
// cada carga de página y no debe bloquear a quien navega o recarga mucho (p. ej. desde el teléfono).
const authLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, skipSuccessfulRequests: true, message: { error: 'Demasiados intentos. Espera unos minutos.' } });
app.use(['/api/auth/login', '/api/auth/register', '/api/auth/reset', '/api/auth/password'], authLimit);
app.use('/api/auth', require('./routes/auth'));

const api = express.Router();
api.use(requireAuth, loadPerms);
// Listas de apoyo que necesitan los formularios de otros módulos (siempre filtradas por permisos)
const anyEdit = (req) => ['ventas', 'gastos', 'nomina'].some((m) => level(req, m) === 'edit');
api.use('/company', require('./routes/company'));
api.use('/contacts', mod('contactos', { readIf: (req) => req.path === '/' }));
api.use('/products', mod('ventas', { readIf: () => true }));
api.use('/', require('./routes/catalog'));
api.use('/contacts', require('./routes/statements'));
api.use('/recurring', mod('ventas'), require('./routes/recurring'));
api.use('/invoices', mod('ventas'), require('./routes/invoices'));
api.use('/expenses', mod('gastos'), require('./routes/expenses'));
api.use('/budgets', mod('gastos'), require('./routes/budgets'));
api.use('/banks', mod('bancos', { readIf: (req) => req.path === '/' && anyEdit(req) }), require('./routes/banks'));
api.use('/payroll', mod('nomina'), require('./routes/payroll'));
api.use('/accounting', mod('contabilidad', { readIf: (req) => req.path === '/accounts' }), require('./routes/accounting'));
api.use('/reports', (req, res, next) => {
  const name = /^\/(dgii|itbis)/.test(req.path) ? 'impuestos' : /^\/(dashboard|forecast)/.test(req.path) ? 'resumen' : 'contabilidad';
  // cuentas por cobrar/pagar: también para quien maneja ventas o gastos
  const agingOk = (r) => (r.path === '/aging/receivable' && level(r, 'ventas') !== 'none') || (r.path === '/aging/payable' && level(r, 'gastos') !== 'none');
  return mod(name, { readIf: agingOk })(req, res, next);
}, require('./routes/reports'));
app.use('/api', api);

app.use((err, req, res, next) => {
  const status = err.status || (err.code === '22P02' ? 400 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Error interno del servidor' : err.message });
});

const PORT = process.env.PORT || 4100;
migrate()
  .then(() => app.listen(PORT, () => {
    console.log(`Tecnossync Ledger API en :${PORT}`);
    if (process.env.RECURRING !== 'off') require('./lib/recurring').startScheduler();
  }))
  .catch((e) => { console.error('No se pudo migrar la base de datos', e); process.exit(1); });
