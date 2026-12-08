import { useState } from 'react';
import { Copy, Eye, EyeOff, Link2, MessageCircle, RefreshCw } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { ErrorBox, Field, Input, Modal, Tabs, useToast } from './ui';

// Contraseña temporal legible (sin letras que se confundan)
const genPassword = () => {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const a = crypto.getRandomValues(new Uint32Array(10));
  return Array.from(a, (x) => chars[x % chars.length]).join('');
};

function PasswordInput({ value, onChange, show, ...p }) {
  return <Input type={show ? 'text' : 'password'} autoComplete="new-password" value={value} onChange={(e) => onChange(e.target.value)} {...p} />;
}

// El dueño o administrador le pone una contraseña nueva a alguien de su equipo
export function ResetPasswordModal({ user, onClose }) {
  const toast = useToast();
  const { company } = useAuth();
  const [mode, setMode] = useState('link');
  const [pw, setPw] = useState('');
  const [show, setShow] = useState(false);
  const [link, setLink] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const close = () => { setPw(''); setShow(false); setLink(null); setMode('link'); setError(null); onClose(); };
  const makeLink = async () => {
    setError(null); setBusy(true);
    try {
      const { token, hours } = await api.post(`/company/users/${user.id}/reset-link`);
      setLink({ url: `${window.location.origin}/restablecer/${token}`, hours });
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  const message = link && `Hola ${user.name.split(' ')[0]}, entra a este enlace para crear tu contraseña de ${company.trade_name || company.name} en Tecnossync Ledger:\n${link.url}\nEl enlace sirve una sola vez y vence en ${link.hours} horas.`;
  const save = async () => {
    setError(null); setBusy(true);
    try {
      await api.put(`/company/users/${user.id}/password`, { password: pw });
      toast(`Contraseña de ${user.name} cambiada`); close();
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  return (
    <Modal open={!!user} onClose={close} title={`Contraseña de ${user?.name || ''}`}
      footer={mode === 'link'
        ? <><button className="btn-ghost" onClick={close}>Cerrar</button>
          {!link && <button className="btn-primary" disabled={busy} onClick={makeLink}><Link2 size={15} /> Crear enlace</button>}</>
        : <><button className="btn-ghost" onClick={close}>Cancelar</button>
          <button className="btn-primary" disabled={busy || pw.length < 8} onClick={save}>Cambiar contraseña</button></>}>
      <div className="space-y-4">
        <Tabs tabs={[['link', 'Enviar enlace para restablecer'], ['set', 'Ponerle una yo']]} value={mode} onChange={(v) => { setMode(v); setError(null); }} />
        {mode === 'link' ? <>
          <p className="text-[13px] text-text-muted">Crea un enlace para que {user?.name?.split(' ')[0]} elija su propia contraseña. Sirve una sola vez y vence en 24 horas. Al usarlo se cierran sus sesiones abiertas.</p>
          {link && <>
            <div className="flex gap-2">
              <Input readOnly value={link.url} className="flex-1 font-mono text-[12px]" onFocus={(e) => e.target.select()} />
              <button type="button" className="btn-ghost btn-sm" onClick={() => navigator.clipboard?.writeText(link.url).then(() => toast('Enlace copiado'))}><Copy size={14} /> Copiar</button>
            </div>
            <div className="flex flex-wrap gap-2">
              <a className="btn-primary btn-sm" href={`https://wa.me/?text=${encodeURIComponent(message)}`} target="_blank" rel="noreferrer"><MessageCircle size={14} /> Enviar por WhatsApp</a>
              <button type="button" className="btn-ghost btn-sm" onClick={() => navigator.clipboard?.writeText(message).then(() => toast('Mensaje copiado'))}><Copy size={14} /> Copiar mensaje</button>
              <button type="button" className="btn-ghost btn-sm" onClick={makeLink} disabled={busy}><RefreshCw size={14} /> Crear otro</button>
            </div>
            <p className="text-[12px] text-text-faint">Mándalo solo a esa persona: quien tenga el enlace puede poner la contraseña. Crear otro anula este.</p>
          </>}
          <ErrorBox error={error} />
        </> : <>
        <p className="text-[13px] text-text-muted">Se cerrarán las sesiones que tenga abiertas. Dale la contraseña nueva por un medio privado; luego puede cambiarla él mismo con el ícono de llave, abajo a la izquierda.</p>
        <Field label="Contraseña nueva" hint="Mínimo 8 caracteres">
          <div className="flex gap-2">
            <PasswordInput value={pw} onChange={setPw} show={show} className="flex-1" />
            <button type="button" className="btn-ghost btn-sm" title={show ? 'Ocultar' : 'Mostrar'} onClick={() => setShow(!show)}>{show ? <EyeOff size={15} /> : <Eye size={15} />}</button>
          </div>
        </Field>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-ghost btn-sm" onClick={() => { setPw(genPassword()); setShow(true); }}><RefreshCw size={14} /> Generar una</button>
          {pw && <button type="button" className="btn-ghost btn-sm" onClick={() => navigator.clipboard?.writeText(pw).then(() => toast('Copiada'))}><Copy size={14} /> Copiar</button>}
        </div>
        <ErrorBox error={error} />
        </>}
      </div>
    </Modal>
  );
}

// Cada usuario cambia su propia contraseña
export function MyPasswordModal({ open, onClose }) {
  const toast = useToast();
  const { applyToken } = useAuth();
  const [f, setF] = useState({ current: '', password: '', confirm: '' });
  const [show, setShow] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const close = () => { setF({ current: '', password: '', confirm: '' }); setError(null); onClose(); };
  const mismatch = f.confirm && f.confirm !== f.password;
  const save = async () => {
    setError(null); setBusy(true);
    try {
      const { token } = await api.post('/auth/password', { current: f.current, password: f.password });
      await applyToken(token);
      toast('Contraseña cambiada'); close();
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  return (
    <Modal open={open} onClose={close} title="Cambiar mi contraseña"
      footer={<><button className="btn-ghost" onClick={close}>Cancelar</button>
        <button className="btn-primary" disabled={busy || !f.current || f.password.length < 8 || f.password !== f.confirm} onClick={save}>Guardar</button></>}>
      <div className="space-y-4">
        <Field label="Contraseña actual"><PasswordInput value={f.current} onChange={(v) => setF({ ...f, current: v })} show={show} autoComplete="current-password" /></Field>
        <Field label="Contraseña nueva" hint="Mínimo 8 caracteres"><PasswordInput value={f.password} onChange={(v) => setF({ ...f, password: v })} show={show} /></Field>
        <Field label="Repite la contraseña nueva" hint={mismatch ? 'No coincide' : undefined}><PasswordInput value={f.confirm} onChange={(v) => setF({ ...f, confirm: v })} show={show} /></Field>
        <button type="button" className="btn-ghost btn-sm" onClick={() => setShow(!show)}>{show ? <EyeOff size={14} /> : <Eye size={14} />} {show ? 'Ocultar' : 'Mostrar'}</button>
        <p className="text-[12.5px] text-text-muted">Se cerrará tu sesión en los demás dispositivos.</p>
        <ErrorBox error={error} />
      </div>
    </Modal>
  );
}
