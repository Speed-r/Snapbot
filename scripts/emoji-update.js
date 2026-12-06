// ---------------------------------------------------------------------------
// npm run emoji-update
// Holt die aktuelle Liste der Emoji-Kurznamen (z. B. green_heart -> 💚) von GitHub (github/gemoji, MIT-Lizenz)
// und schreibt sie nach discord/lib/emoji-namen.json. Danach den Bot neu starten.
// Offline/zum Testen geht auch eine lokale Datei: npm run emoji-update -- pfad/zu/emoji.json
// ---------------------------------------------------------------------------
const fs = require('fs');
const path = require('path');

const QUELLE = 'https://raw.githubusercontent.com/github/gemoji/master/db/emoji.json';
const ZIEL = path.join(__dirname, '..', 'discord', 'lib', 'emoji-namen.json');

async function laden() {
  const lokal = process.argv[2];
  if (lokal) return JSON.parse(fs.readFileSync(lokal, 'utf8'));
  const res = await fetch(QUELLE, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`Download fehlgeschlagen (HTTP ${res.status})`);
  return res.json();
}

(async () => {
  try {
    const daten = await laden();
    if (!Array.isArray(daten) || !daten.length) throw new Error('Unerwartetes Format der Liste');

    const karte = {};
    for (const e of daten) {
      for (const name of e.aliases || []) if (e.emoji && !(name in karte)) karte[name] = e.emoji;
    }
    if (Object.keys(karte).length < 1000) throw new Error(`Nur ${Object.keys(karte).length} Einträge – das sieht falsch aus, alte Liste bleibt.`);

    let vorher = 0;
    try { vorher = Object.keys(JSON.parse(fs.readFileSync(ZIEL, 'utf8'))).length; } catch { /* noch keine Liste */ }

    // Sicher schreiben: erst in eine Temp-Datei, dann umbenennen
    fs.writeFileSync(`${ZIEL}.tmp`, JSON.stringify(karte));
    fs.renameSync(`${ZIEL}.tmp`, ZIEL);

    const neu = Object.keys(karte).length;
    console.log(`✅ Emoji-Liste aktualisiert: ${neu} Kurznamen (vorher ${vorher}${neu > vorher ? `, ${neu - vorher} neu` : ''}).`);
    console.log('→ Bot neu starten, damit er die neue Liste nutzt.');
  } catch (e) {
    console.error(`❌ Emoji-Update fehlgeschlagen: ${e.message}`);
    console.error('Die bisherige Liste bleibt unverändert.');
    process.exit(1);
  }
})();
