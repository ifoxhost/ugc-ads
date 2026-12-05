import { describe, expect, test } from "bun:test";
import { isOwnerEmail, OWNER_LOGIN_EMAIL } from "./owner-access";

describe("private owner access", () => {
  test("only admin@songdoe.com is allowed", () => {
    expect(OWNER_LOGIN_EMAIL).toBe("admin@songdoe.com");
    expect(isOwnerEmail("admin@songdoe.com")).toBe(true);
    expect(isOwnerEmail(" ADMIN@SONGDOE.COM ")).toBe(true);
  });
  test("other accounts and missing emails are rejected", () => {
    expect(isOwnerEmail("someone@example.com")).toBe(false);
    expect(isOwnerEmail(null)).toBe(false);
  });
});
