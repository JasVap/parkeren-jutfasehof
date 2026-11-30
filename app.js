// Parkeren Jutfasehof: buren delen hun parkeerplek als ze weg zijn.
// Gegevens in Firebase Firestore, inloggen met e-mail en wachtwoord plus een buurtcode.
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  signOut, sendPasswordResetEmail, setPersistence, browserLocalPersistence,
  EmailAuthProvider, reauthenticateWithCredential, updatePassword, deleteUser,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, collection, doc, onSnapshot, query, where, addDoc, setDoc, updateDoc, deleteDoc,
  getDoc, getDocs, runTransaction, FieldPath, deleteField, increment,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { getMessaging, getToken, deleteToken, onMessage, isSupported } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging.js";
import * as cfg from "./config.js";
const firebaseConfig = cfg.firebaseConfig;

const fbApp = initializeApp(firebaseConfig);
const auth = getAuth(fbApp);
const fs = getFirestore(fbApp);
setPersistence(auth, browserLocalPersistence).catch(() => {});

const STREET = "Peizerdiep";
const APP = "Parkeren Jutfasehof";
const APP_URL = location.origin + location.pathname.replace(/index\.html$/, "");
const HOUSES = ["15","17","19","21","23","25","27","32","34","36","38"];
const SPOTS = ["P08","P09","P10","P11","P12","P13","P14","P15","P16","P17","P18","P19"];
const DAYS = [[1,"ma"],[2,"di"],[3,"wo"],[4,"do"],[5,"vr"],[6,"za"],[0,"zo"]];
const MIN = 60e3, H = 60 * MIN, D = 24 * H, Q = 15 * MIN;
const APP_VERSION = "7.7";
const KEEP_DAYS = 30; // oudere vrijgaven, claims en verzoeken worden opgeruimd

const st = {
  user: null, member: null, house: null, live: false, unsubs: [],
  spots: {}, phones: {}, releases: [], recurring: [], claims: [], requests: [], stats: {}, config: {},
  moment: null, tab: "kaart", onlyCharger: false, momentOpen: false,
  sheet: null, authMode: "login",
  isAdmin: false, ob: null, spotsLoaded: false,
};

/* ---------- hulpjes ---------- */
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const now = () => Date.now();
const pad = (n) => String(n).padStart(2, "0");
const T = () => st.moment ?? now();
const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
function sod(ms) { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); }
function at(base, dayOff, h, m = 0) { const d = new Date(sod(base)); d.setDate(d.getDate() + dayOff); d.setHours(h, m, 0, 0); return d.getTime(); }
const ceilQ = (ms) => Math.ceil(ms / Q) * Q;
const floorQ = (ms) => Math.floor(ms / Q) * Q;
const fDay = new Intl.DateTimeFormat("nl-NL", { weekday: "short", day: "numeric", month: "short" });
const fLong = new Intl.DateTimeFormat("nl-NL", { weekday: "long", day: "numeric", month: "long" });
const fShortDate = new Intl.DateTimeFormat("nl-NL", { day: "numeric", month: "short" });
const DOW = ["zo","ma","di","wo","do","vr","za"];
const fDate = new Intl.DateTimeFormat("nl-NL", { day: "numeric", month: "short" });
const hm = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const clean = (s) => s.replace(/\./g, "");
const dayDiff = (ms) => Math.round((sod(ms) - sod(now())) / D);
function dayWord(ms) {
  const diff = dayDiff(ms);
  return diff === 0 ? "vandaag" : diff === 1 ? "morgen" : diff === -1 ? "gisteren" : clean(fDay.format(ms));
}
const when = (ms) => `${dayWord(ms)} ${hm(ms)}`;
function range(a, b) {
  const left = a <= now() && b > now() ? "nu" : when(a);
  return sod(a) === sod(b) ? `${left} tot ${hm(b)}` : `${left} tot ${when(b)}`;
}
// Kort voor op de kaart: "16:00", "zo 16:00" of "1 nov".
function shortWhen(ms) {
  const diff = dayDiff(ms);
  if (diff === 0) return hm(ms);
  if (diff > 0 && diff < 7) return `${DOW[new Date(ms).getDay()]} ${hm(ms)}`;
  return clean(fShortDate.format(ms));
}
// "2 dagen en 11 uur", "45 minuten", "1 dag"
function fmtDur(ms) {
  if (!(ms > 0)) return "";
  const totalMin = Math.round(ms / MIN);
  const d = Math.floor(totalMin / 1440), h = Math.floor((totalMin % 1440) / 60), m = totalMin % 60;
  const parts = [];
  if (d) parts.push(`${d} ${d === 1 ? "dag" : "dagen"}`);
  if (h) parts.push(`${h} uur`);
  if (m && !d) parts.push(`${m} ${m === 1 ? "minuut" : "minuten"}`);
  return parts.length > 1 ? parts.slice(0, -1).join(", ") + " en " + parts.at(-1) : parts[0] || "";
}
const ownerOf = (p) => st.spots[p]?.house || null;
const spotsOf = (h) => SPOTS.filter(p => ownerOf(p) === h);
const hasCharger = (p) => !!st.spots[p]?.charger;
// Plekken heten naar het huisnummer. Heeft een woning er twee, dan "27a" en "27b".
function spotName(p) { const h = ownerOf(p); if (!h) return null; const list = spotsOf(h); return list.length > 1 ? h + "abcdefgh"[list.indexOf(p)] : h; }
const spotNr = (p) => spotName(p) ? `nr ${spotName(p)}` : "plek zonder adres";
const plekVan = (p) => spotName(p) ? `de plek van nr ${spotName(p)}` : "een plek zonder adres";
const PlekVan = (p) => { const t = plekVan(p); return t.charAt(0).toUpperCase() + t.slice(1); };
const mineLabel = (p) => spotsOf(st.house).length > 1 ? `Plek ${spotName(p)}` : "Mijn plek";
const yourLabel = (p) => spotsOf(st.house).length > 1 ? `Je plek ${spotName(p)}` : "Je plek";
const boltPill = `<span class="pill charge"><svg width="9" height="14" viewBox="0 0 12 20" aria-hidden="true" style="vertical-align:-2px"><path class="bolt" d="M8 0L0 11h5l-2 9 9-12H7z"/></svg> laadpaal</span>`;
const clockIcon = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`;
function toast(m) { const t = $("#toast"); t.textContent = m; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, 3500); }
function showErr(el, m) { if (!el) return; el.textContent = m || ""; el.hidden = !m; }

/* WhatsApp */
function normPhone(v) {
  let d = String(v || "").replace(/[^\d+]/g, "");
  if (d.startsWith("+")) d = d.slice(1);
  else if (d.startsWith("00")) d = d.slice(2);
  else if (d.startsWith("0")) d = "31" + d.slice(1);
  return /^\d{10,15}$/.test(d) ? d : null;
}
const waShare = (text) => `https://wa.me/?text=${encodeURIComponent(text)}`;
const waIcon = `<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm0 18.2c-1.5 0-3-.4-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8s-.4-.1-.6.1-.7.8-.8 1-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.3-.4.8-1.4.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.1.6a2.6 2.6 0 0 0 1.7-1.2 2.1 2.1 0 0 0 .2-1.2c-.1-.1-.3-.2-.5-.3z"/></svg>`;
function waBtn(href, label) { return href ? `<a class="btn wa" href="${esc(href)}" target="_blank" rel="noopener">${waIcon}${esc(label)}</a>` : ""; }
// Per woning kunnen meerdere bewoners een naam en nummer opgeven (houses/{nr}.contacts.{uid}).
// Een los "phone"-veld uit de eerste versie telt mee tot het is verwijderd.
function contactsOf(h) {
  const rec = st.phones[h] || {}, out = [];
  for (const [uid, c] of Object.entries(rec.contacts || {})) { const ph = normPhone(c?.phone); if (ph) out.push({ uid, name: c.name || "", phone: ph }); }
  const legacy = normPhone(rec.phone);
  if (legacy && !out.some(c => c.phone === legacy)) out.push({ uid: null, name: "", phone: legacy });
  return out;
}
function waBtns(h, text) {
  return contactsOf(h).map(c => waBtn(`https://wa.me/${c.phone}?text=${encodeURIComponent(text)}`, c.name ? `App ${c.name}` : `App nr ${h}`)).join("");
}

/* ---------- berichten ---------- */
// Alle WhatsApp-berichten. De beheerder kan elke tekst aanpassen (config/berichten); leeg betekent: deze standaardtekst.
// Opmaak zoals in WhatsApp: *vet*, _schuin_. Woorden tussen {} vult de app zelf in.
const MSG_DEF = {
  bezoek: { label: "Aan je bezoek", when: "Knop App je bezoek bij je claim en na het claimen.", vars: ["tijd", "plekuitleg", "route", "locatie"],
    text: "Hoi! 👋 Je kunt parkeren op de plek van een buur uit ons hofje.\n\n📅 *Wanneer*\n{tijd}\n\n🅿️ *Plek*\n{plekuitleg}\n\n🚗 *Zo kom je er*\n{route}\n\n📍 *Locatie*\n{locatie}\n\n_Het is niet onze eigen plek, dus sta er alleen in deze tijd. Is de plek bezet? App of bel me even._\n\nGroet, {naam}" },
  bezoekNieuw: { label: "Aan je bezoek: nieuwe tijd", when: "Na het aanpassen van je claim.", vars: ["tijd", "plekuitleg", "locatie"],
    text: "Hoi! De tijd voor de parkeerplek is veranderd.\n\n📅 *Nieuwe tijd*\n{tijd}\n\n🅿️ *Plek*\n{plekuitleg}\n📍 {locatie}\n\nGroet, {naam}" },
  bezoekWeg: { label: "Aan je bezoek: eigenaar komt eerder terug", when: "Als de eigenaar eerder terugkomt en je claim korter wordt.", vars: ["eindtijd", "plek"],
    text: "Hoi! De buur van de parkeerplek komt eerder terug.\n\n⏰ *Zet je auto weg voor {eindtijd}*\nPlek: {plek}\n\nSorry voor het gedoe! Groet, {naam}" },
  bezoekVervalt: { label: "Aan je bezoek: plek vervalt", when: "Als de eigenaar eerder terugkomt en je claim helemaal vervalt.", vars: ["plek"],
    text: "Hoi! De buur van de parkeerplek komt eerder terug, dus je kunt toch niet op de plek van {plek} staan. Sorry voor het gedoe! 🙈\n\nGroet, {naam}" },
  eigenaarClaim: { label: "Aan de eigenaar: geclaimd", when: "Na het claimen van een plek.", vars: ["tijd"],
    text: "Hoi! Ik heb je parkeerplek geclaimd. 🙏\n\n📅 *{tijd}*\n\nDank je wel! Groet, {afzender}" },
  eigenaarStaat: { label: "Aan de eigenaar: vanaf je claim", when: "Knop bij je claim onder Van jou.", vars: ["tijd"],
    text: "Hoi! Ik sta op je parkeerplek.\n\n📅 *{tijd}*\n\nGroet, {afzender}" },
  eigenaarAangepast: { label: "Aan de eigenaar: claim aangepast", when: "Na het aanpassen van je claim.", vars: ["tijd"],
    text: "Hoi! Ik heb mijn claim op je parkeerplek aangepast.\n\n📅 *Nieuwe tijd*\n{tijd}\n\nGroet, {afzender}" },
  eigenaarGeannuleerd: { label: "Aan de eigenaar: claim geannuleerd", when: "Na het annuleren van je claim.", vars: ["tijd"],
    text: "Hoi! Ik heb mijn claim op je parkeerplek geannuleerd ({tijd}). Je plek is weer vrij voor anderen.\n\nGroet, {afzender}" },
  eigenaarWeg: { label: "Aan de eigenaar: ik ben weg", when: "Als je eerder weggaat dan je claim.", vars: [],
    text: "Hoi! Ik ben weg van je parkeerplek. Dank je wel! 🙏\n\nGroet, {afzender}" },
  bedank: { label: "Bedanken voor een geregeld verzoek", when: "Als een buur je verzoek heeft geregeld.", vars: ["tijd"],
    text: "Hoi! Dank je wel dat ik op je parkeerplek mag staan. 🙏\n\n📅 *{tijd}*\n\nGroet, {afzender}" },
  aangeboden: { label: "Aan de buur die je je plek gaf", when: "Na het aanbieden van je plek bij een verzoek.", vars: ["tijd"],
    text: "Hoi! Je kunt op mijn parkeerplek staan. 🅿️\n\n📅 *{tijd}*\n\nGroet, {afzender}" },
  claimer: { label: "Aan de buur op je plek", when: "Knop bij wie op jouw plek staat.", vars: ["tijd"],
    text: "Hoi! Over je claim op mijn parkeerplek, *{tijd}*: " },
  eerderTerug: { label: "Eerder terug: auto wegzetten", when: "Als je eerder terugkomt en een buur zijn auto moet wegzetten.", vars: ["eindtijd"],
    text: "Hoi! Ik kom eerder terug. 🙈\n\n⏰ *Wil je je auto voor {eindtijd} wegzetten?*\n\nSorry en dank je! Groet, {afzender}" },
  eerderVervalt: { label: "Eerder terug: claim vervalt", when: "Als je eerder terugkomt en de claim van een buur vervalt.", vars: ["tijd"],
    text: "Hoi! Ik kom eerder terug, dus je kunt toch niet op mijn parkeerplek staan ({tijd}). Sorry! 🙈\n\nGroet, {afzender}" },
  buurtgroep: { label: "Aan de buurtgroep", when: "Knop App de buurtgroep bij je verzoek.", vars: ["tijd", "notitie", "app"],
    text: "Hoi buren! 🙋 Heeft iemand een parkeerplek vrij?\n\n📅 *{tijd}*\n{notitie}\n\nAanbieden kan in Parkeren Jutfasehof:\n{app}" },
  beheerAdres: { label: "Aan de beheerder: adres klopt niet", when: "Bij je adres onder Instellingen.", vars: ["beheerder"],
    text: "Hoi {beheerder}, mijn adres in Parkeren Jutfasehof klopt niet. Ik woon op Peizerdiep " },
  beheerVraag: { label: "Aan de beheerder: vraag", when: "Onder Account bij Instellingen.", vars: ["beheerder"],
    text: "Hoi {beheerder}, ik heb een vraag over Parkeren Jutfasehof: " },
};
const MSG_COMMON = ["naam", "afzender", "adres"];
const DEF_ROUTE = "Rij vanaf de Jutfaseweg het hofje in en volg de inrit tot het einde. Het parkeerterrein ligt links achterin. Bij elke plek staat een bordje met het adres.";
const DEF_LOC = "https://maps.app.goo.gl/VEAKay5nCFUgxgFe9";
const DEF_PLEK_ALG = "achterin ons hofje";
// Standaard-uitleg voor plekken die je op het bordje niet uit elkaar houdt (sleutel: naam van de plek).
const DEF_PLEK = {
  "27a": "de plek aan de linkerkant als je het parkeerterrein oprijdt. Op het bordje staat Peizerdiep 27.",
  "27b": "het laatste plekje rechts, op de hoek. Op het bordje staat Peizerdiep 27.",
};
const bcfg = () => (st.config && st.config.berichten) || {};
// Tijd voor in een bericht: altijd met dag en tijd, nooit "nu" (de ontvanger leest het later).
const mRange = (a, b) => sod(a) === sod(b) ? `${when(a)} tot ${hm(b)}` : `${when(a)} tot ${when(b)}`;
function plekText(p) {
  const pl = bcfg().plekken || {}, name = spotName(p);
  return p in pl ? pl[p] : (DEF_PLEK[name] || "");
}
function plekUitleg(p) {
  const adres = `${STREET} ${ownerOf(p) || ""}`.trim(), t = plekText(p);
  return t ? `${adres}: ${t}` : `${adres}, ${bcfg().plekAlgemeen ?? DEF_PLEK_ALG}`;
}
function spotVars(p) { return { plek: `${STREET} ${ownerOf(p) || ""}`.trim(), plekuitleg: plekUitleg(p), route: bcfg().route || DEF_ROUTE, locatie: bcfg().locatie || DEF_LOC }; }
function senderVars() {
  const me = st.user ? myContact() : null, adres = `${STREET} ${st.house || ""}`.trim();
  return { naam: (me && me.name) || adres, adres, afzender: me && me.name ? `${me.name} (${adres})` : adres, app: APP_URL };
}
function fillMsg(tpl, vars) {
  return String(tpl).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k] ?? "") : m))
    .replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
function msgTpl(key) { const m = bcfg().msgs || {}; return m[key] || MSG_DEF[key].text; }
function msg(key, vars = {}) { const tpl = msgTpl(key), t = fillMsg(tpl, { ...senderVars(), ...vars }); return /[ :]$/.test(tpl) ? t + " " : t; }
// Voorbeeld zoals WhatsApp het laat zien.
function waPreview(text) {
  return esc(text).replace(/\*([^*\n]+)\*/g, "<b>$1</b>").replace(/(^|[\s(>])_([^_\n]+)_/g, "$1<i>$2</i>").replace(/~([^~\n]+)~/g, "<s>$1</s>").replace(/\n/g, "<br>");
}
// "App je bezoek": WhatsApp kiest zelf naar wie; de app kent het nummer van je bezoek niet.
const whereHint = (where) => `<p class="muted small" style="margin:0">Je vindt dit terug bij Activiteit, onder ${esc(where)}.</p>`;
function groupMsg(a, b, note) { return msg("buurtgroep", { tijd: mRange(Math.max(a, floorQ(now())), b), notitie: note ? `_${note}_` : "" }); }
function bezoekBtn(key, vars, cls = "") { return `<a class="btn wa ${cls}" href="${esc(waShare(msg(key, vars)))}" target="_blank" rel="noopener">${waIcon}App je bezoek</a>`; }

/* ---------- draaischijven ---------- */
// Drie schijven: dag (met weekdag), uur, minuten per kwartier.
const ROW = 42;
function dayLabel(dayMs) {
  const diff = dayDiff(dayMs), wd = DOW[new Date(dayMs).getDay()];
  if (diff === 0) return "vandaag";
  if (diff === 1) return `morgen · ${wd}`;
  return clean(fDay.format(dayMs));
}
// Uren en minuten zijn rond: na 23 komt weer 00. Daarvoor staan ze een aantal keer achter elkaar
// en zetten we na elke draai stil terug naar het middelste blok (dat ziet er precies hetzelfde uit).
const REPS_H = 9, REPS_M = 25;
const mod = (a, n) => ((a % n) + n) % n;
class Wheels {
  // opts: get() -> ms, set(ms), min() -> ms|null, max() -> ms|null
  constructor(host, opts) { this.host = host; this.o = opts; this.build(); }
  bounds() {
    const min = this.o.min ? this.o.min() : null, max = this.o.max ? this.o.max() : null;
    return { min: min == null ? null : min, max: max == null ? null : max };
  }
  build() {
    const { min, max } = this.bounds();
    const v = this.o.get();
    const first = sod(Math.min(min ?? v, v)), last = max != null ? sod(Math.max(max, v)) : at(first, 120, 0);
    this.days = [];
    for (let d = first, i = 0; d <= last && i < 400; d = at(d, 1, 0), i++) this.days.push(d);
    const hours = Array.from({ length: 24 * REPS_H }, (_, i) => i % 24);
    const mins = Array.from({ length: 4 * REPS_M }, (_, i) => (i % 4) * 15);
    const col = (key, items, fmt) => `<div class="wheel" data-w="${key}" tabindex="0" role="listbox" aria-label="${key === "d" ? "Dag" : key === "h" ? "Uur" : "Minuten"}">${items.map((x, i) => `<div data-i="${i}" role="option">${fmt(x)}</div>`).join("")}</div>`;
    this.host.innerHTML = `<div class="wheels"><div class="band" aria-hidden="true"></div>${col("d", this.days, dayLabel)}${col("h", hours, pad)}${col("m", mins, pad)}</div>`;
    this.cols = [...this.host.querySelectorAll(".wheel")];
    this.cols.forEach(c => {
      c.addEventListener("scroll", () => { if (this.lock) return; clearTimeout(c._t); c._t = setTimeout(() => { c._t = null; this.commit(); }, 110); }, { passive: true });
      c.addEventListener("click", (e) => { const it = e.target.closest("[data-i]"); if (it) c.scrollTo({ top: Number(it.dataset.i) * ROW, behavior: "smooth" }); });
      c.addEventListener("keydown", (e) => {
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        c.scrollTo({ top: (Math.round(c.scrollTop / ROW) + (e.key === "ArrowDown" ? 1 : -1)) * ROW, behavior: "smooth" });
      });
    });
    requestAnimationFrame(() => this.sync(v));
  }
  // Een draaiende schijf eerst vastzetten voordat het paneel dichtgaat.
  flush() { if (this.cols && this.cols.some(c => c._t)) { this.cols.forEach(c => { clearTimeout(c._t); c._t = null; }); this.commit(); } }
  vals(v) {
    const d = new Date(v);
    return [Math.max(0, this.days.findIndex(x => x === sod(v))), d.getHours(), Math.min(3, Math.floor(d.getMinutes() / 15))];
  }
  idx(v) { const [di, h, m] = this.vals(v); return [di, 24 * Math.floor(REPS_H / 2) + h, 4 * Math.floor(REPS_M / 2) + m]; }
  sync(v) {
    const ids = this.idx(v);
    this.lock = true;
    this.cols.forEach((c, k) => { c.scrollTop = ids[k] * ROW; });
    this.mark(v);
    clearTimeout(this._u); this._u = setTimeout(() => { this.lock = false; }, 80);
  }
  mark(v) {
    const [di, h, m] = this.vals(v), { min, max } = this.bounds(), day = sod(v);
    this.cols.forEach((c, k) => [...c.children].forEach((el, i) => {
      const on = k === 0 ? i === di : k === 1 ? i % 24 === h : i % 4 === m;
      el.classList.toggle("on", on);
      el.setAttribute("aria-selected", on);
      let off = false;
      if (k === 1) {
        const hStart = at(day, 0, i % 24), hEnd = hStart + H;
        if (min != null && hEnd <= min) off = true;
        if (max != null && hStart > max) off = true;
      }
      el.classList.toggle("off", off);
    }));
  }
  commit() {
    const [ci, hi, mi] = this.cols.map(c => Math.round(c.scrollTop / ROW));
    const di = Math.max(0, Math.min(this.days.length - 1, ci));
    let v = at(this.days[di], 0, mod(hi, 24), mod(mi, 4) * 15);
    const { min, max } = this.bounds();
    if (min != null && v < min) v = ceilQ(min) > (max ?? Infinity) ? min : ceilQ(min);
    if (max != null && v > max) v = max;
    this.o.set(v);
    const want = this.idx(v);
    if (want.some((x, k) => x !== [ci, hi, mi][k])) this.sync(v); else this.mark(v);
  }
}

// Eén tijdveld: knop met dag en tijd, tik opent de draaischijven eronder.
// Open draaischijf-panelen: dicht bij een tik ergens anders of als je verder scrolt.
const panels = new Set();
function regPanel(p) { panels.add(p); }
function closePanel(p) { if (p.box.hidden) return; try { p.wheels()?.flush(); } catch {} p.close(); }
// Scrollstand bij de laatste tik: verder scrollen dan een stukje vanaf daar sluit open schijven.
const scrollBase = new WeakMap();
document.addEventListener("pointerdown", (e) => {
  for (const el of [document.scrollingElement, ...document.querySelectorAll(".sheet")]) if (el) scrollBase.set(el, el.scrollTop);
  for (const p of [...panels]) {
    if (!p.box.isConnected) { panels.delete(p); continue; }
    if (p.box.hidden || p.box.contains(e.target) || p.owns(e.target)) continue;
    closePanel(p);
  }
}, true);
document.addEventListener("scroll", (e) => {
  const el = e.target === document ? document.scrollingElement : e.target;
  if (!el || el.classList?.contains("wheel") || el.closest?.(".tfw")) return;
  if (!scrollBase.has(el)) scrollBase.set(el, el.scrollTop);
  if (Math.abs(el.scrollTop - scrollBase.get(el)) <= 90) return;
  for (const p of [...panels]) {
    if (!p.box.isConnected) { panels.delete(p); continue; }
    if (!p.box.hidden) closePanel(p);
  }
}, true);
function timeField(host, { label, get, set, min, max }) {
  const idp = "tf" + rid();
  host.innerHTML = `<div class="field"><span class="lbl" id="${idp}l">${esc(label)}</span>
    <button type="button" class="tfbtn" aria-expanded="false" aria-labelledby="${idp}l ${idp}v"><span id="${idp}v"></span></button></div>
    <div class="tfw" hidden></div>`;
  const btn = host.querySelector(".tfbtn"), box = host.querySelector(".tfw");
  const paint = () => { const v = get(); btn.querySelector("span").innerHTML = `<span class="d">${esc(dayWord(v))}</span><span class="t">${hm(v)}</span>`; };
  let wheels = null;
  const close = () => { box.hidden = true; btn.setAttribute("aria-expanded", false); paint(); };
  btn.addEventListener("click", () => {
    const open = box.hidden;
    if (!open) { wheels?.flush(); close(); return; }
    box.hidden = false; btn.setAttribute("aria-expanded", true);
    wheels = new Wheels(box, { get, set: (v) => { set(v); paint(); }, min, max });
  });
  regPanel({ box, owns: (t) => btn.contains(t), close, wheels: () => wheels });
  paint();
  return { paint, refresh: () => { paint(); if (wheels && !box.hidden) wheels.sync(get()); } };
}

// Van en tot naast elkaar, één set schijven eronder. De eindtijd schuift mee met dezelfde duur.
function rangeField(host, o) {
  const s = { f: o.from, u: o.until, fromNow: !!o.fromNow, active: null };
  const idp = "rf" + rid();
  host.innerHTML = `<div class="range">
      <div class="field"><span class="lbl" id="${idp}a">Vanaf</span><button type="button" class="tfbtn" data-k="f" aria-expanded="false" aria-labelledby="${idp}a ${idp}av"><span id="${idp}av"></span></button></div>
      <div class="field"><span class="lbl" id="${idp}b">Tot</span><button type="button" class="tfbtn" data-k="u" aria-expanded="false" aria-labelledby="${idp}b ${idp}bv"><span id="${idp}bv"></span></button></div>
    </div>
    <div class="tfw" hidden><div class="chips nowrow" hidden><button type="button" class="chip" data-now>Vanaf nu</button></div><div class="wh"></div></div>
    <div class="dur" aria-live="polite"></div>
    ${o.quick ? `<div class="scroller quick" role="group" aria-label="Snel kiezen voor tot"></div>` : ""}`;
  const box = host.querySelector(".tfw"), wh = host.querySelector(".wh"), nowRow = host.querySelector(".nowrow");
  const btnF = host.querySelector('[data-k="f"]'), btnU = host.querySelector('[data-k="u"]');
  const minF = () => o.minFrom ? o.minFrom() : (o.fromNow ? floorQ(now()) : null);
  const maxU = () => o.maxUntil ? o.maxUntil() : null;
  let wheels = null;
  const f = () => s.fromNow ? now() : s.f;
  const paint = () => {
    btnF.querySelector("span").innerHTML = s.fromNow ? `<span class="d">Nu</span><span class="t">${esc(when(now()))}</span>` : `<span class="d">${esc(dayWord(s.f))}</span><span class="t">${hm(s.f)}</span>`;
    btnU.querySelector("span").innerHTML = `<span class="d">${esc(dayWord(s.u))}</span><span class="t">${hm(s.u)}</span>`;
    btnF.setAttribute("aria-expanded", s.active === "f"); btnU.setAttribute("aria-expanded", s.active === "u");
    const dur = fmtDur(s.u - f());
    host.querySelector(".dur").innerHTML = dur ? `${clockIcon}<span>${esc(o.durLabel || "Duur")}: <strong>${esc(dur)}</strong></span>` : "";
    const q = host.querySelector(".quick");
    if (q) q.innerHTML = quickUntil(f()).filter(([, v]) => v > f() && (maxU() == null || v <= maxU())).map(([l, v, sfx]) =>
      `<button type="button" class="chip" data-q="${v}" aria-pressed="${Math.abs(s.u - v) < MIN}">${esc(l)}${sfx ? `<span class="tag">· ${esc(sfx)}</span>` : ""}</button>`).join("");
    o.onChange && o.onChange();
  };
  const setF = (v) => {
    const dur = s.u - f();
    s.fromNow = false; s.f = v;
    let u = v + (dur > 0 ? dur : 3 * H);
    if (maxU() != null && u > maxU()) u = maxU();
    if (u <= v) u = v + Q;
    s.u = u; paint();
  };
  const setU = (v) => { s.u = Math.max(v, f() + Q); if (maxU() != null && s.u > maxU()) s.u = maxU(); paint(); };
  const open = (k) => {
    if (s.active === k) { wheels?.flush(); s.active = null; box.hidden = true; paint(); return; }
    s.active = k; box.hidden = false; nowRow.hidden = !(k === "f" && o.fromNow);
    wheels = new Wheels(wh, k === "f"
      ? { get: f, set: setF, min: minF, max: () => (maxU() != null ? maxU() - Q : null) }
      : { get: () => s.u, set: setU, min: () => f() + Q, max: maxU });
    paint();
  };
  btnF.addEventListener("click", () => { if (s.active && s.active !== "f") wheels?.flush(); open("f"); });
  btnU.addEventListener("click", () => { if (s.active && s.active !== "u") wheels?.flush(); open("u"); });
  regPanel({ box, owns: (t) => btnF.contains(t) || btnU.contains(t), close: () => { s.active = null; box.hidden = true; paint(); }, wheels: () => wheels });
  host.addEventListener("click", (e) => {
    const q = e.target.closest("[data-q]");
    if (q) { setU(Number(q.dataset.q)); if (wheels && s.active === "u") wheels.sync(s.u); }
    if (e.target.closest("[data-now]")) { const dur = s.u - f(); s.fromNow = true; s.u = Math.max(now() + Q, now() + dur); paint(); if (wheels) wheels.sync(f()); }
  });
  paint();
  return {
    get: () => ({ from: f(), until: s.u, fromNow: s.fromNow }),
    set: (from, until) => { s.fromNow = false; s.f = from; s.u = until; paint(); },
    paint,
  };
}
// Snelknoppen voor "tot", rekenend vanaf de start, met de dag waarop je uitkomt.
function quickUntil(f) {
  const dow = new Date(f).getDay();
  let tonight = at(f, 0, 23); if (tonight <= f) tonight = at(f, 1, 23);
  let sun = at(f, (7 - dow) % 7, 20); if (sun <= f) sun = at(f, 7, 20);
  const dayOf = (v) => `${DOW[new Date(v).getDay()]} ${clean(fShortDate.format(v))}`;
  // Woorden als "vanavond" en "morgen" alleen als de vanaf-dag vandaag is; anders de dag zelf noemen.
  const today = sod(f) === sod(now());
  const cap = (x) => x.charAt(0).toUpperCase() + x.slice(1);
  const morning = at(f, 1, 8);
  return [
    ["3 uur", f + 3 * H, hm(f + 3 * H)],
    [today ? (sod(tonight) === sod(f) ? "Vanavond 23:00" : "Morgenavond 23:00") : `${cap(dayWord(tonight))} 23:00`, tonight, ""],
    [today ? "Morgen 08:00" : `${cap(dayWord(morning))} 08:00`, morning, today ? DOW[new Date(morning).getDay()] : ""],
    ["Zondag 20:00", sun, clean(fShortDate.format(sun))],
    ["2 dagen", f + 2 * D, dayOf(f + 2 * D)],
    ["1 week", f + 7 * D, dayOf(f + 7 * D)],
  ];
}

/* ---------- beschikbaarheid ---------- */
function windows() {
  const out = [];
  for (const r of st.releases) if (r.until > r.from) out.push({ key: `${r.spot}_${r.from}`, spot: r.spot, start: r.from, end: r.until, house: r.house, note: r.note || "", src: "once", ref: r.id });
  const today = sod(now());
  for (const r of st.recurring) {
    const [fh, fm] = (r.fromTime || "08:00").split(":").map(Number);
    const [uh, um] = (r.untilTime || "18:00").split(":").map(Number);
    for (let i = -1; i <= 21; i++) {
      const d = new Date(today); d.setDate(d.getDate() + i);
      if (!(r.days || []).includes(d.getDay())) continue;
      const start = at(d.getTime(), 0, fh, fm);
      let end = at(d.getTime(), 0, uh, um); if (end <= start) end = at(d.getTime(), 1, uh, um);
      if (r.since && start < r.since) continue;
      const ov = r.overrides && r.overrides[String(start)];
      if (typeof ov === "number") end = ov;
      if (end > start) out.push({ key: `${r.spot}_${start}`, spot: r.spot, start, end, house: r.house, note: r.note || "", src: "rec", ref: r.id });
    }
  }
  return out.sort((a, b) => a.start - b.start || a.spot.localeCompare(b.spot));
}
const liveClaims = () => st.claims.filter(c => c.house && c.until > c.from);
function claimsIn(w) { return liveClaims().filter(c => c.spot === w.spot && c.from < w.end && c.until > w.start).sort((a, b) => a.from - b.from); }
// Het verzoek waar deze claim bij hoort. Nieuwe claims onthouden het; bij oudere zoeken we op huis, plek en tijd.
function reqOfClaim(c) {
  if (c.req) return st.requests.find(r => r.id === c.req) || null;
  return st.requests.find(r => r.house === c.house && r.offeredSpot === c.spot && r.from < c.until && r.until > c.from) || null;
}
// Bericht aan de buur die op je plek staat.
const claimerMsg = (c) => msg("claimer", { tijd: mRange(c.from, c.until) });
function claimerWa(c) {
  const b = waBtns(c.house, claimerMsg(c));
  return b ? `<span class="smallwa">${b}</span>` : `<span class="muted small">geen WhatsApp-nummer</span>`;
}
// Claims onder je vrijgave, met per buur één knop om te appen.
function claimRows(cs) {
  const seen = new Set();
  return cs.map(c => { const first = !seen.has(c.house); seen.add(c.house);
    return `<div class="segrow"><i class="dot claimed"></i><div><strong>Nr ${esc(c.house)}</strong><span>${esc(range(c.from, c.until))}</span></div>${first ? claimerWa(c) : ""}</div>`; }).join("");
}
function statusAt(p, t, wins) {
  const w = wins.find(w => w.spot === p && w.start <= t && w.end > t);
  if (!w) return ownerOf(p) ? { cls: "own", text: "eigenaar" } : { cls: "unknown", text: "geen adres" };
  const cs = claimsIn(w);
  const c = cs.find(c => c.from <= t && c.until > t);
  if (c) return { cls: "claimed", text: `→ nr ${c.house}`, w, c };
  const next = cs.find(c => c.from > t);
  const freeUntil = next ? next.from : w.end;
  return { cls: "free", text: `tot ${shortWhen(freeUntil)}`, w, freeUntil };
}
// Dekt vrijgave w de periode [a, b)? Wat al voorbij is telt niet mee: een vrijgave die om 17:38 begon, dekt een verzoek "nu tot 23:00" ook als dat formeel om 17:30 begint.
function covers(w, a, b) { return w.start <= Math.max(a, now()) && w.end >= b; }
// Is plek p vrij en ongeclaimd gedurende de hele periode [a, b)?
function freeDuring(p, a, b, wins) {
  const w = wins.find(w => w.spot === p && covers(w, a, b));
  if (!w) return null;
  return claimsIn(w).some(c => c.from < b && c.until > a) ? null : w;
}

// Is er in deze vrijgave vanaf nu nog tijd over die niemand geclaimd heeft?
function hasFreeTime(w) {
  let t = Math.max(w.start, now());
  for (const c of claimsIn(w)) { if (c.from > t + MIN) return true; t = Math.max(t, c.until); }
  return t < w.end - MIN;
}

/* ---------- agenda ---------- */
// Een afspraak in je eigen agenda als herinnering: via Google Agenda of als .ics-bestand (iPhone, Outlook).
const calItems = new Map();
const calIcon = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>`;
function calBtn(item, cls = "btn ghost sm") { const k = rid(); calItems.set(k, item); return `<button class="${cls}" data-action="calendar" data-k="${k}">${calIcon}Zet in agenda</button>`; }
const icsDate = (ms) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const icsText = (t) => String(t).replace(/([,;\\])/g, "\\$1").replace(/\n/g, "\\n");
function icsFile(it) {
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Parkeren Jutfasehof//NL", "CALSCALE:GREGORIAN", "BEGIN:VEVENT",
    `UID:${rid()}@parkeren-jutfasehof`, `DTSTAMP:${icsDate(now())}`, `DTSTART:${icsDate(it.start)}`, `DTEND:${icsDate(it.end)}`,
    `SUMMARY:${icsText(it.title)}`, `DESCRIPTION:${icsText(it.desc + "\n" + APP_URL)}`,
    "BEGIN:VALARM", `TRIGGER:-PT${it.alarmMin ?? 15}M`, "ACTION:DISPLAY", `DESCRIPTION:${icsText(it.title)}`, "END:VALARM",
    "END:VEVENT", "END:VCALENDAR"].join("\r\n");
}
function googleCalUrl(it) {
  return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(it.title)}&dates=${icsDate(it.start)}/${icsDate(it.end)}&details=${encodeURIComponent(it.desc + "\n" + APP_URL)}`;
}
function calendarSheet(k) {
  const it = calItems.get(k); if (!it) return;
  openSheet("Zet in agenda", `<div class="notice"><strong>${esc(it.title)}</strong><span>${esc(range(it.start, it.end))}</span></div>
    <p class="muted small" style="margin:0">${esc(it.hint || "")} Kies de agenda die je gebruikt:</p>
    <a class="btn block" href="${esc(googleCalUrl(it))}" target="_blank" rel="noopener">Google Agenda</a>
    <button class="btn ghost block" data-action="ics" data-k="${k}">iPhone of Outlook agenda</button>
    <button class="btn ghost block" data-action="closesheet">Klaar</button>`);
}
function downloadIcs(k) {
  const it = calItems.get(k); if (!it) return;
  const url = URL.createObjectURL(new Blob([icsFile(it)], { type: "text/calendar;charset=utf-8" }));
  const a = document.createElement("a"); a.href = url; a.download = "parkeren-jutfasehof.ics";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
// Herinnering voor wie een plek van een buur gebruikt: een kwartier voor de eindtijd de auto wegzetten.
const calForClaim = (c) => ({ title: `Auto wegzetten van ${plekVan(c.spot)}`, start: c.until - 15 * MIN, end: c.until, desc: `Je hebt ${plekVan(c.spot)} geclaimd tot ${when(c.until)}.`, alarmMin: 0, hint: "Je krijgt een kwartier voor de eindtijd een herinnering om je auto weg te zetten." });
// Voor de eigenaar: de periode dat de plek vrijgegeven is.
const calForRelease = (spot, a, b) => ({ title: "Parkeerplek vrijgegeven", start: a, end: b, desc: `${mineLabel(spot)} is vrijgegeven in ${APP}. Tot ${when(b)} kan een buur erop staan.`, alarmMin: 30, hint: "Zo zie je in je agenda wanneer je plek vrijgegeven is." });

/* ---------- plattegrond ---------- */
const GEO = {};
["P19","P18","P17","P16","P15"].forEach((p, i) => GEO[p] = { x: 20, y: 160 + i * 80 });
["P08","P09","P10","P11","P12","P13","P14"].forEach((p, i) => GEO[p] = { x: 260, y: 20 + i * 80 });
function renderMap(wins, target = "#map", mode = "status") {
  const t = T();
  let svg = "";
  for (const p of SPOTS) {
    const g = GEO[p], o = ownerOf(p);
    const mine = st.house && o === st.house;
    let s = statusAt(p, t, wins);
    if (mode === "link") s = mine ? { cls: "linkmine", text: "jouw plek" } : o ? { cls: "own", text: "" } : { cls: "unknown", text: "tik = mijn plek" };
    if (mode === "show") s = mine ? { cls: "linkmine", text: "jouw plek" } : o ? { cls: "own", text: "" } : { cls: "unknown", text: "" };
    const big = spotName(p) || "?";
    svg += `<g class="spot ${s.cls}${mine && mode !== "link" ? " mine" : ""}" data-action="${mode === "link" ? "linktap" : mode === "show" ? "" : "spot"}" data-spot="${p}" tabindex="0" role="button" aria-label="${esc(spotNr(p))}: ${esc(s.cls === "free" ? "vrij " + s.text : s.text)}">
      <rect x="${g.x + 3}" y="${g.y + 3}" width="94" height="74" rx="5"/>
      <text class="pnum" x="${g.x + 50}" y="${g.y + 40}" text-anchor="middle">${esc(big)}</text>
      <text class="pstate" x="${g.x + 50}" y="${g.y + 62}" text-anchor="middle">${esc(s.text)}</text>
      ${hasCharger(p) ? `<circle class="boltbg" cx="${g.x + 82}" cy="${g.y + 18}" r="11"/><path class="bolt" transform="translate(${g.x + 76} ${g.y + 9}) scale(.9)" d="M8 0L0 11h5l-2 9 9-12H7z"/>` : ""}</g>`;
  }
  const box = $(target); if (!box) return;
  box.innerHTML = `<svg viewBox="-95 -45 570 690" role="img" aria-label="Plattegrond parkeerterrein">
    <g transform="rotate(22 190 300)">
      <rect x="125" y="-20" width="130" height="640" fill="var(--paving)"/>
      <rect x="0" y="150" width="18" height="420" fill="var(--verge)"/>
      <rect x="362" y="10" width="18" height="580" fill="var(--verge)"/>
      <line x1="190" y1="10" x2="190" y2="590" stroke="var(--muted)" stroke-opacity=".35" stroke-width="2" stroke-dasharray="14 12"/>
      <rect x="22" y="40" width="96" height="100" rx="3" fill="var(--surface)" stroke="var(--line)" stroke-width="1.5"/>
      <text x="70" y="96" text-anchor="middle" font-family="var(--display)" font-size="17" fill="var(--muted)">trafo</text>
      ${svg}
    </g></svg>`;
}

/* ---------- kaart ---------- */
// Standaard "nu"; tik op de balk voor de draaischijven, "Nu" zet het terug.
let momentWheels = null;
const clockSvg = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`;
const calSvg = `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>`;
function mountMoment() {
  const host = $("#momentBar");
  host.innerHTML = `<div class="momentrow" id="momentRow">
      <button type="button" class="momentbtn" id="momentBtn" aria-expanded="false"><span class="ico"></span><span class="mtxt"></span><svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></button>
      <button type="button" class="momentnow" id="momentNow" hidden aria-label="Terug naar nu"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg>Nu</button>
    </div>
    <div class="tfw" id="momentWheels" hidden></div>`;
  $("#momentBtn").addEventListener("click", () => {
    const box = $("#momentWheels"), open = box.hidden;
    if (!open) momentWheels?.flush();
    box.hidden = !open; $("#momentBtn").setAttribute("aria-expanded", open);
    if (open) momentWheels = new Wheels(box, { get: () => st.moment ?? ceilQ(now()), set: (v) => { st.moment = v; render(); }, min: () => floorQ(now()) });
  });
  regPanel({ box: $("#momentWheels"), owns: (t) => $("#momentBtn").contains(t), close: () => { $("#momentWheels").hidden = true; $("#momentBtn").setAttribute("aria-expanded", "false"); }, wheels: () => momentWheels });
  $("#momentNow").addEventListener("click", () => setMoment(null));
}
function setMoment(v) {
  st.moment = v == null || v <= now() ? null : v;
  const box = $("#momentWheels"); if (box) { box.hidden = true; $("#momentBtn").setAttribute("aria-expanded", "false"); }
  render();
}
function renderMoment() {
  const sel = st.moment;
  $("#momentRow").classList.toggle("other", sel != null);
  const b = $("#momentBtn");
  b.querySelector(".ico").outerHTML = (sel == null ? clockSvg : calSvg).replace("<svg", '<svg class="ico"');
  b.querySelector(".mtxt").innerHTML = sel == null
    ? `<span class="d">Nu</span><span class="t">${esc(clean(fDay.format(now())))} ${hm(now())} · tik voor een ander moment</span>`
    : `<span class="d">${esc(dayWord(sel))} ${hm(sel)}</span><span class="t">${esc(fLong.format(sel))}</span>`;
  b.setAttribute("aria-label", sel == null ? "Nu. Tik om een ander moment te kiezen" : `${dayWord(sel)} ${hm(sel)}. Tik om een ander moment te kiezen`);
  $("#momentNow").hidden = sel == null;
}
function renderOptions(wins) {
  const t = T();
  let free = []; const taken = [];
  for (const p of SPOTS) { const s = statusAt(p, t, wins); if (s.cls === "free") free.push([p, s]); else if (s.cls === "claimed") taken.push([p, s]); }
  $("#freeCount").textContent = free.length;
  $("#freeLabel").textContent = free.length === 1 ? "plek vrij" : "plekken vrij";
  const anyCharger = SPOTS.some(hasCharger);
  $("#chargeStat").hidden = !anyCharger || !free.length;
  $("#chargeCount").textContent = free.filter(([p]) => hasCharger(p)).length;
  const oc = $("#onlyCharger"); oc.hidden = !anyCharger; oc.setAttribute("aria-pressed", st.onlyCharger && anyCharger);
  $("#optTitle").textContent = st.moment == null ? "Nu vrij" : `Vrij ${dayWord(t)} om ${hm(t)}`;
  const hasSpot = !!(st.house && spotsOf(st.house).length);
  $("#releaseBtn").hidden = !hasSpot;
  $("#actions").classList.toggle("one", !hasSpot);
  if (st.onlyCharger && anyCharger) {
    const all = free.length; free = free.filter(([p]) => hasCharger(p));
    if (!free.length && all) { $("#options").innerHTML = `<div class="empty">Er ${all === 1 ? "is 1 plek" : `zijn ${all} plekken`} vrij, maar geen met laadpaal. <button class="btn sm ghost" data-action="onlycharger">Toon alle vrije plekken</button></div>`; return; }
  }
  let html = "";
  if (!free.length) {
    const next = wins.map(w => ({ w, s: statusAt(w.spot, Math.max(w.start, t), wins) })).find(x => x.w.start > t && x.s.cls === "free");
    html = `<div class="empty"><span>${st.moment == null ? "Op dit moment is er geen plek vrij." : "Op dat moment is er geen plek vrij."}</span>
      ${next ? `<span>Eerstvolgende: <strong>${esc(plekVan(next.w.spot))}</strong> vanaf ${esc(when(next.w.start))}. <a href="#" data-action="moment" data-v="${next.w.start}">Bekijk</a></span>` : ""}</div>`;
  } else {
    html = free.map(([p, s]) => {
      const mine = st.house && s.w.house === st.house;
      const canClaim = !mine && st.house && s.freeUntil > now();
      return `<div class="card is-free optcard tap" ${tapSpot(p)} aria-label="Planning van ${esc(mine ? "jouw plek" : plekVan(p))}"><div class="optmain">
          <div class="big">vrij tot ${esc(when(s.freeUntil))}</div>
          <div class="sub">${mine ? "jouw plek" : `plek van ${esc(spotNr(p))}`}${hasCharger(p) ? ` ${boltPill}` : ""}${s.w.src === "rec" ? ` <span class="pill neutral">wekelijks</span>` : ""}</div>
          ${s.w.note ? `<div class="note">${esc(s.w.note)}</div>` : ""}</div>
        ${canClaim ? `<button class="btn green sm" data-action="claimsheet" data-key="${s.w.key}">Claim</button>` : ""}</div>`;
    }).join("");
  }
  $("#options").innerHTML = html;
}
// Kaart: alleen wat nu dringend is, als korte regel. Tik je erop, dan ga je naar die claim bij Activiteit.
function renderNotices(wins) {
  const n = now(), urgent = [];
  if (st.house) {
    for (const c of st.claims) {
      if (c.house !== st.house) continue;
      const gone = !(c.until > c.from);
      if (c.earlyReturn && (gone ? c.earlyReturn > n - D : c.until > n)) {
        urgent.push(`<button type="button" class="notice warn linkrow" data-action="focus" data-item="c-${c.id}"><strong>Nr ${esc(c.owner)} komt eerder terug</strong><span>${gone ? "Je claim vervalt." : `Zet je auto weg voor ${esc(when(c.earlyReturn))}.`} Bekijk ›</span></button>`);
      } else if (!gone && c.from <= n && c.until > n && c.until - n <= H) {
        urgent.push(`<button type="button" class="notice amber linkrow" data-action="focus" data-item="c-${c.id}"><strong>Je claim loopt om ${esc(hm(c.until))} af</strong><span>Op ${esc(plekVan(c.spot))}. Bekijk ›</span></button>`);
      }
    }
  }
  $("#urgent").innerHTML = urgent.join("");
  const badge = activityBadge(wins);
  const bd = $("#actBadge"); bd.hidden = !badge || st.tab === "activiteit"; bd.textContent = badge;
}
function renderBanner() {
  const b = [];
  // Alleen als iemand de rondleiding heeft weggeklikt zonder plek te koppelen.
  if (st.house && st.spotsLoaded && !spotsOf(st.house).length && !st.ob) b.push(`<div class="notice green"><span>Je hebt nog geen parkeerplek gekoppeld. Dat doe je bij <a href="#instellingen" data-action="goto" data-tab="instellingen">Instellingen</a>.</span></div>`);
  if (!navigator.onLine) b.unshift(`<div class="notice warn"><strong>Geen internet</strong><span>Je ziet mogelijk niet de laatste stand. Zodra je weer verbinding hebt, werkt alles weer bij.</span></div>`);
  const m = milestone();
  if (m) b.push(`<div class="notice green"><strong>${m.n} keer gedeeld!</strong><span>Sinds de start van de buurtteller hebben buren al ${m.n} keer elkaars plek gebruikt.${m.hours >= 2 ? ` Samen zo'n ${m.hours} uur niet op straat geparkeerd.` : ""}</span>
    <div class="row" style="margin-top:6px"><button class="btn sm ghost" data-action="mileok" data-v="${m.n}">Leuk, sluiten</button></div></div>`);
  $("#banner").innerHTML = b.join("");
  $("#whoami").textContent = st.house ? `nr ${st.house}` : "";
}

/* ---------- vrijgeven (formulier, in het tabblad en in een paneel) ---------- */
function mountReleaseForm(host, opts = {}) {
  const my = st.house ? spotsOf(st.house) : [];
  if (!my.length) {
    host.innerHTML = `<div class="notice green"><span>Koppel eerst je plek bij <a href="#instellingen" data-action="goto" data-tab="instellingen">Instellingen</a>.</span></div>`;
    return;
  }
  const sel = new Set(opts.spot && my.includes(opts.spot) ? [opts.spot] : [my[0]]);
  const days = new Set([1, 2, 3, 4, 5]);
  let mode = "once";
  const idp = "rel" + rid();
  host.innerHTML = `<form class="flat" novalidate>
      ${my.length > 1 ? `<div class="field"><span class="lbl">Welke plek</span><div class="chips" data-r="spots"></div></div>` : ""}
      <div class="field"><span class="lbl">Hoe vaak</span><div class="chips" data-r="mode"></div></div>
      <div data-r="once"></div>
      <div data-r="rec" class="flat" hidden>
        <div class="field"><span class="lbl">Op deze dagen</span><div class="chips" data-r="days"></div></div>
        <div class="two">
          <div class="field"><label for="${idp}rf">Van</label><input type="time" id="${idp}rf" value="08:00" step="900"></div>
          <div class="field"><label for="${idp}ru">Tot</label><input type="time" id="${idp}ru" value="18:00" step="900"></div>
        </div>
        <p class="muted small" style="margin:0">Ligt de eindtijd voor de begintijd, dan loopt het door tot de volgende dag.</p>
      </div>
      <div class="field"><label for="${idp}n">Opmerking (mag leeg)</label><input type="text" id="${idp}n" maxlength="140" placeholder="Bijv. graag recht parkeren"></div>
      <div class="err" data-r="err" hidden></div>
      <button class="btn block" type="submit">Mijn plek vrijgeven</button>
    </form>`;
  const q = (k) => host.querySelector(`[data-r="${k}"]`);
  const rng = rangeField(q("once"), { fromNow: true, from: now(), until: at(now(), 1, 8), quick: true, durLabel: "Vrij voor" });
  const paint = () => {
    if (q("spots")) q("spots").innerHTML = my.map(p => `<button type="button" class="chip" data-sp="${p}" aria-pressed="${sel.has(p)}">${esc(mineLabel(p))}</button>`).join("");
    q("mode").innerHTML = `<button type="button" class="chip" data-mode="once" aria-pressed="${mode === "once"}">Eenmalig</button><button type="button" class="chip" data-mode="rec" aria-pressed="${mode === "rec"}">Elke week</button>`;
    q("once").hidden = mode !== "once"; q("rec").hidden = mode !== "rec";
    q("days").innerHTML = DAYS.map(([d, l]) => `<button type="button" class="chip" data-day="${d}" aria-pressed="${days.has(d)}">${l}</button>`).join("");
  };
  host.addEventListener("click", (e) => {
    const sp = e.target.closest("[data-sp]"), md = e.target.closest("[data-mode]"), dy = e.target.closest("[data-day]");
    if (sp) { sel.has(sp.dataset.sp) ? sel.delete(sp.dataset.sp) : sel.add(sp.dataset.sp); paint(); }
    if (md) { mode = md.dataset.mode; paint(); }
    if (dy) { const d = Number(dy.dataset.day); days.has(d) ? days.delete(d) : days.add(d); paint(); }
  });
  host.querySelector("form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const err = q("err"); showErr(err, "");
    const btn = host.querySelector('button[type="submit"]');
    btn.disabled = true;
    try {
      await submitRelease({ spots: [...sel], mode, range: rng.get(), days: [...days], ft: $(`#${idp}rf`).value, ut: $(`#${idp}ru`).value, note: $(`#${idp}n`).value.trim().slice(0, 140) }, (m) => showErr(err, m));
    } finally { btn.disabled = false; }
  });
  paint();
}
function releaseSheet(spot) {
  openSheet("Mijn plek vrijgeven", `<div id="relSheet"></div>`);
  mountReleaseForm($("#relSheet"), { spot });
}

/* ---------- verzoeken ---------- */
function requestSheet(editId) {
  const ed = editId ? st.requests.find(r => r.id === editId && r.house === st.house && !r.offeredSpot) : null;
  if (editId && !ed) { toast("Dit verzoek bestaat niet meer of is al geregeld."); return; }
  const from = ed ? ed.from : st.moment ?? ceilQ(now() + 15 * MIN);
  openSheet(ed ? "Verzoek aanpassen" : "Vraag om een plek", `<p class="muted small" style="margin:0">Buren zien je verzoek bij Activiteit en kunnen hun plek aanbieden.</p>
    <form id="reqForm" class="flat" novalidate>
      <div id="reqRange" class="flat"></div>
      <div id="reqFit" class="flat"></div>
      <div class="field"><label for="reqNote">Waarvoor (mag leeg)</label><input type="text" id="reqNote" maxlength="140" placeholder="Bijv. ouders komen eten"></div>
      <div class="err" id="reqErr" hidden></div>
      <button class="btn block" type="submit">${ed ? "Opslaan" : "Verzoek plaatsen"}</button>
    </form>`);
  let rr = null;
  const past = ed && ed.from <= now();
  rr = rangeField($("#reqRange"), { from: past ? now() : from, until: ed ? ed.until : from + 3 * H, fromNow: past, quick: true, durLabel: "Duur", onChange: () => rr && paintReqFit(rr.get()) });
  if (ed) { $("#reqNote").value = ed.note || ""; $("#reqForm").dataset.edit = ed.id; }
  paintReqFit(rr.get());
  $("#reqForm").addEventListener("submit", (ev) => submitRequest(ev, rr));
}
// Terwijl je een periode kiest: is er al een plek vrij, of heb je zelf al een plek?
function paintReqFit({ from, until }) {
  const box = $("#reqFit"); if (!box) return;
  const a = Math.max(from, floorQ(now()));
  if (!(until > a)) { box.innerHTML = ""; return; }
  const fits = fitsFor(a, until, windows()).slice(0, 3);
  const mine = myClaimsIn(a, until);
  box.innerHTML = (mine.length ? `<div class="notice amber"><strong>Je hebt al een plek in deze periode</strong><span>${mine.map(c => `${esc(PlekVan(c.spot))}, ${esc(range(c.from, c.until))}`).join("; ")}. Plaats alleen een verzoek als je nog een plek nodig hebt.</span></div>` : "")
    + (fits.length ? `<div class="notice green"><strong>Er is al een plek vrij in deze periode</strong><span>Dan hoef je geen verzoek te plaatsen.</span>
      ${fits.map(w => `<div class="fitrow"><span>${esc(PlekVan(w.spot))}${hasCharger(w.spot) ? " · laadpaal" : ""}</span>${fitBtn(w, a, until)}</div>`).join("")}</div>` : "");
}
/* ---------- passende plekken ---------- */
// Plekken van anderen die de hele periode [a, b) vrij en ongeclaimd zijn.
function fitsFor(a, b, wins) {
  const out = [];
  for (const p of SPOTS) {
    const o = ownerOf(p); if (!o || o === st.house) continue;
    const w = freeDuring(p, a, b, wins); if (w) out.push(w);
  }
  return out;
}
function myClaimsIn(a, b) { return liveClaims().filter(c => c.house === st.house && c.from < b && c.until > a); }
function fitBtn(w, a, b, reqId) {
  return `<button class="btn green sm" data-action="claimfit" data-key="${w.key}" data-from="${a}" data-until="${b}"${reqId ? ` data-req="${reqId}"` : ""}>Claim voor deze periode</button>`;
}
// Eigen open verzoek waarvoor nu een passende plek vrij is.
function reqFit(r, wins) {
  if (r.offeredSpot || !(r.until > now())) return null;
  const a = Math.max(r.from, floorQ(now()));
  const w = fitsFor(a, r.until, wins)[0];
  return w ? { w, a } : null;
}
// Na een eigen claim: overlapt die met een eigen open verzoek? Vraag wat ermee moet.
function reqQuestionHtml(f, u, skipId) {
  const list = st.requests.filter(r => r.house === st.house && !r.offeredSpot && !r.keep && r.id !== skipId && r.until > now() && r.from < u && r.until > f);
  return list.map(r => {
    const a = Math.max(r.from, now()), full = f <= a && u >= r.until;
    const del = `<button class="btn ${full ? "" : "ghost "}sm" data-action="reqdecide" data-id="${r.id}" data-v="del">Verzoek annuleren</button>`;
    const keep = `<button class="btn ${full ? "ghost " : ""}sm" data-action="reqdecide" data-id="${r.id}" data-v="keep">Verzoek laten staan</button>`;
    return `<div class="notice reqq">${full
      ? `<strong>Je had ook een verzoek voor ${esc(range(r.from, r.until))}</strong><span>Daar heb je nu een plek voor. Annuleer je het, dan zien buren het niet meer.</span>`
      : `<strong>Je hebt ook een verzoek voor ${esc(range(r.from, r.until))}</strong><span>Je claim dekt daar een deel van. Laat je het staan, dan blijft het hele verzoek open, bijvoorbeeld voor een tweede auto.</span>`}
      <div class="row" style="margin-top:6px">${full ? del + keep : keep + del}</div></div>`;
  }).join("");
}
async function reqDecide(id, v, el) {
  const box = el.closest(".reqq");
  const ok = await guard(() => v === "del" ? deleteDoc(doc(fs, "requests", id)) : updateDoc(doc(fs, "requests", id), { keep: true }));
  if (ok && box) box.innerHTML = `<span>${v === "del" ? "Je verzoek is geannuleerd." : "Je verzoek blijft staan."}</span>`;
}
/* ---------- buurtteller ---------- */
const monthKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
// Tellers per maand en in totaal; namen worden niet bewaard, alleen huisnummers voor je eigen bijdrage.
function bumpStats({ r = 0, c = 0, min = 0, house = st.house, at: when0 = null }) {
  if (!house) return;
  const t = when0 || now(), mins = Math.round(min);
  const m = { houses: { [house]: true }, byHouse: { [house]: {} }, updatedAt: t }, tot = { updatedAt: t };
  if (r) { m.releases = increment(r); m.byHouse[house].r = increment(r); tot.releases = increment(r); }
  if (c) { m.claims = increment(c); m.byHouse[house].c = increment(c); m.days = { [String(new Date(t).getDate())]: increment(c) }; tot.claims = increment(c); }
  if (c < 0) delete m.houses;
  if (mins) { m.minutes = increment(mins); tot.minutes = increment(mins); }
  setDoc(doc(fs, "stats", monthKey(t)), m, { merge: true }).catch(e => console.warn("stats", e));
  setDoc(doc(fs, "stats", "total"), tot, { merge: true }).catch(e => console.warn("stats", e));
}
function isoWeek(t) {
  const d = new Date(t); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
  const w1 = new Date(d.getFullYear(), 0, 4);
  return 1 + Math.round(((d - w1) / D - 3 + ((w1.getDay() + 6) % 7)) / 7);
}
const MILESTONES = [25, 50, 100, 250, 500, 1000];
// Een mijlpaal is twee weken te zien; wie later lid wordt, krijgt geen oude mijlpalen.
function milestone() {
  if (!st.member || !st.stats.total) return null;
  const tot = st.stats.total, n = MILESTONES.filter(x => (tot.claims || 0) >= x).pop();
  if (!n || (st.member.mile || 0) >= n) return null;
  const at = (tot.miles || {})[n];
  if (!at) {
    if (!milestone.saving) { milestone.saving = true; setDoc(doc(fs, "stats", "total"), { miles: { [n]: now() } }, { merge: true }).catch(e => console.warn(e)).finally(() => { milestone.saving = false; }); }
    return null;
  }
  if (now() - at > 14 * D) return null;
  return { n, hours: Math.round((tot.minutes || 0) / 60) };
}
function renderBuurt() {
  const t = now(), m = st.stats[monthKey(t)] || {}, cl = m.claims || 0;
  const a = $("#buurtA");
  a.hidden = !cl;
  a.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/></svg><span>Deze maand <strong>${cl} keer</strong> een plek gedeeld in de buurt ›</span>`;
  // Balkjes per week van deze maand.
  const d0 = new Date(t), y = d0.getFullYear(), mo = d0.getMonth(), last = new Date(y, mo + 1, 0).getDate();
  const weeks = [];
  for (let d = 1; d <= last; d++) {
    const wk = isoWeek(new Date(y, mo, d).getTime());
    let e = weeks.find(x => x.wk === wk); if (!e) weeks.push(e = { wk, n: 0, now: false });
    e.n += (m.days || {})[String(d)] || 0;
    if (d === d0.getDate()) e.now = true;
  }
  const max = Math.max(1, ...weeks.map(x => x.n));
  const mine = (m.byHouse || {})[st.house] || {};
  const tile = (v, l, cls = "") => `<div class="btile"><b class="${cls}">${v}</b><span>${l}</span></div>`;
  const maand = new Intl.DateTimeFormat("nl-NL", { month: "long" }).format(t);
  $("#buurtB").innerHTML = `<h2>Samen gedeeld in ${esc(maand)}</h2>
    <div class="btiles">${tile(m.releases || 0, "keer vrijgegeven")}${tile(cl, "keer geclaimd", "free")}${tile(Math.max(0, Math.round((m.minutes || 0) / 60)), "uur gebruikt")}${tile(Object.keys(m.houses || {}).length, "adressen deden mee")}</div>
    <div class="bweeks" aria-label="Claims per week">${weeks.map(x => `<div class="bw"><i class="${x.now ? "now" : ""}" style="height:${Math.round(4 + 30 * x.n / max)}px"></i><span>wk ${x.wk}</span></div>`).join("")}</div>
    <p class="muted small" style="margin:0">${mine.r > 0 || mine.c > 0 ? `Nr ${esc(st.house)} ${[mine.r > 0 ? `gaf deze maand ${mine.r} keer vrij` : "", mine.c > 0 ? `claimde ${mine.r > 0 ? "" : "deze maand "}${mine.c} keer` : ""].filter(Boolean).join(" en ")}. Dank je!` : "Geef je plek vrij als je weg bent, dan telt die hier mee."}</p>`;
}
/* ---------- activiteit ---------- */
// Elk ding staat één keer. Wat er met een ding gebeurt (geregeld, aangepast, geannuleerd), staat als label op dat ding.
// "nieuw" = gebeurd nadat je Activiteit voor het laatst bekeek (per toestel onthouden).
const seenStore = {
  get() { try { return Number(localStorage.getItem("pz_actseen")) || 0; } catch { return st.seenMem || 0; } },
  set(v) { st.seenMem = v; try { localStorage.setItem("pz_actseen", String(v)); } catch {} },
};
const isNew = (t) => !!t && t > (st.seenBase ?? seenStore.get());
const newPill = (t) => (isNew(t) ? ` <span class="pill new">nieuw</span>` : "");
const lab = (kind, html, attrs = "") => `<div class="lab ${kind}"${attrs ? " " + attrs : ""}>${html}</div>`;
// Alles wat over één plek gaat, opent bij een tik de planning van die plek (net als op de kaart).
const tapSpot = (p) => `data-action="spot" data-spot="${p}" role="button" tabindex="0"`;
const plekNaam = (p) => (spotsOf(st.house).length > 1 ? `plek ${esc(spotName(p))}` : "je plek");

// Kan ik deze buur helpen met plek p? null = nee (een ander staat er dan al).
function offerInfo(p, r, wins, n) {
  const a = Math.max(r.from, n);
  const other = liveClaims().find(c => c.spot === p && c.from < r.until && c.until > a);
  if (other) return { ok: false, text: `${spotsOf(st.house).length > 1 ? `Plek ${esc(spotName(p))} is` : "Je plek is"} dan bezet door nr ${esc(other.house)}.` };
  return { ok: true, free: !!freeDuring(p, a, r.until, wins) };
}
function otherReqCard(r, wins, n) {
  const my = st.house ? spotsOf(st.house) : [];
  const infos = my.map(p => ({ p, ...offerInfo(p, r, wins, n) }));
  const can = infos.filter(i => i.ok);
  const line = !my.length ? "" : can.length ? (can.some(i => i.free) ? "Je plek is dan vrij." : "Je geeft je plek daarmee vrij voor die tijd.") : infos.map(i => i.text).join(" ");
  return `<div class="card" data-item="q-${r.id}"><div class="big">Nr ${esc(r.house)} zoekt een plek${newPill(r.createdAt)}</div>
    <div class="when">${esc(range(r.from, r.until))}</div>${r.note ? `<div class="note">${esc(r.note)}</div>` : ""}
    ${line ? `<div class="muted small">${line}</div>` : ""}
    ${can.length ? `<div class="row">${can.map(i => `<button class="btn green sm" data-action="offer" data-id="${r.id}" data-spot="${i.p}">${my.length > 1 ? `Bied plek ${esc(spotName(i.p))} aan` : "Bied aan"}</button>`).join("")}</div>` : ""}</div>`;
}
function otherRequestsHtml(wins) {
  const n = now();
  const list = st.requests.filter(r => r.until > n && !r.offeredSpot && r.house !== st.house).sort((a, b) => a.from - b.from);
  return list.length ? list.map(r => otherReqCard(r, wins, n)).join("") : `<div class="empty">Er zoekt nu niemand een plek.</div>`;
}
function requestsListSheet() { openSheet("Buren zoeken een plek", `<div class="list">${otherRequestsHtml(windows())}</div>`); }
function myRequestsHtml(list, wins) {
  return list.map(r => { const fit = reqFit(r, wins); return `<div class="card" data-item="q-${r.id}"><div class="big">${esc(range(r.from, r.until))}</div>
    ${r.note ? `<div class="note">${esc(r.note)}</div>` : ""}
    ${fit ? lab("green tap", `<strong>Er is nu een plek vrij:</strong> ${esc(plekVan(fit.w.spot))}${hasCharger(fit.w.spot) ? " · laadpaal" : ""} ›<div class="row" style="margin-top:6px">${fitBtn(fit.w, fit.a, r.until, r.id)}</div>`, tapSpot(fit.w.spot)) : ""}
    <div class="row"><button class="btn ghost sm" data-action="reqedit" data-id="${r.id}">Aanpassen</button><button class="btn ghost sm" data-action="delreq" data-id="${r.id}">Annuleren</button>
    <a class="btn wa sm" href="${esc(waShare(groupMsg(r.from, r.until, r.note)))}" target="_blank" rel="noopener">${waIcon}App de buurtgroep</a></div></div>`; }).join("");
}
function myClaimCard(c, n) {
  const r = reqOfClaim(c), gone = !(c.until > c.from);
  const by = c.by && c.by !== st.house ? c.by : (!c.by && r && r.offeredBy && !r.selfClaim ? r.offeredBy : null);
  const items = `c-${c.id}${c.req ? ` q-${c.req}` : r ? ` q-${r.id}` : ""}`;
  let labels = "";
  if (gone) labels += lab("red", `<strong>Vervallen.</strong> Nr ${esc(c.owner)} komt eerder terug, je kunt hier toch niet staan.`);
  else if (c.earlyReturn) labels += lab("red", `<strong>Nr ${esc(c.owner)} komt eerder terug.</strong> Zet je auto weg voor ${esc(when(c.earlyReturn))}.`);
  else if (c.from <= n && c.until - n <= H) labels += lab("amber", `<strong>Loopt om ${esc(hm(c.until))} af.</strong>`);
  if (by) labels += lab("green", `Geregeld door nr ${esc(by)}${newPill(c.createdAt)}`);
  const via = r ? `<div class="note">Via je verzoek${r.note ? `: ${esc(r.note)}` : ""}</div>` : "";
  const bezoek = gone ? bezoekBtn("bezoekVervalt", spotVars(c.spot)) : c.earlyReturn ? bezoekBtn("bezoekWeg", { ...spotVars(c.spot), eindtijd: when(c.earlyReturn) }) : bezoekBtn("bezoek", { ...spotVars(c.spot), tijd: mRange(c.from, c.until) });
  return `<div class="card tap ${gone ? "is-gone" : "is-claimed"}" data-item="${items}" ${tapSpot(c.spot)}><div class="big">Plek van ${esc(spotNr(c.spot))}</div>
    <div class="when">${gone ? "Vervallen" : esc(range(c.from, c.until))}</div>${via}${labels}
    <div class="row">${gone ? "" : `${c.from <= n ? `<button class="btn ghost sm" data-action="unclaim" data-id="${c.id}" data-spot="${c.spot}">Ik ben weg</button>` : ""}<button class="btn ghost sm" data-action="claimedit" data-id="${c.id}" data-spot="${c.spot}">Aanpassen</button>${calBtn(calForClaim(c))}${waBtns(c.owner, msg("eigenaarStaat", { tijd: mRange(c.from, c.until) }))}`}${bezoek}</div></div>`;
}
const recText = (r) => `Elke ${DAYS.filter(([d]) => (r.days || []).includes(d)).map(([, l]) => l).join(" ")} · ${r.fromTime} tot ${r.untilTime}`;
function mySpotHtml(wins, n) {
  const my = spotsOf(st.house);
  if (!my.length) return `<div class="empty">Je hebt nog geen plek gekoppeld. <button class="btn sm" data-action="goto" data-tab="instellingen">Plek koppelen</button></div>`;
  const multi = my.length > 1, tag = (p) => (multi ? `<span class="pill neutral">${esc(mineLabel(p))}</span> ` : "");
  const once = wins.filter(w => w.house === st.house && w.src === "once" && w.end > n).sort((a, b) => a.start - b.start);
  const recs = st.recurring.filter(r => r.house === st.house);
  let html = `<div class="subhead">Vrijgegeven</div>`;
  if (!once.length && !recs.length) html += `<div class="empty">Je plek is niet vrijgegeven.</div>`;
  html += once.map(w => `<div class="card is-free tap" ${tapSpot(w.spot)}><div class="big">${tag(w.spot)}${esc(range(w.start, w.end))}</div>${w.note ? `<div class="note">${esc(w.note)}</div>` : ""}
    <div class="row"><button class="btn ghost sm" data-action="earlysheet" data-key="${w.key}">Aanpassen</button>${calBtn(calForRelease(w.spot, w.start, w.end))}</div></div>`).join("");
  html += recs.map(r => `<div class="card is-free tap" ${tapSpot(r.spot)}><div class="big">${tag(r.spot)}${esc(recText(r))}</div>
    <div class="row"><button class="btn ghost sm" data-action="recsheet" data-id="${r.id}">Aanpassen</button></div></div>`).join("");
  // De knop staat er altijd, ook als je al iets hebt vrijgegeven.
  html += `<button class="btn block" data-action="releasesheet">${clockIcon}Mijn plek vrijgeven</button>`;
  // Bezet door buren: lopende en komende claims, plus wat er de afgelopen dag is geannuleerd of eerder gestopt.
  const claims = liveClaims().filter(c => my.includes(c.spot) && c.house !== st.house && c.until > n).sort((a, b) => a.from - b.from);
  const log = (st.claimLog || []).filter(e => e.owner === st.house && e.house !== st.house && e.at > n - D);
  const gone = log.filter(e => e.kind !== "change").map(e => ({ t: e.kind === "cancel" ? e.was[0] : e.at, html: `<div class="segrow is-gone tap" data-item="l-${e.id} c-${e.claim}" ${tapSpot(e.spot)}><i class="dot"></i><div><strong>Nr ${esc(e.house)} ${e.kind === "cancel" ? "heeft geannuleerd" : "is eerder weg"}${newPill(e.at)}</strong><span>${multi ? `${esc(mineLabel(e.spot))} · ` : ""}${e.kind === "cancel" ? `Was ${esc(range(e.was[0], e.was[1]))}` : `De claim liep tot ${esc(when(e.was[1]))}`}</span></div></div>` }));
  const seen = new Set();
  const rows = claims.map(c => {
    const ch = log.filter(e => e.kind === "change" && e.claim === c.id).sort((a, b) => b.at - a.at)[0];
    const first = !seen.has(c.house); seen.add(c.house);
    const nieuw = c.by && c.by !== st.house ? c.createdAt : 0;
    return { t: c.from, html: `<div class="segrow tap" data-item="c-${c.id}" ${tapSpot(c.spot)}><i class="dot claimed"></i><div><strong>Nr ${esc(c.house)}${c.from <= n ? " · nu" : ""}${newPill(Math.max(nieuw || 0, ch ? ch.at : 0))}</strong><span>${multi ? `${esc(mineLabel(c.spot))} · ` : ""}${esc(range(c.from, c.until))}${ch ? ` · aangepast, was ${esc(range(ch.was[0], ch.was[1]))}` : ""}</span></div>${first ? claimerWa(c) : ""}</div>` };
  });
  html += `<div class="subhead">Bezet door buren</div>`;
  const all = [...rows, ...gone].sort((a, b) => a.t - b.t);
  html += all.length ? `<div class="card seglist">${all.map(x => x.html).join("")}</div>` : `<div class="empty">Nog niemand.</div>`;
  return html;
}
function activityBadge(wins) {
  if (!st.house) return 0;
  const n = now(), seen = seenStore.get(), my = spotsOf(st.house);
  let k = 0;
  if (my.length) k += st.requests.filter(r => r.until > n && !r.offeredSpot && r.house !== st.house && my.some(p => offerInfo(p, r, wins, n).ok)).length;
  k += st.requests.filter(r => r.house === st.house && reqFit(r, wins)).length;
  for (const c of st.claims) {
    if (c.house === st.house && c.earlyReturn && (c.until > c.from ? c.until > n : c.earlyReturn > n - D)) k++;
    else if (c.house === st.house && c.by && c.by !== st.house && c.createdAt > seen && c.until > n) k++;
    else if (my.includes(c.spot) && c.house !== st.house && c.by && c.by !== st.house && c.createdAt > seen && c.until > n) k++;
  }
  k += (st.claimLog || []).filter(e => e.owner === st.house && e.house !== st.house && e.at > seen && e.at > n - D).length;
  return k;
}
function renderActivity(wins) {
  if (!st.house) { $("#actOthers").innerHTML = ""; $("#actMine").innerHTML = `<div class="empty">Je adres is onbekend. Vraag de beheerder om hulp.</div>`; $("#actSpot").innerHTML = ""; return; }
  const n = now();
  $("#actOthers").innerHTML = otherRequestsHtml(wins);
  const reqs = st.requests.filter(r => r.house === st.house && !r.offeredSpot && r.until > n).sort((a, b) => a.from - b.from);
  const claims = st.claims.filter(c => c.house === st.house && (c.until > c.from ? c.until > n : c.earlyReturn && c.earlyReturn > n - D))
    .sort((a, b) => (b.earlyReturn ? 1 : 0) - (a.earlyReturn ? 1 : 0) || a.from - b.from);
  $("#actMine").innerHTML = (!reqs.length && !claims.length
    ? `<div class="empty">Je hebt nu geen verzoeken of claims.</div>`
    : (reqs.length ? `<div class="subhead">Openstaand</div>${myRequestsHtml(reqs, wins)}` : "")
      + (claims.length ? `<div class="subhead">Geregeld</div>${claims.map(c => myClaimCard(c, n)).join("")}` : ""))
    // De knop staat er altijd, ook als je al een verzoek of claim hebt.
    + `<button class="btn block" data-action="requestsheet">Vraag om een plek</button>`;
  $("#actSpotTitle").textContent = spotsOf(st.house).length > 1 ? "Jouw plekken" : "Jouw plek";
  $("#actSpot").innerHTML = mySpotHtml(wins, n);
  if (st.focus) focusItem(st.focus);
  else if (st.flash && Date.now() < st.flash.until) document.querySelectorAll(`#activiteitView [data-item~="${CSS.escape(st.flash.id)}"]`).forEach(el => el.classList.add("focused"));
}
// Naar een ding springen (na een tik op een melding of op een dringende regel op Kaart).
function focusItem(id) {
  const el = document.querySelector(`#activiteitView [data-item~="${CSS.escape(id)}"]`);
  if (!el) return;
  st.focus = null;
  st.flash = { id, until: Date.now() + 2500 };
  el.scrollIntoView({ block: "center", behavior: "smooth" });
  el.classList.add("focused");
  setTimeout(() => document.querySelectorAll("#activiteitView .focused").forEach(x => x.classList.remove("focused")), 2600);
}
function goFocus(id) { st.focus = id; setTab("activiteit"); render(); setTimeout(() => st.focus && focusItem(st.focus), 50); }
// Aanbieden kan als de plek in die periode niet door een ander geclaimd is.
function canOffer(p, r) {
  return !liveClaims().some(c => c.spot === p && c.from < r.until && c.until > r.from);
}

/* ---------- mijn ---------- */
function renderMine(wins) {
  $("#valHouse").textContent = st.house ? `${STREET} ${st.house}` : "onbekend";
  $("#accountLine").textContent = st.user ? `Ingelogd als ${st.user.email}` : "";
  const my = st.house ? spotsOf(st.house) : [];
  $("#valSpot").textContent = !st.house ? "" : my.length ? (my.length > 1 ? `${my.length} plekken` : "gekoppeld") : "nog niet gekoppeld";
  if (st.house && st.spotsLoaded && !my.length && !renderMine.openedSpot) { $("#setSpot").open = true; renderMine.openedSpot = true; }
  $("#valCharger").textContent = !my.length ? "" : my.some(hasCharger) ? "ja" : "nee";
  $("#setCharger").hidden = !my.length;
  const rec = st.house ? (st.phones[st.house] || {}) : {}, me = (rec.contacts || {})[st.user?.uid];
  $("#valPhone").textContent = me ? `${me.name} · ${me.phone}` : "niet ingevuld";
  $("#phonePanel").hidden = !st.house;
  if (!st.house) {
    $("#spotSetup").innerHTML = "";
    return;
  }
  if (!document.activeElement?.matches?.("#phone,#cname")) { $("#phone").value = me?.phone || ""; $("#cname").value = me?.name || ""; }
  $("#delPhone").hidden = !me;
  const others = contactsOf(st.house).filter(c => c.uid !== st.user.uid);
  const legacy = others.find(c => !c.uid);
  $("#setMates").hidden = !others.length;
  $("#labMates").textContent = `Ook op nr ${st.house}`;
  $("#valMates").textContent = others.map(c => c.name || "nummer zonder naam").join(", ");
  $("#housemates").innerHTML = ""
    + (legacy && !me ? `<div class="notice"><span>Is ${esc(rec.phone)} jouw nummer? Vul je voornaam in en tik op Opslaan, dan staat het er met je naam.</span><div class="row" style="margin-top:6px"><button class="btn sm ghost" data-action="uselegacy">Ja, dit is mijn nummer</button></div></div>` : "")
    + (legacy && me ? `<div class="row"><button class="btn ghost sm" data-action="dellegacy">Nummer zonder naam verwijderen</button></div>` : "");
  if (!$("#linkMap")) $("#spotSetup").innerHTML = `<p class="muted small" style="margin:0">Tik op de kaart op je eigen plek. Nog een keer tikken maakt hem weer los.</p><div class="mapbox" id="linkMap"></div>`;
  renderMap(wins, "#linkMap", "link");
  $("#chargerToggles").innerHTML = my.map(p => `<label class="toggle" for="ch_${p}"><span><strong>${esc(mineLabel(p))}</strong> heeft een openbare laadpaal die buren mogen gebruiken</span><input type="checkbox" id="ch_${p}" data-action="togglecharger" data-spot="${p}" ${hasCharger(p) ? "checked" : ""}></label>`).join("");

}

function render() {
  if (!st.member) return;
  const wins = windows();
  for (const f of [renderBanner, () => renderNotices(wins), renderMoment, () => renderMap(wins), () => renderOptions(wins), () => renderMine(wins), renderBuurt, renderBeheerder, renderPush, () => renderActivity(wins)]) {
    try { f(); } catch (e) { console.error(e); logError("scherm", e); }
  }
  $("#accountId").textContent = st.user ? st.user.uid : "";
  if (st.ob && ["spot", "housemate"].includes(st.ob.steps[st.ob.i])) renderOnboard(); else maybeOnboard();
  renderAdmin();
}

/* ---------- rondleiding ---------- */
// Eerste bewoner van een adres: plek koppelen (verplicht), laadpaal, WhatsApp (optioneel).
// Huisgenoot van een gekoppeld adres: welkom met de plek op de kaart, WhatsApp (optioneel).
// Bestaand lid zonder nummer: alleen één keer de WhatsApp-uitleg.
const TWO_SPOTS = { "27": 2 };
function myContact() { return ((st.phones[st.house] || {}).contacts || {})[st.user.uid]; }
function maybeOnboard() {
  if (!st.member || st.ob || !st.house || !st.spotsLoaded || !st.phonesLoaded || st.pushSupport === undefined) return;
  const hasSpot = spotsOf(st.house).length > 0;
  const needWa = !st.member.waAsked && !myContact();
  let steps;
  // Wie al langer lid is (van voor de rondleiding) en een plek heeft, krijgt geen welkom als huisgenoot.
  const fresh = (st.member.createdAt || 0) > now() - 2 * D;
  const needHome = !st.member.homeAsked && !isStandalone();
  // Meldingen vragen we één keer, alleen als dit toestel ze kan ontvangen (op een iPhone pas vanaf het beginscherm).
  const needPush = !st.member.pushAsked && st.pushSupport === "ok" && Notification.permission === "default";
  if (!st.member.onboarded) steps = !hasSpot ? ["spot", "charger", "wa", "home", "push"] : fresh ? ["housemate", "wa", "home", "push"] : ["wa", "home", "push"];
  else steps = ["wa", "home", "push"];
  if (!needWa) steps = steps.filter(x => x !== "wa");
  if (!needHome) steps = steps.filter(x => x !== "home");
  if (!needPush) steps = steps.filter(x => x !== "push");
  if (!steps.length) { if (!st.member.onboarded) saveMember({ onboarded: true }); return; }
  st.ob = { steps, i: 0 };
  renderOnboard();
}
async function saveMember(fields) {
  Object.assign(st.member, fields);
  try { await updateDoc(doc(fs, "members", st.user.uid), fields); } catch (e) { console.warn(e); }
}
function renderOnboard() {
  const ob = st.ob; if (!ob) return;
  const step = ob.steps[ob.i], my = spotsOf(st.house);
  const dots = ob.steps.length > 1 ? `<div class="obsteps" aria-label="Stap ${ob.i + 1} van ${ob.steps.length}">${ob.steps.map((_, i) => `<i class="${i <= ob.i ? "on" : ""}"></i>`).join("")}</div>` : "";
  // Bestaande buren krijgen geen "welkom", alleen een titel per stap.
  const welcome = ["spot", "housemate"].includes(ob.steps[0]);
  const title = welcome ? "Welkom bij Parkeren Jutfasehof" : step === "wa" ? "Bereikbaar via WhatsApp?" : step === "push" ? "Meldingen op je telefoon?" : "Zet de app op je beginscherm";
  let body = "";
  if (step === "spot") {
    const need = TWO_SPOTS[st.house] || 1;
    body = `${dots}<p style="margin:0">Tik op de kaart op je eigen parkeerplek.${need > 1 ? ` Je woning heeft ${need} plekken: tik ze allebei aan.` : ""}</p>
      <div class="mapbox" id="obMap"></div>
      <button class="btn block" data-action="obnext" ${my.length ? "" : "disabled"}>${my.length ? "Volgende" : "Tik eerst je plek aan"}</button>`;
  } else if (step === "housemate") {
    body = `${dots}<p style="margin:0">Welkom! ${my.length > 1 ? "De plekken" : "De plek"} van nr ${esc(st.house)} ${my.length > 1 ? "zijn" : "is"} al gekoppeld door een huisgenoot. Op de kaart zie je welke.</p>
      <div class="mapbox" id="obMap"></div>
      <button class="btn block" data-action="obnext">Volgende</button>`;
  } else if (step === "charger") {
    body = `${dots}<p style="margin:0">Heeft je plek een <strong>openbare laadpaal</strong> die buren mogen gebruiken?</p>
      <div class="row"><button class="btn" data-action="obcharger" data-v="1">Ja</button><button class="btn ghost" data-action="obcharger" data-v="0">Nee</button></div>`;
  } else if (step === "push") {
    body = `${dots}${welcome ? `<p style="margin:0"><strong>Meldingen op je telefoon?</strong></p>` : ""}
      <p class="muted" style="margin:0">Dan hoor je het meteen als een buur een plek zoekt, als iemand je plek claimt of als je claim bijna afloopt. Ook als de app dicht is.</p>
      <p class="muted small" style="margin:0">Tussen 22:00 en 08:00 blijft het stil. Welke meldingen je krijgt, kies je later bij Instellingen, onder Meldingen.</p>
      <div class="row"><button class="btn" data-action="obpush" data-v="1">Zet aan</button><button class="btn ghost" data-action="obpush" data-v="0">Liever niet</button></div>`;
  } else if (step === "home") {
    const os = deviceOs();
    body = `${dots}${welcome ? `<p style="margin:0"><strong>Zet de app op je beginscherm</strong></p>` : ""}
      <p class="muted" style="margin:0">Dan open je hem met één tik, net als een gewone app.</p>
      ${os !== "android" ? `<p style="margin:0"><strong>iPhone (Safari):</strong> Tik onderaan op de deelknop (het vierkantje met het pijltje naar boven) en kies 'Zet op beginscherm'.</p>` : ""}
      ${os !== "ios" ? `<p style="margin:0"><strong>Android (Chrome):</strong> Tik rechtsboven op het menu (drie puntjes) en kies 'Installeren en snelkoppeling maken'.</p>` : ""}
      <p class="muted small" style="margin:0">Heet het bij jou anders, zoek dan in het menu naar 'startscherm' of 'installeren'. Je vindt deze uitleg later ook bij Instellingen, onder Hulp.</p>
      <div class="row"><button class="btn" data-action="obhome">Gedaan</button><button class="btn ghost" data-action="obhome">Later</button></div>`;
  } else {
    body = `${dots}${welcome ? `<p style="margin:0"><strong>Wil je bereikbaar zijn via WhatsApp?</strong></p>` : ""}
      <p class="muted" style="margin:0">Buren kunnen je dan met één tik een bericht sturen, bijvoorbeeld als ze je plek gebruiken of als jij eerder terugkomt. Alleen bewoners in deze app zien je naam en nummer. Woon je met meer mensen, dan vult ieder zijn eigen nummer in. Je kunt het later altijd aanpassen bij Instellingen.</p>
      <div class="two">
        <div class="field"><label for="obName">Voornaam</label><input type="text" id="obName" maxlength="30" autocomplete="given-name"></div>
        <div class="field"><label for="obPhone">Mobiel nummer</label><input type="tel" id="obPhone" inputmode="tel" autocomplete="tel" placeholder="06 12345678"></div>
      </div>
      <div class="err" id="obErr" hidden></div>
      <div class="row"><button class="btn" data-action="obphone">Opslaan</button><button class="btn ghost" data-action="obskipwa">Liever niet</button></div>`;
  }
  if (!st.sheet || !$("#sheetRoot .obsheet")) { openSheet(title, body); $("#sheetRoot .sheet").classList.add("obsheet"); }
  else { sheetBody(body); const h = $("#sheetRoot .shead h2"); if (h) h.textContent = title; }
  if (step === "spot") renderMap(windows(), "#obMap", "link");
  if (step === "housemate") renderMap(windows(), "#obMap", "show");
}
function obNext() {
  const ob = st.ob; if (!ob) return;
  if (ob.steps[ob.i] === "spot" && !spotsOf(st.house).length) return;
  ob.i++;
  if (ob.i >= ob.steps.length) return obFinish();
  renderOnboard();
}
async function obCharger(on) {
  for (const p of spotsOf(st.house)) await setCharger(p, on, true);
  obNext();
}
async function obPhone() {
  const err = $("#obErr"), name = $("#obName").value.trim().slice(0, 30), v = $("#obPhone").value.trim();
  if (!name) return showErr(err, "Vul je voornaam in, of tik op Liever niet.");
  if (!normPhone(v)) return showErr(err, "Dit lijkt geen geldig mobiel nummer. Bijvoorbeeld: 06 12345678.");
  if (await guard(() => setDoc(doc(fs, "houses", st.house), { contacts: { [st.user.uid]: { name, phone: v, updatedAt: now() } }, updatedAt: now() }, { merge: true }))) { st.ob.waDone = true; obNext(); }
}
function isStandalone() { try { return matchMedia("(display-mode: standalone)").matches || navigator.standalone === true; } catch { return false; } }
function deviceOs() { const u = navigator.userAgent || ""; return /iPhone|iPad|iPod/.test(u) || (/Macintosh/.test(u) && navigator.maxTouchPoints > 1) ? "ios" : /Android/.test(u) ? "android" : "other"; }
function obSkipWa() { st.ob.waDone = true; obNext(); }
// Afronden; ook bij wegklikken. De plek-stap telt alleen als er echt een plek gekoppeld is.
function obFinish() {
  const ob = st.ob; if (!ob) return;
  st.ob = null;
  const fields = {};
  if (spotsOf(st.house).length) fields.onboarded = true;
  if (ob.waDone || ob.steps.includes("wa") && ob.i >= ob.steps.indexOf("wa")) fields.waAsked = true;
  if (ob.steps.includes("home") && ob.i >= ob.steps.indexOf("home")) fields.homeAsked = true;
  if (ob.steps.includes("push") && ob.i >= ob.steps.indexOf("push")) fields.pushAsked = true;
  if (Object.keys(fields).length) saveMember(fields);
  closeSheet();
  if (fields.onboarded && ob.i >= ob.steps.length) toast("Klaar! Je kunt nu je plek vrijgeven of om een plek vragen.");
}

/* ---------- pushmeldingen ---------- */
// Per bewoner: welke soorten meldingen (members.push). Per toestel: een adres voor meldingen (members.pushTokens).
// Het versturen doet de servercode in Firebase (map functions).
const PUSH_TYPES = [
  ["verzoek", "Een buur zoekt een plek", true],
  ["claim", "Iemand claimt je plek", true],
  ["wijziging", "Een claim op je plek verandert", true],
  ["geregeld", "Je verzoek is geregeld of er is een plek vrij", true],
  ["bijnaAf", "Je claim loopt over een kwartier af", true],
  ["eerderTerug", "De eigenaar komt eerder terug", true],
  ["buurtteller", "Buurtteller: mijlpalen", false],
];
function pushPrefs() {
  const p = (st.member && st.member.push) || {}, types = {};
  for (const [k, , d] of PUSH_TYPES) types[k] = p.types && k in p.types ? !!p.types[k] : d;
  return { types, stil: p.stil !== false };
}
async function detectPush() {
  let s = "ok";
  if (!cfg.vapidKey) s = "config";
  else if (!("serviceWorker" in navigator) || !("Notification" in window) || !("PushManager" in window)) s = deviceOs() === "ios" && !isStandalone() ? "ios" : "nee";
  else { try { if (!(await isSupported())) s = "nee"; } catch { s = "nee"; } }
  st.pushSupport = s;
  if (s === "ok") refreshPush();
  render();
}
function tokenKey(t) { let h = 5381; for (let i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0; return "t" + h.toString(36) + t.length.toString(36); }
const localPushKey = { get() { try { return localStorage.getItem("pz_pushkey"); } catch { return null; } }, set(v) { try { v ? localStorage.setItem("pz_pushkey", v) : localStorage.removeItem("pz_pushkey"); } catch {} } };
let msgr = null, swReg = null;
async function swActive(reg) {
  if (reg.active) return;
  const w = reg.installing || reg.waiting; if (!w) return;
  await new Promise(r => { w.addEventListener("statechange", () => { if (w.state === "activated") r(); }); setTimeout(r, 8000); });
}
async function pushToken() {
  if (!swReg) { swReg = await navigator.serviceWorker.register(`firebase-messaging-sw.js?cfg=${encodeURIComponent(JSON.stringify(firebaseConfig))}`, { scope: "./" }); await swActive(swReg); }
  if (!msgr) {
    msgr = getMessaging(fbApp);
    // App open: geen systeemmelding, wel een korte melding in beeld.
    onMessage(msgr, (m) => { const n = m.notification || {}; toast([n.title, n.body].filter(Boolean).join(". ")); });
  }
  return getToken(msgr, { vapidKey: cfg.vapidKey, serviceWorkerRegistration: swReg });
}
const pushOnHere = () => st.pushSupport === "ok" && typeof Notification !== "undefined" && Notification.permission === "granted" && !!localPushKey.get() && !!((st.member && st.member.pushTokens) || {})[localPushKey.get()];
async function saveToken(t) {
  const k = tokenKey(t), old = localPushKey.get(), ref = doc(fs, "members", st.user.uid);
  await updateDoc(ref, new FieldPath("pushTokens", k), { t, at: now(), os: deviceOs() });
  if (old && old !== k) await updateDoc(ref, new FieldPath("pushTokens", old), deleteField()).catch(() => {});
  st.member.pushTokens = { ...(st.member.pushTokens || {}), [k]: { t } };
  if (old && old !== k) delete st.member.pushTokens[old];
  localPushKey.set(k);
}
// Bij het openen: adressen kunnen veranderen, dus even bijwerken.
async function refreshPush() {
  try { if (Notification.permission === "granted" && localPushKey.get()) { const t = await pushToken(); if (t && tokenKey(t) !== localPushKey.get()) await saveToken(t); } }
  catch (e) { console.warn("push", e); }
}
async function pushOn() {
  if (st.pushSupport !== "ok") { renderPush(); return false; }
  try {
    const perm = await Notification.requestPermission();
    if (perm !== "granted") { toast("Je hebt meldingen niet toegestaan."); renderPush(); return false; }
    const t = await pushToken(); if (!t) throw new Error("geen token");
    await saveToken(t);
    if (!st.member.pushAsked) await saveMember({ pushAsked: true });
    toast("Meldingen staan aan op dit toestel."); renderPush(); return true;
  } catch (e) { console.warn(e); logError("meldingen aanzetten", e); toast("Meldingen aanzetten lukte niet. Probeer het later nog eens."); renderPush(); return false; }
}
async function pushOff() {
  const k = localPushKey.get();
  try { if (msgr || Notification.permission === "granted") { await pushToken(); await deleteToken(msgr); } } catch (e) { console.warn(e); }
  if (k) { await guard(() => updateDoc(doc(fs, "members", st.user.uid), new FieldPath("pushTokens", k), deleteField())); if (st.member.pushTokens) delete st.member.pushTokens[k]; }
  localPushKey.set(null);
  toast("Meldingen staan uit op dit toestel."); renderPush();
}
async function pushPref(path, on) {
  const ref = doc(fs, "members", st.user.uid);
  if (await guard(() => updateDoc(ref, new FieldPath("push", ...path), on))) {
    st.member.push = st.member.push || {};
    if (path[0] === "types") { st.member.push.types = { ...(st.member.push.types || {}), [path[1]]: on }; } else st.member.push[path[0]] = on;
  }
}
function renderPush() {
  const box = $("#pushBox"); if (!box || !st.member) return;
  if (box.contains(document.activeElement) && document.activeElement.matches("input")) return;
  const s = st.pushSupport, on = pushOnHere(), pr = pushPrefs();
  // Zonder sleutel voor meldingen (nog niet aangezet) tonen we het blok helemaal niet.
  const grp = $("#pushGroup"); if (grp) grp.hidden = s === "config" || s === undefined;
  const perm = typeof Notification !== "undefined" ? Notification.permission : "default";
  $("#valPush").textContent = s === "ok" ? (on ? "aan" : "uit") : "";
  let top = "";
  if (s === undefined) top = `<p class="muted small" style="margin:0">Even kijken of dit toestel meldingen kan ontvangen…</p>`;
  else if (s === "config") top = `<p class="muted small" style="margin:0">Meldingen zijn nog niet ingesteld voor deze app.</p>`;
  else if (s === "ios") top = `<p style="margin:0">Op een iPhone werken meldingen alleen als de app op je beginscherm staat. Zet hem daar eerst op (zie Hulp) en open hem daarna vanaf je beginscherm.</p>`;
  else if (s === "nee") top = `<p style="margin:0">Deze browser kan geen meldingen ontvangen. Gebruik op Android Chrome, en op een iPhone de app vanaf je beginscherm.</p>`;
  else if (perm === "denied") top = `<p style="margin:0">Je hebt meldingen voor deze app geblokkeerd. Zet ze weer aan in de instellingen van je telefoon of browser, en kom dan hier terug.</p>`;
  else top = `<div class="setrow"><span>${on ? "<strong>Aan</strong> op dit toestel" : "Uit op dit toestel"}</span>${on ? `<button class="btn ghost sm" data-action="pushoff">Zet uit</button>` : `<button class="btn sm" data-action="pushon">Zet aan</button>`}</div>`;
  if (s === undefined || s === "config") { box.innerHTML = top; return; }
  box.innerHTML = top + `<p class="muted small" style="margin:0">Welke meldingen wil je krijgen? Dit geldt voor al je toestellen.</p>`
    + PUSH_TYPES.map(([k, l]) => `<label class="toggle" for="pt_${k}"><span>${esc(l)}</span><input type="checkbox" id="pt_${k}" data-action="pushtype" data-k="${k}" ${pr.types[k] ? "checked" : ""}></label>`).join("")
    + `<label class="toggle" for="pt_stil"><span><strong>Stil tussen 22:00 en 08:00</strong><br><span class="muted small">Behalve als de eigenaar eerder terugkomt.</span></span><input type="checkbox" id="pt_stil" data-action="pushstil" ${pr.stil ? "checked" : ""}></label>`;
}

/* ---------- beheer (alleen voor beheerders) ---------- */
// Wie in Firestore onder private/admins staat, mag alle leden zien. Dat proberen we stil; lukt het niet, dan geen beheer.
async function checkAdmin() {
  try { const snap = await getDocs(collection(fs, "members")); st.isAdmin = true; st.membersList = snap.docs.map(d => ({ id: d.id, ...d.data() })); }
  catch { st.isAdmin = false; st.membersList = []; }
  $("#adminPanel").hidden = !st.isAdmin;
  if (st.isAdmin) $("#valMembers").textContent = st.membersList.length;
  if (st.isAdmin) { renderAdmin(); autoCleanup(); }
}
function renderAdmin() {
  if (!st.isAdmin) return;
  const ms = (st.membersList || []).slice().sort((a, b) => (a.house || "").localeCompare(b.house || "", "nl", { numeric: true }));
  $("#adminMembers").innerHTML = ms.length ? ms.map(m => `<div class="adminrow"><span><select class="housesel" data-action="adminhouse" data-id="${m.id}" aria-label="Adres van ${esc(m.email || "lid")}">${HOUSES.map(h => `<option value="${h}" ${h === m.house ? "selected" : ""}>nr ${h}</option>`).join("")}</select> ${esc(m.email || "")}</span>
      ${m.id === st.user.uid ? `<span class="pill neutral">jij</span>` : `<button class="btn danger sm" data-action="admindel" data-id="${m.id}">Toegang intrekken</button>`}</div>`).join("") : `<div class="empty">Nog geen leden.</div>`;
  const linked = SPOTS.filter(p => ownerOf(p));
  $("#adminSpots").innerHTML = linked.length ? linked.map(p => `<div class="adminrow"><span>Plek ${esc(spotName(p))}${hasCharger(p) ? " · laadpaal" : ""}</span>
      <button class="btn ghost sm" data-action="adminunlink" data-spot="${p}">Loskoppelen</button></div>`).join("") : `<div class="empty">Nog geen plekken gekoppeld.</div>`;
}
const armed = new Set();
function confirmTap(key, el, label) {
  if (armed.has(key)) { armed.delete(key); return true; }
  armed.add(key); el.textContent = label; setTimeout(() => armed.delete(key), 4000);
  return false;
}
async function adminDelete(id, el) {
  if (!confirmTap("del" + id, el, "Tik nog eens om te bevestigen")) return;
  if (await guard(() => deleteDoc(doc(fs, "members", id)))) { toast("Toegang ingetrokken."); checkAdmin(); }
}
async function adminHouse(id, h) {
  if (!HOUSES.includes(h)) return;
  if (await guard(() => updateDoc(doc(fs, "members", id), { house: h }))) {
    toast(`Adres aangepast naar ${STREET} ${h}.`);
    if (id === st.user.uid) { st.house = h; render(); }
    checkAdmin();
  }
}
async function adminUnlink(p, el) {
  if (!confirmTap("unl" + p, el, "Tik nog eens")) return;
  if (await guard(() => setDoc(doc(fs, "spots", p), { house: null, charger: false, updatedAt: now() }))) toast("Plek losgekoppeld.");
}
async function backup() {
  const names = ["members", "spots", "houses", "releases", "recurring", "claims", "requests"];
  const out = { app: APP, exportedAt: new Date().toISOString(), collections: {} };
  const ok = await guard(async () => {
    for (const n of names) { const snap = await getDocs(collection(fs, n)); out.collections[n] = Object.fromEntries(snap.docs.map(d => [d.id, d.data()])); }
  });
  if (!ok) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(out, null, 2)], { type: "application/json" }));
  const a = document.createElement("a"); a.href = url; a.download = `parkeren-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 10000);
  toast("Back-up gedownload.");
}
// Ruimt vrijgaven, verzoeken en claims op die langer dan KEEP_DAYS dagen voorbij zijn.
async function cleanup(silent) {
  const cut = now() - KEEP_DAYS * D;
  let n = 0;
  const ok = await guard(async () => {
    for (const col of ["releases", "requests"]) {
      const snap = await getDocs(query(collection(fs, col), where("until", "<", cut)));
      for (const d of snap.docs) { await deleteDoc(d.ref); n++; }
    }
    const cs = await getDocs(collection(fs, "claims"));
    for (const d of cs.docs) {
      const old = (d.data().items || []).filter(c => (c.until || 0) < cut && !(c.earlyReturn > cut)).length;
      if (old) { await mutateClaims(d.id, () => {}); n += old; }
    }
  });
  try { localStorage.setItem("pz_cleanup", String(now())); } catch {}
  if (ok && !silent) toast(n ? `${n} oude ${n === 1 ? "item" : "items"} opgeruimd.` : "Er was niets op te ruimen.");
}
function autoCleanup() {
  let last = 0; try { last = Number(localStorage.getItem("pz_cleanup")) || 0; } catch {}
  if (now() - last > 7 * D) cleanup(true);
}

/* ---------- uitschuifpaneel ---------- */
function openSheet(title, body) {
  st.sheet = true;
  $("#sheetRoot").innerHTML = `<div class="scrim" data-action="closesheet"></div>
    <div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="grab"></div>
      <div class="shead"><h2>${esc(title)}</h2><button class="x" data-action="closesheet" aria-label="Sluiten">×</button></div>
      <div class="flat" id="sheetBody">${body}</div></div>`;
  document.body.style.overflow = "hidden";
}
function sheetBody(html) { const b = $("#sheetBody"); if (b) b.innerHTML = html; }
function closeSheet() {
  if (st.ob) { obFinish(); return; }
  st.sheet = null; $("#sheetRoot").innerHTML = ""; document.body.style.overflow = "";
}

// Vrije en bezette stukken van een vrijgave, vanaf nu.
function segmentsOf(w) {
  const out = [];
  let t = Math.max(w.start, now());
  for (const c of claimsIn(w)) {
    if (c.until <= t) continue;
    if (c.from > t) out.push({ free: true, a: t, b: c.from });
    out.push({ free: false, a: Math.max(c.from, t), b: Math.min(c.until, w.end), c });
    t = Math.max(t, c.until);
  }
  if (t < w.end) out.push({ free: true, a: t, b: w.end });
  return out.filter(x => x.b - x.a >= MIN);
}
function spotSheet(p) {
  const wins = windows(), t = T(), n = now(), s = statusAt(p, t, wins), own = ownerOf(p);
  const seen = new Set(), firstOfHouse = (c) => !seen.has(c.house) && seen.add(c.house);
  const up = wins.filter(w => w.spot === p && w.end > n).slice(0, 6);
  const mine = st.house && own === st.house;
  const moment = st.moment == null ? "Nu" : `Op ${when(t)}`;
  let status = "";
  if (s.cls === "free") status = `<div class="notice green"><strong>${esc(moment)} vrij</strong><span>Tot ${esc(when(s.freeUntil))}.</span></div>`;
  else if (s.cls === "claimed") {
    const after = statusAt(p, s.c.until, wins);
    const then = after.cls === "free" ? `Daarna vrij tot ${when(after.freeUntil)}.` : after.cls === "claimed" ? `Daarna staat nr ${after.c.house} er tot ${when(after.c.until)}.` : `Daarna gebruikt nr ${own} de plek weer zelf.`;
    status = `<div class="notice amber"><strong>${esc(moment)} bezet door nr ${esc(s.c.house)}</strong><span>Tot ${esc(when(s.c.until))}. ${esc(then)}</span></div>`;
  } else if (s.cls === "own") {
    const next = up.map(w => segmentsOf(w).find(x => x.free && x.b > t)).find(Boolean);
    status = `<div class="notice"><strong>${esc(moment)} gebruikt nr ${esc(own)} de plek zelf</strong><span>${next ? `Eerstvolgende keer vrij: ${esc(range(Math.max(next.a, t), next.b))}.` : "Er staat nog geen vrijgave gepland."}</span></div>`;
  } else status = `<div class="notice"><span>Deze plek is nog niet aan een woning gekoppeld.</span></div>`;
  const rows = up.map(w => segmentsOf(w).map(x => x.free
    ? `<div class="segrow"><i class="dot free"></i><div><strong>Vrij</strong><span>${esc(range(x.a, x.b))}</span></div>${!mine && st.house ? `<button class="btn green sm" data-action="claimsheet" data-key="${w.key}" data-from="${x.a}">Claim</button>` : ""}</div>`
    : `<div class="segrow"><i class="dot claimed"></i><div><strong>Bezet door nr ${esc(x.c.house)}</strong><span>${esc(range(x.a, x.b))}</span></div>${mine && firstOfHouse(x.c) ? claimerWa(x.c) : ""}</div>`).join("")
    + (mine ? `<div class="row"><button class="btn ghost sm" data-action="earlysheet" data-key="${w.key}">Vrijgave aanpassen</button></div>` : "")).filter(Boolean);
  openSheet(own ? `Plek van nr ${spotName(p)}` : "Plek zonder adres", `<div class="row"><span class="muted">${own ? `${STREET} ${esc(own)}` : "Nog niet aan een woning gekoppeld"}</span>${hasCharger(p) ? boltPill : ""}</div>
    ${status}
    ${!own && st.house ? `<button class="btn block" data-action="linkspot" data-spot="${p}">Dit is mijn plek</button>` : ""}
    ${mine ? `<button class="btn block" data-action="releasesheet" data-spot="${p}">${clockIcon}Mijn plek vrijgeven</button>` : ""}
    <div class="dayhead">Gepland</div>
    ${rows.length ? `<div class="list">${rows.map(r => `<div class="card seg">${r}</div>`).join("")}</div>` : `<div class="empty">Geen vrijgaven gepland.</div>`}`);
}
let claimRange = null;
function claimSheet(key, fromHint) {
  const w = windows().find(x => x.key === key); if (!w) return;
  const t = Math.max(fromHint || T(), now());
  const from = Math.min(Math.max(w.start, t), w.end);
  const cs = claimsIn(w);
  const next = cs.find(c => c.from >= from);
  const until = next ? next.from : w.end;
  openSheet(`Claim ${plekVan(w.spot)}`, `
    <div class="muted">Vrijgegeven ${esc(range(w.start, w.end))}</div>
    ${hasCharger(w.spot) ? `<div>${boltPill}</div>` : ""}
    ${cs.length ? `<div class="note">Al geclaimd: ${cs.map(c => `nr ${esc(c.house)} ${esc(range(c.from, c.until))}`).join(", ")}</div>` : ""}
    <div id="claimRange"></div>
    <div class="err" id="cErr" hidden></div>
    <button class="btn green block" data-action="claim" data-key="${key}">Claim deze plek</button>`);
  claimRange = rangeField($("#claimRange"), { from, until, minFrom: () => Math.max(w.start, floorQ(now())), maxUntil: () => w.end, durLabel: "Duur" });
}
let earlyTF = null, earlyVal = 0;
// Eén paneel om je vrijgave aan te passen: eindtijd korter of langer, of stoppen.
function earlySheet(key) {
  const w = windows().find(x => x.key === key); if (!w) return;
  const future = w.start > now();
  const cs = claimsIn(w);
  earlyVal = w.end;
  openSheet(spotsOf(st.house).length > 1 ? `Vrijgave plek ${spotName(w.spot)} aanpassen` : "Vrijgave aanpassen", `
    <div class="when">Vrijgegeven ${esc(range(w.start, w.end))}</div>
    ${cs.length ? `<div class="notice amber"><span>Bezet door ${cs.map(c => `nr ${esc(c.house)} (${esc(range(c.from, c.until))})`).join(", ")}. Zij zien je wijziging bovenaan in de app.</span></div>` : ""}
    <div id="earlyTF"></div>
    ${w.src === "once" ? `<p class="muted small" style="margin:0">Je kunt de eindtijd eerder of later zetten.</p>` : `<p class="muted small" style="margin:0">Dit geldt alleen voor deze keer. De wekelijkse herhaling stop je bij Activiteit, onder Van jou.</p>`}
    <div class="err" id="eErr" hidden></div>
    <button class="btn block" data-action="early" data-key="${key}">Opslaan</button>
    <button class="btn danger block" data-action="cancelwin" data-key="${key}">${future ? "Toch niet vrijgeven" : "Stoppen, ik ben er nu"}</button>`);
  const maxEnd = w.src === "once" ? w.start + 31 * D : w.end;
  earlyTF = timeField($("#earlyTF"), { label: "Vrij tot", get: () => earlyVal, set: (v) => { earlyVal = v; }, min: () => Math.max(w.start, floorQ(now())), max: () => maxEnd });
  $("#earlyTF .tfbtn").click();
}

/* ---------- schrijven ---------- */
class UserError extends Error {}
async function guard(fn) {
  try { await fn(); return true; }
  catch (e) {
    console.warn(e);
    if (!(e instanceof UserError) && !(e && e.code === "unavailable")) logError(st.lastAction || "actie", e);
    if (e instanceof UserError) toast(e.message);
    else if (e && e.code === "permission-denied") toast("Geen toegang. Log opnieuw in.");
    else if (e && e.code === "unavailable") toast("Geen verbinding. Probeer het zo nog eens.");
    else toast("Dat lukte niet. Probeer het zo nog eens.");
    return false;
  }
}
// Claims per plek staan in één document; wijzigen gaat via een transactie, zodat twee buren nooit tegelijk dezelfde tijd claimen.
async function mutateClaims(spot, fn) {
  const ref = doc(fs, "claims", spot);
  return runTransaction(fs, async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.exists() ? snap.data() : {};
    const items = (data.items || []).filter(c => (c.until || 0) > now() - 2 * D || (c.earlyReturn && c.earlyReturn > now() - 2 * D));
    // Logboek voor de eigenaar: claims die geannuleerd, ingekort of aangepast zijn. Na twee dagen weg.
    const log = (data.log || []).filter(e => e.at > now() - 2 * D);
    const res = fn(items, log);
    tx.set(ref, { items, log, updatedAt: now() });
    return res;
  });
}
async function linkSpot(p) {
  const o = ownerOf(p);
  await guard(async () => {
    if (o === st.house) await setDoc(doc(fs, "spots", p), { house: null, charger: false, updatedAt: now() });
    else if (!o) await setDoc(doc(fs, "spots", p), { house: st.house, charger: hasCharger(p), updatedAt: now() });
  });
}
async function setCharger(p, on, quiet) {
  if (ownerOf(p) !== st.house) return;
  if (await guard(() => setDoc(doc(fs, "spots", p), { house: st.house, charger: !!on, updatedAt: now() })) && !quiet)
    toast(on ? "De laadpaal staat nu op de kaart." : "Laadpaal verwijderd.");
}
async function savePhone(del) {
  const err = $("#phoneErr"); showErr(err, "");
  const ref = doc(fs, "houses", st.house);
  if (del) {
    if (await guard(() => updateDoc(ref, new FieldPath("contacts", st.user.uid), deleteField()))) toast("Je nummer is verwijderd.");
    return;
  }
  const name = $("#cname").value.trim().slice(0, 30), v = $("#phone").value.trim();
  if (!name && !v) return showErr(err, "Vul je voornaam en mobiele nummer in.");
  if (!name) return showErr(err, "Vul ook je voornaam in.");
  if (!v) return showErr(err, "Vul ook je mobiele nummer in. Zonder nummer kunnen buren je niet appen.");
  if (!normPhone(v)) return showErr(err, "Dit lijkt geen geldig mobiel nummer. Bijvoorbeeld: 06 12345678.");
  if (await guard(() => setDoc(ref, { contacts: { [st.user.uid]: { name, phone: v, updatedAt: now() } }, updatedAt: now() }, { merge: true }))) toast(`Opgeslagen: ${name}, ${v}.`);
}
async function delLegacy() {
  if (await guard(() => updateDoc(doc(fs, "houses", st.house), { phone: deleteField() }))) toast("Nummer zonder naam verwijderd.");
}
function useLegacy() {
  const rec = st.phones[st.house] || {};
  $("#phone").value = rec.phone || "";
  $("#cname").focus();
  showErr($("#phoneErr"), "Vul je voornaam in en tik op Opslaan.");
}
function linkTap(p) {
  const o = ownerOf(p);
  if (!o) { linkSpot(p); return; }
  if (o === st.house && st.ob) { linkSpot(p); return; } // tijdens de rondleiding gewoon loskoppelen, zonder extra paneel
  if (o === st.house) {
    openSheet("Plek loskoppelen?", `<p style="margin:0">Deze plek hoort nu bij nr ${esc(st.house)}. Wil je hem loskoppelen?</p>
      <button class="btn danger block" data-action="unlinkspot" data-spot="${p}">Loskoppelen</button>
      <button class="btn ghost block" data-action="closesheet">Annuleren</button>`);
    return;
  }
  toast(`Deze plek hoort bij nr ${o}. Klopt dat niet? Vraag nr ${o} om hem los te koppelen.`);
}
// Eenmalige vrijgave opslaan; overlapt of sluit aan op een eerdere vrijgave van dezelfde plek: samenvoegen.
async function upsertRelease(p, from, until, note) {
  const touch = st.releases.filter(r => r.spot === p && r.until > r.from && r.from <= until && r.until >= from).sort((a, b) => a.from - b.from);
  let f = from, u = until;
  for (const r of touch) { f = Math.min(f, r.from); u = Math.max(u, r.until); }
  if (touch.length) {
    const [keep, ...rest] = touch;
    await updateDoc(doc(fs, "releases", keep.id), { from: f, until: u, note: note || keep.note || "" });
    for (const r of rest) await deleteDoc(doc(fs, "releases", r.id));
  } else {
    await addDoc(collection(fs, "releases"), { spot: p, house: st.house, from, until, note, createdAt: now() });
  }
  return { f, u, merged: touch.length > 0 };
}
async function submitRelease({ spots, mode, range: r, days, ft, ut, note }, fail) {
  if (!spots.length) return fail("Kies welke plek je vrijgeeft.");
  if (mode === "once") {
    const from = r.fromNow ? now() : r.from, until = r.until;
    if (until <= from) return fail("De eindtijd moet na de begintijd liggen.");
    if (until <= now()) return fail("Deze periode ligt al in het verleden.");
    if (until - from > 31 * D) return fail("Geef je plek voor maximaal een maand tegelijk vrij.");
    let res = null;
    const ok = await guard(async () => { for (const p of spots) res = await upsertRelease(p, from, until, note); });
    if (ok) { bumpStats({ r: spots.length }); afterRelease(`${spots.map(yourLabel).join(" en ")} is ${res.merged ? "nu " : ""}vrij ${range(res.f, res.u)}`, res.merged, calForRelease(spots[0], res.f, res.u), spots, { f: res.f, u: res.u }); }
  } else {
    if (!days.length) return fail("Kies minstens één dag.");
    if (!ft || !ut || ft === ut) return fail("Vul een begin- en eindtijd in die verschillen.");
    const ok = await guard(async () => { for (const p of spots) await addDoc(collection(fs, "recurring"), { spot: p, house: st.house, days, fromTime: ft, untilTime: ut, note, since: sod(now()), overrides: {}, createdAt: now() }); });
    const dd = `elke ${DAYS.filter(([d]) => days.includes(d)).map(([, l]) => l).join(", ")} vrij van ${ft} tot ${ut}`;
    if (ok) { bumpStats({ r: spots.length }); afterRelease(`${spots.map(yourLabel).join(" en ")} is ${dd}`, false, null, spots, null); }
  }
}
function afterRelease(txt, merged, cal, spots, span) {
  setTab("kaart");
  // Kijk je naar een ander moment, dan springt de kaart naar het begin van je vrijgave, zodat je plek groen te zien is.
  if (span) st.moment = span.f <= now() ? null : span.f;
  else st.moment = null;
  openSheet("Vrijgegeven", `<div class="notice green"><span>${esc(txt)}.${merged ? " Samengevoegd met je eerdere vrijgave." : ""}</span></div>
    ${helpHtml(spots || [], span)}
    ${cal ? calBtn(cal, "btn ghost block") : ""}
    ${whereHint(spotsOf(st.house).length > 1 ? "Jouw plekken" : "Jouw plek")}
    <button class="btn ghost block" data-action="closesheet">Klaar</button>`);
  render();
}
// Zoekt een buur in de zojuist vrijgegeven periode een plek? Dan kun je hem die direct geven.
function helpHtml(spots, span) {
  const n = now(), wins = windows(), out = [];
  for (const r of st.requests) {
    if (r.house === st.house || r.offeredSpot || !(r.until > n)) continue;
    const a = Math.max(r.from, floorQ(n));
    const p = spots.find(p => freeDuring(p, a, r.until, wins)
      || (span && a >= span.f && r.until <= span.u && !liveClaims().some(c => c.spot === p && c.from < r.until && c.until > a)));
    if (p) out.push(`<div class="notice reqcard"><div><strong>Nr ${esc(r.house)} zoekt een plek</strong><div>${esc(range(r.from, r.until))}${r.note ? ` · ${esc(r.note)}` : ""}</div></div>
      <button class="btn green sm" data-action="offer" data-id="${r.id}" data-spot="${p}">Geef aan nr ${esc(r.house)}</button></div>`);
  }
  return out.length ? `<div class="dayhead">Buren zoeken in deze periode een plek</div>${out.join("")}` : "";
}
// Eén claim opslaan; twee buren kunnen nooit tegelijk dezelfde tijd claimen.
async function doClaim(w, f, u, req = null) {
  await mutateClaims(w.spot, (items) => {
    const clash = items.find(c => c.house && c.until > c.from && c.from < u && c.until > f);
    if (clash) throw new UserError(`Nr ${clash.house} heeft deze plek al ${range(clash.from, clash.until)}. Kies een andere tijd.`);
    items.push({ id: rid(), owner: w.house, windowStart: w.start, windowEnd: w.end, house: st.house, from: f, until: u, earlyReturn: null, req, by: st.house, createdAt: now() });
  });
  bumpStats({ c: 1, min: (u - f) / MIN });
}
function claimDoneHtml(w, f, u, reqId) {
  const btns = waBtns(w.house, msg("eigenaarClaim", { tijd: mRange(f, u) }));
  return `<div class="notice green"><strong>De plek van nr ${esc(spotName(w.spot) || w.house)} is voor jou</strong><span>${esc(range(f, u))}.</span></div>
    ${reqQuestionHtml(f, u, reqId)}
    ${calBtn(calForClaim({ spot: w.spot, until: u }), "btn ghost block")}
    ${btns ? `<p class="muted" style="margin:0">Laat nr ${esc(w.house)} het weten:</p>${btns}` : `<p class="muted" style="margin:0">Nr ${esc(w.house)} heeft geen WhatsApp-nummer ingevuld, maar ziet je claim in de app.</p>`}
    <p class="muted" style="margin:0">Komt er bezoek? Stuur de tijd en de route:</p>${bezoekBtn("bezoek", { ...spotVars(w.spot), tijd: mRange(f, u) })}
    ${whereHint("Jouw verzoeken en claims")}
    <button class="btn ghost block" data-action="closesheet">Klaar</button>`;
}
// "Claim voor deze periode": in één keer precies de gevraagde tijd claimen.
async function claimFit(key, a, b, reqId) {
  const w = windows().find(x => x.key === key);
  const f = w ? Math.max(a, floorQ(now()), w.start) : 0;
  if (!w || !(b > f)) { toast("Deze plek is niet meer vrij."); render(); return; }
  try { await doClaim(w, f, b, reqId || null); }
  catch (e) { console.warn(e); toast(e instanceof UserError ? e.message : "Claimen lukte niet. Controleer je verbinding en probeer het opnieuw."); return; }
  if (reqId) await guard(() => updateDoc(doc(fs, "requests", reqId), { offeredBy: w.house, offeredSpot: w.spot, ackOffered: true, selfClaim: true }));
  openSheet("Geclaimd", claimDoneHtml(w, f, b, reqId));
}
async function claim(key) {
  const w = windows().find(x => x.key === key); if (!w || !claimRange) return;
  const err = $("#cErr"); const fail = (m) => showErr(err, m);
  const { from, until } = claimRange.get();
  if (until <= from) return fail("De eindtijd moet na de begintijd liggen.");
  if (from < w.start - MIN || until > w.end + MIN) return fail(`Kies een tijd binnen ${range(w.start, w.end)}.`);
  if (until <= now()) return fail("Deze tijd ligt al in het verleden.");
  const f = Math.max(from, w.start), u = Math.min(until, w.end);
  try { await doClaim(w, f, u); }
  catch (e) { console.warn(e); return fail(e instanceof UserError ? e.message : "Claimen lukte niet. Controleer je verbinding en probeer het opnieuw."); }
  sheetBody(claimDoneHtml(w, f, u, null));
}
// Hoe ver kan een claim schuiven? Binnen de vrijgave, en niet over de claims van anderen heen.
function claimBounds(c, wins = windows()) {
  const w = wins.find(w => w.spot === c.spot && w.start <= c.from && w.end > c.from);
  if (!w) return { w: null, lo: c.from, hi: c.until };
  const others = liveClaims().filter(x => x.spot === c.spot && x.id !== c.id);
  const lo = Math.max(w.start, ...others.filter(x => x.until <= c.from).map(x => x.until));
  const hi = Math.min(w.end, ...others.filter(x => x.from >= c.until).map(x => x.from));
  return { w, lo, hi };
}
let claimEdit = null;
// Eén paneel om je claim aan te passen: eerder of later, langer of korter, of annuleren.
function claimEditSheet(id, spot) {
  const c = liveClaims().find(x => x.id === id && x.spot === spot); if (!c) return;
  const b = claimBounds(c), running = c.from <= now();
  const lo = () => Math.max(b.lo, floorQ(now()));
  claimEdit = { running, u: c.until, rf: null };
  openSheet("Claim aanpassen", `<div class="when">${esc(PlekVan(spot))}: ${esc(range(c.from, c.until))}</div>
    <div id="ceField"></div>
    <p class="muted small" style="margin:0">${b.hi > c.until || (!running && b.lo < c.from) ? `De plek is voor jou beschikbaar ${esc(range(running ? c.from : lo(), b.hi))}.` : "Langer kan niet: daarna is de plek niet vrij."}</p>
    <div class="err" id="ceErr" hidden></div>
    <button class="btn green block" data-action="claimsave" data-id="${id}" data-spot="${spot}">Opslaan</button>
    <button class="btn danger block" data-action="claimcancel" data-id="${id}" data-spot="${spot}">${running ? "Ik ben weg, claim stoppen" : "Claim annuleren"}</button>`);
  if (running) timeField($("#ceField"), { label: "Tot", get: () => claimEdit.u, set: (v) => { claimEdit.u = v; }, min: () => ceilQ(now()), max: () => b.hi });
  else claimEdit.rf = rangeField($("#ceField"), { from: c.from, until: c.until, minFrom: lo, maxUntil: () => b.hi, durLabel: "Duur" });
}
async function saveClaimEdit(id, spot) {
  const c = liveClaims().find(x => x.id === id && x.spot === spot); if (!c || !claimEdit) return;
  const fail = (m) => showErr($("#ceErr"), m);
  const b = claimBounds(c), n = now();
  let f = c.from, u = claimEdit.u;
  if (!claimEdit.running) ({ from: f, until: u } = claimEdit.rf.get());
  if (!claimEdit.running) f = Math.max(f, b.lo);
  u = Math.min(u, b.hi);
  if (!(u > Math.max(f, n))) return fail("Kies een eindtijd die later is dan nu en dan de begintijd.");
  if (f === c.from && u === c.until) { closeSheet(); return; }
  const r = reqOfClaim(c);
  try {
    await mutateClaims(spot, (items, log) => {
      const it = items.find(x => x.id === id); if (!it) throw new UserError("Je claim bestaat niet meer.");
      const clash = items.find(x => x.id !== id && x.house && x.until > x.from && x.from < u && x.until > f);
      if (clash) throw new UserError(`Nr ${clash.house} heeft de plek ${range(clash.from, clash.until)} al geclaimd.`);
      log.push(logItem(it, "change", [f, u]));
      it.from = f; it.until = u;
      if (b.w) { it.windowStart = b.w.start; it.windowEnd = b.w.end; }
    });
  } catch (e) { console.warn(e); return fail(e instanceof UserError ? e.message : "Aanpassen lukte niet. Probeer het opnieuw."); }
  bumpStats({ min: ((u - f) - (c.until - c.from)) / MIN, house: c.house, at: c.createdAt });
  // Je hebt zelf gekozen hoe lang je de plek nodig hebt; het verzoek erachter schuift mee.
  if (r) await guard(() => updateDoc(doc(fs, "requests", r.id), { from: f, until: u }));
  const wa = waBtns(c.owner, msg("eigenaarAangepast", { tijd: mRange(f, u) }));
  sheetBody(`<div class="notice green"><span>Aangepast. Je claim op ${esc(plekVan(spot))}: ${esc(range(f, u))}.</span></div>
    ${calBtn(calForClaim({ spot, until: u }), "btn ghost block")}
    ${wa ? `<p class="muted" style="margin:0">Laat nr ${esc(c.owner)} het weten:</p>${wa}` : ""}
    <p class="muted" style="margin:0">Komt er bezoek? Stuur de nieuwe tijd:</p>${bezoekBtn("bezoekNieuw", { ...spotVars(spot), tijd: mRange(f, u) })}
    <button class="btn ghost block" data-action="closesheet">Klaar</button>`);
}
async function cancelClaim(id, spot) {
  const c = liveClaims().find(x => x.id === id && x.spot === spot); if (!c) return;
  const running = c.from <= now();
  if (!(await unclaim(id, spot, true))) return;
  const wa = waBtns(c.owner, running ? msg("eigenaarWeg") : msg("eigenaarGeannuleerd", { tijd: mRange(c.from, c.until) }));
  const body = `<div class="notice green"><span>${running ? "Je claim is gestopt." : "Je claim is geannuleerd."} ${esc(PlekVan(spot))} is weer vrij voor andere buren.</span></div>
    ${wa ? `<p class="muted" style="margin:0">Laat nr ${esc(c.owner)} het weten:</p>${wa}` : ""}
    <button class="btn ghost block" data-action="closesheet">Klaar</button>`;
  openSheet(running ? "Claim gestopt" : "Claim geannuleerd", body);
}
// Stoppen of annuleren. Het verzoek dat erbij hoorde verdwijnt mee: dat heb je dan niet meer nodig.
async function unclaim(id, spot, quiet) {
  let adj = null;
  const cur = st.claims.find(x => x.id === id && x.spot === spot), r = cur && cur.house === st.house && !cur.earlyReturn ? reqOfClaim(cur) : null;
  if (await guard(() => mutateClaims(spot, (items, log) => {
    const i = items.findIndex(c => c.id === id); if (i < 0) return;
    const c = items[i];
    if (!(c.until > c.from)) { items.splice(i, 1); return; }
    if (c.from > now()) { items.splice(i, 1); adj = { c: -1, min: -(c.until - c.from) / MIN, house: c.house, at: c.createdAt }; log.push(logItem(c, "cancel", null)); }
    else { const u = Math.max(c.from, now()); adj = { min: -(c.until - u) / MIN, house: c.house, at: c.createdAt }; if (c.until - u >= Q) log.push(logItem(c, "stop", [c.from, u])); c.until = u; }
  }))) { if (adj) bumpStats(adj); if (r) await guard(() => deleteDoc(doc(fs, "requests", r.id))); if (!quiet) toast("De plek is weer vrij."); render(); return true; }
  return false;
}
function logItem(c, kind, nu) { return { id: rid(), claim: c.id, owner: c.owner, house: c.house, kind, was: [c.from, c.until], nu, at: now(), seen: false }; }
async function logOk(id, spot) {
  await guard(() => mutateClaims(spot, (items, log) => { const e = log.find(x => x.id === id); if (e) e.seen = true; }));
}
async function ack(id, spot) {
  await guard(() => mutateClaims(spot, (items) => { const c = items.find(c => c.id === id); if (c) c.earlyReturn = null; }));
}
async function changeEnd(key, t) {
  const w = windows().find(x => x.key === key); if (!w) return;
  if (isNaN(t)) return showErr($("#eErr"), "Kies een tijd.");
  // Langer vrijgeven (alleen eenmalig): samenvoegen met wat er al is.
  if (w.src === "once" && t > w.end) {
    let res = null;
    if (await guard(async () => { res = await upsertRelease(w.spot, w.start, Math.min(t, w.start + 31 * D), w.note); }))
      sheetBody(`<div class="notice green"><span>${esc(yourLabel(w.spot))} is nu vrij ${esc(range(res.f, res.u))}.</span></div>
        ${calBtn(calForRelease(w.spot, res.f, res.u), "btn ghost block")}
        <button class="btn ghost block" data-action="closesheet">Klaar</button>`);
    return;
  }
  const end = Math.max(w.start, Math.min(t, w.end));
  const hit = claimsIn(w).filter(c => c.until > end);
  let adjs = [];
  const ok = await guard(async () => {
    if (w.src === "once") await updateDoc(doc(fs, "releases", w.ref), { until: end });
    else await updateDoc(doc(fs, "recurring", w.ref), new FieldPath("overrides", String(w.start)), end);
    if (hit.length) await mutateClaims(w.spot, (items) => {
      adjs = [];
      for (const c of items) if (hit.some(h => h.id === c.id)) {
        const nu = Math.max(c.from, end);
        adjs.push(nu <= c.from ? { c: -1, min: -(c.until - c.from) / MIN, house: c.house, at: c.createdAt } : { min: -(c.until - nu) / MIN, house: c.house, at: c.createdAt });
        c.earlyReturn = end; c.until = nu;
      }
    });
  });
  if (!ok) return;
  adjs.forEach(bumpStats);
  // Was een vervallen claim de oplossing voor een verzoek? Dan staat dat verzoek weer open.
  // Raakt een buur een deel kwijt, dan staat dat deel van het verzoek weer open.
  for (const c of hit) {
    const r = reqOfClaim(c); if (!r || !(r.until > now())) continue;
    const lapsed = Math.max(c.from, end) <= c.from;
    await guard(() => updateDoc(doc(fs, "requests", r.id), { ...(lapsed ? {} : { from: Math.max(r.from, end) }), offeredBy: null, offeredSpot: null, ackOffered: false, selfClaim: false }));
  }
  // Eén waarschuwing per buur, ook als die meerdere claims had.
  const byHouse = [...new Set(hit.map(c => c.house))].map(h => hit.filter(c => c.house === h).sort((a, b) => a.from - b.from)[0]);
  const msgFor = (c) => end <= c.from ? msg("eerderVervalt", { tijd: mRange(c.from, c.until) }) : msg("eerderTerug", { eindtijd: when(end) });
  sheetBody(`<div class="notice green"><span>${end <= w.start ? `${esc(yourLabel(w.spot))} wordt niet vrijgegeven.` : `${esc(yourLabel(w.spot))} is weer van jou vanaf ${esc(when(end))}.`}</span></div>
    ${byHouse.length ? `<p class="muted" style="margin:0">${byHouse.length > 1 ? "Deze buren zien" : `Nr ${esc(byHouse[0].house)} ziet`} dit bovenaan in de app.</p>` : ""}
    ${byHouse.map(c => { const b = waBtns(c.house, msgFor(c)); return b ? `<div class="row"><span class="muted small">Waarschuw nr ${esc(c.house)}:</span>${b}</div>` : ""; }).join("")}
    <button class="btn ghost block" data-action="closesheet">Klaar</button>`);
}
let recDays = new Set();
function recSheet(id) {
  const r = st.recurring.find(x => x.id === id); if (!r) return;
  recDays = new Set(r.days || []);
  openSheet(`${mineLabel(r.spot)}: elke week`, `
    <div class="field"><span class="lbl">Op deze dagen</span><div class="chips" id="recDays"></div></div>
    <div class="two">
      <div class="field"><label for="recF">Van</label><input type="time" id="recF" value="${esc(r.fromTime || "08:00")}" step="900"></div>
      <div class="field"><label for="recU">Tot</label><input type="time" id="recU" value="${esc(r.untilTime || "18:00")}" step="900"></div>
    </div>
    <p class="muted small" style="margin:0">Ligt de eindtijd voor de begintijd, dan loopt het door tot de volgende dag. Claims die buren al hebben gedaan, blijven gelden.</p>
    <div class="err" id="recErr" hidden></div>
    <button class="btn block" data-action="recsave" data-id="${id}">Opslaan</button>
    <button class="btn danger block" data-action="stoprec" data-ref="${id}">Stop herhaling</button>`);
  const paint = () => { $("#recDays").innerHTML = DAYS.map(([d, l]) => `<button type="button" class="chip" data-recday="${d}" aria-pressed="${recDays.has(d)}">${l}</button>`).join(""); };
  $("#recDays").addEventListener("click", (e) => { const b = e.target.closest("[data-recday]"); if (!b) return; const d = Number(b.dataset.recday); recDays.has(d) ? recDays.delete(d) : recDays.add(d); paint(); });
  paint();
}
async function recSave(id) {
  const r = st.recurring.find(x => x.id === id); if (!r) return;
  const err = $("#recErr"), ft = $("#recF").value, ut = $("#recU").value, days = [...recDays];
  if (!days.length) return showErr(err, "Kies minstens één dag.");
  if (!ft || !ut || ft === ut) return showErr(err, "Vul een begin- en eindtijd in die verschillen.");
  const fields = { days, fromTime: ft, untilTime: ut };
  if (ft !== r.fromTime || ut !== r.untilTime) fields.overrides = {};
  if (await guard(() => updateDoc(doc(fs, "recurring", id), fields))) { closeSheet(); toast("Wekelijkse vrijgave aangepast."); }
}
async function stopRec(id) { if (await guard(() => deleteDoc(doc(fs, "recurring", id)))) toast("Herhaling gestopt."); }
async function submitRequest(ev, rr) {
  ev.preventDefault();
  const err = $("#reqErr"); const fail = (m) => showErr(err, m); fail("");
  if (!st.house) return fail("Je adres is onbekend. Vraag de beheerder om hulp.");
  const { from, until } = rr.get();
  if (until <= from) return fail("De eindtijd moet na de begintijd liggen.");
  if (until <= now()) return fail("Deze periode ligt al in het verleden.");
  const note = $("#reqNote").value.trim().slice(0, 140);
  const editId = $("#reqForm")?.dataset.edit;
  if (editId) { if (await guard(() => updateDoc(doc(fs, "requests", editId), { from, until, note }))) { closeSheet(); toast("Verzoek aangepast."); } return; }
  const a = Math.max(from, floorQ(now()));
  const fits = fitsFor(a, until, windows()).slice(0, 3);
  if (fits.length && !ev.force) {
    st.pendingReq = { from, until, note };
    sheetBody(`<div class="notice green"><strong>Er is al een plek vrij voor ${esc(range(a, until))}</strong><span>Claim hem meteen, dan is een verzoek niet nodig.</span></div>
      ${fits.map(w => `<div class="fitrow"><span>${esc(PlekVan(w.spot))}${hasCharger(w.spot) ? " · laadpaal" : ""}</span>${fitBtn(w, a, until)}</div>`).join("")}
      <button class="btn ghost block" data-action="reqforce">Toch een verzoek plaatsen</button>`);
    return;
  }
  await postRequest(from, until, note);
}
async function postRequest(from, until, note) {
  if (await guard(() => addDoc(collection(fs, "requests"), { house: st.house, from, until, note, offeredBy: null, offeredSpot: null, createdAt: now() }))) {
    openSheet("Verzoek geplaatst", `<p style="margin:0">Buren zien je verzoek in de app. Deel het ook in de buurtgroep, dan ziet iedereen het sneller.</p>
      ${whereHint("Jouw verzoeken en claims")}
      <a class="btn wa block" href="${esc(waShare(groupMsg(from, until, note)))}" target="_blank" rel="noopener">${waIcon}App de buurtgroep</a>
      <button class="btn ghost block" data-action="closesheet">Klaar</button>`);
  }
}
async function offer(id, p) {
  const r = st.requests.find(x => x.id === id); if (!r) return;
  let from = Math.max(r.from, floorQ(now()));
  const until = r.until, wins = windows();
  const ok = await guard(async () => {
    // Staat de plek al vrij in die periode, dan alleen de claim; anders eerst vrijgeven (samengevoegd met wat er al is).
    const cw = wins.find(w => w.spot === p && covers(w, from, until));
    if (cw) from = Math.max(from, cw.start);
    else { await upsertRelease(p, from, until, `Voor nr ${r.house}`); bumpStats({ r: 1 }); }
    await mutateClaims(p, (items) => {
      const clash = items.find(c => c.house && c.until > c.from && c.from < until && c.until > from);
      if (clash) throw new UserError(`Nr ${clash.house} heeft je plek in die periode al geclaimd.`);
      items.push({ id: rid(), owner: st.house, windowStart: from, windowEnd: until, house: r.house, from, until, earlyReturn: null, req: id, by: st.house, createdAt: now() });
    });
    await updateDoc(doc(fs, "requests", id), { offeredBy: st.house, offeredSpot: p });
  });
  if (ok) bumpStats({ c: 1, min: (until - from) / MIN, house: r.house });
  if (ok) openSheet("Aangeboden", `<div class="notice green"><span>Je plek staat klaar voor nr ${esc(r.house)}, ${esc(range(from, until))}.</span></div>
    ${waBtns(r.house, msg("aangeboden", { tijd: mRange(from, until) }))}
    ${whereHint(`${spotsOf(st.house).length > 1 ? "Jouw plekken" : "Jouw plek"}, bij Bezet door buren`)}
    <button class="btn ghost block" data-action="closesheet">Klaar</button>`);
}
async function ackOffer(id) { await guard(() => updateDoc(doc(fs, "requests", id), { ackOffered: true })); }
async function delReq(id) { if (await guard(() => deleteDoc(doc(fs, "requests", id)))) toast("Verzoek geannuleerd."); }

/* ---------- problemen ---------- */
// Fouten stil opslaan, zodat de beheerder ze ziet voordat buren afhaken. Hooguit 10 per keer openen, geen dubbele.
const errSeen = new Set();
function logError(where, e) {
  try {
    if (!st.member || !st.user || errSeen.size >= 10) return;
    const m = String((e && (e.message || e.code)) || e || "onbekend").slice(0, 300), key = where + "|" + m;
    if (errSeen.has(key)) return; errSeen.add(key);
    addDoc(collection(fs, "errors"), { at: now(), v: APP_VERSION, uid: st.user.uid, house: st.house || null, where: String(where).slice(0, 60), msg: m, code: (e && e.code) || null, ua: (navigator.userAgent || "").slice(0, 160) }).catch(() => {});
  } catch {}
}
window.addEventListener("error", (ev) => logError("pagina", ev.error || ev.message));
window.addEventListener("unhandledrejection", (ev) => logError("achtergrond", ev.reason));
document.getElementById("setMsgs")?.addEventListener("toggle", (e) => { if (e.target.open) mountMsgs(); });
document.getElementById("setErrs")?.addEventListener("toggle", (e) => { if (e.target.open) loadErrors(); });
async function loadErrors() {
  const box = $("#adminErrs"); if (!box || !st.isAdmin) return;
  box.innerHTML = `<div class="muted small">Laden…</div>`;
  try {
    const snap = await getDocs(collection(fs, "errors"));
    let list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    // Ouder dan 30 dagen: weg.
    for (const x of list.filter(x => !(x.at > now() - 30 * D))) deleteDoc(doc(fs, "errors", x.id)).catch(() => {});
    list = list.filter(x => x.at > now() - 30 * D).sort((a, b) => b.at - a.at);
    $("#valErrs").textContent = list.length ? String(list.length) : "geen";
    box.innerHTML = list.length
      ? list.slice(0, 40).map(x => `<div class="errrow"><div><strong>${esc(when(x.at))}</strong> · nr ${esc(x.house || "?")} · versie ${esc(x.v || "?")} · ${esc(x.where || "")}</div><div class="muted small">${esc(x.msg || "")}</div></div>`).join("")
        + `<div class="row"><button class="btn ghost sm" data-action="errclear">Alles wissen</button></div>`
      : `<div class="empty">Geen problemen in de afgelopen 30 dagen.</div>`;
  } catch (e) { box.innerHTML = `<div class="err">Problemen ophalen lukte niet. Staan de nieuwe regels in Firebase?</div>`; }
}
async function clearErrors(el) {
  if (!confirmTap("errclear", el, "Zeker weten? Tik nog een keer")) return;
  const snap = await getDocs(collection(fs, "errors"));
  if (await guard(async () => { for (const d of snap.docs) await deleteDoc(doc(fs, "errors", d.id)); })) { toast("Problemen gewist."); loadErrors(); }
}

/* ---------- berichten instellen (beheer) ---------- */
function mountMsgs() {
  const box = $("#adminMsgs"); if (!box || !st.isAdmin) return;
  const c = bcfg(), linked = SPOTS.filter(p => ownerOf(p)).sort((a, b) => spotName(a).localeCompare(spotName(b), "nl", { numeric: true }));
  box.innerHTML = `<p class="muted small" style="margin:0">Deze teksten gebruikt de app bij de WhatsApp-knoppen. Een wijziging geldt meteen voor alle buren.</p>
    <div class="lbl">Voor bezoek</div>
    <div class="field"><label for="mRoute">Route</label><textarea id="mRoute" rows="4">${esc(c.route || DEF_ROUTE)}</textarea></div>
    <div class="field"><label for="mLoc">Locatie (Google Maps-link)</label><input type="text" id="mLoc" value="${esc(c.locatie || DEF_LOC)}" inputmode="url"></div>
    <div class="field"><label for="mAlg">Na het adres van een plek</label><input type="text" id="mAlg" value="${esc(c.plekAlgemeen ?? DEF_PLEK_ALG)}"><span class="muted small">Zo wordt het bijvoorbeeld: ${esc(STREET)} 34, ${esc(c.plekAlgemeen ?? DEF_PLEK_ALG)}.</span></div>
    <details class="sub"><summary>Eigen uitleg per plek</summary><div class="flat" style="margin-top:8px">
      <p class="muted small" style="margin:0">Voor plekken die je op het bordje niet uit elkaar houdt. Leeg laten: dan gebruikt de app de tekst hierboven.</p>
      ${linked.map(p => `<div class="field"><label for="mp_${p}">${esc(STREET)} ${esc(spotName(p))} <span class="muted">(${p})</span></label><input type="text" id="mp_${p}" data-plek="${p}" value="${esc(plekText(p))}"></div>`).join("")}
    </div></details>
    <div class="err" id="mBaseErr" hidden></div>
    <div class="row"><button class="btn sm" data-action="msgbase">Opslaan</button></div>
    <div class="lbl" style="margin-top:8px">Berichten</div>
    <div class="field"><label for="mKey">Kies een bericht</label><select id="mKey">${Object.entries(MSG_DEF).map(([k, d]) => `<option value="${k}">${esc(d.label)}${(c.msgs || {})[k] ? " (aangepast)" : ""}</option>`).join("")}</select></div>
    <div id="mEdit" class="flat"></div>`;
  $("#mKey").addEventListener("change", paintMsgEdit);
  paintMsgEdit();
}
function msgSample(key) {
  const p = SPOTS.find(p => ownerOf(p)) || SPOTS[0], f = sod(now() + D) + 18.75 * H;
  return { ...senderVars(), ...(ownerOf(p) ? spotVars(p) : { plek: `${STREET} 34`, plekuitleg: `${STREET} 34, ${bcfg().plekAlgemeen ?? DEF_PLEK_ALG}`, route: bcfg().route || DEF_ROUTE, locatie: bcfg().locatie || DEF_LOC }),
    tijd: mRange(f, f + 3.25 * H), eindtijd: when(f + 2.25 * H), notitie: "_Ouders komen eten_", beheerder: (beheerder() || {}).name || "Jasper", app: APP_URL };
}
function paintMsgEdit() {
  const key = $("#mKey").value, d = MSG_DEF[key], cur = (bcfg().msgs || {})[key];
  $("#mEdit").innerHTML = `<p class="muted small" style="margin:0">${esc(d.when)}</p>
    <div class="row"><button type="button" class="btn ghost sm" data-fmt="*"><b>Vet</b></button><button type="button" class="btn ghost sm" data-fmt="_"><i>Schuin</i></button></div>
    <textarea id="mText" rows="10" aria-label="Tekst van het bericht">${esc(cur || d.text)}</textarea>
    <div class="chips">${[...d.vars, ...MSG_COMMON].map(v => `<button type="button" class="chip" data-var="${v}">{${v}}</button>`).join("")}</div>
    <p class="muted small" style="margin:0">Tik op een woord tussen {} om het in te voegen. De app vult het zelf in.</p>
    <div class="lbl">Voorbeeld</div><div class="wabubble" id="mPrev"></div>
    <div class="row"><button class="btn sm" data-action="msgsave" data-key="${key}">Opslaan</button><button class="btn ghost sm" data-action="msgreset" data-key="${key}">Standaardtekst terug</button></div>
    <p class="muted small" style="margin:0" id="mState">${cur ? "Aangepaste tekst." : "Dit is de standaardtekst."}</p>`;
  const ta = $("#mText"), prev = () => { $("#mPrev").innerHTML = waPreview(fillMsg(ta.value, msgSample(key))); };
  ta.addEventListener("input", prev);
  $("#mEdit").addEventListener("click", (e) => {
    const f = e.target.closest("[data-fmt]"), v = e.target.closest("[data-var]");
    if (!f && !v) return;
    const a = ta.selectionStart, b = ta.selectionEnd, sel = ta.value.slice(a, b);
    const ins = f ? `${f.dataset.fmt}${sel || "tekst"}${f.dataset.fmt}` : `{${v.dataset.var}}`;
    ta.setRangeText(ins, a, b, "end"); ta.focus(); prev();
  });
  prev();
}
async function msgSave(key) {
  const t = $("#mText").value.replace(/\r/g, "");
  if (!t.trim()) return toast("Leeg kan niet. Kies Standaardtekst terug als je de oude tekst wilt.");
  const same = t.trim() === MSG_DEF[key].text.trim();
  if (await guard(() => setDoc(doc(fs, "config", "berichten"), { msgs: { [key]: same ? deleteField() : t }, updatedAt: now() }, { merge: true }))) {
    toast("Bericht opgeslagen."); $("#mState").textContent = same ? "Dit is de standaardtekst." : "Aangepaste tekst.";
  }
}
async function msgReset(key) {
  if (await guard(() => setDoc(doc(fs, "config", "berichten"), { msgs: { [key]: deleteField() }, updatedAt: now() }, { merge: true }))) {
    $("#mText").value = MSG_DEF[key].text; $("#mText").dispatchEvent(new Event("input")); $("#mState").textContent = "Dit is de standaardtekst."; toast("Standaardtekst teruggezet.");
  }
}
async function msgBase() {
  const route = $("#mRoute").value.trim(), loc = $("#mLoc").value.trim(), alg = $("#mAlg").value.trim();
  if (!/^https:\/\//.test(loc)) return showErr($("#mBaseErr"), "De locatie moet een link zijn die begint met https://");
  showErr($("#mBaseErr"), "");
  const plekken = {};
  document.querySelectorAll("#adminMsgs [data-plek]").forEach(i => { plekken[i.dataset.plek] = i.value.trim(); });
  if (await guard(() => setDoc(doc(fs, "config", "berichten"), { route: route || DEF_ROUTE, locatie: loc, plekAlgemeen: alg, plekken, updatedAt: now() }, { merge: true }))) toast("Opgeslagen.");
}

/* ---------- beheerder ---------- */
function beheerder() { const b = st.config.beheer; return b && b.phone ? b : null; }
function beheerderBtn(text) {
  const b = beheerder(); if (!b) return "";
  return waBtn(`https://wa.me/${normPhone(b.phone)}?text=${encodeURIComponent(text)}`, `App ${b.name || "de beheerder"}`);
}
function renderBeheerder() {
  const b = beheerder();
  $("#adresNote").innerHTML = b
    ? `<span>Verhuisd of verkeerd adres? ${esc(b.name || "De beheerder")} (nr ${esc(b.house)}) is de beheerder en past het voor je aan.</span>${beheerderBtn(msg("beheerAdres", { beheerder: b.name || "" }))}`
    : `Verhuisd of verkeerd adres? Vraag de beheerder het aan te passen.`;
  $("#beheerRow").hidden = !b;
  if (b) {
    $("#beheerName").textContent = `${b.name || "Beheerder"} · nr ${b.house}`;
    $("#beheerBtn").innerHTML = beheerderBtn(msg("beheerVraag", { beheerder: b.name || "" }));
  }
  if (st.isAdmin) {
    const me = myContact(), shown = b && b.uid === st.user.uid;
    $("#adminShow").innerHTML = shown
      ? `<p class="muted small" style="margin:0">Buren zien jou als beheerder, met een knop om je te appen.</p><div class="row"><button class="btn ghost sm" data-action="adminhide">Niet meer tonen</button></div>`
      : me ? `<p class="muted small" style="margin:0">Laat buren zien dat jij de beheerder bent, met een knop om je te appen (${esc(me.name)}, ${esc(me.phone)}).</p><div class="row"><button class="btn sm" data-action="adminshow">Toon mij als beheerder</button></div>`
      : `<p class="muted small" style="margin:0">Vul eerst bij Mijn WhatsApp je naam en nummer in, dan kun je jezelf als beheerder tonen.</p>`;
  }
}
async function adminShow(on) {
  const me = myContact();
  if (on && !me) return;
  if (await guard(() => setDoc(doc(fs, "config", "beheer"), on ? { uid: st.user.uid, name: me.name || "", phone: me.phone, house: st.house, updatedAt: now() } : { phone: null, updatedAt: now() }))) toast(on ? "Buren zien jou nu als beheerder." : "Je wordt niet meer als beheerder getoond.");
}

/* ---------- account ---------- */
async function reauth(pw) { await reauthenticateWithCredential(auth.currentUser, EmailAuthProvider.credential(st.user.email, pw)); }
const PW_ERR = {
  "auth/wrong-password": "Je huidige wachtwoord klopt niet.",
  "auth/invalid-credential": "Je huidige wachtwoord klopt niet.",
  "auth/missing-password": "Vul je wachtwoord in.",
  "auth/weak-password": "Kies een wachtwoord van minstens 6 tekens.",
  "auth/too-many-requests": "Te veel pogingen. Wacht even en probeer opnieuw.",
  "auth/network-request-failed": "Geen verbinding met internet.",
};
async function changePw(el) {
  const err = $("#pwErr"), old = $("#pwOld").value, nw = $("#pwNew").value; showErr(err, "");
  if (!old) return showErr(err, "Vul je huidige wachtwoord in.");
  if (nw.length < 6) return showErr(err, "Kies een nieuw wachtwoord van minstens 6 tekens.");
  el.disabled = true;
  try {
    await reauth(old); await updatePassword(auth.currentUser, nw);
    $("#pwOld").value = ""; $("#pwNew").value = ""; $("#setPw").open = false;
    toast("Je wachtwoord is gewijzigd.");
  } catch (e) { console.warn(e); showErr(err, PW_ERR[e.code] || "Dat lukte niet. Probeer het opnieuw."); }
  finally { el.disabled = false; }
}
async function delAccount(el) {
  const err = $("#delErr"), pw = $("#delPw").value; showErr(err, "");
  if (!pw) return showErr(err, "Vul je wachtwoord in ter bevestiging.");
  if (!confirmTap("delacc", el, "Zeker weten? Tik nog een keer")) return;
  el.disabled = true;
  try { await reauth(pw); }
  catch (e) { console.warn(e); el.disabled = false; el.textContent = "Account definitief verwijderen"; return showErr(err, PW_ERR[e.code] || "Dat lukte niet. Probeer het opnieuw."); }
  try {
    if (st.house) { try { await updateDoc(doc(fs, "houses", st.house), new FieldPath("contacts", st.user.uid), deleteField()); } catch (e) { console.warn(e); } }
    await deleteDoc(doc(fs, "members", st.user.uid));
    unsubscribeAll();
    await deleteUser(auth.currentUser);
    toast("Je account is verwijderd. Bedankt voor het meedoen!");
  } catch (e) { console.warn(e); el.disabled = false; showErr(err, "Verwijderen lukte niet helemaal. Vraag de beheerder om hulp."); }
}

/* ---------- tabs ---------- */
const TABS = ["kaart", "activiteit", "instellingen"];
function setTab(t) {
  if (!TABS.includes(t)) t = "kaart";
  // Activiteit openen: wat je nu ziet, telt daarna als gezien. Labels "nieuw" blijven staan zolang je hier bent.
  if (t === "activiteit" && st.tab !== "activiteit") { st.seenBase = seenStore.get(); seenStore.set(now()); }
  if (t !== "activiteit" && st.tab === "activiteit") { seenStore.set(now()); st.seenBase = null; }
  st.tab = t;
  document.querySelectorAll("section[data-tab]").forEach(s => s.hidden = s.dataset.tab !== t);
  document.querySelectorAll("#tabs button").forEach(b => b.setAttribute("aria-selected", b.dataset.tab === t));
  try { history.replaceState(null, "", "#" + t); } catch {}
  window.scrollTo({ top: 0 });
  if (t === "instellingen" && st.member) checkAdmin();
  if (st.member) render();
}

/* ---------- inloggen en lid worden ---------- */
const AUTH_ERR = {
  "auth/invalid-email": "Dat e-mailadres klopt niet.",
  "auth/missing-password": "Vul een wachtwoord in.",
  "auth/weak-password": "Kies een wachtwoord van minstens 6 tekens.",
  "auth/email-already-in-use": "Er is al een account met dit e-mailadres. Log in.",
  "auth/invalid-credential": "E-mailadres of wachtwoord klopt niet.",
  "auth/wrong-password": "E-mailadres of wachtwoord klopt niet.",
  "auth/user-not-found": "E-mailadres of wachtwoord klopt niet.",
  "auth/too-many-requests": "Te veel pogingen. Wacht even en probeer opnieuw.",
  "auth/network-request-failed": "Geen verbinding met internet.",
};
function showScreen(name) {
  $("#authScreen").hidden = name === "app";
  $("#appScreen").hidden = name !== "app";
  $("#tabs").hidden = name !== "app";
  $("#whoami").hidden = name !== "app";
  if (name !== "app") {
    $("#loginBox").hidden = name !== "login";
    $("#joinBox").hidden = name !== "join";
    $("#loadingBox").hidden = name !== "loading";
  }
}
function renderAuthMode() {
  const signup = st.authMode === "signup";
  $("#authTitle").textContent = signup ? "Account maken" : "Inloggen";
  $("#authSubmit").textContent = signup ? "Account maken" : "Inloggen";
  $("#authSwitch").textContent = signup ? "Ik heb al een account" : "Nieuw hier? Maak een account";
  $("#signupExtra").hidden = !signup;
  $("#authPw").autocomplete = signup ? "new-password" : "current-password";
  $("#forgot").hidden = signup;
}
function authErr(m) { showErr($("#authErr"), m); }
async function submitAuth(ev) {
  ev.preventDefault(); authErr("");
  const email = $("#authEmail").value.trim(), pw = $("#authPw").value;
  const btn = $("#authSubmit"); btn.disabled = true;
  try {
    if (st.authMode === "signup") {
      const code = $("#authCode").value.trim(), house = $("#authHouse").value;
      if (!code) throw { code: "x", message: "Vul de buurtcode in." };
      if (!HOUSES.includes(house)) throw { code: "x", message: "Kies je huisnummer." };
      sessionStorageSet("pz_pending", JSON.stringify({ code, house }));
      await createUserWithEmailAndPassword(auth, email, pw);
    } else {
      await signInWithEmailAndPassword(auth, email, pw);
    }
  } catch (e) {
    authErr(e.code === "x" ? e.message : (AUTH_ERR[e.code] || "Dat lukte niet. Probeer het opnieuw."));
  } finally { btn.disabled = false; }
}
function sessionStorageSet(k, v) { try { sessionStorage.setItem(k, v); } catch {} }
function sessionStorageGet(k) { try { return sessionStorage.getItem(k); } catch { return null; } }
function sessionStorageDel(k) { try { sessionStorage.removeItem(k); } catch {} }
async function join(code, house) {
  try {
    await setDoc(doc(fs, "members", st.user.uid), { code, house, email: st.user.email || "", createdAt: now() });
    return true;
  } catch (e) {
    console.warn(e);
    return false;
  }
}
async function submitJoin(ev) {
  ev.preventDefault();
  const e = $("#joinErr"); e.hidden = true;
  const code = $("#joinCode").value.trim(), house = $("#joinHouse").value;
  if (!code || !HOUSES.includes(house)) return showErr(e, "Vul de buurtcode in en kies je huisnummer.");
  if (await join(code, house)) await enterApp();
  else showErr(e, "Deze buurtcode klopt niet. Let op hoofdletters, en vraag hem anders na bij een buur.");
}
async function forgot() {
  const email = $("#authEmail").value.trim();
  if (!email) { authErr("Vul eerst je e-mailadres in."); return; }
  try { await sendPasswordResetEmail(auth, email); authErr(""); toast("Als dit adres bekend is, krijg je een mail om je wachtwoord te herstellen."); }
  catch (e) { authErr(AUTH_ERR[e.code] || "Versturen lukte niet."); }
}
async function enterApp() {
  const snap = await getDoc(doc(fs, "members", st.user.uid));
  if (!snap.exists()) { showScreen("join"); return; }
  st.member = snap.data();
  st.house = HOUSES.includes(st.member.house) ? st.member.house : null;
  showScreen("app");
  if (!seenStore.get()) seenStore.set(now());
  const [hTab, hItem] = (location.hash || "").slice(1).split(":");
  setTab(hTab || "kaart");
  if (hItem) st.focus = hItem;
  if (!$("#momentBtn")) mountMoment();
  subscribe();
  render();
  checkAdmin();
  if (st.pushSupport === undefined) detectPush();
}
// Een melding opent de app op het juiste tabblad (bijv. ...#activiteit).
window.addEventListener("hashchange", () => { const [t, item] = (location.hash || "").slice(1).split(":"); if (!st.member || !TABS.includes(t)) return; if (item) goFocus(item); else if (t !== st.tab) setTab(t); });
function subscribe() {
  if (st.live) return;
  st.live = true;
  const cut = now() - D, err = (e) => { console.warn("db", e); if (e.code === "permission-denied") toast("Geen toegang tot de gegevens."); };
  const arr = (k) => (s) => { st[k] = s.docs.map(d => ({ id: d.id, ...d.data() })); render(); };
  const map = (k) => (s) => { const m = {}; s.docs.forEach(d => m[d.id] = d.data()); st[k] = m; render(); };
  st.unsubs = [
    onSnapshot(collection(fs, "spots"), (s) => { st.spotsLoaded = true; map("spots")(s); }, err),
    onSnapshot(collection(fs, "houses"), (s) => { st.phonesLoaded = true; map("phones")(s); }, err),
    onSnapshot(query(collection(fs, "releases"), where("until", ">", cut)), arr("releases"), err),
    onSnapshot(collection(fs, "recurring"), arr("recurring"), err),
    onSnapshot(collection(fs, "claims"), (s) => { st.claims = s.docs.flatMap(d => (d.data().items || []).map(c => ({ ...c, spot: d.id }))); st.claimLog = s.docs.flatMap(d => (d.data().log || []).map(e => ({ ...e, spot: d.id }))); render(); }, err),
    onSnapshot(query(collection(fs, "requests"), where("until", ">", cut)), arr("requests"), err),
    onSnapshot(collection(fs, "stats"), map("stats"), err),
    onSnapshot(collection(fs, "config"), map("config"), err),
  ];
}
function unsubscribeAll() { st.unsubs.forEach(u => { try { u(); } catch {} }); st.unsubs = []; st.live = false; }

onAuthStateChanged(auth, async (user) => {
  st.user = user;
  if (!user) { unsubscribeAll(); st.member = null; st.house = null; st.ob = null; showScreen("login"); renderAuthMode(); return; }
  showScreen("loading");
  try {
    const snap = await getDoc(doc(fs, "members", user.uid));
    if (!snap.exists()) {
      const pending = sessionStorageGet("pz_pending");
      sessionStorageDel("pz_pending");
      if (pending) {
        const { code, house } = JSON.parse(pending);
        if (await join(code, house)) { await enterApp(); return; }
        $("#joinHouse").value = house;
        showErr($("#joinErr"), "Je account is aangemaakt, maar de buurtcode klopt niet. Probeer het opnieuw.");
      }
      showScreen("join");
      return;
    }
    await enterApp();
  } catch (e) {
    console.warn(e);
    showScreen("join");
  }
});

/* ---------- events ---------- */
// "Begrepen": melding meteen weg, overal waar hij staat; de database volgt.
function hideNotice(el) {
  const sel = `[data-action="${el.dataset.action}"]${el.dataset.id ? `[data-id="${el.dataset.id}"]` : ""}`;
  document.querySelectorAll(sel).forEach(b => b.closest(".notice")?.remove());
}
document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-action]"); if (!el) return;
  const inner = e.target.closest("a,button,input,select,textarea,label,summary");
  if (inner && inner !== el && el.contains(inner)) return;
  const a = el.dataset.action, d = el.dataset;
  st.lastAction = a;
  if (el.tagName === "A") e.preventDefault();
  switch (a) {
    case "goto": closeSheet(); setTab(d.tab); break;
    case "focus": goFocus(d.item); break;
    case "moment": setMoment(d.v ? Number(d.v) : null); break;
    case "spot": spotSheet(d.spot); break;
    case "claimsheet": claimSheet(d.key, d.from ? Number(d.from) : null); break;
    case "claim": claim(d.key); break;
    case "earlysheet": earlySheet(d.key); break;
    case "early": changeEnd(d.key, earlyVal); break;
    case "cancelwin": { const w = windows().find(x => x.key === d.key); if (w) changeEnd(w.key, w.start > now() ? w.start : floorQ(now())); break; }
    case "unclaim": unclaim(d.id, d.spot); break;
    case "ack": hideNotice(el); ack(d.id, d.spot); break;
    case "logok": hideNotice(el); logOk(d.id, d.spot); break;
    case "msgsave": msgSave(d.key); break;
    case "msgreset": msgReset(d.key); break;
    case "msgbase": msgBase(); break;
    case "errclear": clearErrors(el); break;
    case "stoprec": if (st.sheet) closeSheet(); stopRec(d.ref); break;
    case "closesheet": closeSheet(); break;
    case "releasesheet": releaseSheet(d.spot); break;
    case "requestsheet": requestSheet(); break;
    case "requestslist": requestsListSheet(); break;
    case "ackoffer": hideNotice(el); ackOffer(d.id); break;
    case "reqforce": if (st.pendingReq) { const r = st.pendingReq; st.pendingReq = null; postRequest(r.from, r.until, r.note); } break;
    case "obhome": obNext(); break;
    case "adminshow": adminShow(true); break;
    case "adminhide": adminShow(false); break;
    case "claimfit": claimFit(d.key, Number(d.from), Number(d.until), d.req || null); break;
    case "reqdecide": reqDecide(d.id, d.v, el); break;
    case "recsheet": recSheet(d.id); break;
    case "recsave": recSave(d.id); break;
    case "claimedit": claimEditSheet(d.id, d.spot); break;
    case "claimsave": saveClaimEdit(d.id, d.spot); break;
    case "claimcancel": if (confirmTap("cc" + d.id, el, "Zeker weten? Tik nog een keer")) cancelClaim(d.id, d.spot); break;
    case "reqedit": requestSheet(d.id); break;
    case "mileok": hideNotice(el); saveMember({ mile: Number(d.v) }); render(); break;
    case "changepw": changePw(el); break;
    case "delaccount": delAccount(el); break;
    case "linkspot": closeSheet(); linkSpot(d.spot); break;
    case "unlinkspot": closeSheet(); linkSpot(d.spot); break;
    case "linktap": linkTap(d.spot); break;
    case "togglecharger": setCharger(d.spot, el.checked); break;
    case "pushon": pushOn(); break;
    case "pushoff": pushOff(); break;
    case "pushtype": pushPref(["types", d.k], el.checked); break;
    case "pushstil": pushPref(["stil"], el.checked); break;
    case "obpush": if (d.v === "1") { pushOn().finally(() => { if (st.ob) { st.ob.pushDone = true; obNext(); } }); } else obNext(); break;
    case "onlycharger": st.onlyCharger = !st.onlyCharger; render(); break;
    case "savephone": savePhone(false); break;
    case "delphone": savePhone(true); break;
    case "dellegacy": delLegacy(); break;
    case "uselegacy": useLegacy(); break;
    case "offer": offer(d.id, d.spot); break;
    case "delreq": if (confirmTap("dr" + d.id, el, "Zeker weten?")) delReq(d.id); break;
    case "authswitch": st.authMode = st.authMode === "login" ? "signup" : "login"; authErr(""); renderAuthMode(); break;
    case "forgot": forgot(); break;
    case "logout": closeSheet(); signOut(auth); break;
    case "reload": location.reload(); break;
    case "calendar": calendarSheet(d.k); break;
    case "obnext": obNext(); break;
    case "obcharger": obCharger(d.v === "1"); break;
    case "obphone": obPhone(); break;
    case "obskipwa": obSkipWa(); break;
    case "admindel": adminDelete(d.id, el); break;
    case "adminunlink": adminUnlink(d.spot, el); break;
    case "backup": backup(); break;
    case "cleanup": cleanup(false); break;
    case "copyid": navigator.clipboard?.writeText(st.user.uid).then(() => toast("Account-ID gekopieerd."), () => toast("Kopiëren lukte niet. Houd de tekst ingedrukt om te kopiëren.")); break;
    case "ics": downloadIcs(d.k); break;
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && st.sheet) closeSheet();
  if ((e.key === "Enter" || e.key === " ") && e.target.matches?.('[role="button"][data-action="spot"]')) { e.preventDefault(); spotSheet(e.target.dataset.spot); return; }
  if ((e.key === "Enter" || e.key === " ") && e.target.matches?.("g.spot")) { e.preventDefault(); e.target.dataset.action === "linktap" ? linkTap(e.target.dataset.spot) : spotSheet(e.target.dataset.spot); }
});
document.querySelectorAll("#tabs button").forEach(b => b.addEventListener("click", () => setTab(b.dataset.tab)));
document.addEventListener("change", (e) => { const el = e.target.closest?.('[data-action="adminhouse"]'); if (el) adminHouse(el.dataset.id, el.value); });
$("#authForm").addEventListener("submit", submitAuth);
$("#joinForm").addEventListener("submit", submitJoin);

const houseOpts = `<option value="">Kies…</option>` + HOUSES.map(h => `<option value="${h}">${STREET} ${h}</option>`).join("");
$("#authHouse").innerHTML = houseOpts;
$("#joinHouse").innerHTML = houseOpts;
renderAuthMode();
// Testomgeving? Dan duidelijk in beeld, zodat niemand hem met de echte app verwart.
if (cfg.envLabel) { document.querySelectorAll(".brand .sub").forEach(el => el.textContent = cfg.envLabel); document.documentElement.style.setProperty("--sign", "#b35c00"); }
// Elke minuut opnieuw tekenen (tijden, meldingen), maar niet terwijl iemand iets invult of aan de schijven draait.
setInterval(() => { if (!st.sheet && !document.activeElement?.matches?.("input,select,.wheel,.tfbtn,.momentbtn") && !document.querySelector(".tfw:not([hidden])")) render(); }, 60e3);
// Nieuwe versie online gezet? Dan een melding met een knop om te vernieuwen.
async function checkVersion() {
  try {
    const r = await fetch(`version.json?t=${Date.now()}`, { cache: "no-store" });
    if (!r.ok) return;
    const j = await r.json();
    if (j.v && String(j.v) !== APP_VERSION) $("#updateBar").hidden = false;
  } catch {}
}
checkVersion();
setInterval(checkVersion, 15 * 60e3);
window.addEventListener("online", () => render());
window.addEventListener("offline", () => render());
$("#appVersion").textContent = `Versie ${APP_VERSION}`;
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") checkVersion(); });
