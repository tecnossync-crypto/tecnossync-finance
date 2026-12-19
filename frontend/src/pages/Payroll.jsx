import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Plus, Trash2, ArrowLeft, HandCoins, Users, Wallet, Check, Ban, Undo2, Pencil, Copy, FileDown, FileText } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { money, dateShort, today, round2 } from '../lib/format';
import { BEN_KINDS, DIST_STATUS } from '../lib/constants';
import { Badge, Card, Empty, ErrorBox, Field, Input, Loading, Modal, MoneyInput, PageHeader, Select, Stat, StatusBadge, Tabs, Textarea, useData, useToast, cx } from '../components/ui';

const MODES = [['percent', '%'], ['fixed', 'RD$']];
const COLORS = ['#8B2FC9', '#E0359A', '#2F7FC9', '#1F9D6B', '#D98A1F', '#6B4FC9', '#C93F2F', '#2FA8B5'];

// Misma regla que el servidor: bruto por % o fijo, impuesto sobre el bruto, el resto para la empresa
function calc(base, lines) {
  const b = Number(base) || 0;
  const rows = lines.map((l) => {
    const gross = round2(l.mode === 'fixed' ? Number(l.value) || 0 : b * (Number(l.value) || 0) / 100);
    const deduction = round2(gross * (Number(l.deduction_pct) || 0) / 100);
    return { ...l, gross, deduction, net: round2(gross - deduction) };
  });
  const gross = round2(rows.reduce((s, r) => s + r.gross, 0));
  const deductions = round2(rows.reduce((s, r) => s + r.deduction, 0));
  return { rows, gross, deductions, net: round2(gross - deductions), remainder: round2(b - gross) };
}

// ===================== Listado =====================
export default function Payroll() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('ver') || 'dist';
  return (
    <>
      <PageHeader eyebrow="Tesorería · Nómina y pagos" title="Nómina y distribución de pagos"
        subtitle="Reparte una entrada entre tu equipo por porcentaje o monto fijo, descuenta el impuesto y sigue el estado de cada pago. Lo que sobra queda para la empresa." />
      <div className="mb-5"><Tabs tabs={[['dist', 'Distribuciones'], ['people', 'Personas'], ['tpl', 'Plantillas']]} value={tab} onChange={(v) => setParams({ ver: v })} /></div>
      {tab === 'dist' && <Distributions />}
      {tab === 'people' && <People />}
      {tab === 'tpl' && <Templates />}
    </>
  );
}

function Distributions() {
  const { can } = useAuth();
  const navigate = useNavigate();
  const { data } = useData(() => api.get('/payroll'), []);
  if (!data) return <Loading />;
  const { items, summary } = data;
  return (
    <>
      <div className="grid sm:grid-cols-3 gap-4 mb-4">
        <Stat label="Pendiente por pagar" value={summary.pending} tone={Number(summary.pending) > 0 ? 'brand' : undefined} foot="Distribuciones aprobadas sin pagar" />
        <Stat label="Pagado este mes" value={summary.paid_month} foot="Neto entregado a las personas" />
        <Stat label="Impuestos retenidos (mes)" value={summary.deductions_month} foot="Por pagar a la DGII / TSS" />
      </div>
      <div className="card overflow-hidden">
        <header className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <h3 className="font-semibold text-[16px]">Distribuciones</h3>
          {can('operator', 'nomina') && <Link to="/nomina/nueva" className="btn-primary"><Plus size={16} /> Nueva distribución</Link>}
        </header>
        {!items.length ? <Empty icon={HandCoins} title="Aún no hay distribuciones"
          text="Ejemplo: entran RD$40,000 → 10,000 a una persona menos impuesto, 10,000 a otra, 6,000 a otra y el resto queda para la empresa."
          action={can('operator', 'nomina') && <Link to="/nomina/nueva" className="btn-primary"><Plus size={16} /> Crear la primera</Link>} /> : <>
          <div className="sm:hidden divide-y divide-line">
            {items.map((d) => (
              <button key={d.id} onClick={() => navigate(`/nomina/${d.id}`)} className="w-full text-left px-4 py-3">
                <div className="flex items-center justify-between gap-2"><span className="font-semibold truncate">{d.concept}</span><StatusBadge map={DIST_STATUS} status={d.status} /></div>
                <div className="flex items-center justify-between text-[12.5px] text-text-muted mt-1">
                  <span>{d.number} · {dateShort(d.date)} · {d.paid_count}/{d.line_count} pagados</span><span className="num">{money(d.base_amount)}</span>
                </div>
              </button>
            ))}
          </div>
          <div className="hidden sm:block overflow-x-auto">
            <table className="ledger min-w-[760px]">
              <thead><tr><th>Distribución</th><th>Fecha</th><th>Estado</th><th className="r">Entrada</th><th className="r">Repartido neto</th><th className="r">Empresa</th><th className="r">Pagos</th></tr></thead>
              <tbody>
                {items.map((d) => (
                  <tr key={d.id} className={cx('row-link', d.status === 'void' && 'opacity-55')} onClick={() => navigate(`/nomina/${d.id}`)}>
                    <td><div className="font-semibold">{d.concept}</div><div className="text-[12px] text-text-faint num">{d.number}</div></td>
                    <td className="num">{dateShort(d.date)}</td>
                    <td><StatusBadge map={DIST_STATUS} status={d.status} /></td>
                    <td className="r num">{money(d.base_amount, 'DOP', { symbol: false })}</td>
                    <td className="r num">{money(d.total_net, 'DOP', { symbol: false })}</td>
                    <td className="r num">{money(d.remainder, 'DOP', { symbol: false })}</td>
                    <td className="r num">{d.paid_count}/{d.line_count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>}
      </div>
    </>
  );
}

// ===================== Personas =====================
function People() {
  const { can } = useAuth();
  const toast = useToast();
  const { data, reload } = useData(() => api.get('/payroll/beneficiaries'), []);
  const [form, setForm] = useState(null);
  const [error, setError] = useState(null);
  const edit = can('operator', 'nomina');
  const save = async () => {
    try {
      if (form.id) await api.put(`/payroll/beneficiaries/${form.id}`, form); else await api.post('/payroll/beneficiaries', form);
      toast(form.id ? 'Persona actualizada' : 'Persona agregada'); setForm(null); reload();
    } catch (e) { setError(e); }
  };
  if (!data) return <Loading />;
  return (
    <div className="card overflow-hidden">
      <header className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
        <div><h3 className="font-semibold text-[16px]">Personas</h3><p className="text-text-muted text-[13px]">Empleados, colaboradores y socios que reciben pagos.</p></div>
        {edit && <button className="btn-primary" onClick={() => { setError(null); setForm({ name: '', kind: 'employee', deduction_pct: 0, active: true }); }}><Plus size={16} /> Agregar persona</button>}
      </header>
      {!data.length ? <Empty icon={Users} title="Sin personas todavía" text="Agrega a quienes les pagas: empleados, colaboradores o socios." /> : (
        <div className="overflow-x-auto">
          <table className="ledger min-w-[640px]">
            <thead><tr><th>Persona</th><th>Tipo</th><th className="r">Impuesto habitual</th><th className="r">Pendiente</th><th className="r">Pagado este año</th></tr></thead>
            <tbody>
              {data.map((b) => (
                <tr key={b.id} className={cx(edit && 'row-link', !b.active && 'opacity-55')} onClick={() => edit && (setError(null), setForm({ ...b, deduction_pct: Number(b.deduction_pct) }))}>
                  <td><div className="font-semibold">{b.name}</div><div className="text-[12px] text-text-faint">{[b.position, b.tax_id].filter(Boolean).join(' · ')}{!b.active && ' · inactiva'}</div></td>
                  <td>{BEN_KINDS[b.kind]}</td>
                  <td className="r num">{Number(b.deduction_pct) ? `${Number(b.deduction_pct)} %` : '—'}</td>
                  <td className={cx('r num', Number(b.pending) > 0 && 'text-brand font-semibold')}>{money(b.pending, 'DOP', { symbol: false })}</td>
                  <td className="r num">{money(b.paid_year, 'DOP', { symbol: false })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Modal open={!!form} onClose={() => setForm(null)} title={form?.id ? 'Editar persona' : 'Nueva persona'}
        footer={<><button className="btn-ghost" onClick={() => setForm(null)}>Cancelar</button><button className="btn-primary" onClick={save}>Guardar</button></>}>
        {form && (
          <div className="grid grid-cols-2 gap-4">
            <Field label="Nombre" className="col-span-2"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoFocus /></Field>
            <Field label="Tipo"><Select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>{Object.entries(BEN_KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
            <Field label="Cargo o función"><Input value={form.position || ''} onChange={(e) => setForm({ ...form, position: e.target.value })} /></Field>
            <Field label="Cédula / RNC"><Input value={form.tax_id || ''} onChange={(e) => setForm({ ...form, tax_id: e.target.value })} /></Field>
            <Field label="Impuesto habitual (%)" hint="Se propone al repartir; p. ej. 10 % de ISR"><Input type="number" step="0.01" min="0" max="100" className="num text-right" value={form.deduction_pct} onChange={(e) => setForm({ ...form, deduction_pct: e.target.value })} /></Field>
            <Field label="Cuenta para pagarle" className="col-span-2" hint="Banco, tipo y número de cuenta"><Input value={form.bank_info || ''} onChange={(e) => setForm({ ...form, bank_info: e.target.value })} placeholder="Banreservas · Ahorros · 960-000000-0" /></Field>
            <Field label="Teléfono"><Input value={form.phone || ''} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
            <Field label="Correo"><Input type="email" value={form.email || ''} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
            <p className="col-span-2 text-[12px] text-text-muted">{form.kind === 'partner' ? 'A los socios se les registra como retiro de utilidades, no como gasto.' : form.kind === 'employee' ? 'Se registra como gasto de sueldos y salarios.' : 'Se registra como gasto de honorarios profesionales.'}</p>
            {form.id && <label className="col-span-2 flex items-center gap-2 text-[13px]"><input type="checkbox" className="accent-[#8B2FC9]" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} /> Activa (desmárcala si ya no trabaja contigo)</label>}
            <div className="col-span-2"><ErrorBox error={error} /></div>
          </div>
        )}
      </Modal>
    </div>
  );
}

// ===================== Plantillas =====================
function Templates() {
  const { can } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const { data, reload } = useData(() => Promise.all([api.get('/payroll/templates'), api.get('/payroll/beneficiaries')]), []);
  if (!data) return <Loading />;
  const [tpls, bens] = data;
  const name = (id) => bens.find((b) => b.id === id)?.name || '—';
  return (
    <div className="card overflow-hidden">
      <header className="px-5 py-4"><h3 className="font-semibold text-[16px]">Plantillas</h3>
        <p className="text-text-muted text-[13px]">Guarda un reparto que repites (p. ej. la nómina de cada quincena) desde «Nueva distribución» y úsalo con un clic.</p></header>
      {!tpls.length ? <Empty icon={Copy} title="Sin plantillas" text="Al crear una distribución, escribe un nombre en «Guardar como plantilla»." /> : (
        <div className="divide-y divide-line">
          {tpls.map((t) => (
            <div key={t.id} className="flex flex-col sm:flex-row sm:items-center gap-3 px-5 py-3">
              <div className="flex-1 min-w-0">
                <div className="font-semibold">{t.name}</div>
                <div className="text-[12.5px] text-text-muted truncate">{t.lines.map((l) => `${name(l.beneficiary_id)} ${l.mode === 'percent' ? `${Number(l.value)} %` : money(l.value)}`).join(' · ')}</div>
              </div>
              {can('operator', 'nomina') && <div className="flex gap-1">
                <button className="btn-outline btn-sm" onClick={() => navigate(`/nomina/nueva?plantilla=${t.id}`)}><Copy size={14} /> Usar</button>
                <button className="btn-ghost btn-sm hover:text-danger" onClick={async () => { await api.del(`/payroll/templates/${t.id}`); toast('Plantilla eliminada'); reload(); }}><Trash2 size={14} /></button>
              </div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ===================== Nueva / editar distribución =====================
const blank = () => ({ key: Math.random(), beneficiary_id: '', concept: '', mode: 'fixed', value: '', deduction_pct: 0 });

export function PayrollEditor() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  const [bens, setBens] = useState(null);
  const [form, setForm] = useState({ concept: '', date: today(), base_amount: '', notes: '', save_template: '', lines: [blank()] });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (p) => setForm((f) => ({ ...f, ...p }));

  useEffect(() => {
    const tplId = params.get('plantilla');
    Promise.all([api.get('/payroll/beneficiaries'), tplId ? api.get('/payroll/templates') : null, id ? api.get(`/payroll/${id}`) : null]).then(([b, tpls, d]) => {
      setBens(b.filter((x) => x.active || d?.lines.some((l) => l.beneficiary_id === x.id)));
      const tpl = tpls?.find((t) => String(t.id) === tplId);
      if (tpl) set({ concept: tpl.name, template_id: tpl.id, lines: tpl.lines.map((l) => ({ ...l, key: Math.random(), value: Number(l.value), deduction_pct: Number(l.deduction_pct) })) });
      if (d) set({ concept: d.concept, date: d.date, base_amount: Number(d.base_amount), notes: d.notes || '',
        lines: d.lines.map((l) => ({ key: l.id, beneficiary_id: l.beneficiary_id, concept: l.concept || '', mode: l.mode, value: Number(l.value), deduction_pct: Number(l.deduction_pct) })) });
    });
  }, [id, params]);

  const c = useMemo(() => calc(form.base_amount, form.lines), [form.base_amount, form.lines]);
  const setLine = (key, p) => set({ lines: form.lines.map((l) => (l.key === key ? { ...l, ...p } : l)) });
  const pickBen = (key, bid) => {
    const b = bens.find((x) => String(x.id) === bid);
    setLine(key, { beneficiary_id: bid ? Number(bid) : '', deduction_pct: b ? Number(b.deduction_pct) : 0 });
  };
  // "El restante": convierte esta línea en lo que falta para completar la entrada
  const fillRest = (key) => {
    const others = c.rows.filter((r) => r.key !== key).reduce((s, r) => s + r.gross, 0);
    setLine(key, { mode: 'fixed', value: round2(Math.max(0, Number(form.base_amount || 0) - others)) });
  };

  const save = async (approve) => {
    setBusy(true); setError(null);
    try {
      const body = { ...form, approve, lines: form.lines.map(({ key, ...l }) => l) };
      const d = id ? await api.put(`/payroll/${id}`, body) : await api.post('/payroll', body);
      toast(approve ? 'Distribución aprobada: ya puedes registrar los pagos' : 'Borrador guardado');
      navigate(`/nomina/${d.id}`, { replace: true });
    } catch (e) { setError(e); } finally { setBusy(false); }
  };

  if (!bens) return <Loading />;
  const over = c.remainder < -0.001;
  return (
    <>
      <button onClick={() => navigate(-1)} className="btn-ghost btn-sm -ml-3 mb-3"><ArrowLeft size={15} /> Volver</button>
      <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
        <div><div className="eyebrow mb-2">Nómina y pagos</div><h1 className="text-[30px] font-semibold leading-none">{id ? 'Editar distribución' : 'Nueva distribución'}</h1></div>
        <div className="flex gap-2">
          <button className="btn-outline" disabled={busy} onClick={() => save(false)}>Guardar borrador</button>
          <button className="btn-primary" disabled={busy || over} onClick={() => save(true)}><Check size={15} /> Aprobar</button>
        </div>
      </div>

      {!bens.length && <div className="mb-4 rounded-xl bg-warn-50 text-warn px-4 py-3 text-[13px]">Primero agrega a las personas en <Link className="underline font-semibold" to="/nomina?ver=people">Personas</Link>.</div>}

      <div className="grid xl:grid-cols-[1fr_340px] gap-4 items-start">
        <div className="space-y-4">
          <Card>
            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-5">
              <Field label="Concepto" className="sm:col-span-2"><Input value={form.concept} onChange={(e) => set({ concept: e.target.value })} placeholder="Nómina 1ra quincena diciembre" /></Field>
              <Field label="Fecha"><Input type="date" value={form.date} onChange={(e) => set({ date: e.target.value })} /></Field>
              <Field label="Entrada a repartir"><MoneyInput value={form.base_amount} onChange={(v) => set({ base_amount: v })} placeholder="40,000.00" /></Field>
            </div>
          </Card>

          <Card pad={false} title="Reparto" eyebrow="Quién recibe qué">
            <div className="divide-y divide-line">
              {c.rows.map((l, i) => (
                <div key={l.key} className="px-4 sm:px-5 py-3 grid grid-cols-2 sm:grid-cols-12 gap-x-3 gap-y-2 items-end">
                  <Field label="Persona" className="col-span-2 sm:col-span-6">
                    <div className="flex items-center gap-2">
                      <span className="h-2.5 w-2.5 rounded-full shrink-0" style={{ background: COLORS[i % COLORS.length] }} />
                      <Select value={l.beneficiary_id} onChange={(e) => pickBen(l.key, e.target.value)}>
                        <option value="">— Elige —</option>
                        {bens.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                      </Select>
                    </div>
                  </Field>
                  <Field label="Concepto" className="col-span-2 sm:col-span-6"><Input value={l.concept} onChange={(e) => setLine(l.key, { concept: e.target.value })} placeholder="Sueldo, comisión…" /></Field>
                  <Field label="Cómo" className="sm:col-span-3"><Tabs tabs={MODES} value={l.mode} onChange={(m) => setLine(l.key, { mode: m })} /></Field>
                  <Field label={l.mode === 'percent' ? 'Porcentaje' : 'Monto'} className="sm:col-span-4">
                    <div className="flex gap-1">
                      <Input type="number" step="0.01" min="0" inputMode="decimal" className="num text-right" value={l.value} onChange={(e) => setLine(l.key, { value: e.target.value })} />
                      <button type="button" className="btn-ghost btn-sm px-2 shrink-0" title="Asignar el restante de la entrada" onClick={() => fillRest(l.key)}>Resto</button>
                    </div>
                  </Field>
                  <Field label="Impuesto %" className="sm:col-span-4"><Input type="number" step="0.01" min="0" max="100" className="num text-right" value={l.deduction_pct} onChange={(e) => setLine(l.key, { deduction_pct: e.target.value })} /></Field>
                  <button type="button" className="btn-ghost btn-sm hover:text-danger justify-self-end mb-1 sm:col-span-1" onClick={() => set({ lines: form.lines.length > 1 ? form.lines.filter((x) => x.key !== l.key) : [blank()] })}><Trash2 size={15} /></button>
                  <div className="col-span-2 sm:col-span-12 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-text-muted num">
                    <span>Bruto <b className="text-text">{money(l.gross)}</b></span>
                    {l.deduction > 0 && <span>− impuesto {money(l.deduction)}</span>}
                    <span>Recibe <b className="text-brand">{money(l.net)}</b></span>
                  </div>
                </div>
              ))}
            </div>
            <div className="px-5 py-3 border-t border-line"><button className="btn-ghost btn-sm" onClick={() => set({ lines: [...form.lines, blank()] })}><Plus size={15} /> Agregar persona</button></div>
          </Card>

          <Card>
            <div className="grid sm:grid-cols-2 gap-4 pt-5">
              <Field label="Notas"><Textarea value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
              {!id && <Field label="Guardar como plantilla" hint="Opcional: para repetir este reparto con un clic"><Input value={form.save_template} onChange={(e) => set({ save_template: e.target.value })} placeholder="Nómina quincenal" /></Field>}
            </div>
          </Card>
        </div>

        <aside className="xl:sticky xl:top-6"><Summary base={Number(form.base_amount) || 0} c={c} names={(bid) => bens.find((b) => b.id === Number(bid))?.name} />
          <div className="mt-3"><ErrorBox error={error} /></div>
        </aside>
      </div>
    </>
  );
}

function Summary({ base, c, names }) {
  const over = c.remainder < -0.001;
  const parts = c.rows.filter((r) => r.gross > 0);
  return (
    <div className="card bg-ink text-white p-5">
      <span className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-white/45">Resumen</span>
      <div className="mt-3 space-y-2 text-[13px]">
        <Row label="Entrada" value={base} />
        <Row label="Repartido (bruto)" value={-c.gross} />
        {c.deductions > 0 && <Row label="de eso, impuestos retenidos" value={c.deductions} muted />}
        <Row label="Neto a pagar a personas" value={c.net} muted />
      </div>
      {base > 0 && (
        <div className="mt-4 h-3 rounded-full overflow-hidden flex bg-white/10">
          {parts.map((r, i) => <span key={r.key} style={{ width: `${Math.min(100, (r.gross / base) * 100)}%`, background: COLORS[c.rows.indexOf(r) % COLORS.length] }} title={names(r.beneficiary_id)} />)}
        </div>
      )}
      <div className="mt-4 pt-4 border-t border-white/10 flex items-end justify-between gap-3">
        <span className="text-white/70 text-[13px]">Queda para la empresa</span>
        <span className={cx('num text-[26px] font-semibold leading-none', over ? 'text-[#ff8a8a]' : 'text-lime')}>{money(c.remainder)}</span>
      </div>
      {over && <p className="mt-2 text-[12.5px] text-[#ff8a8a]">Lo repartido supera la entrada por {money(-c.remainder)}.</p>}
      {base > 0 && !over && <p className="mt-2 text-[12px] text-white/50">{round2((c.remainder / base) * 100)} % de la entrada</p>}
    </div>
  );
}
const Row = ({ label, value, muted }) => (
  <div className={cx('flex justify-between gap-3', muted && 'text-white/55')}><span>{label}</span><span className="num">{money(value)}</span></div>
);

// ===================== Detalle y pagos =====================
export function PayrollView() {
  const { id } = useParams();
  const navigate = useNavigate();
  const toast = useToast();
  const { can } = useAuth();
  const { data: d, reload, error } = useData(() => api.get(`/payroll/${id}`), [id]);
  const [paying, setPaying] = useState(null); // línea, o 'all'
  const [voiding, setVoiding] = useState(false);
  const act = async (fn, msg) => { try { await fn(); toast(msg); reload(); } catch (e) { toast(e.message, 'error'); } };
  if (error) return <div className="max-w-md"><ErrorBox error={error} /></div>;
  if (!d) return <Loading />;
  const edit = can('operator', 'nomina');
  const open = ['approved', 'partial'].includes(d.status);
  const pending = d.lines.filter((l) => l.status === 'pending');
  const paidNet = round2(d.lines.filter((l) => l.status === 'paid').reduce((s, l) => s + Number(l.net), 0));
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <button onClick={() => navigate('/nomina')} className="btn-ghost btn-sm -ml-3"><ArrowLeft size={15} /> Nómina y pagos</button>
        <div className="flex flex-wrap gap-2">
          {d.status === 'draft' && edit && <>
            <button className="btn-ghost" onClick={() => act(() => api.del(`/payroll/${id}`).then(() => navigate('/nomina')), 'Borrador eliminado')}><Trash2 size={15} /></button>
            <Link to={`/nomina/${id}/editar`} className="btn-outline"><Pencil size={15} /> Editar</Link>
            <button className="btn-primary" onClick={() => act(() => api.post(`/payroll/${id}/approve`), 'Distribución aprobada')}><Check size={15} /> Aprobar</button>
          </>}
          <Link to={`/nomina/${id}/pdf`} className="btn-outline"><FileDown size={15} /> PDF</Link>
          {open && edit && pending.length > 0 && <button className="btn-brand" onClick={() => setPaying('all')}><Wallet size={15} /> Pagar todo ({pending.length})</button>}
          {d.status !== 'void' && d.status !== 'draft' && can('accountant', 'nomina') && <button className="btn-danger" onClick={() => setVoiding(true)}><Ban size={15} /> Anular</button>}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 mb-1"><h1 className="text-[28px] font-semibold leading-tight">{d.concept}</h1><StatusBadge map={DIST_STATUS} status={d.status} /></div>
      <p className="text-text-muted text-[13px] mb-6 num">{d.number} · {dateShort(d.date)}</p>

      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-4">
        <Stat label="Entrada" value={d.base_amount} />
        <Stat label="Neto a personas" value={d.total_net} foot={Number(d.total_deductions) ? `+ ${money(d.total_deductions)} de impuestos` : undefined} />
        <Stat label="Pagado" value={paidNet} tone="brand" foot={`${d.lines.length - pending.length} de ${d.lines.length} personas`} />
        <Stat label="Queda para la empresa" value={d.remainder} />
      </div>

      <div className="card overflow-hidden">
        <div className="sm:hidden divide-y divide-line">
          {d.lines.map((l) => (
            <div key={l.id} className="px-4 py-3">
              <div className="flex items-center justify-between gap-2"><span className="font-semibold truncate">{l.beneficiary_name}</span>
                <Badge tone={l.status === 'paid' ? 'ok' : 'warn'}>{l.status === 'paid' ? 'Pagado' : 'Pendiente'}</Badge></div>
              <div className="text-[12.5px] text-text-muted mt-1 num">{l.concept || BEN_KINDS[l.beneficiary_kind]} · {l.mode === 'percent' ? `${Number(l.value)} %` : 'fijo'} · bruto {money(l.gross)}{Number(l.deduction) ? ` − ${money(l.deduction)}` : ''}</div>
              <div className="flex items-center justify-between mt-2">
                <span className="num font-semibold">{money(l.net)}</span>
                <div className="flex items-center gap-1"><Link to={`/nomina/${id}/pdf?persona=${l.id}`} className="btn-ghost btn-sm" title="Comprobante en PDF"><FileText size={14} /></Link>
                <LineActions l={l} open={open} edit={edit} can={can} onPay={() => setPaying(l)} onUnpay={() => act(() => api.post(`/payroll/${id}/lines/${l.id}/unpay`), 'Pago deshecho')} /></div>
              </div>
              {l.status === 'paid' && <div className="text-[12px] text-text-faint mt-1">{dateShort(l.paid_date)} · {l.bank_name}{l.reference && ` · ${l.reference}`}</div>}
            </div>
          ))}
        </div>
        <div className="hidden sm:block overflow-x-auto">
          <table className="ledger min-w-[860px]">
            <thead><tr><th>Persona</th><th>Cálculo</th><th className="r">Bruto</th><th className="r">Impuesto</th><th className="r">Recibe</th><th>Estado</th><th /></tr></thead>
            <tbody>
              {d.lines.map((l) => (
                <tr key={l.id}>
                  <td><div className="font-semibold">{l.beneficiary_name}</div><div className="text-[12px] text-text-faint">{l.concept || BEN_KINDS[l.beneficiary_kind]}{l.bank_info && ` · ${l.bank_info}`}</div></td>
                  <td className="num text-[12.5px]">{l.mode === 'percent' ? `${Number(l.value)} % de ${money(d.base_amount)}` : 'Monto fijo'}</td>
                  <td className="r num">{money(l.gross, 'DOP', { symbol: false })}</td>
                  <td className="r num">{Number(l.deduction) ? `${money(l.deduction, 'DOP', { symbol: false })} (${Number(l.deduction_pct)} %)` : '—'}</td>
                  <td className="r num font-semibold">{money(l.net, 'DOP', { symbol: false })}</td>
                  <td>{l.status === 'paid'
                    ? <><Badge tone="ok">Pagado</Badge><div className="text-[11.5px] text-text-faint mt-0.5">{dateShort(l.paid_date)} · {l.bank_name}{l.reference && ` · ${l.reference}`}</div></>
                    : <Badge tone={d.status === 'draft' || d.status === 'void' ? 'neutral' : 'warn'}>{d.status === 'draft' ? 'Sin aprobar' : d.status === 'void' ? 'Anulado' : 'Pendiente'}</Badge>}</td>
                  <td className="r whitespace-nowrap"><Link to={`/nomina/${id}/pdf?persona=${l.id}`} className="btn-ghost btn-sm" title="Comprobante en PDF"><FileText size={14} /></Link>
                    <LineActions l={l} open={open} edit={edit} can={can} onPay={() => setPaying(l)} onUnpay={() => act(() => api.post(`/payroll/${id}/lines/${l.id}/unpay`), 'Pago deshecho')} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {d.notes && <p className="mt-4 text-[13px] text-text-muted whitespace-pre-line">{d.notes}</p>}
      {d.status === 'draft' && <p className="mt-4 text-[13px] text-text-muted">Revisa el reparto y apruébalo: al aprobar se registra en la contabilidad y ya se pueden marcar los pagos.</p>}

      <PayModal open={!!paying} onClose={() => setPaying(null)}
        title={paying === 'all' ? `Pagar a ${pending.length} persona(s)` : paying ? `Pagar a ${paying.beneficiary_name}` : ''}
        amount={paying === 'all' ? pending.reduce((s, l) => s + Number(l.net), 0) : paying ? Number(paying.net) : 0}
        bankInfo={paying && paying !== 'all' ? paying.bank_info : null}
        onPay={(body) => api.post(paying === 'all' ? `/payroll/${id}/pay-all` : `/payroll/${id}/lines/${paying.id}/pay`, body).then(() => { setPaying(null); toast('Pago registrado'); reload(); })} />
      <VoidModal open={voiding} onClose={() => setVoiding(false)} onVoid={(reason) => api.post(`/payroll/${id}/void`, { reason }).then(() => { setVoiding(false); toast('Distribución anulada'); reload(); })} />
    </>
  );
}

function LineActions({ l, open, edit, can, onPay, onUnpay }) {
  if (l.status === 'paid') return can('accountant', 'nomina') ? <button className="btn-ghost btn-sm" title="Deshacer este pago" onClick={onUnpay}><Undo2 size={14} /></button> : null;
  if (open && edit) return <button className="btn-outline btn-sm" onClick={onPay}><Wallet size={14} /> Pagar</button>;
  return null;
}

function PayModal({ open, onClose, title, amount, bankInfo, onPay }) {
  const [banks, setBanks] = useState([]);
  const [form, setForm] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setError(null);
    api.get('/banks').then((b) => { const dop = b.filter((x) => x.currency === 'DOP' && x.kind !== 'card'); setBanks(dop); setForm({ bank_account_id: dop[0]?.id || '', date: today(), reference: '' }); });
  }, [open]);
  const go = async () => { setBusy(true); try { await onPay(form); } catch (e) { setError(e); } finally { setBusy(false); } };
  return (
    <Modal open={open} onClose={onClose} title={title}
      footer={<><button className="btn-ghost" onClick={onClose}>Cancelar</button><button className="btn-primary" disabled={busy} onClick={go}><Check size={15} /> Registrar pago</button></>}>
      <div className="grid grid-cols-2 gap-4">
        <div className="col-span-2 rounded-xl bg-black/[0.035] px-4 py-3 flex items-center justify-between"><span className="text-text-muted text-[13px]">Monto a pagar</span><span className="num text-[22px] font-semibold">{money(amount)}</span></div>
        {bankInfo && <p className="col-span-2 text-[13px] text-text-muted">Cuenta de la persona: <b className="text-text">{bankInfo}</b></p>}
        <Field label="Sale de" className="col-span-2"><Select value={form.bank_account_id} onChange={(e) => setForm({ ...form, bank_account_id: e.target.value })}>{banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
        <Field label="Fecha"><Input type="date" value={form.date || ''} onChange={(e) => setForm({ ...form, date: e.target.value })} /></Field>
        <Field label="Referencia"><Input value={form.reference || ''} onChange={(e) => setForm({ ...form, reference: e.target.value })} placeholder="No. de transferencia" /></Field>
        <div className="col-span-2"><ErrorBox error={error} /></div>
      </div>
    </Modal>
  );
}

function VoidModal({ open, onClose, onVoid }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState(null);
  return (
    <Modal open={open} onClose={onClose} title="Anular distribución"
      footer={<><button className="btn-ghost" onClick={onClose}>Cancelar</button><button className="btn-danger" onClick={() => onVoid(reason).catch(setError)}><Ban size={15} /> Anular</button></>}>
      <div className="space-y-3">
        <p className="text-[13px] text-text-muted">Se revierte su registro contable. Si ya hay pagos, primero deshazlos.</p>
        <Field label="Motivo"><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <ErrorBox error={error} />
      </div>
    </Modal>
  );
}
