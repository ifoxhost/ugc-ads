export const OWNER_LOGIN_EMAIL = "admin@songdoe.com";

export function isOwnerEmail(email?: string | null): boolean {
  return email?.trim().toLowerCase() === OWNER_LOGIN_EMAIL;
}
