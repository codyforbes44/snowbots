import type { schema } from "@/lib/db";
export type { ContentTier } from "@/lib/db/schema";

export type MediaAssetRow = typeof schema.mediaAssets.$inferSelect;
export type CharacterSheetRow = typeof schema.characterSheets.$inferSelect;
