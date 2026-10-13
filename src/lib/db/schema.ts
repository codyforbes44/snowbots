import {
  pgTable,
  text,
  integer,
  boolean,
  jsonb,
  timestamp,
  primaryKey,
  index,
} from "drizzle-orm/pg-core";

export type ContentTier = "standard" | "mature";
export type ModelTier = "fast" | "balanced" | "premium";

export type Persona = {
  personality: string;
  backstory: string;
  speakingStyle: string;
  greeting: string;
  exampleDialogue: string;
  boundaries: string;
};

export type ModelPolicy = {
  tier: ModelTier;
  temperature: number;
};

/**
 * How in-chat photos are monetized for a bot.
 * - pay_per_photo: credits are debited when the photo is requested (refunded on failure).
 * - blur_unlock:   photos are generated free (capped per day) and delivered blurred; the user pays to unlock.
 */
export type PhotoPricing = {
  mode: "pay_per_photo" | "blur_unlock";
  unlockCost?: number;
  freePerDay?: number;
};

export type Theme = {
  primary: string;
  background: string;
};

export const bots = pgTable("bots", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  tagline: text("tagline").notNull().default(""),
  avatarUrl: text("avatar_url"),
  theme: jsonb("theme").$type<Theme>().notNull(),
  contentTier: text("content_tier").$type<ContentTier>().notNull().default("standard"),
  published: boolean("published").notNull().default(false),
  photoPricing: jsonb("photo_pricing").$type<PhotoPricing>().notNull().default({ mode: "pay_per_photo" }),
  activeVersionId: text("active_version_id"),
  /** Creator account that owns this bot (null = legacy/unassigned; only admins see it). */
  ownerId: text("owner_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// Accounts (creators + admins). Fans stay anonymous `end_users`.
// ---------------------------------------------------------------------------
export type UserRole = "creator" | "admin";
export type UserStatus = "active" | "disabled";

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  /** Always stored lower-cased. */
  email: text("email").notNull().unique(),
  name: text("name").notNull().default(""),
  /** scrypt$N$r$p$salt$hash; null until the user sets a password (admin setup / invite). */
  passwordHash: text("password_hash"),
  role: text("role").$type<UserRole>().notNull().default("creator"),
  status: text("status").$type<UserStatus>().notNull().default("active"),
  emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Sessions: the cookie holds a random token; only its SHA-256 is stored. */
export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    userAgent: text("user_agent").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export type AuthTokenType = "verify_email" | "reset_password" | "admin_setup";
/** One-time email tokens (hash stored, single use, short TTL). */
export const authTokens = pgTable(
  "auth_tokens",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    type: text("type").$type<AuthTokenType>().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("auth_tokens_user_idx").on(t.userId)],
);

/** Admin + security audit trail. */
export const auditLog = pgTable(
  "audit_log",
  {
    id: text("id").primaryKey(),
    actorId: text("actor_id"),
    action: text("action").notNull(),
    targetType: text("target_type").notNull().default(""),
    targetId: text("target_id").notNull().default(""),
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("audit_log_created_idx").on(t.createdAt)],
);

/** Images/videos produced while building SnowBots (smoke tests, dev runs), imported for the admin gallery. */
export const buildArtifacts = pgTable("build_artifacts", {
  id: text("id").primaryKey(),
  /** Stable import key (e.g. file path) so re-imports are idempotent. */
  sourceKey: text("source_key").notNull().unique(),
  source: text("source").notNull(),
  label: text("label").notNull().default(""),
  storageKey: text("storage_key").notNull(),
  mimeType: text("mime_type").notNull(),
  bytes: integer("bytes").notNull().default(0),
  width: integer("width"),
  height: integer("height"),
  meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
  producedAt: timestamp("produced_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const botVersions = pgTable(
  "bot_versions",
  {
    id: text("id").primaryKey(),
    botId: text("bot_id").notNull(),
    version: integer("version").notNull(),
    persona: jsonb("persona").$type<Persona>().notNull(),
    modelPolicy: jsonb("model_policy").$type<ModelPolicy>().notNull(),
    note: text("note").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("bot_versions_bot_idx").on(t.botId)],
);

export const domains = pgTable("domains", {
  hostname: text("hostname").primaryKey(),
  botId: text("bot_id").notNull(),
  verified: boolean("verified").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const endUsers = pgTable("end_users", {
  id: text("id").primaryKey(),
  ageVerifiedAt: timestamp("age_verified_at", { withTimezone: true }),
  /** 18+ self-attestation + Terms acceptance (lightweight gate in front of real age verification). */
  adultAttestedAt: timestamp("adult_attested_at", { withTimezone: true }),
  termsVersion: text("terms_version"),
  /** Set once this device/identity is linked to a fan account (see fan_accounts). */
  accountId: text("account_id"),
  /** Messages sent while signed out on this device (FAN_ANON_MESSAGE_LIMIT login wall). Never moved on merge. */
  anonMessageCount: integer("anon_message_count").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Age-assurance attempts. Outcome only: documents/selfies/DOB never touch SnowBots. */
export type AgeCheckStatus = "pending" | "verified" | "failed";
export const ageChecks = pgTable(
  "age_checks",
  {
    id: text("id").primaryKey(),
    endUserId: text("end_user_id").notNull(),
    provider: text("provider").notNull(),
    providerRef: text("provider_ref"),
    status: text("status").$type<AgeCheckStatus>().notNull().default("pending"),
    method: text("method"),
    /** Relative path to send the user back to (validated: same-origin only). */
    returnPath: text("return_path").notNull().default("/"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [index("age_checks_user_idx").on(t.endUserId), index("age_checks_ref_idx").on(t.provider, t.providerRef)],
);

export const conversations = pgTable(
  "conversations",
  {
    id: text("id").primaryKey(),
    botId: text("bot_id").notNull(),
    endUserId: text("end_user_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("conversations_bot_user_idx").on(t.botId, t.endUserId)],
);

export const messages = pgTable(
  "messages",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id").notNull(),
    role: text("role").$type<"user" | "assistant">().notNull(),
    content: text("content").notNull(),
    model: text("model"),
    flagged: boolean("flagged").notNull().default(false),
    /** Media asset IDs attached to this message (e.g. photos sent by the bot). */
    attachments: jsonb("attachments").$type<string[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("messages_conversation_idx").on(t.conversationId)],
);

export const memories = pgTable(
  "memories",
  {
    id: text("id").primaryKey(),
    botId: text("bot_id").notNull(),
    endUserId: text("end_user_id").notNull(),
    content: text("content").notNull(),
    importance: integer("importance").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("memories_bot_user_idx").on(t.botId, t.endUserId)],
);

export const relationshipState = pgTable(
  "relationship_state",
  {
    botId: text("bot_id").notNull(),
    endUserId: text("end_user_id").notNull(),
    xp: integer("xp").notNull().default(0),
    level: integer("level").notNull().default(1),
    affection: integer("affection").notNull().default(0),
    streakDays: integer("streak_days").notNull().default(0),
    lastActiveDate: text("last_active_date"),
  },
  (t) => [primaryKey({ columns: [t.botId, t.endUserId] })],
);

export const events = pgTable(
  "events",
  {
    id: text("id").primaryKey(),
    botId: text("bot_id").notNull(),
    endUserId: text("end_user_id"),
    type: text("type").notNull(),
    props: jsonb("props").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("events_bot_type_idx").on(t.botId, t.type)],
);

// ---------------------------------------------------------------------------
// Media: character identity system + generated assets
// ---------------------------------------------------------------------------

export type LoraStatus = "none" | "training" | "ready" | "failed";

export type SheetStatus = "anchoring" | "awaiting_anchor" | "expanding" | "ready" | "failed";

export const characterSheets = pgTable(
  "character_sheets",
  {
    id: text("id").primaryKey(),
    botId: text("bot_id").notNull(),
    version: integer("version").notNull(),
    /** Canonical visual descriptor, included verbatim in every image prompt. */
    identityBlock: text("identity_block").notNull(),
    styleBlock: text("style_block").notNull(),
    status: text("status").$type<SheetStatus>().notNull(),
    anchorAssetId: text("anchor_asset_id"),
    active: boolean("active").notNull().default(false),
    /** Per-character FLUX.2 LoRA trained on fal from the approved sheet (Phase C). */
    loraStatus: text("lora_status").$type<LoraStatus>().notNull().default("none"),
    loraTrigger: text("lora_trigger"),
    loraUrl: text("lora_url"),
    loraStorageKey: text("lora_storage_key"),
    loraRequestId: text("lora_request_id"),
    loraError: text("lora_error"),
    loraTrainedAt: timestamp("lora_trained_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("character_sheets_bot_idx").on(t.botId)],
);

export type MediaKind = "anchor_candidate" | "sheet_ref" | "chat_photo" | "edit" | "video" | "social_post";
export type MediaStatus = "queued" | "running" | "succeeded" | "failed" | "blocked";

/** Where a finished asset must also be pushed (off-web channels, Phase D). */
export type ChannelDelivery = {
  channel: "manychat";
  subscriberId: string;
  /** ManyChat content type: instagram | facebook (Messenger) | whatsapp | telegram. */
  contentType: "instagram" | "facebook" | "whatsapp" | "telegram";
};

export type StructuredPrompt = {
  identity: string;
  shot: string;
  outfit?: string;
  scene: string;
  action?: string;
  camera: string;
  lighting: string;
  style: string;
};

export type ImageQa = {
  score: number;
  pass: boolean;
  appearsAdult: boolean;
  handsOk: boolean;
  eyesOk: boolean;
  textFree: boolean;
  matchesPrompt: boolean;
  issues: string[];
  model: string;
  /** Generations attempted (1 = first image shipped). */
  tries: number;
  /** Face match vs the character's anchor portrait, 1-10 (absent when no anchor was available). */
  identity?: number;
  /** Grader's verdict that this is the same person as the anchor. */
  sameIdentity?: boolean;
  /** Parallel candidates generated in the first round (best-of-N). */
  candidates?: number;
};

export const mediaAssets = pgTable(
  "media_assets",
  {
    id: text("id").primaryKey(),
    botId: text("bot_id").notNull(),
    sheetId: text("sheet_id"),
    /** Set for chat photos: only this end user may view the asset. */
    endUserId: text("end_user_id"),
    kind: text("kind").$type<MediaKind>().notNull(),
    /** Explicit media route (e.g. chat_premium); null = derive from kind. */
    route: text("route"),
    /** For sheet refs: front | three_quarter_left | profile | full_body | smile ... */
    label: text("label"),
    status: text("status").$type<MediaStatus>().notNull().default("queued"),
    approved: boolean("approved").notNull().default(false),
    provider: text("provider"),
    model: text("model"),
    providerRequestId: text("provider_request_id"),
    prompt: jsonb("prompt").$type<StructuredPrompt>().notNull(),
    promptText: text("prompt_text").notNull(),
    referenceIds: jsonb("reference_ids").$type<string[]>().notNull().default([]),
    aspectRatio: text("aspect_ratio").notNull().default("4:5"),
    seed: integer("seed"),
    storageKey: text("storage_key"),
    mimeType: text("mime_type"),
    width: integer("width"),
    height: integer("height"),
    costCredits: integer("cost_credits"),
    attempts: integer("attempts").notNull().default(0),
    /** For edits: the photo being edited. */
    sourceAssetId: text("source_asset_id"),
    /** Blur-unlock paywall: full image withheld until unlocked; preview_key holds the blurred variant. */
    locked: boolean("locked").notNull().default(false),
    previewKey: text("preview_key"),
    unlockedAt: timestamp("unlocked_at", { withTimezone: true }),
    upscaled: boolean("upscaled").notNull().default(false),
    /** Provenance embedded in the file, e.g. "xmp" or "xmp+c2pa". */
    provenance: text("provenance"),
    /** Videos: clip length in seconds. */
    durationSec: integer("duration_sec"),
    /** Off-web channel the finished asset must be pushed to (e.g. ManyChat DM). */
    delivery: jsonb("delivery").$type<ChannelDelivery>(),
    /** Vision-model QA grade of the shipped image (null = not graded). */
    qa: jsonb("qa").$type<ImageQa>(),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [index("media_assets_bot_idx").on(t.botId), index("media_assets_sheet_idx").on(t.sheetId)],
);

// ---------------------------------------------------------------------------
// Credits: append-only ledger (balance = SUM(delta)). Never update rows.
// ---------------------------------------------------------------------------
export const creditLedger = pgTable(
  "credit_ledger",
  {
    id: text("id").primaryKey(),
    endUserId: text("end_user_id").notNull(),
    botId: text("bot_id"),
    delta: integer("delta").notNull(),
    reason: text("reason").$type<"welcome_grant" | "photo_debit" | "photo_refund" | "photo_unlock" | "purchase" | "admin">().notNull(),
    /** Idempotency key, e.g. the media asset ID for a debit/refund. */
    refId: text("ref_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("credit_ledger_user_idx").on(t.endUserId)],
);

// ---------------------------------------------------------------------------
// Phase D: channels (ManyChat), social autopilot (Zernio), knowledge (Firecrawl)
// ---------------------------------------------------------------------------
export type IntegrationProvider = "manychat" | "zernio";

export type ManychatConfig = {
  /** Default ManyChat content type when the request doesn't say. */
  contentType: ChannelDelivery["contentType"];
  /** AES-GCM sealed ManyChat API key (Settings → API), used to push photos after they render. */
  apiKeySealed?: string;
  /** Set when connected through the SnowBots ManyChat App (one-click install). */
  mode?: "app" | "webhook";
  pageId?: string;
  pageName?: string;
  /** AES-GCM sealed per-install App Key from the ManyChat App auth handshake. */
  appTokenSealed?: string;
  installedAt?: string;
};

export type ZernioAccount = { platform: string; accountId: string };
export type ZernioConfig = {
  accounts: ZernioAccount[];
  postsPerWeek: number;
  /** Local hour (0-23) posts go out. */
  postHour: number;
  timezone: string;
  /** true = creator approves each post before it is scheduled. */
  approvalMode: boolean;
  apiKeySealed?: string;
};

export const botIntegrations = pgTable(
  "bot_integrations",
  {
    botId: text("bot_id").notNull(),
    provider: text("provider").$type<IntegrationProvider>().notNull(),
    enabled: boolean("enabled").notNull().default(false),
    /** Inbound webhook shared secret (ManyChat External Request → Authorization: Bearer <secret>). */
    secret: text("secret"),
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.botId, t.provider] })],
);

/** Maps an external subscriber (e.g. ManyChat subscriber_id) to a SnowBots end user, per bot. */
export const channelIdentities = pgTable(
  "channel_identities",
  {
    channel: text("channel").notNull(),
    botId: text("bot_id").notNull(),
    externalId: text("external_id").notNull(),
    endUserId: text("end_user_id").notNull(),
    displayName: text("display_name"),
    /** Meta's 24-hour window is measured from the user's last inbound message. */
    lastInboundAt: timestamp("last_inbound_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.channel, t.botId, t.externalId] })],
);

export type SocialPostStatus = "generating" | "ready" | "scheduled" | "rejected" | "failed";

export const socialPosts = pgTable(
  "social_posts",
  {
    id: text("id").primaryKey(),
    botId: text("bot_id").notNull(),
    status: text("status").$type<SocialPostStatus>().notNull().default("generating"),
    caption: text("caption").notNull(),
    hashtags: jsonb("hashtags").$type<string[]>().notNull().default([]),
    /** Photo brief (same shape as the send_photo tool args). */
    brief: jsonb("brief").$type<Record<string, unknown>>().notNull(),
    mediaAssetId: text("media_asset_id"),
    /** Local wall-clock time "YYYY-MM-DDTHH:mm:00" in `timezone`. */
    scheduledLocal: text("scheduled_local").notNull(),
    timezone: text("timezone").notNull(),
    platforms: jsonb("platforms").$type<ZernioAccount[]>().notNull().default([]),
    externalId: text("external_id"),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("social_posts_bot_idx").on(t.botId, t.createdAt)],
);

/** Creator-supplied reference knowledge (e.g. scraped from their website with Firecrawl). */
export const botKnowledge = pgTable(
  "bot_knowledge",
  {
    id: text("id").primaryKey(),
    botId: text("bot_id").notNull(),
    sourceUrl: text("source_url").notNull(),
    title: text("title").notNull().default(""),
    chunk: integer("chunk").notNull().default(0),
    content: text("content").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("bot_knowledge_bot_idx").on(t.botId)],
);

export const fanAccounts = pgTable("fan_accounts", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  primaryEndUserId: text("primary_end_user_id").notNull().unique(),
  emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const fanLoginTokens = pgTable("fan_login_tokens", {
  /** sha256 of the raw token; the raw value only exists in the emailed link. */
  id: text("id").primaryKey(),
  email: text("email").notNull(),
  host: text("host").notNull(),
  returnPath: text("return_path").notNull().default("/"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const fanSessions = pgTable("fan_sessions", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  userAgent: text("user_agent").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const fanWelcomeClaims = pgTable("fan_welcome_claims", {
  emailHash: text("email_hash").primaryKey(),
  claimedAt: timestamp("claimed_at", { withTimezone: true }).notNull().defaultNow(),
});
