// Nómina y distribución de pagos: de una entrada (p. ej. 40,000) se reparte a cada persona por porcentaje
// o monto fijo, se descuenta su impuesto y lo que sobra queda para fondos de la empresa.
// Contabilidad: al aprobar se reconoce el gasto y lo que se debe; al pagar cada línea sale del banco.
const router = require('express').Router();
const { query, tx } = require('../db');
const { allow } = require('../middleware/auth');
const { round, AppError, postEntry, reverseSource } = require('../lib/accounting');

const today = () => new Date().toISOString().slice(0, 10);
const KINDS = ['employee', 'contractor', 'partner', 'other'];
// cuenta del gasto según el tipo de persona (los socios no son gasto: es un retiro de utilidades)
const EXPENSE_KEY = { employee: ['salaries'], contractor: ['professional_fees'], other: ['professional_fees'], partner: ['drawings'] };

async function keyOr(client, cid, keys, fallback) {
  const { rows } = await client.query('SELECT id, system_key FROM accounts WHERE company_id=$1 AND system_key = ANY($2)', [cid, [...keys, fallback]]);
  const hit = keys.map((k) => rows.find((r) => r.system_key === k)).find(Boolean) || rows.find((r) => r.system_key === fallback);
  if (!hit) throw new AppError(500, `Falta la cuenta del sistema "${keys[0]}" en el catálogo`);
  return hit.id;
}

// ---------- Personas (empleados, colaboradores, socios) ----------
const BEN = ['name', 'tax_id', 'kind', 'position', 'bank_info', 'phone', 'email', 'deduction_pct', 'active'];
function cleanBen(b) {
  if (!b.name?.trim()) throw new AppError(400, 'Nombre requerido');
  const pct = Number(b.deduction_pct || 0);
  if (pct < 0 || pct > 100) throw new AppError(400, 'El descuento debe estar entre 0 y 100 %');
  return { ...b, name: b.name.trim(), kind: KINDS.includes(b.kind) ? b.kind : 'employee', deduction_pct: pct, active: b.active !== false };
}

router.get('/beneficiaries', async (req, res) => {
  const { rows } = await query(
    `SELECT b.*,
       COALESCE((SELECT SUM(l.net) FROM distribution_lines l JOIN distributions d ON d.id=l.distribution_id
                  WHERE l.beneficiary_id=b.id AND l.company_id=b.company_id AND l.status='pending' AND d.status IN ('approved','partial')),0) AS pending,
       COALESCE((SELECT SUM(l.net) FROM distribution_lines l WHERE l.beneficiary_id=b.id AND l.company_id=b.company_id AND l.status='paid'
                  AND l.paid_date >= date_trunc('year', CURRENT_DATE)),0) AS paid_year
     FROM beneficiaries b WHERE b.company_id=$1 ORDER BY b.active DESC, b.name`, [req.cid]);
  res.json(rows);
});

router.post('/beneficiaries', allow('operator'), async (req, res) => {
  const b = cleanBen(req.body);
  const { rows: [r] } = await query(
    `INSERT INTO beneficiaries (company_id, ${BEN.join(',')}) VALUES ($1,${BEN.map((_, i) => `$${i + 2}`).join(',')}) RETURNING *`,
    [req.cid, ...BEN.map((f) => b[f] ?? null)]);
  res.json(r);
});

router.put('/beneficiaries/:id', allow('operator'), async (req, res) => {
  const b = cleanBen(req.body);
  const { rows: [r] } = await query(
    `UPDATE beneficiaries SET ${BEN.map((f, i) => `${f}=$${i + 3}`).join(',')} WHERE id=$1 AND company_id=$2 RETURNING *`,
    [req.params.id, req.cid, ...BEN.map((f) => b[f] ?? null)]);
  if (!r) throw new AppError(404, 'Persona no encontrada');
  res.json(r);
});

// ---------- Cálculo ----------
// lines: [{ beneficiary_id, concept, mode: 'percent'|'fixed', value, deduction_pct }]
async function compute(client, cid, base, input) {
  base = round(base);
  if (!(base > 0)) throw new AppError(400, 'Indica el monto de entrada a distribuir');
  const raw = (input || []).filter((l) => l.beneficiary_id && Number(l.value) > 0);
  if (!raw.length) throw new AppError(400, 'Agrega al menos una persona con su porcentaje o monto');
  const ids = [...new Set(raw.map((l) => Number(l.beneficiary_id)))];
  const { rows: bens } = await client.query('SELECT id, name, kind FROM beneficiaries WHERE company_id=$1 AND id = ANY($2::int[])', [cid, ids]);
  if (bens.length !== ids.length) throw new AppError(400, 'Hay una persona que no existe en esta empresa');
  const lines = raw.map((l) => {
    const mode = l.mode === 'fixed' ? 'fixed' : 'percent';
    const value = Number(l.value);
    if (mode === 'percent' && value > 100) throw new AppError(400, 'Un porcentaje no puede pasar de 100 %');
    const pct = Number(l.deduction_pct || 0);
    if (pct < 0 || pct > 100) throw new AppError(400, 'El impuesto debe estar entre 0 y 100 %');
    const gross = round(mode === 'percent' ? base * value / 100 : value);
    const deduction = round(gross * pct / 100);
    return { beneficiary_id: Number(l.beneficiary_id), concept: l.concept || null, mode, value, gross, deduction_pct: pct, deduction, net: round(gross - deduction) };
  });
  const total_gross = round(lines.reduce((s, l) => s + l.gross, 0));
  const total_deductions = round(lines.reduce((s, l) => s + l.deduction, 0));
  const remainder = round(base - total_gross);
  if (remainder < -0.001) throw new AppError(400, `Lo repartido (${total_gross.toFixed(2)}) supera la entrada (${base.toFixed(2)}) por ${(-remainder).toFixed(2)}`);
  return { base_amount: base, lines, total_gross, total_deductions, total_net: round(total_gross - total_deductions), remainder };
}

router.post('/preview', async (req, res) => {
  res.json(await compute({ query }, req.cid, req.body.base_amount, req.body.lines));
});

// ---------- Plantillas ----------
router.get('/templates', async (req, res) => {
  const { rows } = await query('SELECT * FROM distribution_templates WHERE company_id=$1 ORDER BY name', [req.cid]);
  res.json(rows);
});
router.post('/templates', allow('operator'), async (req, res) => {
  if (!req.body.name?.trim()) throw new AppError(400, 'Ponle un nombre a la plantilla');
  const { rows: [t] } = await query(
    'INSERT INTO distribution_templates (company_id, name, lines) VALUES ($1,$2,$3) RETURNING *', [req.cid, req.body.name.trim(), JSON.stringify(req.body.lines || [])]);
  res.json(t);
});
router.delete('/templates/:id', allow('operator'), async (req, res) => {
  await query('DELETE FROM distribution_templates WHERE id=$1 AND company_id=$2', [req.params.id, req.cid]);
  res.json({ ok: true });
});

// ---------- Distribuciones ----------
async function load(client, cid, id) {
  const { rows: [d] } = await client.query('SELECT * FROM distributions WHERE id=$1 AND company_id=$2', [id, cid]);
  if (!d) throw new AppError(404, 'Distribución no encontrada');
  const { rows: lines } = await client.query(
    `SELECT l.*, b.name AS beneficiary_name, b.kind AS beneficiary_kind, b.tax_id, b.bank_info, b.position, ba.name AS bank_name
       FROM distribution_lines l JOIN beneficiaries b ON b.id=l.beneficiary_id LEFT JOIN bank_accounts ba ON ba.id=l.bank_account_id
      WHERE l.distribution_id=$1 AND l.company_id=$2 ORDER BY l.id`, [id, cid]);
  return { ...d, lines };
}

router.get('/', async (req, res) => {
  const { rows } = await query(
    `SELECT d.*, COUNT(l.id)::int AS line_count, COUNT(l.id) FILTER (WHERE l.status='paid')::int AS paid_count,
            COALESCE(SUM(l.net) FILTER (WHERE l.status='paid'),0) AS paid_net
       FROM distributions d LEFT JOIN distribution_lines l ON l.distribution_id=d.id
      WHERE d.company_id=$1 GROUP BY d.id ORDER BY d.date DESC, d.id DESC LIMIT 300`, [req.cid]);
  const { rows: [sum] } = await query(
    `SELECT COALESCE(SUM(l.net) FILTER (WHERE l.status='pending' AND d.status IN ('approved','partial')),0) AS pending,
            COALESCE(SUM(l.net) FILTER (WHERE l.status='paid' AND l.paid_date >= date_trunc('month', CURRENT_DATE)),0) AS paid_month,
            COALESCE(SUM(l.deduction) FILTER (WHERE d.status <> 'void' AND d.status <> 'draft' AND d.date >= date_trunc('month', CURRENT_DATE)),0) AS deductions_month
       FROM distribution_lines l JOIN distributions d ON d.id=l.distribution_id WHERE l.company_id=$1`, [req.cid]);
  res.json({ items: rows, summary: sum });
});

router.get('/:id', async (req, res) => {
  res.json(await load({ query }, req.cid, req.params.id));
});

async function saveLines(client, cid, distId, lines) {
  await client.query('DELETE FROM distribution_lines WHERE distribution_id=$1 AND company_id=$2', [distId, cid]);
  for (const l of lines) {
    await client.query(
      `INSERT INTO distribution_lines (company_id, distribution_id, beneficiary_id, concept, mode, value, gross, deduction_pct, deduction, net)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [cid, distId, l.beneficiary_id, l.concept, l.mode, l.value, l.gross, l.deduction_pct, l.deduction, l.net]);
  }
}

// Asiento al aprobar: gasto (o retiro de socio) bruto / sueldos por pagar neto + impuesto retenido por pagar
async function approve(client, req, d) {
  const { rows: lines } = await client.query(
    `SELECT l.*, b.kind FROM distribution_lines l JOIN beneficiaries b ON b.id=l.beneficiary_id WHERE l.distribution_id=$1 AND l.company_id=$2`, [d.id, req.cid]);
  const byAccount = new Map();
  for (const l of lines) {
    const acc = await keyOr(client, req.cid, EXPENSE_KEY[l.kind] || ['professional_fees'], 'other_expense');
    byAccount.set(acc, round((byAccount.get(acc) || 0) + Number(l.gross)));
  }
  const net = round(lines.reduce((s, l) => s + Number(l.net), 0));
  const ded = round(lines.reduce((s, l) => s + Number(l.deduction), 0));
  const entryLines = [...byAccount].map(([account_id, debit]) => ({ account_id, debit, memo: d.concept }));
  entryLines.push({ account_id: await keyOr(client, req.cid, ['payroll_payable'], 'ap'), credit: net, memo: 'Neto a pagar' });
  if (ded) entryLines.push({ account_id: await keyOr(client, req.cid, ['isr_withheld_payable'], 'ap'), credit: ded, memo: 'Impuesto retenido' });
  await postEntry(client, req.cid, { date: d.date, userId: req.user.id, source_type: 'distribution', source_id: d.id,
    description: `Distribución ${d.number} · ${d.concept}`, lines: entryLines });
  await client.query(`UPDATE distributions SET status='approved' WHERE id=$1 AND company_id=$2`, [d.id, req.cid]);
}

async function refreshStatus(client, cid, id) {
  await client.query(
    `UPDATE distributions d SET status = CASE
        WHEN NOT EXISTS (SELECT 1 FROM distribution_lines l WHERE l.distribution_id=d.id AND l.status='pending') THEN 'paid'
        WHEN EXISTS (SELECT 1 FROM distribution_lines l WHERE l.distribution_id=d.id AND l.status='paid') THEN 'partial'
        ELSE 'approved' END
      WHERE d.id=$1 AND d.company_id=$2 AND d.status IN ('approved','partial','paid')`, [id, cid]);
}

router.post('/', allow('operator'), async (req, res) => {
  const b = req.body;
  if (!b.concept?.trim()) throw new AppError(400, 'Indica el concepto (p. ej. Nómina quincena 1 de diciembre)');
  const id = await tx(async (client) => {
    const c = await compute(client, req.cid, b.base_amount, b.lines);
    const { rows: [{ n }] } = await client.query(
      'UPDATE companies SET next_distribution_no = next_distribution_no + 1 WHERE id=$1 RETURNING next_distribution_no - 1 AS n', [req.cid]);
    const { rows: [d] } = await client.query(
      `INSERT INTO distributions (company_id, number, concept, date, base_amount, total_gross, total_deductions, total_net, remainder, template_id, notes, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [req.cid, `DIST-${String(n).padStart(5, '0')}`, b.concept.trim(), b.date || today(), c.base_amount, c.total_gross, c.total_deductions,
        c.total_net, c.remainder, b.template_id || null, b.notes || null, req.user.id]);
    await saveLines(client, req.cid, d.id, c.lines);
    if (b.save_template?.trim()) {
      await client.query('INSERT INTO distribution_templates (company_id, name, lines) VALUES ($1,$2,$3)',
        [req.cid, b.save_template.trim(), JSON.stringify(c.lines.map(({ beneficiary_id, concept, mode, value, deduction_pct }) => ({ beneficiary_id, concept, mode, value, deduction_pct })))]);
    }
    if (b.approve) await approve(client, req, d);
    return d.id;
  });
  res.json(await load({ query }, req.cid, id));
});

router.put('/:id', allow('operator'), async (req, res) => {
  const b = req.body;
  await tx(async (client) => {
    const d = await load(client, req.cid, req.params.id);
    if (d.status !== 'draft') throw new AppError(400, 'Solo se editan borradores. Anula la distribución para rehacerla');
    const c = await compute(client, req.cid, b.base_amount, b.lines);
    await client.query(
      `UPDATE distributions SET concept=$3, date=$4, base_amount=$5, total_gross=$6, total_deductions=$7, total_net=$8, remainder=$9, notes=$10
        WHERE id=$1 AND company_id=$2`,
      [d.id, req.cid, b.concept?.trim() || d.concept, b.date || d.date, c.base_amount, c.total_gross, c.total_deductions, c.total_net, c.remainder, b.notes || null]);
    await saveLines(client, req.cid, d.id, c.lines);
    if (b.approve) await approve(client, req, { ...d, concept: b.concept?.trim() || d.concept, date: b.date || d.date });
  });
  res.json(await load({ query }, req.cid, req.params.id));
});

router.post('/:id/approve', allow('operator'), async (req, res) => {
  await tx(async (client) => {
    const d = await load(client, req.cid, req.params.id);
    if (d.status !== 'draft') throw new AppError(400, 'Ya está aprobada');
    await approve(client, req, d);
  });
  res.json(await load({ query }, req.cid, req.params.id));
});

// Pagar una o varias líneas desde un banco o caja en pesos
async function payLines(client, req, d, lineIds, b) {
  if (!['approved', 'partial'].includes(d.status)) throw new AppError(400, d.status === 'draft' ? 'Aprueba la distribución antes de pagar' : 'Esta distribución no admite pagos');
  const { rows: [bank] } = await client.query('SELECT id, account_id, currency, name FROM bank_accounts WHERE id=$1 AND company_id=$2', [b.bank_account_id, req.cid]);
  if (!bank) throw new AppError(400, 'Elige la cuenta de banco o caja de donde sale el pago');
  if (bank.currency !== 'DOP') throw new AppError(400, 'La nómina se paga desde una cuenta en pesos');
  const payable = await keyOr(client, req.cid, ['payroll_payable'], 'ap');
  const date = b.date || today();
  let count = 0;
  for (const l of d.lines.filter((x) => lineIds.includes(x.id) && x.status === 'pending')) {
    if (Number(l.net) > 0) {
      await postEntry(client, req.cid, { date, userId: req.user.id, source_type: 'distribution_payment', source_id: l.id,
        description: `Pago ${d.number} · ${l.beneficiary_name}${b.reference ? ` · ${b.reference}` : ''}`,
        lines: [{ account_id: payable, debit: Number(l.net), memo: l.beneficiary_name }, { account_id: bank.account_id, credit: Number(l.net), memo: d.concept }] });
    }
    await client.query(`UPDATE distribution_lines SET status='paid', paid_date=$3, bank_account_id=$4, reference=$5 WHERE id=$1 AND company_id=$2`,
      [l.id, req.cid, date, bank.id, b.reference || null]);
    count++;
  }
  if (!count) throw new AppError(400, 'No hay pagos pendientes para registrar');
  await refreshStatus(client, req.cid, d.id);
}

router.post('/:id/lines/:lid/pay', allow('operator'), async (req, res) => {
  await tx(async (client) => {
    const d = await load(client, req.cid, req.params.id);
    await payLines(client, req, d, [Number(req.params.lid)], req.body);
  });
  res.json(await load({ query }, req.cid, req.params.id));
});

router.post('/:id/pay-all', allow('operator'), async (req, res) => {
  await tx(async (client) => {
    const d = await load(client, req.cid, req.params.id);
    await payLines(client, req, d, d.lines.map((l) => l.id), req.body);
  });
  res.json(await load({ query }, req.cid, req.params.id));
});

// Deshacer un pago (lo devuelve a pendiente y anula su asiento)
router.post('/:id/lines/:lid/unpay', allow('accountant'), async (req, res) => {
  await tx(async (client) => {
    const d = await load(client, req.cid, req.params.id);
    const l = d.lines.find((x) => x.id === Number(req.params.lid));
    if (!l || l.status !== 'paid') throw new AppError(400, 'Ese pago no está registrado');
    await reverseSource(client, req.cid, 'distribution_payment', l.id, today(), req.user.id);
    await client.query(`UPDATE distribution_lines SET status='pending', paid_date=NULL, bank_account_id=NULL, reference=NULL WHERE id=$1 AND company_id=$2`, [l.id, req.cid]);
    await refreshStatus(client, req.cid, d.id);
  });
  res.json(await load({ query }, req.cid, req.params.id));
});

router.post('/:id/void', allow('accountant'), async (req, res) => {
  await tx(async (client) => {
    const d = await load(client, req.cid, req.params.id);
    if (d.status === 'void') throw new AppError(400, 'Ya está anulada');
    if (d.lines.some((l) => l.status === 'paid')) throw new AppError(400, 'Tiene pagos registrados: deshazlos primero');
    await reverseSource(client, req.cid, 'distribution', d.id, today(), req.user.id);
    await client.query(`UPDATE distributions SET status='void', notes=concat_ws(E'\\n', notes, $3::text) WHERE id=$1 AND company_id=$2`,
      [d.id, req.cid, req.body.reason ? `Anulada: ${req.body.reason}` : null]);
  });
  res.json(await load({ query }, req.cid, req.params.id));
});

router.delete('/:id', allow('operator'), async (req, res) => {
  const { rowCount } = await query(`DELETE FROM distributions WHERE id=$1 AND company_id=$2 AND status='draft'`, [req.params.id, req.cid]);
  if (!rowCount) throw new AppError(400, 'Solo se pueden borrar borradores');
  res.json({ ok: true });
});

module.exports = router;
