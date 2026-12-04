import { readdirSync } from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// A signed-out caller must be stopped before any admin route reaches the
// database. The routes are discovered from disk, so a new file under
// src/app/api/admin is covered without editing this test.

const db = vi.hoisted(() => ({ created: 0 }));
vi.mock("@/lib/supabase-server", () => ({
  createServiceRoleClient: () => {
    db.created += 1;
    throw new Error("The database must not be reached without an admin session");
  },
}));

import { ADMIN_AUTH_COOKIE, createAdminSessionToken } from "../admin-auth";
import { config, proxy } from "@/proxy";

const ADMIN_API_DIR = path.resolve(__dirname, "../../app/api/admin");
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

/** Routes a signed-out visitor is meant to reach: signing in and out. */
const PUBLIC_ROUTES = new Set(["/api/admin/auth"]);

function findRouteFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return findRouteFiles(full);
    return entry.name === "route.ts" ? [full] : [];
  });
}

type Handler = (req: NextRequest, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

const routes = findRouteFiles(ADMIN_API_DIR).map((file) => {
  const segments = path.relative(ADMIN_API_DIR, path.dirname(file)).split(path.sep).filter(Boolean);
  const params: Record<string, string> = {};
  const urlSegments = segments.map((segment) => {
    const name = /^\[(.+)\]$/.exec(segment)?.[1];
    if (!name) return segment;
    params[name] = "10000000-0000-0000-0000-000000000001";
    return params[name];
  });
  return {
    file,
    pattern: ["/api/admin", ...segments].join("/"),
    url: ["http://localhost/api/admin", ...urlSegments].join("/"),
    params,
  };
});

const ENV_VARS = ["ADMIN_SESSION_SECRET", "ADMIN_GAVIN_PASSWORD", "ADMIN_ISHANT_PASSWORD", "VERCEL_ENV"];
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const name of ENV_VARS) {
    saved[name] = process.env[name];
    delete process.env[name];
  }
  process.env.ADMIN_SESSION_SECRET = "test-session-secret";
  process.env.ADMIN_GAVIN_PASSWORD = "correct horse battery staple";
  db.created = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  for (const name of ENV_VARS) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  vi.restoreAllMocks();
});

function request(url: string, method: string, cookie?: string): NextRequest {
  return new NextRequest(url, {
    method,
    headers: cookie ? { cookie: `${ADMIN_AUTH_COOKIE}=${cookie}` } : undefined,
    body: method === "GET" || method === "DELETE" ? undefined : JSON.stringify({}),
  });
}

// ─── Route handlers ───────────────────────────────────────────────────────────

describe("admin API routes without a session", () => {
  it("finds the admin routes on disk", () => {
    expect(routes.length).toBeGreaterThanOrEqual(4);
    expect(routes.map((route) => route.pattern)).toContain("/api/admin/submissions/[id]");
  });

  const protectedRoutes = routes.filter((route) => !PUBLIC_ROUTES.has(route.pattern));

  it.each(protectedRoutes)("$pattern returns 401 for every method and never reaches the database", async (route) => {
    const handlers = (await import(/* @vite-ignore */ route.file)) as Partial<Record<string, Handler>>;
    const exported = METHODS.filter((method) => typeof handlers[method] === "function");
    expect(exported.length).toBeGreaterThan(0);

    for (const method of exported) {
      const attempts = [
        ["no cookie", undefined],
        ["a made-up cookie", "not-a-real-session"],
        ["a cookie signed with another secret", await tokenSignedWith("another-secret")],
        ["an expired session", await createAdminSessionToken("gavin", Date.now() - 8 * 24 * 60 * 60 * 1000)],
      ] as const;

      for (const [label, cookie] of attempts) {
        const res = await handlers[method]!(request(route.url, method, cookie), { params: Promise.resolve(route.params) });
        expect(res.status, `${method} ${route.pattern} with ${label}`).toBe(401);
      }
    }

    expect(db.created).toBe(0);
  });

  it.each(protectedRoutes)("$pattern lets a valid session past the guard", async (route) => {
    const handlers = (await import(/* @vite-ignore */ route.file)) as Partial<Record<string, Handler>>;
    const method = METHODS.find((name) => typeof handlers[name] === "function")!;
    const session = await createAdminSessionToken("gavin");

    // The stand-in database throws, so getting that far proves the guard passed.
    const outcome = await handlers[method]!(request(route.url, method, session), { params: Promise.resolve(route.params) })
      .then((res) => res.status, () => "reached the database");

    expect(outcome).not.toBe(401);
  });
});

async function tokenSignedWith(secret: string): Promise<string> {
  const original = process.env.ADMIN_SESSION_SECRET;
  process.env.ADMIN_SESSION_SECRET = secret;
  try {
    return await createAdminSessionToken("gavin");
  } finally {
    process.env.ADMIN_SESSION_SECRET = original;
  }
}

// ─── Proxy ────────────────────────────────────────────────────────────────────

describe("proxy", () => {
  it("covers the admin pages and every admin API route", () => {
    expect(config.matcher).toEqual(expect.arrayContaining(["/admin", "/admin/:path*", "/api/admin/:path*"]));
  });

  it.each(["/api/admin/spots", "/api/admin/submissions", "/api/admin/submissions/abc", "/api/admin/anything/new"])(
    "returns 401 JSON for a signed-out request to %s",
    async (pathname) => {
      const res = await proxy(request(`http://localhost${pathname}`, "GET"));

      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "Unauthorized" });
    },
  );

  it.each(["/admin", "/admin/anything"])("redirects a signed-out visitor from %s to the login page", async (pathname) => {
    const res = await proxy(request(`http://localhost${pathname}`, "GET"));

    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/admin/login");
  });

  it.each(["/admin/login", "/api/admin/auth"])("leaves %s reachable when signed out", async (pathname) => {
    const res = await proxy(request(`http://localhost${pathname}`, "GET"));

    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("lets a signed-in admin through to pages and API routes", async () => {
    const session = await createAdminSessionToken("gavin");

    for (const pathname of ["/admin", "/api/admin/spots"]) {
      const res = await proxy(request(`http://localhost${pathname}`, "GET", session));
      expect(res.headers.get("x-middleware-next"), pathname).toBe("1");
    }
  });

  it("refuses a session signed with another secret", async () => {
    const res = await proxy(request("http://localhost/api/admin/spots", "GET", await tokenSignedWith("another-secret")));
    expect(res.status).toBe(401);
  });
});
