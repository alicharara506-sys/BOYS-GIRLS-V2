import { randomHex, equalTokens } from "./crypto.server";
import {
  createServerClient,
  parseCookieHeader,
  serializeCookieHeader,
} from "@supabase/ssr";
import { redirect } from "react-router";
import { supabaseConfig } from "./supabase.server";
import { readFormBody } from "./request-body.server";
import { reserveAttempts } from "./rate-limit.server";
export const adminHeaders = {
  "Cache-Control": "no-store, private",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "same-origin",
};
function clientAddress(request: Request) {
  return request.headers.get("x-bng-client-address") || "local";
}
function context(request: Request) {
  const headers = new Headers({
    ...adminHeaders,
    "Content-Type": "application/json",
  });
  const { url, key } = supabaseConfig();
  const client = createServerClient(url, key, {
    cookies: {
      getAll: () =>
        parseCookieHeader(request.headers.get("Cookie") || "").map((c) => ({
          name: c.name,
          value: c.value || "",
        })),
      setAll: (cookies) =>
        cookies.forEach((c) =>
          headers.append(
            "Set-Cookie",
            serializeCookieHeader(c.name, c.value, {
              ...c.options,
              httpOnly: true,
              sameSite: "lax",
              secure: new URL(request.url).protocol === "https:",
            }),
          ),
        ),
    },
  });
  return { headers, client };
}
function csrf(request: Request) {
  return (
    parseCookieHeader(request.headers.get("Cookie") || "").find(
      (c) => c.name === "bng-csrf",
    )?.value || ""
  );
}
export async function verifyAdminPost(request: Request, form: FormData) {
  const url = new URL(request.url);
  const received = String(form.get("csrfToken") || "");
  const expected = csrf(request);
  if (
    request.method !== "POST" ||
    request.headers.get("Origin") !== url.origin ||
    !expected ||
    !received ||
    !(await equalTokens(received, expected))
  )
    throw new Response(
      "The sign-in page expired or the request could not be verified. Reload and try again.",
      { status: 403, headers: adminHeaders },
    );
}
async function owner(client: ReturnType<typeof context>["client"]) {
  const {
    data: { user },
    error,
  } = await client.auth.getUser();
  if (error || !user) return null;
  const allowed = await client
    .from("owners")
    .select("id")
    .eq("id", user.id)
    .maybeSingle();
  return allowed.data ? user : null;
}
export async function getLoginState(request: Request) {
  const token = csrf(request) || randomHex();
  let state;
  try {
    state = context(request);
  } catch {
    return {
      configured: false,
      csrfToken: "",
      headers: new Headers(adminHeaders),
      email: undefined,
    };
  }
  state.headers.append(
    "Set-Cookie",
    serializeCookieHeader("bng-csrf", token, {
      httpOnly: true,
      path: "/",
      sameSite: "lax",
      secure: new URL(request.url).protocol === "https:",
      maxAge: 28800,
    }),
  );
  const user = await owner(state.client);
  return {
    configured: true,
    csrfToken: token,
    headers: state.headers,
    email: user?.email,
  };
}
export async function requireAdmin(request: Request) {
  const state = context(request);
  const user = await owner(state.client);
  if (!user) throw redirect("/admin/login", { headers: state.headers });
  return {
    email: user.email || "Owner",
    id: user.id,
    csrfToken: csrf(request),
    headers: state.headers,
  };
}
export async function requireAdminMutation(request: Request, form: FormData) {
  await verifyAdminPost(request, form);
  return requireAdmin(request);
}
export async function loginAdmin(request: Request, form: FormData) {
  await verifyAdminPost(request, form);
  const state = context(request);
  const email = String(form.get("email") || "")
    .trim()
    .toLowerCase();
  const emailKey = `email:${email}`;
  const addressKey = `ip:${clientAddress(request)}`;
  const finish = await reserveAttempts("login", [
    { key: emailKey, limit: 5 },
    { key: addressKey, limit: 20 },
  ]);
  if (!finish)
    return new Response(
      JSON.stringify({ error: "Too many attempts. Try again in 15 minutes." }),
      { status: 429, headers: state.headers },
    );
  let failed = true;
  try {
    const { error } = await state.client.auth.signInWithPassword({
      email,
      password: String(form.get("password") || ""),
    });
    if (error || !(await owner(state.client))) {
      await state.client.auth.signOut();
      return new Response(
        JSON.stringify({
          error:
            "The login details are incorrect or this account is not the shop owner.",
        }),
        { status: 401, headers: state.headers },
      );
    }
    failed = false;
    return redirect("/admin", { status: 303, headers: state.headers });
  } finally {
    await finish(failed, emailKey);
  }
}
export async function logoutAdmin(request: Request) {
  const form = await readFormBody(request, 16 * 1024);
  await verifyAdminPost(request, form);
  const state = context(request);
  await state.client.auth.signOut();
  return redirect("/admin/login", { status: 303, headers: state.headers });
}
