const { client } = require('./client');
const { PermissionFlagsBits } = require('discord.js');
const { STANDARD_FREISCHALT, STANDARD_VOLL, STANDARD_ZEIT, speichern } = require('./daten');
const { alleNachrichten, bilderVon, minutenVon, nummerAusName, tagVon, wochentagVon } = require('./helfer');
const { overwriteEntfernen } = require('./rechte');

// ---------------------------------------------------------------------------
// Abschluss: Folge-Channel schließen, wenn
//   A) X verschiedene Leute ein Bild gepostet haben  -> Text "Bilder voll"
//   B) Uhrzeit (an Wochentag) erreicht und noch offen -> Text "Zeit um"
// Was zuerst eintritt, schließt. Geöffnet wird nur manuell (/channel öffnen).
// ---------------------------------------------------------------------------

const zaehlerCache = new Map(); // folgeChannelId -> Set(userIds mit Bild)

// Verschiedene Leute, die im Folge-Channel ein Bild gepostet haben (ohne Bots)
async function abschlussZaehler(guild, cfg) {
  let set = zaehlerCache.get(cfg.folgeId);
  if (set) return set;
  set = new Set();
  const ch = await guild.channels.fetch(cfg.folgeId).catch(() => null);
  if (ch?.isTextBased()) {
    for (const m of await alleNachrichten(ch)) {
      if (m.author.bot || set.has(m.author.id) || bilderVon(m).length === 0) continue;
      set.add(m.author.id);
    }
  }
  zaehlerCache.set(cfg.folgeId, set);
  return set;
}

// Status gehört immer zum aktuellen Folge-Channel – neue Woche = neuer Status
function abschlussStatus(cfg) {
  cfg.abschluss ??= {};
  const a = cfg.abschluss;
  if (!a.status || a.status.channelId !== cfg.folgeId) {
    a.status = { channelId: cfg.folgeId, geschlossen: false, grund: null, vollErledigt: false, zeitTag: null };
  }
  return a.status;
}

// ort: optional anderer Channel/andere Uhrzeit (Special-Channel), sonst Folge-Channel und Abschluss-Uhrzeit
function abschlussText(cfg, art, anzahl, ort = {}) {
  const a = cfg.abschluss || {};
  const vorlage = art === 'voll' ? a.textVoll || STANDARD_VOLL : a.textZeit || STANDARD_ZEIT;
  return vorlage
    .replaceAll('{anzahl}', String(anzahl))
    .replaceAll('{max}', String(a.anzahl ?? '–'))
    .replaceAll('{uhrzeit}', ort.uhrzeit || a.uhrzeit || '–')
    .replaceAll('{channel}', `<#${ort.channelId || cfg.folgeId}>`);
}

// Channel zumachen: Rolle (oder @everyone) darf nicht mehr schreiben, dann Abschlussmeldung + Reaktion.
// Gemeinsam für den Folge-Channel und den Special-Channel.
async function zumachenUndMelden(guild, cfg, ch, text, grundText) {
  const a = cfg.abschluss || {};
  const rolleId = a.rolleId || guild.id; // ohne Rolle: @everyone
  try {
    // Bot selbst darf weiter schreiben (für den Abschlusstext) – nur setzen, wenn der Eintrag noch fehlt.
    // Beide Änderungen gleichzeitig statt nacheinander: Discord bremst Rechte-Änderungen am selben Channel.
    const botEintrag = ch.permissionOverwrites.cache?.get(client.user.id);
    const botDarfSchon = (BigInt(botEintrag?.allow?.bitfield ?? 0) & PermissionFlagsBits.SendMessages) !== 0n;
    await Promise.all([
      botDarfSchon ? null : ch.permissionOverwrites.edit(client.user.id, { SendMessages: true }, { reason: 'Abschluss: Bot darf posten' }),
      ch.permissionOverwrites.edit(rolleId, { SendMessages: false }, { reason: `Abschluss: ${grundText}` }),
    ]);
  } catch (e) {
    console.warn(`Channel schließen fehlgeschlagen (fehlt "Berechtigungen verwalten"?): ${e.message}`);
  }
  if (a.meldung !== false) { // Abschluss-Meldung abschaltbar
    const meldung = await ch.send({ content: text, allowedMentions: { parse: [] } })
      .catch((e) => console.warn('Abschlusstext senden fehlgeschlagen:', e.message));
    // Eingestelltes Emote als Reaktion unter die Abschlussmeldung (/einstellungen → 🏁 Abschluss)
    if (meldung && a.reaktion) {
      await meldung.react(a.reaktion)
        .catch((e) => console.warn(`Reaktion ${a.reaktion} setzen fehlgeschlagen: ${e.message} (Emote vorhanden? Darf der Bot reagieren?)`));
    }
  }
}

async function channelSchliessen(guild, cfg, grund, anzahl) {
  const st = abschlussStatus(cfg);
  // Schon zu (z. B. hat eine andere Prüfung gerade geschlossen)? Dann nichts tun – keine zweite Meldung.
  // Prüfen und Setzen passieren ohne Pause dazwischen, deshalb kann das nicht doppelt passieren.
  if (st.geschlossen) return false;
  st.geschlossen = true;
  st.grund = grund;
  st.am = new Date().toISOString();
  if (grund === 'voll') st.vollErledigt = true;
  else st.zeitTag = tagVon(new Date());
  speichern();

  const start = Date.now();
  const ch = await guild.channels.fetch(cfg.folgeId).catch(() => null);
  if (!ch?.permissionOverwrites) return;
  await zumachenUndMelden(guild, cfg, ch, abschlussText(cfg, grund, anzahl), grund === 'voll' ? 'Bilder voll' : 'Zeit um');
  console.log(`Abschluss: #${ch.name} geschlossen (${grund === 'voll' ? `${anzahl} Bilder` : 'Zeit um'}) – Meldung nach ${((Date.now() - start) / 1000).toFixed(1)} s.`);
  return true;
}

async function channelOeffnen(guild, cfg) {
  const st = abschlussStatus(cfg);
  await overwriteEntfernen(guild, cfg.folgeId, cfg.abschluss.rolleId || guild.id);
  st.geschlossen = false;
  st.vollErledigt = true; // nach manuellem Öffnen nicht sofort wieder automatisch schließen
  st.zeitTag = tagVon(new Date());
  speichern();
}

// ---------------------------------------------------------------------------
// Neuen Folge-Channel für alle freischalten (Button in /einstellungen, Bereich Regel):
// @everyone: Kanal sehen JA, Nachrichten schreiben JA – danach der Freischalt-Text.
// Die Warte-Rolle sperrt Frühposter trotzdem weiter (Rollen-Einträge zählen mehr als @everyone).
// ---------------------------------------------------------------------------

// Pause zwischen Rechte setzen und Freischalt-Text in Sekunden (einstellbar unter /einstellungen → Optionen, Standard 8)
const freischaltPause = (cfg) => cfg.freischaltPause ?? 8;

function freischaltText(cfg, channelName) {
  return (cfg.textFreischalt || STANDARD_FREISCHALT)
    .replaceAll('{nummer}', nummerAusName(channelName))
    .replaceAll('{channel}', `<#${cfg.folgeId}>`)
    .replaceAll('{uhrzeit}', cfg.uhrzeit || '–')
    .replaceAll('{regel}', cfg.regelLink || '')
    .replaceAll('{max}', String(cfg.abschluss?.anzahl ?? '–')); // Bilder-Anzahl aus 🏁 Abschluss → „Bilder voll ab“
}

// Ist der Folge-Channel schon für @everyone sichtbar? Direkt am Channel nachsehen – stimmt so auch
// nach einem Neustart oder wenn von Hand freigeschaltet wurde.
// Maßgeblich sind die echten Rechte: Darf @everyone den Channel sehen? Die gespeicherte Markierung zählt
// nur, wenn sich der Channel nicht abfragen lässt (sonst bliebe der Button grau, wenn man von Hand wieder versteckt).
function istFreigeschaltet(guild, cfg, ch) {
  const sichtbar = ch?.permissionsFor?.(guild.id)?.has(PermissionFlagsBits.ViewChannel);
  if (typeof sichtbar === 'boolean') return sichtbar;
  return cfg.freigeschaltetId === cfg.folgeId;
}

async function channelFreischalten(guild, cfg) {
  const ch = await guild.channels.fetch(cfg.folgeId).catch(() => null);
  if (!ch?.isTextBased?.()) return { fehler: 'Folge-Channel nicht gefunden.' };
  if (istFreigeschaltet(guild, cfg, ch)) {
    cfg.freigeschaltetId = cfg.folgeId; // merken, falls es von Hand passiert ist
    speichern();
    return { fehler: `<#${cfg.folgeId}> ist schon freigeschaltet.` };
  }
  if (abschlussStatus(cfg).geschlossen) {
    return { fehler: `<#${cfg.folgeId}> ist geschlossen (Abschluss). Zum Öffnen: /channel → 🔓 Folge-Channel öffnen.` };
  }
  const r = await freischaltenUndText(guild, cfg, ch, freischaltText(cfg, ch.name), () => {
    // Gleich als freigeschaltet merken (kein doppelter Text bei schnellem Doppelklick)
    cfg.freigeschaltetId = cfg.folgeId;
    speichern();
  });
  if (r.fehler) return r;
  console.log(`Freigeschaltet: #${ch.name} ist jetzt für alle sichtbar.`);
  // Keine Erfolgsmeldung im Channel – nur ein Hinweis, falls @everyone nicht pingen kann
  return r;
}

// @everyone: sehen + schreiben, danach (nach der Freischalt-Pause) der Text mit Pings.
// Gemeinsam für den Folge-Channel und den Special-Channel. gemerkt() läuft direkt nach dem Rechte-Setzen.
async function freischaltenUndText(guild, cfg, ch, roherText, gemerkt) {
  try {
    await ch.permissionOverwrites.edit(guild.id, { [nameVon(PermissionFlagsBits.ViewChannel)]: true, [nameVon(PermissionFlagsBits.SendMessages)]: true },
      { reason: 'Channel freigeschaltet' });
  } catch (e) {
    return { fehler: `Rechte setzen fehlgeschlagen: ${e.message} (hat der Bot „Rollen verwalten“?)` };
  }
  gemerkt?.();
  const text = roherText.trim();
  // Erst die Rechte, den Text erst ein paar Sekunden später – Discord braucht manchmal kurz, bis die Rechte bei allen ankommen.
  // Pings sind hier gewollt: @everyone/@here, Rollen und Personen im Text werden angepingt.
  if (text) {
    setTimeout(() => {
      ch.send({ content: text, allowedMentions: { parse: ['everyone', 'roles', 'users'] } })
        .catch((e) => console.warn('Freischalt-Text fehlgeschlagen:', e.message));
    }, freischaltPause(cfg) * 1000);
  }
  // @everyone/@here pingt nur, wenn der Bot das Recht dazu hat – sonst Hinweis im Menü
  const botDarf = ch.permissionsFor?.(guild.members?.me)?.has(PermissionFlagsBits.MentionEveryone);
  const warnung = /@(everyone|here)/.test(text) && botDarf === false
    ? '⚠️ @everyone/@here hat nicht gepingt: Dem Bot fehlt das Recht „Erwähne @everyone, @here und alle Rollen“.'
    : null;
  return { info: warnung };
}

// PermissionFlagsBits-Wert -> Name für permissionOverwrites.edit (z. B. ViewChannel)
function nameVon(bit) {
  return Object.keys(PermissionFlagsBits).find((k) => PermissionFlagsBits[k] === bit);
}

// Automatisch freischalten (/einstellungen → 🔓 Freischalten): am eingestellten Wochentag ab der Uhrzeit,
// einmal pro Folge-Channel und Tag. Läuft im Minuten-Takt; war der Bot zur Uhrzeit aus, holt er es am selben Tag nach.
async function autoFreischaltenPruefen(guild, cfg) {
  const fs = cfg.freischalten;
  if (!fs?.auto || fs.uhrzeitMinuten == null || fs.wochentag == null) return;
  const jetzt = new Date();
  if (fs.wochentag !== 'taeglich' && wochentagVon(jetzt) !== fs.wochentag) return;
  if (minutenVon(jetzt) < fs.uhrzeitMinuten) return;
  const schluessel = `${cfg.folgeId}:${tagVon(jetzt)}`;
  if (fs.erledigt === schluessel) return;
  fs.erledigt = schluessel; // nur ein Versuch pro Channel und Tag
  speichern();
  const ch = await guild.channels.fetch(cfg.folgeId).catch(() => null);
  if (!ch || istFreigeschaltet(guild, cfg, ch) || abschlussStatus(cfg).geschlossen) return;
  const r = await channelFreischalten(guild, cfg);
  if (r.fehler) console.warn(`Automatisch freischalten fehlgeschlagen: ${r.fehler}`);
  else console.log(`Automatisch freigeschaltet: #${ch.name}${r.info ? ` – ${r.info}` : ''}`);
}

// A) nach jedem gültigen Bild-Post im Folge-Channel
async function abschlussVollPruefen(guild, cfg, userId) {
  const a = cfg.abschluss;
  if (!a?.anzahl) return;
  const st = abschlussStatus(cfg);
  if (st.geschlossen || st.vollErledigt) return;
  const set = await abschlussZaehler(guild, cfg);
  set.add(userId);
  if (set.size >= a.anzahl) await channelSchliessen(guild, cfg, 'voll', set.size);
}

// B) jede Minute
async function abschlussZeitPruefen(guild, cfg) {
  const a = cfg.abschluss;
  if (a?.uhrzeitMinuten == null) return;
  const jetzt = new Date();
  if (a.wochentag !== 'taeglich' && wochentagVon(jetzt) !== a.wochentag) return;
  if (minutenVon(jetzt) < a.uhrzeitMinuten) return;
  const st = abschlussStatus(cfg);
  if (st.geschlossen || st.zeitTag === tagVon(jetzt)) return;
  const set = await abschlussZaehler(guild, cfg);
  const schonVoll = a.anzahl && !st.vollErledigt && set.size >= a.anzahl;
  await channelSchliessen(guild, cfg, schonVoll ? 'voll' : 'zeit', set.size);
}

// C) nach dem Start: wurde die Anzahl erreicht, während der Bot offline war? Dann jetzt als "voll" schließen
async function abschlussNachholen(guild, cfg) {
  const a = cfg.abschluss;
  if (!a?.anzahl) return;
  const st = abschlussStatus(cfg);
  if (st.geschlossen || st.vollErledigt) return;
  const set = await abschlussZaehler(guild, cfg);
  if (set.size >= a.anzahl) await channelSchliessen(guild, cfg, 'voll', set.size);
}

module.exports = {
  abschlussNachholen,
  abschlussStatus,
  abschlussText,
  abschlussVollPruefen,
  abschlussZaehler,
  abschlussZeitPruefen,
  autoFreischaltenPruefen,
  channelFreischalten,
  channelOeffnen,
  channelSchliessen,
  freischaltPause,
  freischaltenUndText,
  zumachenUndMelden,
  istFreigeschaltet,
  freischaltText,
  zaehlerCache,
};
