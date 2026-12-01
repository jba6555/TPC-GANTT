import { getAdminAuth, getAdminFirestore } from "@/lib/firebase-admin";
import { isEmailAllowlisted } from "@/lib/allowedUsers";

export type AllowedUserCheck =
  | { ok: true; uid: string; email: string }
  | { ok: false; status: 401 | 403; message: string };

/**
 * Verify the Firebase ID token in `Authorization: Bearer <token>` and check the
 * caller against the same allowlist that firestore.rules enforces.
 */
export async function requireAllowedUser(request: Request): Promise<AllowedUserCheck> {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) {
    return { ok: false, status: 401, message: "Sign in required" };
  }

  let uid: string;
  let email: string;
  try {
    const decoded = await getAdminAuth().verifyIdToken(match[1]);
    if (!decoded.email || decoded.email_verified !== true) {
      return { ok: false, status: 403, message: "Verified email required" };
    }
    uid = decoded.uid;
    email = decoded.email.toLowerCase();
  } catch {
    return { ok: false, status: 401, message: "Invalid or expired sign-in" };
  }

  const snap = await getAdminFirestore().doc("settings/allowedUsers").get();
  const raw = snap.exists ? snap.get("emails") : undefined;
  const emails = Array.isArray(raw)
    ? raw.filter((e): e is string => typeof e === "string").map((e) => e.trim().toLowerCase())
    : [];

  if (!isEmailAllowlisted(email, emails)) {
    return { ok: false, status: 403, message: "Not allowed" };
  }
  return { ok: true, uid, email };
}
