const { client } = require('../lib/client');
const { config, regelBereit } = require('../lib/daten');
const { bilderVon, cacheGeaendert, cacheNeu, cacheWeg, minutenVon } = require('../lib/helfer');
const { istAusnahme, sperren } = require('../lib/rechte');
const { doppeltHinweisSenden, doppelterBeitrag, fruehCache, hinweisSenden, nurBilderHinweisSenden, verstoesst } = require('../lib/regel');
const { listeSpaeterAktualisieren } = require('../lib/listen');
const { abschlussVollPruefen, zaehlerCache } = require('../lib/abschluss');
const { istSpecialChannel, specialHinweisCfg } = require('../lib/special');

// Bild im ersten Channel gelöscht oder bearbeitet -> Liste (und ggf. Sperre) aktualisieren
function ersterChannelGeaendert(guildId, channelId) {
  const cfg = config[guildId];
  if (!regelBereit(cfg)) return;
  const welcher = channelId === cfg.ersterId ? 'erster' : channelId === cfg.folgeId ? 'folge' : null;
  if (!welcher) return;
  if (welcher === 'erster') fruehCache.delete(cfg.ersterId);
  if (welcher === 'folge') zaehlerCache.delete(cfg.folgeId);
  const guild = client.guilds.cache.get(guildId);
  if (guild) listeSpaeterAktualisieren(guild, cfg, 3 * 1000, welcher);
}

// Gelöscht / bearbeitet: Zwischenspeicher anpassen, dann Listen & Sperren nachziehen
function nachrichtGeloescht(msg) {
  cacheWeg(msg.channelId, [msg.id]);
  ersterChannelGeaendert(msg.guildId, msg.channelId);
}
function nachrichtenGeloescht(msgs, channel) {
  cacheWeg(channel.id, [...msgs.keys()]);
  ersterChannelGeaendert(channel.guildId, channel.id);
}
async function nachrichtBearbeitet(alt, neu) {
  await cacheGeaendert(neu);
  ersterChannelGeaendert(neu.guildId, neu.channelId);
}

// Jede Nachricht nur einmal prüfen (nach "Verbinde neu" kann Discord dieselbe Nachricht erneut melden)
const verarbeitet = new Set();
function schonVerarbeitet(id) {
  if (verarbeitet.has(id)) return true;
  verarbeitet.add(id);
  if (verarbeitet.size > 2000) verarbeitet.delete(verarbeitet.values().next().value);
  return false;
}

// Selbst löschen und sofort aus dem Zwischenspeicher nehmen (nicht erst auf Discords Lösch-Meldung warten)
async function msgLoeschen(msg) {
  const ok = await msg.delete().then(() => true).catch((e) => { console.warn('Löschen fehlgeschlagen:', e.message); return false; });
  if (ok) cacheWeg(msg.channelId, [msg.id]);
  return ok;
}

// Neue Nachricht im ersten oder Folge-Channel
async function nachrichtNeu(msg) {
  if (schonVerarbeitet(msg.id)) return;
  cacheNeu(msg);
  if (msg.author.bot || !msg.guild) return;
  const cfg = config[msg.guild.id];
  if (!regelBereit(cfg)) return;
  if (istSpecialChannel(cfg, msg.channelId)) return specialNachricht(msg, cfg);
  if (msg.channelId !== cfg.ersterId && msg.channelId !== cfg.folgeId) return;
  // Ausnahme-Rollen: keine Sperre und kein Hinweis – Listen und Abschluss zählen sie aber normal mit
  let ausnahmeErgebnis = null;
  const ausnahme = async () => (ausnahmeErgebnis ??= await istAusnahme(msg.guild, cfg, msg.author.id, msg.member));

  // 1) Post im ersten Channel vor Uhrzeit X -> ist jetzt Frühposter, im Folge-Channel bis X sperren
  if (msg.channelId === cfg.ersterId) {
    fruehCache.delete(cfg.ersterId);
    if (minutenVon(msg.createdAt) >= cfg.uhrzeitMinuten) return;
    if (cfg.nurBilder && bilderVon(msg).length === 0) return;
    listeSpaeterAktualisieren(msg.guild, cfg);
    if (cfg.sperren && !(await ausnahme())) await sperren(msg.guild, cfg, msg.author.id);
    return;
  }

  // 2) Post im Folge-Channel vor Uhrzeit X -> prüfen und markieren
  //    (greift, wenn Sperre aus ist, nicht gesetzt werden konnte oder der Bot offline war)
  if (msg.channelId !== cfg.folgeId) return;
  const hatBild = bilderVon(msg).length > 0;

  // 2·) "Nur Bilder erlauben": Beiträge ohne Bild (Text, Video …) sofort löschen (Ausnahme-Rollen dürfen alles)
  if (cfg.nurBilderErlaubt && !hatBild && !(await ausnahme())) {
    const weg = await msgLoeschen(msg);
    if (weg) {
      await nurBilderHinweisSenden(msg.guild, cfg, msg.author.id).catch(() => {});
      console.log(`Beitrag ohne Bild von ${msg.author.tag} im Folge-Channel gelöscht.`);
      return;
    }
  }

  // 2a) Nur EIN Beitrag pro Person: weiterer Beitrag wird gelöscht (Ausnahme-Rollen dürfen mehrere)
  if (cfg.einBeitrag !== false && (!cfg.nurBilder || hatBild) && !(await ausnahme()) && await doppelterBeitrag(msg, cfg)) {
    const weg = await msgLoeschen(msg);
    if (weg) {
      await doppeltHinweisSenden(msg.guild, cfg, msg.author.id).catch(() => {});
      console.log(`Zweiter Beitrag von ${msg.author.tag} im Folge-Channel gelöscht.`);
      return;
    }
  }
  if (!cfg.nurBilder || hatBild) listeSpaeterAktualisieren(msg.guild, cfg, 10 * 1000, 'folge');

  let geloescht = false;
  if (minutenVon(msg.createdAt) < cfg.uhrzeitMinuten && (!cfg.nurBilder || hatBild) && !(await ausnahme())) {
    try {
      if (await verstoesst(msg, cfg)) {
        if (cfg.loeschen) {
          geloescht = await msgLoeschen(msg);
        }
        const gesendet = await hinweisSenden(msg.guild, cfg, msg.author.id);
        if (cfg.sperren) await sperren(msg.guild, cfg, msg.author.id);
        const was = [
          cfg.loeschen ? (geloescht ? 'Post gelöscht' : 'Post NICHT gelöscht') : null,
          gesendet ? 'Hinweis gesendet' : 'Hinweis schon in den letzten 5 Min. gesendet',
        ].filter(Boolean).join(', ');
        console.log(`Zu früh: ${msg.author.tag} hat vor ${cfg.uhrzeit} Uhr im Folge-Channel gepostet – ${was}.`);
      }
    } catch (e) {
      console.error('Fehler bei der Prüfung:', e);
    }
  }

  // 3) Abschluss: X verschiedene Leute mit Bild erreicht?
  if (hatBild && !geloescht) {
    await abschlussVollPruefen(msg.guild, cfg, msg.author.id).catch((e) => console.warn('Abschluss-Prüfung fehlgeschlagen:', e.message));
  }
}

// Special-Channel: nur "Nur Bilder" und "Nur ein Beitrag" (für die ganze Laufzeit) – keine Uhrzeit-Sperre.
// Hinweise gehen in den Special-Hinweis-Channel (sonst den normalen), {channel}/{nummer} zeigen dann auf den Special-Channel.
async function specialNachricht(msg, cfgNormal) {
  const sp = cfgNormal.special;
  // „Nur Bilder zählen“ hat im Special-Channel einen eigenen Schalter (/special → Optionen)
  const cfg = { ...cfgNormal, nurBilder: sp.nurBilderZaehlen !== false };
  if (await istAusnahme(msg.guild, cfg, msg.author.id, msg.member)) return; // Ausnahme-Rollen dürfen alles
  const hatBild = bilderVon(msg).length > 0;
  if (sp.nurBilder !== false && !hatBild) {
    if (await msgLoeschen(msg)) {
      await nurBilderHinweisSenden(msg.guild, specialHinweisCfg(cfg), msg.author.id, sp.channelId).catch(() => {});
      console.log(`Beitrag ohne Bild von ${msg.author.tag} im Special-Channel gelöscht.`);
    }
    return;
  }
  if (sp.einBeitrag !== false && (!cfg.nurBilder || hatBild) && await doppelterBeitrag(msg, cfg)) {
    if (await msgLoeschen(msg)) {
      await doppeltHinweisSenden(msg.guild, specialHinweisCfg(cfg), msg.author.id, sp.channelId).catch(() => {});
      console.log(`Zweiter Beitrag von ${msg.author.tag} im Special-Channel gelöscht.`);
    }
  }
}

module.exports = {
  nachrichtBearbeitet,
  nachrichtGeloescht,
  nachrichtenGeloescht,
  ersterChannelGeaendert,
  nachrichtNeu,
};
