const { Client, GatewayIntentBits, Options, Partials } = require('discord.js');

// Der Discord-Client – eine Instanz für den ganzen Bot
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent, // nötig, um Bild-Anhänge zu sehen
  ],
  // damit der Bot auch das Löschen/Bearbeiten von Nachrichten mitbekommt,
  // die vor seinem Start gepostet wurden
  partials: [Partials.Message, Partials.Channel],
  allowedMentions: { parse: [] },
  // Weniger RAM: discord.js behält gelesene Nachrichten sonst unbegrenzt lange im Speicher.
  // Der Bot hat für Nachrichten seinen eigenen, schlanken Zwischenspeicher.
  sweepers: {
    ...Options.DefaultSweeperSettings,
    messages: { interval: 5 * 60, lifetime: 30 * 60 }, // Nachrichten älter als 30 Min. aus dem discord.js-Speicher
  },
});

module.exports = {
  client,
};
