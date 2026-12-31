import * as Cloudflare from "@alchemy.run/cloudflare";

// Nothing consumes the dead-letter queues, and their jobs carry push tokens and thread titles.
const DEAD_LETTER_RETENTION_SECONDS = 60 * 60; // upstream: 24 h

export const RelayApnsDeliveryDeadLetterQueue = Cloudflare.Queues.Queue(
  "RelayApnsDeliveryDeadLetterQueue",
  { messageRetentionPeriod: DEAD_LETTER_RETENTION_SECONDS },
);

// The relay refuses a job for an iPhone after ten minutes, and five tries end one for Android within
// a few, so an older one is only kept, never sent.
export const RelayApnsDeliveryQueue = Cloudflare.Queues.Queue("RelayApnsDeliveryQueue", {
  messageRetentionPeriod: DEAD_LETTER_RETENTION_SECONDS,
});

export const RelayFcmDeliveryQueue = Cloudflare.Queues.Queue("RelayFcmDeliveryQueue", {
  messageRetentionPeriod: DEAD_LETTER_RETENTION_SECONDS,
});
export const RelayFcmDeliveryDeadLetterQueue = Cloudflare.Queues.Queue(
  "RelayFcmDeliveryDeadLetterQueue",
  { messageRetentionPeriod: DEAD_LETTER_RETENTION_SECONDS },
);

// Release jobs carry only ids, so their dead letters can stay for the default retention.
export const RelayTunnelReleaseQueue = Cloudflare.Queues.Queue("RelayTunnelReleaseQueue");
export const RelayTunnelReleaseDeadLetterQueue = Cloudflare.Queues.Queue(
  "RelayTunnelReleaseDeadLetterQueue",
);
