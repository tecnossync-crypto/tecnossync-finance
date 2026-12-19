// Fechas en hora de República Dominicana. new Date().toISOString() usa UTC y de noche (desde las 8:00 p. m.)
// ya da el día siguiente; por eso todo "hoy" del servidor sale de aquí.
const TZ = 'America/Santo_Domingo';
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
const today = () => fmt.format(new Date()); // 'YYYY-MM-DD'

module.exports = { TZ, today };
