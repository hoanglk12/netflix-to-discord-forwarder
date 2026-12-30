import { loadConfig } from './config.js';
import { getZaloBot, postToZalo, waitForZaloChat } from './zalo.js';

async function printChatId({ zaloBotToken, zaloChatIds }) {
  const bot = await getZaloBot(zaloBotToken);
  console.log(`Connected to ${bot?.account_name || 'your bot'}. Send it any message in Zalo now (waiting up to 2 minutes)...`);

  const chat = await waitForZaloChat(zaloBotToken);
  if (!chat) {
    throw new Error('No message arrived. Send the bot a message in Zalo, then run this again.');
  }

  console.log(`Message received from ${chat.name || 'unknown'} (${chat.type || 'unknown chat type'}).`);
  console.log('Put this line in .env:');
  console.log(`ZALO_CHAT_IDS=${[...new Set([...zaloChatIds, chat.id])].join(',')}`);
}

async function sendTestMessages({ zaloBotToken, zaloChatIds }) {
  if (zaloChatIds.length === 0) {
    throw new Error('ZALO_CHAT_IDS is empty. Run `npm run zalo:chat-id` first.');
  }

  for (const [index, chatId] of zaloChatIds.entries()) {
    try {
      await postToZalo(zaloBotToken, chatId, 'Netflix forwarder: test message. Zalo delivery works.');
      console.log(`Zalo chat #${index + 1}: delivered`);
    } catch (error) {
      console.error(`Zalo chat #${index + 1}: ${error.message}`);
      process.exitCode = 1;
    }
  }
}

const COMMANDS = { 'chat-id': printChatId, test: sendTestMessages };

async function main() {
  const command = COMMANDS[process.argv[2]];
  if (!command) {
    throw new Error(`Usage: node src/zalo-cli.js <${Object.keys(COMMANDS).join('|')}>`);
  }
  await command(loadConfig({ requireWebhook: false }));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
