"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import {
  adminCreateUser,
  adminDeleteUser,
  adminRevokeSessions,
  adminSendReset,
  adminSetRole,
  adminSetStatus,
  adminVerifyEmail,
  audit,
  normalizeEmail,
  type Result,
} from "@/lib/auth/accounts";
import { assertAdmin } from "@/lib/auth/session";
import { getDb, schema } from "@/lib/db";
import type { ActionState } from "@/app/dashboard/actions";

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

/** Row-level admin buttons report back via a flash query param on the list page. */
function flash(path: string, r: Result): never {
  const p = new URLSearchParams(r.ok ? { ok: r.message ?? "Done." } : { error: r.error });
  redirect(`${path}?${p}`);
}

// --- Users ------------------------------------------------------------------
export async function createUserAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await assertAdmin();
  const role = str(fd, "role") === "admin" ? "admin" : "creator";
  const r = await adminCreateUser(admin.id, { email: str(fd, "email"), name: str(fd, "name"), role });
  revalidatePath("/admin/users");
  return r.ok ? { ok: r.message } : { error: r.error };
}

export async function userOpAction(userId: string, fd: FormData) {
  const admin = await assertAdmin();
  const op = str(fd, "op");
  let r: Result;
  switch (op) {
    case "make_admin": r = await adminSetRole(admin.id, userId, "admin"); break;
    case "make_creator": r = await adminSetRole(admin.id, userId, "creator"); break;
    case "disable": r = await adminSetStatus(admin.id, userId, "disabled"); break;
    case "enable": r = await adminSetStatus(admin.id, userId, "active"); break;
    case "verify": r = await adminVerifyEmail(admin.id, userId); break;
    case "reset": r = await adminSendReset(admin.id, userId); break;
    case "signout": r = await adminRevokeSessions(admin.id, userId); break;
    case "delete":
      if (str(fd, "confirm") !== "DELETE") r = { ok: false, error: "Type DELETE to confirm." };
      else r = await adminDeleteUser(admin.id, userId);
      break;
    default: r = { ok: false, error: "Unknown action." };
  }
  revalidatePath("/admin/users");
  flash("/admin/users", r);
}

// --- Bots -------------------------------------------------------------------
export async function reassignBotAction(botId: string, fd: FormData) {
  const admin = await assertAdmin();
  const db = await getDb();
  const email = normalizeEmail(str(fd, "owner"));
  let ownerId: string | null = null;
  if (email) {
    const [u] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, email));
    if (!u) flash("/admin/bots", { ok: false, error: `No user with email ${email}.` });
    ownerId = u.id;
  }
  await db.update(schema.bots).set({ ownerId }).where(eq(schema.bots.id, botId));
  await audit(admin.id, "admin.bot_owner", { type: "bot", id: botId }, { ownerId });
  revalidatePath("/admin/bots");
  flash("/admin/bots", { ok: true, message: ownerId ? `Bot assigned to ${email}.` : "Bot unassigned (admin-only)." });
}

export async function setBotPublishedAction(botId: string, published: boolean) {
  const admin = await assertAdmin();
  const db = await getDb();
  await db.update(schema.bots).set({ published }).where(eq(schema.bots.id, botId));
  await audit(admin.id, published ? "admin.bot_published" : "admin.bot_unpublished", { type: "bot", id: botId });
  revalidatePath("/admin/bots");
}

// --- Media moderation ---------------------------------------------------------
/** Takedown: marks the asset blocked and detaches its files so no route can serve it again. */
export async function takedownMediaAction(assetId: string, back: string) {
  const admin = await assertAdmin();
  const db = await getDb();
  const [a] = await db.select({ storageKey: schema.mediaAssets.storageKey, botId: schema.mediaAssets.botId }).from(schema.mediaAssets).where(eq(schema.mediaAssets.id, assetId));
  if (a) {
    await db
      .update(schema.mediaAssets)
      .set({ status: "blocked", storageKey: null, previewKey: null, approved: false, error: "Removed by admin" })
      .where(eq(schema.mediaAssets.id, assetId));
    await audit(admin.id, "admin.media_takedown", { type: "media", id: assetId }, { botId: a.botId, storageKey: a.storageKey });
  }
  revalidatePath("/admin/media");
  redirect(back.startsWith("/admin/media") ? back : "/admin/media");
}

// --- Build artifacts ------------------------------------------------------------
export async function deleteArtifactAction(id: string) {
  const admin = await assertAdmin();
  const db = await getDb();
  await db.delete(schema.buildArtifacts).where(eq(schema.buildArtifacts.id, id));
  await audit(admin.id, "admin.artifact_deleted", { type: "artifact", id });
  revalidatePath("/admin/artifacts");
}
