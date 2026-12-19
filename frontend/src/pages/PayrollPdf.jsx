import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Share2 } from 'lucide-react';
import { api, fetchBlob } from '../lib/api';
import { useAuth } from '../lib/auth';
import { dateShort, money, today } from '../lib/format';
import { BEN_KINDS } from '../lib/constants';
import { ErrorBox, Loading, Select, Textarea, Toggle, useData } from '../components/ui';
import PdfButton from '../components/PdfButton';

const TH = 'text-left text-[10.5px] font-mono uppercase tracking-[0.12em] text-[#666]';
const EYE = 'text-[10.5px] font-mono uppercase tracking-[0.14em] text-[#777] mb-1.5';
const DEFAULTS = {
  all: { base: true, remainder: true, bank: false, refs: false, status: true, note: '' },
  one: { base: true, bank: true, refs: true, signature: true, note: '' },
};

// PDF de una distribución de nómina: reporte completo (para socios) o comprobante de una sola persona
export default function PayrollPdf() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { company } = useAuth();
  const [logo, setLogo] = useState(null);
  const { data: d, error } = useData(() => api.get(`/payroll/${id}`), [id]);
  const who = params.get('persona') || 'todos';
  const kind = who === 'todos' ? 'all' : 'one';
  const [opts, setOpts] = useState(() => {
    const saved = JSON.parse(localStorage.getItem('payroll_pdf') || '{}');
    return { all: { ...DEFAULTS.all, ...saved.all, note: '' }, one: { ...DEFAULTS.one, ...saved.one, note: '' } };
  });
  const o = opts[kind];
  const set = (patch) => setOpts((all) => {
    const next = { ...all, [kind]: { ...all[kind], ...patch } };
    localStorage.setItem('payroll_pdf', JSON.stringify({ all: { ...next.all, note: '' }, one: { ...next.one, note: '' } }));
    return next;
  });

  useEffect(() => {
    if (!company.has_logo) return;
    let url;
    fetchBlob('/company/logo').then((b) => { url = URL.createObjectURL(b); setLogo(url); }).catch(() => {});
    return () => url && URL.revokeObjectURL(url);
  }, [company.has_logo]);

  const line = d && kind === 'one' ? d.lines.find((l) => String(l.id) === who) : null;
  useEffect(() => {
    if (!d) return;
    const prev = document.title;
    document.title = line ? `Comprobante de pago ${line.beneficiary_name} ${d.number}` : `Distribución ${d.number} ${d.concept}`;
    return () => { document.title = prev; };
  }, [d, line]);

  if (error) return <div className="max-w-md"><ErrorBox error={error} /></div>;
  if (!d) return <Loading />;
  if (kind === 'one' && !line) return <div className="max-w-md"><ErrorBox error={{ message: 'Esa persona no está en esta distribución' }} /></div>;

  return (
    <>
      <div className="no-print flex flex-wrap items-center justify-between gap-3 mb-6">
        <button onClick={() => navigate(`/nomina/${id}`)} className="btn-ghost btn-sm -ml-3"><ArrowLeft size={15} /> Volver a la distribución</button>
        <div className="flex flex-wrap items-center gap-2">
          <PdfButton share className="btn-ghost" label="Compartir" icon={Share2} />
          <PdfButton />
        </div>
      </div>

      <div className="no-print max-w-[900px] mx-auto mb-4 card p-4 space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="font-semibold text-[14px]">¿Qué documento quieres?</div>
            <div className="text-[12.5px] text-text-muted">El reporte completo es para los socios. El comprobante muestra solo lo de una persona: nadie ve lo de los demás.</div>
          </div>
          <Select className="w-full sm:w-[300px]" value={who} onChange={(e) => { const p = new URLSearchParams(params); p.set('persona', e.target.value); setParams(p, { replace: true }); }}>
            <option value="todos">Reporte completo (socios)</option>
            {d.lines.map((l) => <option key={l.id} value={l.id}>Comprobante: {l.beneficiary_name}</option>)}
          </Select>
        </div>
        <div className="grid sm:grid-cols-2 gap-x-6 gap-y-3 pt-3 border-t border-line">
          {kind === 'all' ? <>
            <Toggle checked={o.base} onChange={(v) => set({ base: v })} label="Mostrar la entrada" hint="El monto total que se repartió." />
            <Toggle checked={o.remainder} onChange={(v) => set({ remainder: v })} label="Mostrar lo que queda para la empresa" />
            <Toggle checked={o.status} onChange={(v) => set({ status: v })} label="Mostrar estado de pago" hint="Pagado o pendiente, con la fecha." />
            {o.status && <Toggle checked={o.refs} onChange={(v) => set({ refs: v })} label="Banco y referencia de cada pago" />}
            <Toggle checked={o.bank} onChange={(v) => set({ bank: v })} label="Cuentas bancarias de las personas" hint="Normalmente no: son datos personales." />
          </> : <>
            <Toggle checked={o.base} onChange={(v) => set({ base: v })} label="Mostrar cómo se calculó"
              hint={line.mode === 'percent' ? `Incluye la entrada: ${Number(line.value)} % de ${money(d.base_amount)}.` : 'Monto fijo acordado.'} />
            <Toggle checked={o.bank} onChange={(v) => set({ bank: v })} label="Su cuenta bancaria" />
            <Toggle checked={o.refs} onChange={(v) => set({ refs: v })} label="Banco y referencia del pago" />
            <Toggle checked={o.signature} onChange={(v) => set({ signature: v })} label="Espacio para firmas" hint="Entregado por / Recibido conforme." />
          </>}
        </div>
        <Textarea placeholder="Nota (opcional), aparece en el documento." value={o.note} onChange={(e) => set({ note: e.target.value })} />
      </div>

      <article className="print-sheet card bg-white p-4 sm:p-10 max-w-[900px] w-full mx-auto text-[13px] text-[#111]">
        <Header company={company} logo={logo} title={kind === 'all' ? 'Distribución de pagos' : 'Comprobante de pago'}
          sub={d.concept} number={d.number} date={d.date} />
        {kind === 'all' ? <AllSheet d={d} o={o} /> : <OneSheet d={d} l={line} o={o} company={company} />}
        {o.note?.trim() && (
          <section className="mt-6 rounded-lg p-4 text-[12.5px]" style={{ background: '#F6F4FA' }}>
            <div className={EYE}>Nota</div>
            <div className="whitespace-pre-line">{o.note.trim()}</div>
          </section>
        )}
        <p className="mt-8 text-center text-[11px] text-[#777]">Documento generado el {dateShort(today())} · {company.trade_name || company.name}</p>
      </article>
    </>
  );
}

function Header({ company, logo, title, sub, number, date }) {
  const accent = company.accent_color || '#8B2FC9';
  return (
    <header className="flex flex-col sm:flex-row justify-between gap-6 pb-6" style={{ borderBottom: `3px solid ${accent}` }}>
      <div className="flex gap-4">
        {logo && <img src={logo} alt="" className="h-16 w-16 object-contain" />}
        <div>
          <div className="font-display text-[22px] font-semibold leading-tight">{company.trade_name || company.name}</div>
          <div className="text-[12px] text-[#555] mt-1 leading-relaxed">
            {company.is_formal && company.rnc && <div>RNC: <b className="num">{company.rnc}</b></div>}
            {company.address && <div>{company.address}</div>}
            {[company.phone, company.email].filter(Boolean).join(' · ')}
          </div>
        </div>
      </div>
      <div className="sm:text-right">
        <div className="font-display text-[19px] font-semibold uppercase tracking-wide" style={{ color: accent }}>{title}</div>
        <div className="text-[12.5px] text-[#555] mt-1">{sub}</div>
        <div className="num text-[12.5px] mt-2">{number} · {dateShort(date)}</div>
      </div>
    </header>
  );
}

const m = (v) => money(v, 'DOP', { symbol: false });
const statusText = (d, l) => (l.status === 'paid' ? 'Pagado' : d.status === 'void' ? 'Anulado' : d.status === 'draft' ? 'Sin aprobar' : 'Pendiente');

function AllSheet({ d, o }) {
  const paid = d.lines.filter((l) => l.status === 'paid').reduce((s, l) => s + Number(l.net), 0);
  return (
    <>
      <section className="grid grid-cols-2 sm:grid-cols-4 gap-3 py-6">
        {o.base && <Box label="Entrada" value={d.base_amount} />}
        <Box label="Bruto repartido" value={d.total_gross} />
        <Box label="Impuestos retenidos" value={d.total_deductions} />
        <Box label="Neto a personas" value={d.total_net} strong />
        {o.status && <Box label="Pagado" value={paid} />}
        {o.status && <Box label="Pendiente" value={Number(d.total_net) - paid} />}
        {o.remainder && <Box label="Queda para la empresa" value={d.remainder} strong />}
      </section>
      <div className="doc-scroll"><table className="w-full min-w-[620px] text-[12.5px]">
        <thead><tr className={TH} style={{ borderBottom: '1.5px solid #111' }}>
          <th className="py-2 pr-2">Persona</th><th className="py-2 px-2">Cálculo</th>
          <th className="py-2 px-2 text-right">Bruto</th><th className="py-2 px-2 text-right">Impuesto</th><th className="py-2 px-2 text-right">Neto</th>
          {o.status && <th className="py-2 pl-2 text-right">Estado</th>}
        </tr></thead>
        <tbody>
          {d.lines.map((l) => (
            <tr key={l.id} className="border-b border-[#e6e6e6] align-top">
              <td className="py-2 pr-2">
                <div className="font-semibold">{l.beneficiary_name}</div>
                <div className="text-[11.5px] text-[#666]">{[l.concept || BEN_KINDS[l.beneficiary_kind], l.position].filter(Boolean).join(' · ')}</div>
                {o.bank && l.bank_info && <div className="text-[11.5px] text-[#666]">{l.bank_info}</div>}
              </td>
              <td className="py-2 px-2 num text-[12px]">{l.mode === 'percent' ? `${Number(l.value)} %${o.base ? ` de ${m(d.base_amount)}` : ''}` : 'Monto fijo'}</td>
              <td className="py-2 px-2 text-right num">{m(l.gross)}</td>
              <td className="py-2 px-2 text-right num">{Number(l.deduction) ? <>{m(l.deduction)}<div className="text-[11px] text-[#777]">{Number(l.deduction_pct)} %</div></> : '—'}</td>
              <td className="py-2 px-2 text-right num font-semibold">{m(l.net)}</td>
              {o.status && <td className="py-2 pl-2 text-right whitespace-nowrap">
                <span className="font-semibold" style={{ color: l.status === 'paid' ? '#1F7A4D' : '#B7791F' }}>{statusText(d, l)}</span>
                {l.status === 'paid' && <div className="text-[11px] text-[#777] num">{dateShort(l.paid_date)}</div>}
                {l.status === 'paid' && o.refs && <div className="text-[11px] text-[#777]">{[l.bank_name, l.reference].filter(Boolean).join(' · ')}</div>}
              </td>}
            </tr>
          ))}
          <tr style={{ borderTop: '1.5px solid #111' }} className="font-semibold">
            <td className="py-2 pr-2" colSpan={2}>Totales</td>
            <td className="py-2 px-2 text-right num">{m(d.total_gross)}</td>
            <td className="py-2 px-2 text-right num">{m(d.total_deductions)}</td>
            <td className="py-2 px-2 text-right num">{m(d.total_net)}</td>
            {o.status && <td />}
          </tr>
          {o.remainder && <tr className="text-[#555]">
            <td className="py-2 pr-2" colSpan={4}>Queda para la empresa{o.base ? ` (entrada ${m(d.base_amount)} − bruto repartido ${m(d.total_gross)})` : ''}</td>
            <td className="py-2 px-2 text-right num font-semibold">{m(d.remainder)}</td>
            {o.status && <td />}
          </tr>}
        </tbody>
      </table></div>
      {Number(d.total_deductions) > 0 && <p className="mt-4 text-[11.5px] text-[#666]">Los impuestos retenidos se pagan a la DGII / TSS a nombre de cada persona.</p>}
      {d.status === 'void' && <p className="mt-4 text-[12.5px] font-semibold text-[#C8423B]">Esta distribución fue anulada.</p>}
    </>
  );
}

function OneSheet({ d, l, o, company }) {
  const paid = l.status === 'paid';
  return (
    <>
      <section className="grid sm:grid-cols-[1.3fr_1fr] gap-6 py-6">
        <div>
          <div className={EYE}>Pagado a</div>
          <div className="font-semibold text-[15px]">{l.beneficiary_name}</div>
          <div className="text-[12.5px] text-[#555] leading-relaxed">
            {l.tax_id && <div>Cédula / RNC: <span className="num">{l.tax_id}</span></div>}
            <div>{[BEN_KINDS[l.beneficiary_kind], l.position].filter(Boolean).join(' · ')}</div>
            {o.bank && l.bank_info && <div>Cuenta: {l.bank_info}</div>}
          </div>
        </div>
        <div className="rounded-lg p-4 text-[12.5px]" style={{ background: '#F6F4FA' }}>
          <div className={EYE}>Estado</div>
          <div className="text-[16px] font-semibold" style={{ color: paid ? '#1F7A4D' : '#B7791F' }}>{statusText(d, l)}</div>
          {paid && <div className="mt-1 text-[#555]">El {dateShort(l.paid_date)}{o.refs && (l.bank_name || l.reference) ? ` · ${[l.bank_name, l.reference].filter(Boolean).join(' · ')}` : ''}</div>}
        </div>
      </section>
      <table className="w-full text-[13px]">
        <tbody>
          <tr className="border-b border-[#e6e6e6]"><td className="py-2.5 pr-2 text-[#555]">Concepto</td><td className="py-2.5 text-right">{l.concept || d.concept}</td></tr>
          {o.base && <tr className="border-b border-[#e6e6e6]"><td className="py-2.5 pr-2 text-[#555]">Cálculo</td>
            <td className="py-2.5 text-right num">{l.mode === 'percent' ? `${Number(l.value)} % de ${m(d.base_amount)}` : 'Monto fijo'}</td></tr>}
          <tr className="border-b border-[#e6e6e6]"><td className="py-2.5 pr-2 text-[#555]">Monto bruto</td><td className="py-2.5 text-right num">{m(l.gross)}</td></tr>
          {Number(l.deduction) > 0 && <tr className="border-b border-[#e6e6e6]"><td className="py-2.5 pr-2 text-[#555]">Impuesto retenido ({Number(l.deduction_pct)} %)</td><td className="py-2.5 text-right num">− {m(l.deduction)}</td></tr>}
          <tr style={{ borderTop: '1.5px solid #111' }}><td className="py-3 pr-2 font-semibold">{paid ? 'Monto pagado' : 'Monto a pagar'}</td>
            <td className="py-3 text-right num text-[18px] font-semibold">{money(l.net, 'DOP')}</td></tr>
        </tbody>
      </table>
      {Number(l.deduction) > 0 && <p className="mt-4 text-[11.5px] text-[#666]">El impuesto retenido se paga a la DGII / TSS a su nombre.</p>}
      {d.status === 'void' && <p className="mt-4 text-[12.5px] font-semibold text-[#C8423B]">Este pago fue anulado.</p>}
      {o.signature && (
        <section className="grid grid-cols-2 gap-10 mt-16 text-center text-[12px] text-[#555]">
          <div><div className="border-t border-[#111] pt-2">Entregado por<div className="text-[11px] text-[#777]">{company.trade_name || company.name}</div></div></div>
          <div><div className="border-t border-[#111] pt-2">Recibido conforme<div className="text-[11px] text-[#777]">{l.beneficiary_name}</div></div></div>
        </section>
      )}
    </>
  );
}

const Box = ({ label, value, strong }) => (
  <div className="rounded-lg p-3" style={{ background: '#F6F4FA' }}>
    <div className="text-[10.5px] font-mono uppercase tracking-[0.12em] text-[#777]">{label}</div>
    <div className={`num mt-1 ${strong ? 'text-[16px] font-semibold' : 'text-[14px]'}`}>{money(value, 'DOP')}</div>
  </div>
);
