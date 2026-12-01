/**
 * Allowed-user list lives in Firestore (`settings/allowedUsers`).
 *
 * The real enforcement is in `firestore.rules`: only owners (below) and emails on the
 * saved list can read or write any app data, and only owners can edit the list.
 * The checks in this file mirror those rules so the UI can redirect non-allowed
 * accounts to the login page instead of showing permission errors.
 */
/** Owners: always allowed and the only accounts that can edit the list. Keep in sync with firestore.rules. */
export const BUILTIN_ALLOWED_USER_EMAILS = ["josh@theprimecompany.com"] as const;

export function mergeBuiltinAllowedEmails(emails: string[]): string[] {
  const set = new Set<string>();
  for (const e of emails) {
    const n = e.trim().toLowerCase();
    if (n) set.add(n);
  }
  for (const e of BUILTIN_ALLOWED_USER_EMAILS) {
    set.add(e.toLowerCase());
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

export function isBuiltinAllowedUserEmail(email: string): boolean {
  const n = email.trim().toLowerCase();
  return BUILTIN_ALLOWED_USER_EMAILS.some((e) => e.toLowerCase() === n);
}

/** Owners pass without reading Firestore. */
export function isEmailAllowlistedWithoutFirestore(
  email: string | null | undefined,
): boolean {
  if (!email?.trim()) return false;
  return isBuiltinAllowedUserEmail(email);
}

export function isEmailAllowlisted(
  email: string | null | undefined,
  allowedEmails: string[],
): boolean {
  if (!email?.trim()) return false;
  if (isEmailAllowlistedWithoutFirestore(email)) return true;
  return allowedEmails.includes(email.trim().toLowerCase());
}

/** Firestore denies reading the allowlist to accounts that are not on it. */
export function isPermissionDeniedError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    String((error as { code: unknown }).code) === "permission-denied"
  );
}
