# Adding someone to the Zalo bot

You need your computer for this, with the bot token already set up (see [Zalo in the README](../README.md#zalo-optional)). Add one person at a time.

1. In Zalo, open Zalo Bot Creator, pick your bot, tap Chia sẻ (Share) and copy the Deeplink. Send it to the person. Searching for the bot by name [often doesn't find it](https://developers.tingee.vn/docs/kenh-thong-bao/zalo/).

2. Check that `ZALO_CHAT_IDS` in your `.env` file lists everyone you've already added. If someone is missing there, they'll be missing from the new list too.

3. Run this in the project folder. It waits about 2 minutes.

   Linux/macOS:

   ```bash
   npm run zalo:chat-id
   ```

   Windows CMD:

   ```bat
   npm run zalo:chat-id
   ```

   Windows PowerShell:

   ```powershell
   npm.cmd run zalo:chat-id
   ```

4. While it's waiting, have the person open the link and send the bot any message. "Hi" is fine.

5. Make sure the name it prints is the right person. Then copy the `ZALO_CHAT_IDS=...` line into `.env`, replacing the old one.

6. If you use Vercel, go to Settings → Environment Variables and update `ZALO_CHAT_IDS` with everything after the `=`. Redeploy, or the change won't take effect. If you run the dashboard on your computer, restart it instead.

7. Open the dashboard. On Vercel it asks for your access token (the `API_AUTH_TOKEN` value). The number on the Zalo Chats card should have gone up by one. Click Run Poll Now, and the new person gets up to 5 Netflix emails from the last 24 hours. If there weren't any, nothing arrives until the next email and click.

## Removing someone

Delete their ID from `ZALO_CHAT_IDS` in both `.env` and Vercel, then redeploy. The list only shows IDs, so keep a note of whose is whose.

## Before you add people

Everyone on the list gets every code and link, so only add people you'd share the Netflix account with. The free plan allows 50 people per bot and 3,000 messages a month. One email sent to 4 people counts as 4 messages.
