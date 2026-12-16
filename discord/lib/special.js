const { STANDARD_SPECIAL_DOPPELT, STANDARD_SPECIAL_FREISCHALT, STANDARD_SPECIAL_NUR_BILDER, speichern } = require('./daten');
const { alleNachrichten, bilderVon, minutenVon, nummerAusName, tagVon } = require('./helfer');
const { abschlussText, freischaltenUndText, istFreigeschaltet, zumachenUndMelden } = require('./abschluss');
const { overwriteEntfernen } = require('./rechte');

// ---------------------------------------------------------------------------
// Special-Channel: ein zusätzlicher Channel neben der normalen Woche, z. B. 2 Wochen offen.
// Dort gelten nur: Nur ein Beitrag (für die ganze Laufzeit), Nur Bilder, automatisches Öffnen
// am eingestellten Datum und Abschluss ("Zeit um") am Ende-Datum.
// Keine Uhrzeit-Sperre, keine Warte-Rolle, keine Listen.
// Gespeichert in cfg.special = { channelId, hinweisId, textDoppelt, textNurBilder, oeffnenTag, oeffnenMin, endeTag, endeMin, einBeitrag, nurBilder, nurBilderZaehlen, text, status }
// Tage als YYYY-MM-DD, Uhrzeiten als Minuten – immer in der eingestellten Zeitzone.
// ---------------------------------------------------------------------------

// "24.12.2026 18:00" -> { tag: '2026-12-24', min: 1080 } – oder null
function parseDatumZeit(text) {
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})\s+([01]?\d|2[0-3])[:.]([0-5]\d)$/.exec(String(text || '').trim());
  if (!m) return null;
  const jahr = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  const monat = Number(m[2]);
  const tag = Number(m[1]);
  const d = new Date(Date.UTC(jahr, monat - 1, tag));
  if (d.getUTCFullYear() !== jahr || d.getUTCMonth() !== monat - 1 || d.getUTCDate() !== tag) return null; // z. B. 31.02.
  return { tag: d.toISOString().slice(0, 10), min: Number(m[4]) * 60 + Number(m[5]) };
}

const zweistellig = (n) => String(n).padStart(2, '0');
// { tag, min } -> "24.12.2026 18:00"
function formatDatumZeit(tag, min) {
  if (!tag || min == null) return null;
  return `${tag.split('-').reverse().join('.')} ${zweistellig(Math.floor(min / 60))}:${zweistellig(min % 60)}`;
}

// Tag + n Tage (für den Vorschlag "Ende = Öffnen + 14 Tage")
function tagePlus(tag, n) {
  const [j, m, d] = tag.split('-').map(Number);
  return new Date(Date.UTC(j, m - 1, d + n)).toISOString().slice(0, 10);
}

// Ist der Zeitpunkt (Tag + Minute) schon erreicht?
function erreicht(tag, min, jetzt = new Date()) {
  if (!tag || min == null) return false;
  const heute = tagVon(jetzt);
  return heute > tag || (heute === tag && minutenVon(jetzt) >= min);
}

// Status gehört zum aktuellen Special-Channel – anderer Channel = frischer Status
function specialStatus(cfg) {
  const sp = (cfg.special ??= {});
  if (!sp.status || sp.status.channelId !== sp.channelId) {
    sp.status = { channelId: sp.channelId || null, geoeffnet: false, geschlossen: false };
  }
  return sp.status;
}

const specialAktiv = (cfg) => Boolean(cfg?.special?.channelId);
const istSpecialChannel = (cfg, channelId) => specialAktiv(cfg) && cfg.special.channelId === channelId;

function specialFreischaltText(cfg, channelName) {
  const sp = cfg.special || {};
  return (sp.text || STANDARD_SPECIAL_FREISCHALT)
    .replaceAll('{nummer}', nummerAusName(channelName))
    .replaceAll('{channel}', `<#${sp.channelId}>`)
    .replaceAll('{ende}', formatDatumZeit(sp.endeTag, sp.endeMin) || '–')
    .replaceAll('{regel}', cfg.regelLink || '');
}

// Verschiedene Leute mit Bild im Special-Channel (für {anzahl} in der Abschlussmeldung)
async function specialZaehlen(ch) {
  const set = new Set();
  for (const m of await alleNachrichten(ch)) {
    if (!m.author.bot && bilderVon(m).length > 0) set.add(m.author.id);
  }
  return set.size;
}

// Läuft jede Minute: am Öffnen-Zeitpunkt freischalten, am Ende-Zeitpunkt schließen.
// War der Bot zu dem Zeitpunkt aus, holt er es nach (Öffnen nur, solange das Ende noch nicht erreicht ist).
async function specialPruefen(guild, cfg) {
  if (!specialAktiv(cfg)) return;
  const sp = cfg.special;
  const st = specialStatus(cfg);
  if (st.geschlossen) return;
  const endeErreicht = erreicht(sp.endeTag, sp.endeMin);

  // Geöffnet wird erst, wenn auch das Schließen-Datum steht (sonst stünde im Text "offen bis –")
  if (!st.geoeffnet && sp.endeTag && !endeErreicht && erreicht(sp.oeffnenTag, sp.oeffnenMin)) {
    st.geoeffnet = true; // nur ein Versuch – auch wenn es schiefgeht, nicht jede Minute neu
    speichern();
    const ch = await guild.channels.fetch(sp.channelId).catch(() => null);
    if (!ch?.isTextBased?.()) return console.warn('Special-Channel nicht gefunden.');
    if (istFreigeschaltet(guild, { ...cfg, folgeId: sp.channelId }, ch)) {
      console.log(`Special-Channel #${ch.name} war schon freigeschaltet – kein Freischalt-Text.`);
    } else {
      const r = await freischaltenUndText(guild, cfg, ch, specialFreischaltText(cfg, ch.name));
      if (r.fehler) console.warn(`Special-Channel freischalten fehlgeschlagen: ${r.fehler}`);
      else console.log(`Special-Channel #${ch.name} automatisch freigeschaltet${r.info ? ` – ${r.info}` : ''}.`);
    }
  }

  // Nach dem Ende von Hand wieder geöffnet? Dann für dieses Ende nicht erneut automatisch schließen
  if (endeErreicht && st.endeIgnorieren !== `${sp.endeTag}:${sp.endeMin}`) {
    st.geschlossen = true; // vor dem Senden setzen -> keine doppelte Meldung
    st.am = new Date().toISOString();
    speichern();
    const ch = await guild.channels.fetch(sp.channelId).catch(() => null);
    if (!ch?.permissionOverwrites) return console.warn('Special-Channel nicht gefunden.');
    // Nie geöffnet (z. B. Bot war die ganze Zeit aus)? Dann nur zumachen, ohne Meldung in einem unsichtbaren Channel
    const sichtbar = istFreigeschaltet(guild, { ...cfg, folgeId: sp.channelId }, ch);
    const uhrzeit = formatDatumZeit(sp.endeTag, sp.endeMin).split(' ')[1];
    const anzahl = await specialZaehlen(ch).catch(() => 0);
    const text = abschlussText(cfg, 'zeit', anzahl, { channelId: sp.channelId, uhrzeit });
    await zumachenUndMelden(guild, sichtbar ? cfg : { ...cfg, abschluss: { ...cfg.abschluss, meldung: false } }, ch, text, 'Special-Channel Zeit um');
    console.log(`Special-Channel #${ch.name} geschlossen (Zeit um, ${anzahl} Leute mit Bild).`);
  }
}

// Hinweise des Special-Channels: eigener Hinweis-Channel (sonst der normale aus /einstellungen) und eigene Texte
const specialHinweisCfg = (cfg) => ({
  ...cfg,
  hinweisId: cfg.special?.hinweisId || cfg.hinweisId,
  textDoppelt: cfg.special?.textDoppelt || STANDARD_SPECIAL_DOPPELT,
  textNurBilder: cfg.special?.textNurBilder || STANDARD_SPECIAL_NUR_BILDER,
});

// Zustand für Menü und Sofort-Knopf: 'geschlossen' (Abschluss), 'offen' (für alle sichtbar) oder 'zu' (noch unsichtbar)
function specialZustand(guild, cfg, ch) {
  if (specialStatus(cfg).geschlossen) return 'geschlossen';
  if (!ch) return null;
  return istFreigeschaltet(guild, { ...cfg, folgeId: cfg.special.channelId }, ch) ? 'offen' : 'zu';
}

// Sofort-Knopf (/special → Optionen): je nach Zustand öffnen oder schließen.
//  - noch unsichtbar  -> freischalten + Freischalt-Text
//  - geschlossen      -> Schreib-Sperre vom Abschluss wieder weg (ohne Text)
//  - offen            -> jetzt schließen mit "Zeit um"-Meldung
async function specialSofort(guild, cfg) {
  const sp = cfg.special || {};
  const ch = await guild.channels.fetch(sp.channelId).catch(() => null);
  if (!ch?.permissionOverwrites) return { fehler: 'Special-Channel nicht gefunden.' };
  const st = specialStatus(cfg);
  const zustand = specialZustand(guild, cfg, ch);

  if (zustand === 'zu') {
    st.geoeffnet = true; // automatisches Öffnen ist damit erledigt
    speichern();
    const r = await freischaltenUndText(guild, cfg, ch, specialFreischaltText(cfg, ch.name));
    if (r.fehler) return r;
    console.log(`Special-Channel #${ch.name} von Hand freigeschaltet.`);
    return { info: r.info || `🔓 <#${sp.channelId}> ist jetzt offen.` };
  }
  if (zustand === 'geschlossen') {
    await overwriteEntfernen(guild, sp.channelId, cfg.abschluss?.rolleId || guild.id);
    st.geschlossen = false;
    st.geoeffnet = true;
    // Ist das Ende schon vorbei, nicht in der nächsten Minute wieder zumachen
    st.endeIgnorieren = erreicht(sp.endeTag, sp.endeMin) ? `${sp.endeTag}:${sp.endeMin}` : null;
    speichern();
    console.log(`Special-Channel #${ch.name} von Hand wieder geöffnet.`);
    return { info: `🔓 <#${sp.channelId}> ist wieder offen.${st.endeIgnorieren ? ' Das Schließen-Datum ist schon vorbei – er bleibt offen, bis du ihn schließt oder ein neues Datum setzt.' : ''}` };
  }
  // offen -> jetzt schließen
  st.geschlossen = true;
  st.am = new Date().toISOString();
  speichern();
  const jetzt = new Date();
  const uhrzeit = `${String(Math.floor(minutenVon(jetzt) / 60)).padStart(2, '0')}:${String(minutenVon(jetzt) % 60).padStart(2, '0')}`;
  const anzahl = await specialZaehlen(ch).catch(() => 0);
  await zumachenUndMelden(guild, cfg, ch, abschlussText(cfg, 'zeit', anzahl, { channelId: sp.channelId, uhrzeit }), 'Special-Channel von Hand geschlossen');
  console.log(`Special-Channel #${ch.name} von Hand geschlossen (${anzahl} Leute mit Bild).`);
  return { info: `🔒 <#${sp.channelId}> ist jetzt geschlossen.` };
}

module.exports = {
  specialHinweisCfg,
  specialSofort,
  specialZustand,
  erreicht,
  formatDatumZeit,
  istSpecialChannel,
  parseDatumZeit,
  specialAktiv,
  specialFreischaltText,
  specialPruefen,
  specialStatus,
  tagePlus,
};
