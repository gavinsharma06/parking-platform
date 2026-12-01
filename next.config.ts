import type { NextConfig } from "next";

// Extra hosts allowed to load the dev server, for testing on a phone over the
// local network. Set ALLOWED_DEV_ORIGINS in .env to a comma separated list,
// for example your computer's LAN address. Tunnels are allowed by default.
const devOrigins = (process.env.ALLOWED_DEV_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

// Sent with every response. The app only needs the camera and location for its
// own pages, never shows inside another site's frame, and does not need to
// tell other sites the full address a visitor came from.
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(self), geolocation=(self), microphone=(), payment=(), usb=()" },
  // Browsers ignore this over plain HTTP, but keep it out of local HTTPS testing.
  ...(process.env.NODE_ENV === "production"
    ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]
    : []),
];

const nextConfig: NextConfig = {
  allowedDevOrigins: ["*.trycloudflare.com", ...devOrigins],
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
