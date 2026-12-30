import { createHash } from 'node:crypto';
import { fetchRecentMessages } from './gmail.js';
import {
  buildCheckpointForOnceRun,
  loadCheckpoint,
  saveCheckpoint,
} from './checkpoint.js';
import { buildDiscordPayload, deleteDiscordMessage, isRetriableDiscordError, postToDiscord } from './discord.js';
import { withRetry } from './utils.js';
import {
  buildZaloText,
  isRejectedZaloMessage,
  isRetriableZaloError,
  isZaloBotFailure,
  postToZalo,
} from './zalo.js';

function matchesSenderDomain(message, senderFilter) {
  return message.from.toLowerCase().includes(senderFilter.toLowerCase());
}

export function selectLatestMatchingMessages(messages, config) {
  return messages
    .filter((message) => matchesSenderDomain(message, config.gmailSenderFilter))
    .slice(-config.forwardLatestCount);
}

export function selectLatestMatchingMessagesForRun(messages, config, runStartedAtMs) {
  return selectLatestMatchingMessages(
    messages.filter((message) => message.internalDate <= runStartedAtMs),
    config,
  );
}

export function selectUndeliveredMessages(messages, deliveredIds) {
  const delivered = new Set(deliveredIds);
  return messages.filter((message) => !delivered.has(message.id));
}

// Webhook URLs and chat ids are private, so the checkpoint keys on a hash.
function destinationKey(kind, address) {
  return `${kind}:${createHash('sha256').update(address).digest('hex').slice(0, 16)}`;
}

function listDestinations(config) {
  const discord = config.discordWebhookUrls.map((webhookUrl, index) => ({
    kind: 'discord',
    key: destinationKey('discord', webhookUrl),
    label: `Discord channel #${index + 1}`,
    webhookUrl,
    send: (message) => postToDiscord(webhookUrl, buildDiscordPayload(message)),
    isRetriable: isRetriableDiscordError,
    isRejectedMessage: (error) => error?.status === 400,
  }));

  const zalo = (config.zaloChatIds ?? []).map((chatId, index) => ({
    kind: 'zalo',
    key: destinationKey('zalo', chatId),
    label: `Zalo chat #${index + 1}`,
    send: (message) => postToZalo(config.zaloBotToken, chatId, buildZaloText(message)),
    isRetriable: isRetriableZaloError,
    isRejectedMessage: isRejectedZaloMessage,
  }));

  return [...discord, ...zalo];
}

function getDeliveredIds(checkpoint, destination) {
  if (checkpoint.deliveredByDestination) {
    return checkpoint.deliveredByDestination[destination.key] ?? [];
  }

  // Checkpoints from before per-destination tracking only describe Discord.
  return destination.kind === 'discord' ? checkpoint.lastOnceLatestIds : [];
}

// Ids in the current window go last, so the size cap never drops one of them.
function mergeDeliveredIds(previousIds, newIds, windowIds, maxIds) {
  const delivered = new Set([...previousIds, ...newIds]);
  const inWindow = new Set(windowIds);
  return [
    ...previousIds.filter((id) => !inWindow.has(id)),
    ...windowIds.filter((id) => delivered.has(id)),
  ].slice(-Math.max(maxIds, windowIds.length));
}

// Returns the posts that are still in Discord and need to stay tracked.
async function deletePreviousPosts(posts, shouldDelete, logger) {
  const remaining = posts.filter((post) => !shouldDelete(post));
  const outdated = posts.filter((post) => shouldDelete(post) && post.webhookUrl && post.messageId);
  if (outdated.length === 0) return remaining;

  await logger.info('Deleting previous Discord messages', { count: outdated.length });

  for (const post of outdated) {
    try {
      await deleteDiscordMessage(post.webhookUrl, post.messageId);
    } catch (error) {
      remaining.push(post);
      await logger.warn('Failed to delete Discord message', {
        messageId: post.messageId,
        error: error.message,
      });
    }
  }

  return remaining;
}

async function deliverTo(destination, messages, logger) {
  const delivered = [];
  let failure = null;

  for (const message of messages) {
    try {
      const result = await withRetry(() => destination.send(message), {
        logger,
        taskName: destination.label,
        isRetriable: destination.isRetriable,
      });
      delivered.push({ id: message.id, messageId: result?.messageId ?? null });
      await logger.info(`Forwarded message to ${destination.label}`, {
        id: message.id,
        subject: message.subject,
        category: message.category || 'general',
        hasCode: Boolean(message.extractedCode),
        hasCta: Boolean(message.ctaUrl),
      });
    } catch (error) {
      failure ??= error;
      await logger.error(`Failed to forward message to ${destination.label}`, {
        id: message.id,
        error: error.message,
      });
      // A rejected message must not block the ones behind it.
      if (!destination.isRejectedMessage(error)) break;
    }
  }

  return { delivered, failure };
}

export async function runPollCycle({ gmail, config, logger }) {
  const recentMessages = await fetchRecentMessages(gmail, config, logger);
  const checkpoint = await loadCheckpoint(config.checkpointPath, config.checkpointMaxIds, { fresh: true });
  const runStartedAtMs = Date.now();
  const latestForRun = selectLatestMatchingMessagesForRun(recentMessages, config, runStartedAtMs);
  const latestIds = latestForRun.map((message) => message.id);
  const destinations = listDestinations(config);

  let discordPosts = checkpoint.lastSentDiscordMessages ?? [];
  const deliveredIds = new Set();
  const deliveredByDestination = { ...checkpoint.deliveredByDestination };
  for (const destination of destinations) {
    deliveredByDestination[destination.key] = getDeliveredIds(checkpoint, destination);
  }

  const save = (outcome) => saveCheckpoint(
    config.checkpointPath,
    buildCheckpointForOnceRun(checkpoint, latestIds, config.checkpointMaxIds, discordPosts, {
      windowMessages: latestForRun,
      deliveredIds: [...deliveredIds],
      deliveredByDestination,
      outcome,
    }),
  );

  if (latestForRun.length === 0) {
    await logger.info('No matching messages found for this run', {
      senderFilter: config.gmailSenderFilter,
      latestCount: config.forwardLatestCount,
    });
    await save('nothing');
    return { sent: 0, skipped: 0, initialized: false, outcome: 'nothing' };
  }

  const due = destinations
    .map((destination) => ({
      destination,
      undelivered: selectUndeliveredMessages(latestForRun, deliveredByDestination[destination.key]),
    }))
    .filter(({ undelivered }) => undelivered.length > 0);

  if (due.length === 0) {
    await logger.info('Skipped run because every destination already has the latest messages', {
      latestCount: latestForRun.length,
    });
    await save('skipped');
    return { sent: 0, skipped: latestForRun.length, initialized: false, outcome: 'skipped' };
  }

  // Discord shows the current window, so a channel with new mail is cleared and
  // reposted in full. Zalo messages cannot be deleted: only new mail is sent.
  const dueWebhookUrls = new Set(due.map(({ destination }) => destination.webhookUrl).filter(Boolean));
  if (dueWebhookUrls.size > 0) {
    discordPosts = await deletePreviousPosts(
      discordPosts,
      ({ webhookUrl }) => dueWebhookUrls.has(webhookUrl) || !config.discordWebhookUrls.includes(webhookUrl),
      logger,
    );
  }

  const failures = [];
  let zaloFailure = null;

  for (const { destination, undelivered } of due) {
    if (destination.kind === 'zalo' && zaloFailure) {
      failures.push({ label: destination.label, error: zaloFailure });
      continue;
    }

    const isRepost = destination.kind === 'discord';
    const { delivered, failure } = await deliverTo(destination, isRepost ? latestForRun : undelivered, logger);

    if (failure) {
      failures.push({ label: destination.label, error: failure });
      if (destination.kind === 'zalo' && isZaloBotFailure(failure)) zaloFailure = failure;
    }

    for (const { id, messageId } of delivered) {
      deliveredIds.add(id);
      if (isRepost && messageId) {
        discordPosts.push({ webhookUrl: destination.webhookUrl, messageId });
      }
    }
    // After a repost, earlier deliveries of the same mail no longer count: those posts are gone.
    const earlierIds = deliveredByDestination[destination.key];
    deliveredByDestination[destination.key] = mergeDeliveredIds(
      isRepost ? earlierIds.filter((id) => !latestIds.includes(id)) : earlierIds,
      delivered.map(({ id }) => id),
      latestIds,
      config.checkpointMaxIds,
    );
    // Saved per destination, so an interrupted run does not resend to the ones already served.
    await save(failures.length > 0 ? 'failed' : 'posted');
  }

  if (failures.length > 0) {
    const reasons = failures.map(({ label, error }) => `${label}: ${error.message}`).join('; ');
    throw new Error(`Delivery failed for ${failures.length} of ${destinations.length} destination(s). ${reasons}`);
  }

  return {
    sent: deliveredIds.size,
    skipped: 0,
    initialized: false,
    outcome: 'posted',
  };
}
