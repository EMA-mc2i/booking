/* Démonstration : l'API du serveur, simulée dans le navigateur.
   Mêmes règles que booking/service.py (à garder synchronisées : voir build_demo.py et LISEZMOI.md).
   Les données (fictives) sont dans le localStorage de CE navigateur : rien n'est envoyé nulle part, aucune connexion réelle. */
(function () {
'use strict';
const SEED = window.DEMO_SEED, STATE_KEY = 'booking_demo_state_v2', KEY = 'booking_email';
/* règles par défaut ; l'administrateur peut les modifier (S.settings), comme sur le vrai serveur (onglet « Parametres ») */
const DEF = { open_start: 480, open_end: 1140, desk_split: 780, granularity: 30, advance_working_days: 10, desk_max_days_per_week: 3,
  bubble_max_minutes: 120, room_max_minutes: 240, desk_cancel_after: 60, desk_checkin_before: 60,
  desk_checkin_after: 120, timed_checkin_window: 15, holidays_auto: true };
const LIMITS = { open_start: [0, 1380], open_end: [60, 1440], desk_split: [30, 1410], granularity: [15, 60],
  advance_working_days: [1, 40], desk_max_days_per_week: [1, 5], bubble_max_minutes: [15, 720], room_max_minutes: [15, 720],
  desk_cancel_after: [0, 480], desk_checkin_before: [0, 240], desk_checkin_after: [15, 480], timed_checkin_window: [0, 60] };
let R = Object.assign({}, DEF);                                          // règles en vigueur (recalculées à chaque appel)
const MAX_AHEAD = 90, VIEW_BACK = 7, MAX_TEXT = 80, MAX_CUSTOM_HOLIDAYS = 400, DAY = 864e5;
const pad = n => String(n).padStart(2, '0');
const hm = m => pad(Math.floor(m / 60)) + ':' + pad(m % 60);
const clone = o => JSON.parse(JSON.stringify(o));
const overlaps = (a0, a1, b0, b1) => a0 < b1 && b0 < a1;
const deskSlots = r => ({ M: [r.open_start, r.desk_split], A: [r.desk_split, r.open_end], J: [r.open_start, r.open_end] });

/* ---------- dates (jours AAAA-MM-JJ, calculs en UTC pour ne pas dépendre du fuseau du téléphone) ---------- */
let FAKE_NOW = null;                                                     // uniquement pour les vérifications automatiques (demoTest.run)
function parisNow() {
  if (FAKE_NOW) return { day: FAKE_NOW.day, min: FAKE_NOW.min };
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  const g = t => p.find(x => x.type === t).value;
  return { day: g('year') + '-' + g('month') + '-' + g('day'), min: (+g('hour')) * 60 + (+g('minute')) };
}
function toMs(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
  if (!m) return NaN;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]), d = new Date(t);
  return (d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3]) ? t : NaN;
}
const fromMs = t => { const d = new Date(t); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); };
const wd = t => (new Date(t).getUTCDay() + 6) % 7;                       // lundi = 0
function isoWeekKey(t) {
  const d = new Date(t);
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const y0 = Date.UTC(d.getUTCFullYear(), 0, 1);
  return d.getUTCFullYear() + '-' + Math.ceil(((d - y0) / DAY + 1) / 7);
}

/* ---------- jours fériés légaux français (mêmes que booking/holidays.py) ---------- */
function easter(y) {                                                     // algorithme de Meeus/Jones/Butcher
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25),
    g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4,
    l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451), n = h + l - 7 * m + 114;
  return Date.UTC(y, Math.floor(n / 31) - 1, (n % 31) + 1);
}
const HOL_CACHE = {};
function frenchHolidays(y) {                                             // { 'AAAA-MM-JJ': libellé }
  if (HOL_CACHE[y]) return HOL_CACHE[y];
  const p = easter(y), o = {};
  o[fromMs(Date.UTC(y, 0, 1))] = "Jour de l'an";
  o[fromMs(p + DAY)] = 'Lundi de Pâques';
  o[fromMs(Date.UTC(y, 4, 1))] = 'Fête du Travail';
  o[fromMs(Date.UTC(y, 4, 8))] = 'Victoire 1945';
  o[fromMs(p + 39 * DAY)] = 'Ascension';
  o[fromMs(p + 50 * DAY)] = 'Lundi de Pentecôte';
  o[fromMs(Date.UTC(y, 6, 14))] = 'Fête nationale';
  o[fromMs(Date.UTC(y, 7, 15))] = 'Assomption';
  o[fromMs(Date.UTC(y, 10, 1))] = 'Toussaint';
  o[fromMs(Date.UTC(y, 10, 11))] = 'Armistice 1918';
  o[fromMs(Date.UTC(y, 11, 25))] = 'Noël';
  return (HOL_CACHE[y] = o);
}

/* ---------- erreurs (même forme que celles de l'API) ---------- */
function err(status, code, message) { const e = new Error(message); e.status = status; e.code = code; return e; }
const rule = (code, msg, status) => err(status || 409, code, msg);
const forbidden = m => err(403, 'forbidden', m || 'Action réservée aux administrateurs.');
const notFound = w => err(404, 'not_found', w + ' introuvable.');

/* ---------- état ---------- */
let S = null;
function rid() { return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join(''); }
function mkBooking(res, day, start, end, person, attendees, title) {
  return { id: rid(), resource_id: res, day, start, end, person, attendees: attendees || 1, title: title || '', checked_in: false };
}
function fresh(today, empty) {
  const s = { seeded_on: today, salt: Math.random().toString(36).slice(2, 10), resources: clone(SEED.resources),
    people: clone(SEED.people), bookings: [], settings: {}, holidays: [] };
  if (empty) return s;
  /* quelques réservations « des collègues » pour que la démonstration ne soit pas vide */
  const demoUsers = new Set(['camille.martin@mc2i.test', 'jordan.lee@pwc.test', 'alex.morin@mc2i.test']);
  const desks = s.resources.filter(r => r.kind === 'desk' && !r.closed);
  const others = s.people.filter(p => !demoUsers.has(p.email));
  const slots = deskSlots(DEF), days = [];
  for (let t = toMs(today); days.length < 10; t += DAY) {
    const d = fromMs(t);
    if (wd(t) < 5 && !frenchHolidays(+d.slice(0, 4))[d]) days.push(d);
  }
  days.forEach((day, di) => {
    const w = wd(toMs(day)), used = new Set();
    others.forEach((p, i) => {
      if ((i + w) % 5 >= 3) return;                                      // 3 jours sur 5 : la règle hebdomadaire est respectée
      let k = (i * 7 + di * 3) % desks.length;
      while (used.has(k)) k = (k + 1) % desks.length;
      used.add(k);
      const sl = slots[i % 5 === 0 ? 'M' : i % 5 === 1 ? 'A' : 'J'];
      s.bookings.push(mkBooking(desks[k].id, day, sl[0], sl[1], p.email));
    });
    if (di < 6) {
      const n = others.length, o = k => others[(di * 4 + k) % n].email;
      s.bookings.push(mkBooking('salle-loire', day, 600, 690, o(0), 5, 'Comité de pilotage'));
      s.bookings.push(mkBooking('salle-seine', day, 840, 900, o(1), 3, 'Point équipe'));
      s.bookings.push(mkBooking('bulle-aube', day, 660, 720, o(2), 1, 'Appel client'));
      if (di % 2 === 0) s.bookings.push(mkBooking('salle-rhone', day, 540, 720, o(3), 8, 'Atelier'));
    }
  });
  return s;
}
function load() {
  let s = null;
  try { s = JSON.parse(localStorage.getItem(STATE_KEY)); } catch (_) { /* état illisible : on repart de zéro */ }
  const today = parisNow().day;
  return (s && s.resources && s.settings && s.holidays && s.seeded_on === today) ? s : fresh(today, false);   // un jour nouveau = démonstration neuve
}
function save() { try { localStorage.setItem(STATE_KEY, JSON.stringify(S)); } catch (_) { /* stockage plein ou refusé : la démo continue en mémoire */ } }

/* ---------- règles modifiables (mêmes contrôles que service.py : validate_rules, rules_from_settings) ---------- */
function validateRules(r) {
  const bad = m => { throw rule('bad_rules', m, 422); };
  Object.keys(LIMITS).forEach(name => {
    const lim = LIMITS[name], v = r[name];
    if (!Number.isInteger(v) || v < lim[0] || v > lim[1]) bad('Valeur invalide pour « ' + name + ' » (entier entre ' + lim[0] + ' et ' + lim[1] + ').');
  });
  if (typeof r.holidays_auto !== 'boolean') bad('« holidays_auto » : vrai ou faux.');
  if (![15, 30, 60].includes(r.granularity)) bad("La durée d'un créneau est de 15, 30 ou 60 minutes.");
  ['open_start', 'open_end', 'desk_split', 'bubble_max_minutes', 'room_max_minutes'].forEach(name => {
    if (r[name] % r.granularity) bad('« ' + name + ' » doit être un multiple de ' + r.granularity + ' minutes.');
  });
  if (!(r.open_start < r.desk_split && r.desk_split < r.open_end)) bad('Il faut : ouverture < coupure matin/après-midi < fermeture.');
  if (r.open_end - r.open_start < 2 * r.granularity) bad("La plage d'ouverture est trop courte.");
  const span = r.open_end - r.open_start;
  if (r.bubble_max_minutes > span || r.room_max_minutes > span) bad("La durée maximale d'une bulle ou d'une salle dépasse la plage d'ouverture.");
}
function rulesFromSettings(settings) {
  const v = {};
  Object.keys(DEF).forEach(k => {
    if (!(k in settings)) return;
    const raw = settings[k];
    if (k === 'holidays_auto') { v[k] = ['TRUE', 'VRAI', '1', 'OUI', 'YES'].includes(String(raw).trim().toUpperCase()); return; }
    const n = Number(String(raw).trim().replace(',', '.'));
    if (Number.isFinite(n) && String(raw).trim() !== '') v[k] = Math.trunc(n);
  });
  const cand = Object.assign({}, DEF, v);
  try { validateRules(cand); } catch (_) { return Object.assign({}, DEF); }
  return cand;
}
const rules = () => rulesFromSettings(S.settings || {});

/* ---------- calendrier : week-ends, jours fériés, fermetures ---------- */
function calendar() {
  const custom = {};
  S.holidays.forEach(h => { custom[h.day] = h.label || 'Fermeture'; });
  const label = t => { const d = fromMs(t); return custom[d] || (R.holidays_auto ? (frenchHolidays(+d.slice(0, 4))[d] || null) : null); };
  return { label, working: t => wd(t) < 5 && !label(t) };
}
function workingDaysBetween(a, b, working) {                             // jours ouvrés dans ]a, b]
  let n = 0;
  for (let t = a + DAY; t <= b; t += DAY) if (working(t)) n++;
  return n;
}
function holidayList(t0, t1) {                                           // [{day, label, auto}] entre deux dates incluses
  const out = {};
  if (R.holidays_auto) for (let y = new Date(t0).getUTCFullYear(); y <= new Date(t1).getUTCFullYear(); y++) {
    const m = frenchHolidays(y);
    Object.keys(m).forEach(d => { const t = toMs(d); if (t >= t0 && t <= t1) out[d] = { day: d, label: m[d], auto: true }; });
  }
  S.holidays.forEach(h => { if (h.day >= fromMs(t0) && h.day <= fromMs(t1)) out[h.day] = { day: h.day, label: h.label || 'Fermeture', auto: false }; });
  return Object.keys(out).sort().map(k => out[k]);
}
function rulesView() {
  const n = parisNow(), today = toMs(n.day);
  return Object.assign({}, R, { server_today: n.day, server_minute: n.min, holidays: holidayList(today - VIEW_BACK * DAY, today + MAX_AHEAD * DAY) });
}

/* ---------- accès aux données ---------- */
const getPerson = e => S.people.find(p => p.email === (e || '').trim().toLowerCase());
const getRes = id => S.resources.find(r => r.id === id);
function person(email) {
  const p = getPerson(email);
  if (!p) throw forbidden("Adresse non autorisée : contactez l'administrateur pour être ajouté(e) à la liste.");
  return p;
}
function admin(email) { const p = person(email); if (p.role !== 'admin') throw forbidden(); return p; }
function resource(id) { const r = getRes(id); if (!r) throw notFound('Ressource'); return r; }
const withHm = b => Object.assign({}, b, { start_hm: hm(b.start), end_hm: hm(b.end) });
const bookingsOn = day => S.bookings.filter(b => b.day === day);

function viewDay(day) {
  const t = toMs(day);
  if (isNaN(t)) throw rule('bad_day', 'Date invalide : ' + JSON.stringify(day) + ' (format AAAA-MM-JJ).', 422);
  const today = toMs(parisNow().day);
  if (t < today - VIEW_BACK * DAY || t > today + MAX_AHEAD * DAY) throw rule('bad_range', 'Date hors de la période consultable.', 422);
  return fromMs(t);
}
function pid(email) {                                                    // identifiant anonyme (pas une protection : simple masquage d'affichage)
  let h = 5381; const s = S.salt + email;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return 'p' + h.toString(16).padStart(8, '0');
}
function pub(b, viewer) {
  const p = getPerson(b.person), d = withHm(b);
  delete d.person;
  d.person_id = pid(b.person);
  d.mine = !!viewer && b.person === viewer.email;
  if (!(d.mine || (viewer && viewer.role === 'admin'))) d.title = '';
  d.person_name = p ? p.name : '(personne retirée)';
  d.company = p ? p.company : '';
  d.team = p ? p.team : '';
  return d;
}

/* ---------- règles de réservation ---------- */
function parseHm(text) {
  if (typeof text === 'number') return text;
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(text));
  if (!m || +m[1] > 23 || +m[2] > 59) throw rule('bad_time', 'Heure invalide : ' + JSON.stringify(text) + ' (format attendu HH:MM)', 422);
  return +m[1] * 60 + +m[2];
}
function interval(res, slot, start, end) {
  if (res.kind === 'desk') {
    const sl = deskSlots(R);
    if (!sl[slot]) throw rule('bad_slot', 'Choisissez matin (M), après-midi (A) ou journée (J).', 422);
    return sl[slot];
  }
  if (start == null || end == null) throw rule('bad_time', "Indiquez l'heure de début et de fin.", 422);
  const s = parseHm(start), e = parseHm(end);
  if (s % R.granularity || e % R.granularity) throw rule('granularity', 'Les créneaux se réservent par tranches de ' + R.granularity + ' minutes.', 422);
  if (!(R.open_start <= s && s < e && e <= R.open_end)) throw rule('hours', 'Réservation possible entre ' + hm(R.open_start) + ' et ' + hm(R.open_end) + '.', 422);
  const longest = res.kind === 'bubble' ? R.bubble_max_minutes : R.room_max_minutes;
  if (e - s > longest) throw rule('too_long', 'Durée maximale : ' + Math.floor(longest / 60) + ' h pour ' + res.name + '.', 422);
  return [s, e];
}
function book(email, b) {
  const who = person(email), res = resource(b.resource_id);
  const dms = toMs(b.day);
  if (isNaN(dms)) throw rule('bad_day', 'Date invalide : ' + JSON.stringify(b.day) + ' (format AAAA-MM-JJ).', 422);
  const day = fromMs(dms), now = parisNow(), tms = toMs(now.day), cal = calendar();
  if (res.closed) throw rule('resource_closed', res.name + ' est fermé(e).');
  if (wd(dms) >= 5) throw rule('weekend', 'Pas de réservation le week-end.', 422);
  const closure = cal.label(dms);
  if (closure) throw rule('holiday', 'Fermé ce jour : ' + closure + '.', 422);
  if (dms < tms) throw rule('past', 'Cette date est passée.', 422);
  if ((dms - tms) / DAY > MAX_AHEAD || (dms > tms && workingDaysBetween(tms, dms, cal.working) > R.advance_working_days))
    throw rule('too_early', "Réservation possible jusqu'à " + R.advance_working_days + " jours ouvrés à l'avance.", 422);
  const [s, e] = interval(res, b.slot, b.start, b.end);
  const att = b.attendees === undefined ? 1 : b.attendees;
  if (!Number.isInteger(att)) throw rule('capacity', 'Nombre de personnes invalide.', 422);
  const title = (b.title || '').trim();
  if ([...title].length > MAX_TEXT) throw rule('too_long_text', 'Objet limité à ' + MAX_TEXT + ' caractères.', 422);
  if (day === now.day) {
    if (e <= now.min) throw rule('past', 'Ce créneau est passé.', 422);
    if (res.kind === 'desk' && now.min > s + R.desk_checkin_after)
      throw rule('window_closed', "Ce créneau est trop avancé : la confirmation de présence n'est plus possible. Choisissez un créneau à venir.", 422);
    if (res.kind !== 'desk' && now.min > s + R.timed_checkin_window)
      throw rule('already_started', 'Ce créneau a déjà commencé : choisissez un début à venir.', 422);
  }
  if (res.kind !== 'desk' && !(att >= 1 && att <= res.capacity))
    throw rule('capacity', res.name + ' accueille de 1 à ' + res.capacity + ' personne(s).', 422);
  const sameDay = bookingsOn(day);
  if (sameDay.some(x => x.resource_id === res.id && overlaps(s, e, x.start, x.end)))
    throw rule('resource_taken', res.name + ' est déjà réservé(e) sur ce créneau.');
  const mine = sameDay.filter(x => x.person === who.email);
  let toReplace = [];
  if (res.kind === 'desk') {
    const desks = new Set(S.resources.filter(r => r.kind === 'desk').map(r => r.id));
    const clash = mine.filter(x => desks.has(x.resource_id) && overlaps(s, e, x.start, x.end));
    if (clash.length && !b.replace) throw rule('already_has_desk', 'Vous avez déjà un poste sur ce créneau.');
    toReplace = clash;
    const wk = isoWeekKey(dms);
    const days = new Set(S.bookings.filter(x => x.person === who.email && desks.has(x.resource_id) && isoWeekKey(toMs(x.day)) === wk).map(x => x.day));
    if (!days.has(day) && days.size >= R.desk_max_days_per_week)
      throw rule('weekly_limit', 'Maximum ' + R.desk_max_days_per_week + ' jours de poste par semaine.');
  } else {
    const timed = new Set(S.resources.filter(r => r.kind !== 'desk').map(r => r.id));
    if (mine.some(x => timed.has(x.resource_id) && overlaps(s, e, x.start, x.end)))
      throw rule('person_busy', 'Vous avez déjà une bulle ou une salle sur ce créneau.');
  }
  const nb = mkBooking(res.id, day, s, e, who.email, res.kind !== 'desk' ? att : 1, title);
  S.bookings.push(nb);                                                   // on crée d'abord, on supprime ensuite
  toReplace.forEach(x => { S.bookings = S.bookings.filter(y => y.id !== x.id); });
  return withHm(nb);
}
function cancelLimit(res, b) { return res.kind === 'desk' ? b.start + R.desk_cancel_after : b.start; }
function cancel(email, id) {
  const who = person(email), b = S.bookings.find(x => x.id === id);
  if (!b) throw notFound('Réservation');
  if (b.person !== who.email && who.role !== 'admin') throw forbidden("Cette réservation n'est pas la vôtre.");
  if (who.role !== 'admin') {
    const res = resource(b.resource_id), now = parisNow();
    if (b.day < now.day) throw rule('too_late', 'Cette réservation est passée.');
    if (b.day === now.day) {
      const limit = cancelLimit(res, b);
      if (now.min > limit) throw rule('too_late', "Annulation possible jusqu'à " + hm(limit) + ' le jour même.');
    }
  }
  S.bookings = S.bookings.filter(x => x.id !== id);
  return withHm(b);
}
function checkinWindow(res, b) {
  return res.kind === 'desk' ? [b.start - R.desk_checkin_before, b.start + R.desk_checkin_after]
    : [b.start - R.timed_checkin_window, b.start + R.timed_checkin_window];
}
function checkIn(email, id) {
  const who = person(email), b = S.bookings.find(x => x.id === id), now = parisNow();
  if (!b || b.person !== who.email) throw notFound('Réservation');
  if (b.day !== now.day) throw rule('not_today', 'La confirmation de présence se fait le jour même.');
  const [lo, hi] = checkinWindow(resource(b.resource_id), b);
  if (!(lo <= now.min && now.min <= hi)) throw rule('checkin_window', 'Confirmation possible entre ' + hm(Math.max(lo, 0)) + ' et ' + hm(hi) + '.');
  b.checked_in = true;
  return withHm(b);
}
function releaseNoShows() {                                              // le vrai serveur le fait toutes les 5 minutes
  const now = parisNow(), out = [];
  bookingsOn(now.day).forEach(b => {
    const res = getRes(b.resource_id);
    if (res && !b.checked_in && now.min > checkinWindow(res, b)[1]) out.push(b);
  });
  if (out.length) S.bookings = S.bookings.filter(b => !out.includes(b));
  return out;
}
function myBookings(email) {
  const who = person(email), today = parisNow().day;
  return S.bookings.filter(b => b.person === who.email && b.day >= today)
    .sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : a.start - b.start).map(withHm);
}
function dayView(day, kind, email) {
  day = viewDay(day);
  const who = getPerson(email), bs = bookingsOn(day);
  return S.resources.filter(r => !kind || r.kind === kind)
    .map(r => ({ resource: clone(r), bookings: bs.filter(b => b.resource_id === r.id).map(b => pub(b, who)) }));
}
function presence(day, email) {
  day = viewDay(day);
  const who = getPerson(email), desks = new Set(S.resources.filter(r => r.kind === 'desk').map(r => r.id));
  return bookingsOn(day).filter(b => desks.has(b.resource_id)).map(b => pub(b, who))
    .sort((a, b) => a.person_name < b.person_name ? -1 : a.person_name > b.person_name ? 1 : 0);
}
function setClosed(email, id, closed) {
  admin(email);
  const res = resource(id);
  res.closed = !!closed;
  let cancelled = [];
  if (closed) {
    const today = parisNow().day;
    cancelled = S.bookings.filter(b => b.resource_id === id && b.day >= today);
    S.bookings = S.bookings.filter(b => !cancelled.includes(b));
  }
  return { resource_id: id, closed: !!closed, cancelled: cancelled.map(withHm) };
}
function occupancy(email, from, to) {
  admin(email);
  const t0 = toMs(from), t1 = toMs(to);
  if (isNaN(t0)) throw rule('bad_day', 'Date invalide : ' + JSON.stringify(from) + ' (format AAAA-MM-JJ).', 422);
  if (isNaN(t1)) throw rule('bad_day', 'Date invalide : ' + JSON.stringify(to) + ' (format AAAA-MM-JJ).', 422);
  if (t1 < t0 || (t1 - t0) / DAY > 62) throw rule('bad_range', 'Période invalide (62 jours maximum).', 422);
  const desks = new Set(S.resources.filter(r => r.kind === 'desk').map(r => r.id)), cal = calendar();
  const openDesks = S.resources.filter(r => r.kind === 'desk' && !r.closed).length, out = [];
  for (let t = t0; t <= t1; t += DAY) {
    if (!cal.working(t)) continue;
    const day = fromMs(t), bs = bookingsOn(day), deskBs = bs.filter(b => desks.has(b.resource_id));
    const people = [...new Set(deskBs.map(b => b.person))];
    const companies = people.map(p => (getPerson(p) || { company: '' }).company);
    out.push({ day, open_desks: openDesks, occupied_desks: new Set(deskBs.map(b => b.resource_id)).size,
      people_mc2i: companies.filter(c => c === 'mc2i').length, people_pwc: companies.filter(c => c === 'PwC').length,
      meeting_minutes: bs.filter(b => !desks.has(b.resource_id)).reduce((a, b) => a + b.end - b.start, 0) });
  }
  return out;
}
function cancelNonWorking() {                                            // réservations à venir tombées sur un jour désormais fermé
  const cal = calendar(), today = toMs(parisNow().day);
  const gone = S.bookings.filter(b => toMs(b.day) >= today && !cal.working(toMs(b.day)));
  S.bookings = S.bookings.filter(b => !gone.includes(b));
  return gone;
}
function updateRules(email, changes) {
  admin(email);
  if (!changes || typeof changes !== 'object' || Array.isArray(changes) || !Object.keys(changes).length)
    throw rule('bad_rules', 'Aucune règle à modifier.', 422);
  const unknown = Object.keys(changes).filter(k => !(k in DEF)).sort();
  if (unknown.length) throw rule('bad_rules', 'Règle inconnue : ' + unknown.join(', ') + '.', 422);
  validateRules(Object.assign({}, R, changes));
  Object.keys(changes).forEach(k => { S.settings[k] = typeof changes[k] === 'boolean' ? (changes[k] ? '1' : '0') : String(changes[k]); });
  R = rules();
  const cancelled = 'holidays_auto' in changes ? cancelNonWorking() : [];
  return { rules: clone(R), cancelled: cancelled.map(withHm) };
}
function addHoliday(email, b) {
  admin(email);
  const t = toMs(b.day);
  if (isNaN(t)) throw rule('bad_day', 'Date invalide : ' + JSON.stringify(b.day) + ' (format AAAA-MM-JJ).', 422);
  const today = toMs(parisNow().day), day = fromMs(t);
  if (t < today) throw rule('past', 'Cette date est passée.', 422);
  if (wd(t) >= 5) throw rule('weekend', 'Ce jour est déjà fermé (week-end).', 422);
  if (t > today + 366 * DAY) throw rule('bad_range', 'Date trop lointaine (un an au plus).', 422);
  const label = (b.label || '').trim() || 'Fermeture';
  if ([...label].length > MAX_TEXT) throw rule('too_long_text', 'Libellé limité à ' + MAX_TEXT + ' caractères.', 422);
  if (!S.holidays.some(h => h.day === day) && S.holidays.length >= MAX_CUSTOM_HOLIDAYS)
    throw rule('too_many', 'Trop de jours de fermeture enregistrés : supprimez les plus anciens.', 422);
  const i = S.holidays.findIndex(h => h.day === day);
  if (i >= 0) S.holidays[i] = { day, label }; else S.holidays.push({ day, label });
  return { holiday: { day, label, auto: false }, cancelled: cancelNonWorking().map(withHm) };
}
function removeHoliday(email, d) {
  admin(email);
  const t = toMs(d);
  if (isNaN(t)) throw rule('bad_day', 'Date invalide : ' + JSON.stringify(d) + ' (format AAAA-MM-JJ).', 422);
  const day = fromMs(t);
  if (!S.holidays.some(h => h.day === day)) throw notFound('Jour de fermeture');
  S.holidays = S.holidays.filter(h => h.day !== day);
  return { removed: d };
}
function addPerson(email, b) {
  const adm = admin(email);
  if (b.company !== 'mc2i' && b.company !== 'PwC') throw rule('bad_company', 'Société : mc2i ou PwC.', 422);
  const role = b.role || 'user';
  if (role !== 'user' && role !== 'admin') throw rule('bad_role', 'Rôle : user ou admin.', 422);
  const mail = (b.email || '').trim().toLowerCase();
  if (!mail.includes('@') || mail.length > 120 || /\s/.test(mail)) throw rule('bad_email', 'Adresse mail invalide.', 422);
  const name = (b.name || '').trim(), team = (b.team || '').trim();
  if (!name || [...name].length > MAX_TEXT || [...team].length > MAX_TEXT) throw rule('bad_name', 'Nom obligatoire (' + MAX_TEXT + ' caractères au maximum).', 422);
  if (mail === adm.email && role !== 'admin' && !S.people.some(p => p.role === 'admin' && p.email !== mail))
    throw rule('last_admin', 'Impossible de retirer le dernier administrateur.', 422);
  const p = { email: mail, name, company: b.company, team, role };
  const i = S.people.findIndex(x => x.email === mail);
  if (i >= 0) S.people[i] = p; else S.people.push(p);
  return p;
}
function removePerson(email, target) {
  const adm = admin(email), mail = (target || '').trim().toLowerCase();
  if (mail === adm.email) throw rule('self_remove', 'Vous ne pouvez pas vous retirer vous-même.', 422);
  const mine = S.bookings.filter(b => b.person === mail);
  S.bookings = S.bookings.filter(b => b.person !== mail);
  S.people = S.people.filter(p => p.email !== mail);
  return { removed_bookings: mine.length };
}

/* ---------- les routes de l'API ---------- */
S = load();
R = rules();
window.demoApi = async function (path, opts) {
  opts = opts || {};
  const method = (opts.method || 'GET').toUpperCase(), body = opts.body || {};
  const u = new URL(path, 'http://demo.local'), p = u.pathname, q = u.searchParams;
  const email = (localStorage.getItem(KEY) || '').trim().toLowerCase();
  if (!email) throw err(401, 'auth', 'Non connecté.');
  let m, out;
  R = rules();
  releaseNoShows();
  if (method === 'GET' && p === '/me') out = person(email);
  else if (method === 'GET' && p === '/rules') { person(email); out = rulesView(); }
  else if (method === 'GET' && p === '/resources') { person(email); const k = q.get('kind'); out = S.resources.filter(r => !k || r.kind === k); }
  else if (method === 'GET' && p === '/day') { person(email); out = dayView(q.get('day'), q.get('kind'), email); }
  else if (method === 'GET' && p === '/presence') { person(email); out = presence(q.get('day'), email); }
  else if (method === 'GET' && p === '/bookings/mine') out = myBookings(email);
  else if (method === 'POST' && p === '/bookings') out = book(email, body);
  else if (method === 'DELETE' && (m = /^\/bookings\/([^/]+)$/.exec(p))) out = cancel(email, m[1]);
  else if (method === 'POST' && (m = /^\/bookings\/([^/]+)\/checkin$/.exec(p))) out = checkIn(email, m[1]);
  else if (method === 'POST' && (m = /^\/admin\/resources\/([^/]+)\/closed$/.exec(p))) out = setClosed(email, decodeURIComponent(m[1]), body.closed);
  else if (method === 'GET' && p === '/admin/occupancy') out = occupancy(email, q.get('day_from'), q.get('day_to'));
  else if (method === 'GET' && p === '/admin/people') { admin(email); out = S.people; }
  else if (method === 'POST' && p === '/admin/people') out = addPerson(email, body);
  else if (method === 'DELETE' && (m = /^\/admin\/people\/(.+)$/.exec(p))) out = removePerson(email, decodeURIComponent(m[1]));
  else if (method === 'PUT' && p === '/admin/rules') out = updateRules(email, body);
  else if (method === 'POST' && p === '/admin/holidays') out = addHoliday(email, body);
  else if (method === 'DELETE' && (m = /^\/admin\/holidays\/([^/]+)$/.exec(p))) out = removeHoliday(email, decodeURIComponent(m[1]));
  else if (method === 'POST' && p === '/admin/release-no-shows') { admin(email); out = []; }
  else throw err(404, 'not_found', 'Not Found');
  if (method !== 'GET') save();
  return clone(out);
};
window.demoReset = function () { try { localStorage.removeItem(STATE_KEY); localStorage.removeItem(KEY); } catch (_) { /* rien */ } location.reload(); };
/* point d'entrée pour les vérifications automatiques (comparaison avec les règles Python) */
window.demoTest = { reset: function (empty) { S = fresh(parisNow().day, !!empty); R = rules(); save(); }, now: parisNow,
  holidays: function (y) { return clone(frenchHolidays(y)); },
  /* joue demo_src/parity_steps*.json et renvoie le résultat normalisé, comparable à celui de parity_py.py */
  run: async function (steps, fakeNow) {
    FAKE_NOW = fakeNow || null;                                          // ex. {day:'2026-12-14', min:630}
    try { return await this._run(steps); } finally { FAKE_NOW = null; S = load(); R = rules(); }
  },
  _run: async function (steps) {
    S = fresh(parisNow().day, true); R = rules();
    const today = parisNow().day, tok = { today, 'not-a-date': 'not-a-date' }, ids = {};
    let t = toMs(today), n = 0;
    while (n < 12) { t += DAY; if (wd(t) < 5) tok['nd' + (++n)] = fromMs(t); }
    tok.yesterday = fromMs(toMs(today) - DAY);
    let s = toMs(today); while (wd(s) !== 5) s += DAY; tok.sat = fromMs(s);
    tok.far = fromMs(toMs(today) + 200 * DAY);
    const rs = v => typeof v === 'string' ? (v.charAt(0) === '$' ? (ids[v.slice(1)] || v) : (tok[v] || v)) : v;
    const out = [], saveKey = localStorage.getItem(KEY);
    const sortedRules = r => Object.keys(r).sort().map(k => [k, r[k]]);
    for (const st of steps) {
      const a = {}; Object.keys(st.args).forEach(k => { a[k] = st.args[k] !== null && typeof st.args[k] === 'object' ? st.args[k] : rs(st.args[k]); });
      localStorage.setItem(KEY, st.as);
      try {
        let res;
        if (st.op === 'book') {
          const b = await window.demoApi('/bookings', { method: 'POST', body: a });
          res = ['b', b.resource_id, b.day, b.start, b.end, b.attendees, b.title, b.checked_in];
          if (st.save) ids[st.save] = b.id;
        } else if (st.op === 'cancel' || st.op === 'checkin') {
          const b = await window.demoApi('/bookings/' + a.id + (st.op === 'checkin' ? '/checkin' : ''), { method: st.op === 'checkin' ? 'POST' : 'DELETE' });
          res = ['b', b.resource_id, b.day, b.start, b.end, b.attendees, b.title, b.checked_in];
        } else if (st.op === 'closed') {
          const r = await window.demoApi('/admin/resources/' + a.resource_id + '/closed', { method: 'POST', body: { closed: a.closed } });
          res = ['closed', a.closed, r.cancelled.length];
        } else if (st.op === 'occupancy') {
          const r = await window.demoApi('/admin/occupancy?day_from=' + a.from + '&day_to=' + a.to);
          res = r.map(x => [x.day, x.open_desks, x.occupied_desks, x.people_mc2i, x.people_pwc, x.meeting_minutes]);
        } else if (st.op === 'day') {
          const r = await window.demoApi('/day?day=' + a.day + (a.kind ? '&kind=' + a.kind : ''));
          res = r.filter(x => x.bookings.length).map(x => [x.resource.id, x.bookings.map(b => [b.start, b.end, b.mine, b.title, b.person_name])])
            .sort((p, q) => JSON.stringify(p) < JSON.stringify(q) ? -1 : 1);
        } else if (st.op === 'presence') {
          const r = await window.demoApi('/presence?day=' + a.day);
          res = r.map(x => [x.person_name, x.resource_id, x.mine]);
        } else if (st.op === 'mine') {
          const r = await window.demoApi('/bookings/mine');
          res = r.map(b => [b.resource_id, b.day, b.start, b.end]);
        } else if (st.op === 'addPerson') {
          const p = await window.demoApi('/admin/people', { method: 'POST', body: a });
          res = ['p', p.email, p.name, p.company, p.team, p.role];
        } else if (st.op === 'removePerson') {
          const r = await window.demoApi('/admin/people/' + encodeURIComponent(a.email), { method: 'DELETE' });
          res = ['rm', r.removed_bookings];
        } else if (st.op === 'updateRules') {
          const r = await window.demoApi('/admin/rules', { method: 'PUT', body: a.changes });
          res = ['rules', sortedRules(r.rules), r.cancelled.length];
        } else if (st.op === 'rules') {
          const r = await window.demoApi('/rules');
          const keep = {}; Object.keys(r).forEach(k => { if (k !== 'holidays' && k !== 'server_today' && k !== 'server_minute') keep[k] = r[k]; });
          res = ['view', sortedRules(keep), r.holidays.filter(h => h.day >= a.from && h.day <= a.to).map(h => [h.day, h.label, h.auto])];
        } else if (st.op === 'addHoliday') {
          const r = await window.demoApi('/admin/holidays', { method: 'POST', body: a });
          res = ['h', r.holiday.day, r.holiday.label, r.cancelled.length];
        } else if (st.op === 'removeHoliday') {
          const r = await window.demoApi('/admin/holidays/' + a.day, { method: 'DELETE' });
          res = ['rmh', r.removed];
        }
        out.push({ ok: res });
      } catch (e) { out.push({ code: e.code, status: e.status }); }
    }
    if (saveKey === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, saveKey);
    return out;
  } };
})();
