const {
  ButtonStyle, ChannelSelectMenuBuilder, ChannelType, ModalBuilder, PermissionFlagsBits, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const { STANDARD_SPECIAL_DOPPELT, STANDARD_SPECIAL_FREISCHALT, STANDARD_SPECIAL_NUR_BILDER, config, regelBereit, speichern } = require('../lib/daten');
const { privat } = require('../lib/helfer');
const { freischaltPause } = require('../lib/abschluss');
const { rechteVomFolgeChannel } = require('../lib/rechte');
const { doppeltText, nurBilderText } = require('../lib/regel');
const {
  erreicht, formatDatumZeit, parseDatumZeit, specialFreischaltText, specialHinweisCfg, specialPruefen, specialSofort, specialStatus, specialZustand, tagePlus,
} = require('../lib/special');
const { TEXT_CHANNELS, darf, eingabeFenster, knopf, menueEmbed, menueSchliessen, reihe, schliessenKnopf, schnellAntwort } = require('./menue');

// ===========================================================================
// /special – Menü für den Special-Channel (läuft neben der normalen Woche, z. B. 2 Wochen)
// Vier Reiter: Regel (Übersicht, Channel, Hinweis-Channel), Optionen (Nur Bilder, Ein Beitrag, Sofort öffnen/schließen),
// Zeit (Öffnen, Schließen), Texte (Freischalt-Text + eigene Hinweise für Nur ein Beitrag / Nur Bilder).
//   sp:<reiter>:<aktion>      spm:<reiter>:<aktion> = Eingabefenster      sp:reiter = Reiter wechseln
// Abschluss-Text, Reaktion, Abschluss-Rolle und Ausnahme-Rollen kommen aus /einstellungen.
// Eigen sind der Freischalt-Text und die Hinweise für Nur ein Beitrag / Nur Bilder.
// ===========================================================================
const FARBE = 0xf1c40f;
const BITTE_EINRICHTEN = 'Bitte zuerst die Regel mit `/einstellungen` einrichten.';
const REITER = [
  { id: 'regel', name: 'Regel', emoji: '📺', info: 'Übersicht, Channel erstellen/wählen, Hinweis-Channel' },
  { id: 'optionen', name: 'Optionen', emoji: '🔧', info: 'Nur Bilder, Nur ein Beitrag, sofort öffnen/schließen' },
  { id: 'zeit', name: 'Zeit', emoji: '⏰', info: 'Öffnen und schließen per Datum' },
  { id: 'texte', name: 'Texte', emoji: '📝', info: 'Freischalt-Text und eigene Hinweise für Nur ein Beitrag und Nur Bilder' },
];
// Eigene Hinweis-Texte (Reiter Texte): Feld in cfg.special, Standardtext, Titel
const TEXTE = {
  doppelt: { feld: 'textDoppelt', standard: STANDARD_SPECIAL_DOPPELT, titel: '1️⃣ Nur ein Beitrag', fenster: 'Special – Hinweis Nur ein Beitrag' },
  nurbilder: { feld: 'textNurBilder', standard: STANDARD_SPECIAL_NUR_BILDER, titel: '🚫 Nur Bilder', fenster: 'Special – Hinweis Nur Bilder' },
};
const reiterInfo = (id) => REITER.find((r) => r.id === id) || REITER[0];
const anAus = (x) => (x ? 'an' : 'aus');
const schalter = (id, label, an) => knopf(id, `${label}: ${anAus(an)}`, an ? ButtonStyle.Success : ButtonStyle.Secondary);
const ZUSTAND = { offen: '🟢 offen', zu: '🔒 noch unsichtbar', geschlossen: '🔴 geschlossen' };

function statusText(guild, cfg) {
  const sp = cfg.special || {};
  if (!sp.channelId) return '⚪ kein Special-Channel';
  const z = specialZustand(guild, cfg, guild.channels.cache?.get(sp.channelId));
  if (z !== 'zu') return ZUSTAND[z] || '–';
  if (!sp.oeffnenTag) return '🔒 unsichtbar · ⚠️ Öffnen-Datum fehlt';
  if (!sp.endeTag) return '🔒 unsichtbar · ⚠️ Schließen-Datum fehlt';
  return '⏳ wartet aufs Öffnen';
}

function channelAuswahl(id, platzhalter, aktuell) {
  const m = new ChannelSelectMenuBuilder().setCustomId(id).setPlaceholder(platzhalter).setChannelTypes(...TEXT_CHANNELS);
  if (aktuell && typeof m.setDefaultChannels === 'function') m.setDefaultChannels(aktuell);
  return m;
}

// seite: nur im Reiter Texte (1 = Hinweise, 2 = Freischalt-Text) – sonst wird der lange Freischalt-Text abgeschnitten
function specialNachricht(guild, reiter = 'regel', { info = null, seite = 1 } = {}) {
  const cfg = config[guild.id] || {};
  const sp = cfg.special || {};
  const r = reiterInfo(reiter);
  const oeffnen = formatDatumZeit(sp.oeffnenTag, sp.oeffnenMin);
  const ende = formatDatumZeit(sp.endeTag, sp.endeMin);
  const f = (name, value, inline = true) => ({ name, value: String(value || '–'), inline });
  const kanal = sp.channelId ? `<#${sp.channelId}>` : '*nicht gesetzt*';
  const hinweis = sp.hinweisId ? `<#${sp.hinweisId}>` : `${cfg.hinweisId ? `<#${cfg.hinweisId}>` : '–'}\n-# wie in /einstellungen`;

  const e = menueEmbed(FARBE, 'Special-Channel').setTitle(`${r.emoji} ${r.name}`).setDescription(`*${r.info}*`);
  if (r.id === 'regel') {
    // Übersicht: Channel, Hinweis-Channel, Status und Zeiten (Optionen und Texte nur in ihren Reitern)
    e.addFields(
      f('📺 Special-Channel', kanal),
      f('📣 Hinweis-Channel', hinweis),
      f('📊 Status', statusText(guild, cfg)),
      f('🔓 Öffnet', oeffnen ? `${oeffnen} Uhr` : 'aus'),
      f('🏁 Schließt', ende ? `${ende} Uhr` : 'aus'),
      f('⏱️ Freischalt-Pause', `${freischaltPause(cfg)} s\n-# aus /einstellungen`),
    );
  } else if (r.id === 'optionen') {
    e.addFields(
      f('1️⃣ Nur ein Beitrag', `${anAus(sp.einBeitrag !== false)}\n-# jede Person postet insgesamt nur einmal`),
      f('🚫 Nur Bilder', `${anAus(sp.nurBilder !== false)}\n-# Beiträge ohne Bild werden gelöscht`),
      f('🖼️ Nur Bilder zählen', `${anAus(sp.nurBilderZaehlen !== false)}\n-# nur Beiträge mit Bild zählen als „ein Beitrag“`),
      f('📊 Status', statusText(guild, cfg)),
    );
  } else if (r.id === 'texte') {
    // Volle Texte zeigen, Platzhalter wie in /einstellungen mit echten Werten gefüllt – Seite 1 Hinweise, Seite 2 Freischalt-Text.
    // Ohne Special-Channel bleiben die Platzhalter stehen ({channel} hätte noch keinen Wert).
    const vorschau = {
      freischalt: () => specialFreischaltText(cfg, guild.channels.cache?.get(sp.channelId)?.name),
      doppelt: () => doppeltText(specialHinweisCfg(cfg), '0', sp.channelId).replace('<@0>', '@Person'),
      nurbilder: () => nurBilderText(specialHinweisCfg(cfg), '0', sp.channelId).replace('<@0>', '@Person'),
    };
    const zeigen = (art, roh) => ((sp.channelId ? vorschau[art]() : roh) || '*(leer)*').trim();
    const abschnitte = seite === 2
      ? [`## 📢 Freischalt-Text${sp.text ? '' : ' *(Standard)*'}\n${zeigen('freischalt', sp.text || STANDARD_SPECIAL_FREISCHALT)}`]
      : Object.entries(TEXTE).map(([art, t]) => `## ${t.titel}${sp[t.feld] ? '' : ' *(Standard)*'}\n${zeigen(art, sp[t.feld] || t.standard)}`);
    e.setDescription(`*${r.info}* · Seite ${seite}/2: **${seite === 2 ? 'Freischalten' : 'Hinweise'}**\n\n${abschnitte.join('\n\n━━━━━━━━━━━━\n\n')}`.slice(0, 4096));
    e.setFooter({ text: seite === 2
      ? 'Platzhalter: {channel} {nummer} {ende} {regel} · leer = Standardtext'
      : 'Platzhalter: {user} {channel} {nummer} · {channel}/{nummer} = Special-Channel · leer = Standardtext' });
  } else {
    e.addFields(
      f('🔓 Öffnet', oeffnen ? `**${oeffnen} Uhr**` : 'aus'),
      f('🏁 Schließt', ende ? `**${ende} Uhr**\n-# Abschluss-Text „Zeit um“` : 'aus'),
      f('📊 Status', statusText(guild, cfg)),
    );
    e.setFooter({ text: 'Datum als TT.MM.JJJJ HH:MM · aus = abschalten' });
  }
  if (info) e.addFields(f('​', info, false));

  const reiterWahl = new StringSelectMenuBuilder().setCustomId('sp:reiter').setPlaceholder('Reiter wählen …')
    .addOptions(REITER.map((x) => ({ label: x.name, value: x.id, description: x.info, emoji: { name: x.emoji }, default: x.id === r.id })));
  const zeilen = [reihe(reiterWahl)];

  if (r.id === 'regel') {
    zeilen.push(
      reihe(channelAuswahl('sp:regel:channel', '📺 Special-Channel wählen …', sp.channelId)),
      reihe(channelAuswahl('sp:regel:hinweis', '📣 Hinweis-Channel wählen (Standard: wie /einstellungen) …', sp.hinweisId)),
      reihe(
        knopf('sp:regel:erstellen', '➕ Channel erstellen', ButtonStyle.Primary),
        knopf('sp:regel:hinweisweg', '↩️ Normaler Hinweis-Channel').setDisabled(!sp.hinweisId),
        knopf('sp:regel:entfernen', '🗑️ Entfernen').setDisabled(!sp.channelId),
        knopf('sp:regel:neu', '🔄'),
        schliessenKnopf('sp:x'),
      ),
    );
  } else if (r.id === 'optionen') {
    const z = sp.channelId ? specialZustand(guild, cfg, guild.channels.cache?.get(sp.channelId)) : null;
    const sofort = z === 'offen'
      ? knopf('sp:optionen:sofort', '🔒 Sofort schließen', ButtonStyle.Danger)
      : knopf('sp:optionen:sofort', z === 'geschlossen' ? '🔓 Sofort wieder öffnen' : '🔓 Sofort öffnen', ButtonStyle.Success).setDisabled(!z);
    zeilen.push(
      reihe(
        schalter('sp:optionen:bilder', '🚫 Nur Bilder', sp.nurBilder !== false),
        schalter('sp:optionen:zaehlen', '🖼️ Nur Bilder zählen', sp.nurBilderZaehlen !== false),
        schalter('sp:optionen:beitrag', '1️⃣ Nur ein Beitrag', sp.einBeitrag !== false),
      ),
      reihe(sofort, knopf('sp:optionen:neu', '🔄'), schliessenKnopf('sp:x')),
    );
  } else if (r.id === 'texte') {
    // Wie in /einstellungen → Texte: oben die Bearbeiten-Buttons der Seite, darunter Blättern + Schließen
    zeilen.push(
      reihe(...(seite === 2
        ? [knopf('sp:texte:text', '📢 Freischalt-Text bearbeiten', ButtonStyle.Primary)]
        : [knopf('sp:texte:doppelt', '1️⃣ Ein Beitrag bearbeiten', ButtonStyle.Primary),
          knopf('sp:texte:nurbilder', '🚫 Nur Bilder bearbeiten', ButtonStyle.Primary)])),
      reihe(
        knopf('sp:texte:seite1', '⬅️').setDisabled(seite <= 1),
        knopf('sp:texte:seitenanzeige', `${seite}/2`).setDisabled(true),
        knopf('sp:texte:seite2', '➡️', ButtonStyle.Primary).setDisabled(seite >= 2),
        schliessenKnopf('sp:x'),
      ),
    );
  } else {
    zeilen.push(reihe(
      knopf('sp:zeit:oeffnen', `🔓 Öffnen: ${oeffnen || 'aus'}`, ButtonStyle.Primary),
      knopf('sp:zeit:ende', `🏁 Schließen: ${ende || 'aus'}`, ButtonStyle.Primary),
      schliessenKnopf('sp:x'),
    ));
  }
  return { content: '', embeds: [e], components: zeilen, allowedMentions: { parse: [] } };
}

async function specialOeffnen(interaction) {
  return interaction.reply(specialNachricht(interaction.guild, 'regel'));
}

function textFenster(sp) {
  const feld = new TextInputBuilder()
    .setCustomId('text')
    .setLabel('Text ({channel} {nummer} {ende} {regel})')
    .setStyle(TextInputStyle.Paragraph)
    .setMaxLength(1800)
    .setRequired(false)
    .setValue(sp.text || STANDARD_SPECIAL_FREISCHALT);
  return new ModalBuilder().setCustomId('spm:texte:text').setTitle('Special – Text beim Öffnen').addComponents(reihe(feld));
}

function hinweisFenster(sp, art) {
  const t = TEXTE[art];
  const feld = new TextInputBuilder()
    .setCustomId('text')
    .setLabel('Text ({user} {channel} {nummer})')
    .setStyle(TextInputStyle.Paragraph)
    .setMaxLength(1800)
    .setRequired(false)
    .setValue(sp[t.feld] || t.standard);
  return new ModalBuilder().setCustomId(`spm:texte:${art}`).setTitle(t.fenster).addComponents(reihe(feld));
}

// Datum aus dem Fenster übernehmen. Gibt eine Fehlermeldung zurück oder null.
function datumSetzen(cfg, aktion, wert) {
  const sp = cfg.special;
  const st = specialStatus(cfg);
  if (!wert || wert.toLowerCase() === 'aus') {
    if (aktion === 'oeffnen') { sp.oeffnenTag = null; sp.oeffnenMin = null; } else { sp.endeTag = null; sp.endeMin = null; }
    speichern();
    return null;
  }
  const d = parseDatumZeit(wert);
  if (!d) return '❌ Bitte als TT.MM.JJJJ HH:MM angeben, z. B. 20.12.2026 18:00 – oder `aus`.';
  const vorher = (a, b) => a.tag < b.tag || (a.tag === b.tag && a.min < b.min);
  const anderes = aktion === 'oeffnen' ? { tag: sp.endeTag, min: sp.endeMin } : { tag: sp.oeffnenTag, min: sp.oeffnenMin };
  if (anderes.tag && (aktion === 'oeffnen' ? !vorher(d, anderes) : !vorher(anderes, d))) return '❌ Das Schließen muss nach dem Öffnen liegen.';
  if (aktion === 'ende' && erreicht(d.tag, d.min)) return '❌ Dieser Zeitpunkt ist schon vorbei – bitte einen in der Zukunft wählen.';
  if (aktion === 'oeffnen') {
    sp.oeffnenTag = d.tag; sp.oeffnenMin = d.min;
    st.geoeffnet = false; // neues Datum -> wieder automatisch öffnen (ist er schon offen, kommt kein zweiter Text)
  } else {
    sp.endeTag = d.tag; sp.endeMin = d.min;
  }
  speichern();
  return null;
}

async function specialInteraktion(interaction) {
  const id = interaction.customId || '';
  if (!/^spm?:/.test(id)) return false;
  const guild = interaction.guild;
  const [art, teil2, aktion] = id.split(':');

  if (teil2 === 'x') return menueSchliessen(interaction, PermissionFlagsBits.ManageGuild);
  // Blättern und Aktualisieren darf jeder
  if (id === 'sp:reiter') {
    await interaction.update(specialNachricht(guild, interaction.values[0]));
    return true;
  }
  const reiter = teil2;
  if (aktion === 'seite1' || aktion === 'seite2') {
    await interaction.update(specialNachricht(guild, reiter, { seite: aktion === 'seite2' ? 2 : 1 }));
    return true;
  }
  if (aktion === 'neu') {
    await interaction.update(specialNachricht(guild, reiter));
    return true;
  }
  if (!(await darf(interaction, PermissionFlagsBits.ManageGuild, 'Server verwalten'))) return true;
  const cfg = config[guild.id];
  if (!regelBereit(cfg)) {
    await interaction.reply(privat(`❌ ${BITTE_EINRICHTEN}`));
    return true;
  }
  const sp = (cfg.special ??= {});

  // Buttons, die ein Fenster öffnen (müssen sofort antworten)
  if (art === 'sp') {
    const fenster = {
      erstellen: () => eingabeFenster('spm:regel:erstellen', 'Special-Channel erstellen', 'Name des neuen Channels', null, 'z. B. snap-special'),
      text: () => textFenster(sp),
      doppelt: () => hinweisFenster(sp, 'doppelt'),
      nurbilder: () => hinweisFenster(sp, 'nurbilder'),
      oeffnen: () => eingabeFenster('spm:zeit:oeffnen', 'Special-Channel öffnen am', 'Datum und Uhrzeit (aus = kein Auto-Öffnen)',
        formatDatumZeit(sp.oeffnenTag, sp.oeffnenMin) ?? 'aus', 'z. B. 20.12.2026 18:00'),
      // Vorschlag fürs Schließen: 2 Wochen nach dem Öffnen, gleiche Uhrzeit
      ende: () => eingabeFenster('spm:zeit:ende', 'Special-Channel schließen am', 'Datum und Uhrzeit (aus = nicht schließen)',
        formatDatumZeit(sp.endeTag, sp.endeMin) ?? (sp.oeffnenTag ? formatDatumZeit(tagePlus(sp.oeffnenTag, 14), sp.oeffnenMin) : 'aus'),
        'z. B. 03.01.2027 18:00'),
    }[aktion];
    if (fenster) {
      await interaction.showModal(fenster());
      return true;
    }
  }

  // Neuen Channel anlegen: wie bei /channel (Kategorie + Rechte vom Folge-Channel, für @everyone unsichtbar)
  if (art === 'spm' && aktion === 'erstellen') {
    const name = interaction.fields.getTextInputValue('wert').trim();
    if (!name) {
      await interaction.reply(privat('❌ Bitte einen Namen eingeben.'));
      return true;
    }
    await interaction.deferUpdate();
    const r = await rechteVomFolgeChannel(guild, cfg);
    let info;
    try {
      const neu = await guild.channels.create({
        name: name.slice(0, 100),
        type: ChannelType.GuildText,
        parent: r.quelle?.parentId ?? undefined,
        permissionOverwrites: r.liste,
        rateLimitPerUser: r.langsamModus || undefined,
        reason: r.quelle ? `Special-Channel, Rechte von #${r.quelle.name} übernommen` : 'Special-Channel',
      });
      sp.channelId = neu.id;
      specialStatus(cfg); // frischer Status für den neuen Channel
      speichern();
      info = `✅ ${neu} erstellt und als Special-Channel gesetzt.${r.quelle ? ` Berechtigungen von <#${r.quelle.id}> übernommen.` : ''} Für @everyone unsichtbar.`;
    } catch (e) {
      info = `❌ Channel erstellen fehlgeschlagen: ${e.message} (hat der Bot „Kanäle verwalten“?)`;
    }
    await interaction.editReply(specialNachricht(guild, 'regel', { info }));
    return true;
  }

  const senden = schnellAntwort(interaction, 'update');
  let info = null;

  if (art === 'spm' && TEXTE[aktion]) {
    // Leer oder genau der Standardtext -> Standard verwenden
    const t = TEXTE[aktion];
    const neu = interaction.fields.getTextInputValue('text').trim();
    sp[t.feld] = neu && neu !== t.standard ? neu : null;
    speichern();
  } else if (art === 'spm' && aktion === 'text') {
    sp.text = interaction.fields.getTextInputValue('text').trim() || null;
    speichern();
  } else if (art === 'spm') {
    info = datumSetzen(cfg, aktion, interaction.fields.getTextInputValue('wert').trim());
  } else if (aktion === 'channel') {
    const neu = interaction.values[0];
    if (neu === cfg.ersterId || neu === cfg.folgeId) info = '❌ Das ist ein Channel der normalen Woche – bitte einen eigenen Channel wählen.';
    else if (neu !== sp.channelId) {
      sp.channelId = neu;
      specialStatus(cfg); // frischer Status für den neuen Channel
      speichern();
    }
  } else if (aktion === 'hinweis') {
    sp.hinweisId = interaction.values[0];
    speichern();
  } else if (aktion === 'hinweisweg') {
    sp.hinweisId = null;
    speichern();
  } else if (aktion === 'entfernen') {
    // Nur die Einstellung entfernen – am Channel selbst ändert sich nichts. Text, Hinweis-Channel und Optionen bleiben fürs nächste Mal.
    const alt = sp.channelId;
    cfg.special = {
      text: sp.text ?? null, textDoppelt: sp.textDoppelt ?? null, textNurBilder: sp.textNurBilder ?? null,
      hinweisId: sp.hinweisId ?? null, einBeitrag: sp.einBeitrag, nurBilder: sp.nurBilder, nurBilderZaehlen: sp.nurBilderZaehlen,
    };
    speichern();
    info = `🗑️ <#${alt}> ist kein Special-Channel mehr. Am Channel selbst wurde nichts geändert.`;
  } else if (aktion === 'beitrag') {
    sp.einBeitrag = sp.einBeitrag === false;
    speichern();
  } else if (aktion === 'zaehlen') {
    sp.nurBilderZaehlen = sp.nurBilderZaehlen === false;
    speichern();
  } else if (aktion === 'bilder') {
    sp.nurBilder = sp.nurBilder === false;
    speichern();
  } else if (aktion === 'sofort') {
    if (!sp.channelId) info = '❌ Erst einen Special-Channel wählen oder erstellen.';
    else {
      const r = await specialSofort(guild, cfg);
      info = r.fehler ? `❌ ${r.fehler}` : r.info;
    }
  }

  // Liegt das Öffnen schon in der Vergangenheit, gleich jetzt prüfen statt bis zur nächsten Minute zu warten
  const s = cfg.special;
  if (art === 'spm' && !info && s?.channelId && s.oeffnenTag && s.endeTag && erreicht(s.oeffnenTag, s.oeffnenMin)) {
    await specialPruefen(guild, cfg).catch((e) => console.warn('Special-Channel-Prüfung fehlgeschlagen:', e.message));
  }
  // Im Reiter Texte auf der Seite des bearbeiteten Textes bleiben
  await senden(specialNachricht(guild, reiter, { info, seite: aktion === 'text' ? 2 : 1 }));
  return true;
}

module.exports = {
  specialInteraktion,
  specialOeffnen,
};
