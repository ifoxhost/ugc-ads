import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);
  const url = Deno.env.get("SUPABASE_URL") || "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const ownerEmail = (Deno.env.get("OWNER_LOGIN_EMAIL") || "").trim().toLowerCase();
  if (!url || !serviceKey || !ownerEmail) return json({ error: "Private access is not configured." }, 503);
  const sb = createClient(url, serviceKey);
  const token = req.headers.get("Authorization")?.replace(/^Bearer /i, "");
  if (!token) return json({ error: "Sign in to continue." }, 401);
  const { data: { user }, error: authError } = await sb.auth.getUser(token);
  if (authError || !user) return json({ error: "Sign in to continue." }, 401);
  if (user.email?.trim().toLowerCase() !== ownerEmail) return json({ error: "This studio is private to the account owner." }, 403);

  let banned = 0;
  let alreadyBanned = 0;
  let revoked = 0;
  const failures: string[] = [];
  let page = 1;
  while (true) {
    const { data, error } = await sb.auth.admin.listUsers({ page, perPage: 200 });
    if (error) return json({ error: "Could not review existing accounts." }, 500);
    const users = data?.users || [];
    for (let offset = 0; offset < users.length; offset += 10) {
      await Promise.all(users.slice(offset, offset + 10).map(async account => {
        if (account.email?.trim().toLowerCase() === ownerEmail) return;
        if (account.banned_until && new Date(account.banned_until).getTime() > Date.now()) {
          alreadyBanned++;
        } else {
          const { error: banError } = await sb.auth.admin.updateUserById(account.id, { ban_duration: "876000h" });
          if (banError) {
            failures.push(account.id);
            console.error("Could not restrict account", account.id, banError.message);
            return;
          }
          banned++;
        }
        const response = await fetch(`${url}/auth/v1/admin/users/${encodeURIComponent(account.id)}/logout`, {
          method: "POST",
          headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
        });
        if (response.ok) revoked++;
        else console.error("Could not revoke account sessions", account.id, response.status);
      }));
    }
    if (users.length < 200) break;
    page++;
  }
  return json({ success: failures.length === 0, banned, alreadyBanned, revoked, failedCount: failures.length });
});
