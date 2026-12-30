# Netflix Email To Discord Forwarder

Local Node.js service for Windows that polls Gmail for Netflix emails and forwards them to Discord webhooks as rich embeds and, optionally, to Zalo chats as text messages.

## Features

- Gmail polling with OAuth desktop flow and saved refresh token
- Smart message selection: forward latest 5 Netflix emails per run
- Duplicate detection per destination: a run sends only to destinations that are missing an email
- Failure isolation: one failing webhook or chat does not stop the others, and is retried on the next run
- Rich Discord embeds with sender details, timestamps, and previews
- Zalo messages with the code and action link first
- Exponential backoff for transient Gmail, Discord, and Zalo failures
- Safe checkpoint writes for once-run history
- Web dashboard for easy configuration and manual triggers

## Requirements

- Node.js 22+
- A Google Cloud OAuth desktop client with Gmail API enabled
- At least one destination: a Discord webhook URL or a Zalo bot

## Setup

1. Install dependencies.

   ```powershell
   npm install
   ```

2. Copy `.env.example` to `.env` and fill in your local values.

3. Put your Google OAuth client JSON somewhere local, for example `./secrets/gmail-oauth-client.json`.

4. Run the one-time authorization flow.

   ```powershell
   npm run auth
   ```

   This opens a browser, asks for consent, and stores the refresh token at `GMAIL_TOKEN_PATH`.

### Zalo (optional)

Uses the official [Zalo Bot API](https://bot.zaloplatforms.com/docs/).

1. In Zalo, open the **Zalo Bot Manager** account and choose **Tạo bot** (Create bot) from the chat menu. The bot's name must start with `Bot`. Zalo sends you the bot token as a message.
2. Save the token in a local file, for example `./secrets/zalo-bot-token.txt`, and set `ZALO_BOT_TOKEN_PATH` in `.env` to that path.
3. Find the chat ID. Run the command, then send your bot any message in Zalo while it waits.

   ```powershell
   npm run zalo:chat-id
   ```

4. Put the printed `ZALO_CHAT_IDS=...` line in `.env`. To add another person, have them message the bot while you run the command again: the printed line keeps the existing IDs.
5. Send a test message to every configured chat.

   ```powershell
   npm run zalo:test
   ```

6. Restart the dashboard if it is running. Zalo settings are read when it starts.

On Vercel, set `ZALO_BOT_TOKEN` and `ZALO_CHAT_IDS` as environment variables and redeploy. The Upstash Redis integration is required there: without it, the record of what was sent is lost between instances and emails are sent again.

Things to know:

- Everyone in a configured chat can use the codes and links it receives.
- Zalo has no API for deleting a message, so sent messages stay. The dashboard's delete button only covers Discord.
- A new chat first receives the emails in the current window (up to `FORWARD_LATEST_COUNT`).
- The free plan allows 3,000 messages a month across all chats of the bot. Each email to each chat is one message. Once the quota is used up (error 429), Zalo sends fail until it resets, and Discord carries on.
- If Zalo does not answer in time, the email is sent again on the next run, so it can occasionally arrive twice.
- `zalo:chat-id` does not work while a webhook is registered for the bot.

### Running

```powershell
npm run once
```

Looks at the latest 5 Netflix-matching emails as of that run time and delivers them to every destination that is missing one:

- **Discord** shows the current window: the previous posts are deleted and all 5 are posted again.
- **Zalo** gets only the emails that chat has not received yet.

If no destination is missing an email, the run sends nothing. If a destination fails, the others are still served and the command exits with code 1.

### Web Dashboard

For ease of use, a web UI is available:

```powershell
npm run ui
```

Open `http://localhost:3000` in your browser. The dashboard lets you:
- View current configuration
- Manually trigger a run with one click
- **Update Discord webhook URL** without restarting
- See recent logs in real-time
- Check checkpoint status and history
- Monitor run results

The UI auto-refreshes every 5 seconds. Any changes to the webhook URL are saved to `.env` immediately and take effect on the next run.

## Configuration

Environment variables (set in `.env`):

### Required
- `GMAIL_OAUTH_CREDENTIALS_PATH`: path to the Google OAuth desktop client JSON (e.g., `./secrets/gmail-oauth-client.json`)
- `GMAIL_TOKEN_PATH`: path to the saved OAuth token JSON (created by `npm run auth`, e.g., `./secrets/gmail-token.json`)
- `DISCORD_WEBHOOK_URL`: Discord webhook URL where emails will be posted (up to 5, comma-separated). Can be left empty if `ZALO_CHAT_IDS` is set

### Optional
- `ZALO_BOT_TOKEN_PATH`: path to a local file containing the Zalo bot token
- `ZALO_BOT_TOKEN`: the token itself, for hosts without local files such as Vercel. Takes precedence over the path
- `ZALO_CHAT_IDS`: comma-separated Zalo chat IDs. Leave empty to turn Zalo off
- `GMAIL_QUERY`: full Gmail search query (default: `in:inbox newer_than:1d` for last 24h)
- `GMAIL_SENDER_FILTER`: sender domain to filter by when using default query (default: `netflix.com`)
- `GMAIL_FETCH_LIMIT`: max recent messages to inspect per poll (default: `25`)
- `FORWARD_LATEST_COUNT`: number of latest matching emails to consider for sending (default: `5`)
- `CHECKPOINT_PATH`: local file storing run state (default: `./data/checkpoint.json`)
- `LOG_FILE_PATH`: application log file (default: `./output/app.log`)
- `CHECKPOINT_MAX_IDS`: max IDs to remember per destination (default: `250`)

### Vercel deployment
- `API_AUTH_TOKEN`: shared secret that every `/api/*` route requires when deployed. **Until it is set, every API request is answered with 401.** `npm run ui` on localhost does not need it.

Generate a random value, then paste it when `vercel env add` asks. Repeat for `preview` if you use preview deployments, and redeploy so the new value takes effect:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
npx vercel env add API_AUTH_TOKEN production
npm run deploy
```

The dashboard asks for the token and remembers it until the tab is closed. Scripts and schedulers must send it as a header: `Authorization: Bearer <token>`. Do not put the token in a `VITE_*` variable, because those are compiled into the public JavaScript.

### Checkpoint Behavior

The checkpoint stores which message IDs each destination has received, and is saved after every destination. Destinations are stored as hashes, so it contains no Zalo chat IDs. It does contain Discord webhook URLs, which are needed to delete old posts. Deleting the checkpoint sends the current window again, including to Zalo.

## Verification

Run parser tests:

```powershell
npm test
```

### Manual Once-Mode Testing

1. Run `npm run once` and confirm the latest 5 matching emails appear in Discord.
2. Run `npm run once` again and confirm:
   - If no new emails arrived: nothing is sent
   - If new emails arrived: Discord is replaced with the latest 5, and Zalo gets only the new ones
3. Wait for a new Gmail message to arrive, then run `npm run once` to confirm it posts.
4. Test Discord webhook failure by breaking the webhook URL temporarily, then run `npm run once` to confirm retries and graceful error handling.

## Discord Embed Format

Each forwarded email appears as a rich Discord embed with:

- **Title**: Email subject (truncated to 256 chars)
- **Description**: Full email body with a quick Gmail link (up to 4000 chars)
- **Metadata Fields**:
  - Sender (display name + address)
  - Sender Email (extracted email address)
  - Received (Discord dynamic timestamp, shows absolute & relative time)
  - Preview (first 1000 chars of message, sanitized to prevent accidental @mentions)
- **Footer**: "Netflix Gmail Forwarder • [compact message ID]"
- **Timestamp**: Email's internal date
- **Color**: Netflix orange (14875136)

All content is safely truncated to stay within Discord limits. No attachments are included.

## Zalo Message Format

Plain text, at most 2,000 characters, in this order: subject, code, action link (or the Gmail link if there is none), received time in GMT+7, and a preview of up to 500 characters. Only the preview is cut to fit. An action link too long for the limit is replaced by the Gmail link.
