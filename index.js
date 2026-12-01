
import makeWASocket, {
  DisconnectReason,
  useMultiFileAuthState
} from '@whiskeysockets/baileys';

import { Boom } from '@hapi/boom';
import P from 'pino';
import fs from 'fs';

// ==================================
// X RAHUL BOT
// WhatsApp Group Management Bot
// ==================================

const BOT_NAME = 'X RAHUL BOT';
const PREFIX = '!';
const PHONE_NUMBER = (process.env.PHONE_NUMBER || '').replace(/\D/g, '');

const DATA_FILE = './bot_data.json';

let data = {
  settings: {},
  warnings: {}
};

if (fs.existsSync(DATA_FILE)) {
  try {
    data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch {
    console.log('Creating new bot database...');
  }
}

function saveData() {
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

function getText(msg) {
  const m = msg.message || {};

  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.documentMessage?.caption ||
    ''
  ).trim();
}

function getSettings(group) {
  if (!data.settings[group]) {
    data.settings[group] = {
      antilink: false,
      antispam: false
    };
  }
  return data.settings[group];
}

function getWarnings(group, user) {
  const key = group + '_' + user;
  return data.warnings[key] || 0;
}

function addWarning(group, user) {
  const key = group + '_' + user;
  data.warnings[key] = getWarnings(group, user) + 1;
  saveData();
}

function removeWarning(group, user) {
  const key = group + '_' + user;
  data.warnings[key] = Math.max(0, getWarnings(group, user) - 1);
  saveData();
}

async function isAdmin(sock, group, user) {
  const metadata = await sock.groupMetadata(group);

  const member = metadata.participants.find(
    p => p.id === user
  );

  return member?.admin === 'admin' ||
         member?.admin === 'superadmin';
}

function getTarget(msg) {
  const context =
    msg.message?.extendedTextMessage?.contextInfo;

  return context?.mentionedJid?.[0] ||
         context?.participant ||
         null;
}

// ==================================
// ANTI-SPAM TRACKER
// ==================================

const spamTracker = new Map();

function isSpam(group, user) {
  const key = group + '_' + user;
  const now = Date.now();

  let messages = spamTracker.get(key) || [];

  messages = messages.filter(
    time => now - time < 5000
  );

  messages.push(now);
  spamTracker.set(key, messages);

  return messages.length >= 6;
}

// ==================================
// CONNECT WHATSAPP
// ==================================

async function startBot() {
  console.log('Starting ' + BOT_NAME + '...');

  const { state, saveCreds } =
    await useMultiFileAuthState('./auth_info');

  const sock = makeWASocket({
    auth: state,
    logger: P({ level: 'silent' }),
    browser: [BOT_NAME, 'Chrome', '120.0.0']
  });

  let pairingRequested = false;

  sock.ev.on('creds.update', saveCreds);

  // ==================================
  // CONNECTION AND PAIRING
  // ==================================

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr && PHONE_NUMBER && !state.creds.registered &&
        !pairingRequested) {
      pairingRequested = true;

      try {
        const code = await sock.requestPairingCode(PHONE_NUMBER);

        console.log('\n================================');
        console.log(BOT_NAME + ' PAIRING CODE');
        console.log('Your code: ' + code);
        console.log('================================\n');

      } catch (error) {
        pairingRequested = false;
        console.log('Pairing error:', error.message);
      }
    }

    if (connection === 'open') {
      console.log('================================');
      console.log(BOT_NAME + ' CONNECTED!');
      console.log('WhatsApp Bot is Online.');
      console.log('================================');
    }

    if (connection === 'close') {
      const statusCode =
        lastDisconnect?.error instanceof Boom
          ? lastDisconnect.error.output?.statusCode
          : lastDisconnect?.error?.output?.statusCode;

      const reconnect =
        statusCode !== DisconnectReason.loggedOut;

      console.log('Connection closed.');

      if (reconnect) {
        console.log('Reconnecting...');
        setTimeout(startBot, 3000);
      } else {
        console.log('Logged out. Pair again to reconnect.');
      }
    }
  });

  // ==================================
  // WELCOME MESSAGE
  // ==================================

  sock.ev.on('group-participants.update', async (event) => {
    try {
      if (event.action !== 'add') return;

      const group = event.id;

      const mentions = event.participants;

      const welcomeText =
        `╭━━〔 ${BOT_NAME} 〕━━╮\n\n` +
        `🎉 Welcome to our group!\n` +
        `👤 Member: ${mentions.map(x => '@' + x.split('@')[0]).join(', ')}\n\n` +
        `💬 Please follow the group rules.\n` +
        `❤️ Enjoy your stay!\n\n` +
        `╰━━━━━━━━━━━━━━╯`;

      await sock.sendMessage(group, {
        text: welcomeText,
        mentions
      });

    } catch (error) {
      console.log('Welcome error:', error.message);
    }
  });

  // ==================================
  // MESSAGE HANDLER
  // ==================================

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    for (const msg of messages) {
      try {
        if (!msg.message || msg.key.fromMe) continue;

        const group = msg.key.remoteJid;

        if (!group || !group.endsWith('@g.us')) continue;

        const sender = msg.key.participant;
        if (!sender) continue;

        const text = getText(msg);
        if (!text) continue;

        const settings = getSettings(group);

        const senderAdmin =
          await isAdmin(sock, group, sender);

        const botJid = sock.user.id.split(':')[0];

        const botAdmin =
          await isAdmin(sock, group, botJid);

        // ==================================
        // ANTI-LINK
        // ==================================

        const linkPattern =
          /(https?:\/\/|www\.|chat\.whatsapp\.com\/|t\.me\/)/i;

        if (
          settings.antilink &&
          linkPattern.test(text) &&
          !senderAdmin
        ) {
          if (botAdmin) {
            await sock.sendMessage(group, {
              delete: msg.key
            });

            await sock.sendMessage(group, {
              text: '🔒 Group link protection!\nLink message deleted.'
            });
          }

          continue;
        }

        // ==================================
        // ANTI-SPAM
        // ==================================

        if (
          settings.antispam &&
          !senderAdmin &&
          isSpam(group, sender)
        ) {
          if (botAdmin) {
            await sock.sendMessage(group, {
              delete: msg.key
            });
          }

          await sock.sendMessage(group, {
            text: `⚠️ @${sender.split('@')[0]} Please avoid spam.`,
            mentions: [sender]
          });

          continue;
        }

        // ==================================
        // COMMANDS
        // ==================================

        if (!text.startsWith(PREFIX)) continue;

        const args = text.slice(PREFIX.length).trim().split(/\s+/);

        const command = args.shift()?.toLowerCase();

        // MENU
        if (command === 'menu' || command === 'help') {
          await sock.sendMessage(group, {
            text:
`╭━━〔 ${BOT_NAME} 〕━━╮

👑 GROUP MANAGEMENT

!menu
!antilink on
!antilink off
!antispam on
!antispam off

⚠️ WARNING SYSTEM

!warn @user
!warnings @user
!unwarn @user

🤖 BOT INFORMATION

Name: ${BOT_NAME}
Prefix: ${PREFIX}

╰━━━━━━━━━━━━━━╯`
          });
          continue;
        }

        // ADMIN CHECK
        const adminCommands = [
          'antilink',
          'antispam',
          'warn',
          'warnings',
          'unwarn'
        ];

        if (adminCommands.includes(command)) {
          if (!senderAdmin) {
            await sock.sendMessage(group, {
              text: '❌ Only group admins can use this command.'
            });
            continue;
          }
        }

        // ANTI-LINK ON/OFF
        if (command === 'antilink') {
          const option = args[0]?.toLowerCase();

          if (option !== 'on' && option !== 'off') {
            await sock.sendMessage(group, {
              text: 'Use: !antilink on OR !antilink off'
            });
            continue;
          }

          settings.antilink = option === 'on';
          saveData();

          await sock.sendMessage(group, {
            text: `🔒 Anti-Link ${option.toUpperCase()} successfully!`
          });
          continue;
        }

        // ANTI-SPAM ON/OFF
        if (command === 'antispam') {
          const option = args[0]?.toLowerCase();

          if (option !== 'on' && option !== 'off') {
            await sock.sendMessage(group, {
              text: 'Use: !antispam on OR !antispam off'
            });
            continue;
          }

          settings.antispam = option === 'on';
          saveData();

          await sock.sendMessage(group, {
            text: `🛡️ Anti-Spam ${option.toUpperCase()} successfully!`
          });
          continue;
        }

        // GET TARGET
        const target = getTarget(msg);

        // WARN USER
        if (command === 'warn') {
          if (!target) {
            await sock.sendMessage(group, {
              text: 'Use: !warn @user'
            });
            continue;
          }

          addWarning(group, target);

          await sock.sendMessage(group, {
            text:
              `⚠️ Warning added!\n` +
              `User: @${target.split('@')[0]}\n` +
              `Total warnings: ${getWarnings(group, target)}`,
            mentions: [target]
          });
          continue;
        }

        // CHECK WARNINGS
        if (command === 'warnings') {
          if (!target) {
            await sock.sendMessage(group, {
              text: 'Use: !warnings @user'
            });
            continue;
          }

          await sock.sendMessage(group, {
            text:
              `⚠️ Warning Report\n` +
              `User: @${target.split('@')[0]}\n` +
              `Warnings: ${getWarnings(group, target)}`,
            mentions: [target]
          });
          continue;
        }

        // REMOVE WARNING
        if (command === 'unwarn') {
          if (!target) {
            await sock.sendMessage(group, {
              text: 'Use: !unwarn @user'
            });
            continue;
          }

          removeWarning(group, target);

          await sock.sendMessage(group, {
            text:
              `✅ One warning removed!\n` +
              `Remaining: ${getWarnings(group, target)}`,
            mentions: [target]
          });
          continue;
        }

      } catch (error) {
        console.log('Message error:', error.message);
      }
    }
  });
}

// ==================================
// START BOT
// ==================================

startBot().catch(error => {
  console.error('Bot startup error:', error);
});
