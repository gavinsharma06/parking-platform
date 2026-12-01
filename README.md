# Park Off

Community powered parking discovery for Halifax, Nova Scotia.

Find free parking, paid parking, street parking, and community verified spots on a live map.

## Tech stack

| Layer | Choice |
|---|---|
| Framework | Next.js 16 (App Router) |
| UI | React 19.2, Tailwind CSS v4 |
| Language | TypeScript |
| Map | Mapbox GL JS v3 |
| Database | Supabase |
| OCR | Gemini Vision |

## Prerequisites

- Node.js 20.9 or higher ([download](https://nodejs.org/))
- npm (comes with Node.js)
- A free Mapbox account for the map token ([sign up](https://account.mapbox.com/auth/signup/))

## Getting started

### 1. Clone the repo

```bash
git clone <repo-url>
cd parking-platform
```

### 2. Install dependencies

```bash
npm install
```

This installs everything from `package.json`. The `node_modules` folder is gitignored so it is not in the repo.

### 3. Set up environment variables

```bash
cp .env.example .env
```

Open `.env` and replace the placeholder with your real Mapbox token:

```
NEXT_PUBLIC_MAPBOX_TOKEN=pk.your_actual_token_here
```

Get a token from [account.mapbox.com/access-tokens](https://account.mapbox.com/access-tokens/). Public tokens start with `pk.`. The `.env` file is gitignored so you will never accidentally commit a real token.

### 4. Start the dev server

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

## Environment variables

| Variable | Required | Description |
|---|---|---|
| `NEXT_PUBLIC_MAPBOX_TOKEN` | Yes | Mapbox public token. Must start with `pk.` |
| `MAPBOX_SERVER_TOKEN` | No | Mapbox token for the street name lookup that runs when a submission is approved. Set it only when the public token is restricted to the site's URLs, since Mapbox refuses a restricted token on server-side calls. Defaults to the public token |
| `CRON_SECRET` | Production | Random string of 32+ characters. Protects `/api/health` |
| `NEXT_PUBLIC_PARKING_TIME_ZONE` | No | IANA timezone the parking rules are evaluated in. Defaults to `America/Halifax` |
| `GEMINI_API_KEY` | Yes | Server-side key for reading sign photos |
| `GEMINI_MODEL` | No | Defaults to `gemini-3.5-flash-lite` |
| `GEMINI_THINKING_LEVEL` | No | `minimal`, `low`, `medium` or `high`. Defaults to `low` |
| `GEMINI_TIMEOUT_MS` | No | Timeout per Gemini request, in milliseconds. Defaults to `30000` |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | One pair in production | Preferred Upstash REST credentials provisioned by the Vercel integration |
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | One pair in production | Alternative Upstash REST credentials for local development or other hosts |

Parking rules are evaluated in `NEXT_PUBLIC_PARKING_TIME_ZONE` on the server and in the browser.

Set `GEMINI_MODEL` to try a different model. The live test checks sample signs in `parkingsigns/` with one billable API call per JPEG.

```bash
GEMINI_LIVE_TEST=1 GEMINI_API_KEY=your_key GEMINI_MODEL=new-model npm test -- gemini.live
```

### Admin sign-in

| Variable | Required | Description |
|---|---|---|
| `ADMIN_GAVIN_PASSWORD`, `ADMIN_ISHANT_PASSWORD` | Yes | Password for each admin account |
| `ADMIN_SESSION_SECRET` | Production | Random string of 32+ characters used to sign admin sessions. Without it, sign-in returns `503` in production |
| `ADMIN_LOGIN_MAX_ATTEMPTS` | No | Sign-in attempts allowed per IP in the window. Defaults to `5` |
| `ADMIN_LOGIN_WINDOW_MINUTES` | No | Length of that window in minutes. Defaults to `10` |

Sign-in attempts are rate limited through Upstash, so the Upstash credentials described under AI endpoint limits are also required for admin sign-in in production. Changing `ADMIN_SESSION_SECRET` signs every admin out.

### AI endpoint limits

`/api/analyse-sign` and `/api/can-i-park` use Upstash for rate limiting and reject oversized images before any AI call. The admin re-analysis route, `/api/admin/submissions/[id]/reanalyse`, uses the same limiter at the admin limits. The app uses the Vercel pair when both values are set. If either value is missing, it checks for the complete `UPSTASH_REDIS_REST_*` pair. Use a token with write access because rate limiting updates Redis counters. The app ignores `KV_REST_API_READ_ONLY_TOKEN`.

In production, missing or invalid credentials and Redis connection failures return `503`. Local development and Vercel previews allow requests and log the configuration or connection problem when the limiter is unavailable.

Every limit has a default and can be overridden per environment:

| Variable | Default | Description |
|---|---|---|
| `AI_RATE_LIMIT_PER_MINUTE` | `10` | Requests per minute per IP, per route |
| `AI_RATE_LIMIT_PER_DAY` | `50` | Requests per day per IP, per route |
| `AI_ADMIN_RATE_LIMIT_PER_MINUTE` | `60` | Requests per minute for a logged-in admin |
| `AI_ADMIN_RATE_LIMIT_PER_DAY` | `500` | Requests per day for a logged-in admin |
| `AI_MAX_BODY_BYTES` | `4194304` | Largest request body accepted (4 MB) |
| `AI_MAX_IMAGE_BYTES` | `3145728` | Largest decoded image accepted (3 MB) |

When you add a new variable: add a placeholder line to `.env.example` and update this table. That way the next person to clone the repo knows exactly what they need.

## Keep alive

Supabase pauses free projects after about a week with no activity. A Vercel Cron job (see `vercel.json`) calls `/api/health` once a day at 09:00 UTC, which runs one small read against the database so the project stays active.

The endpoint only answers requests that send `Authorization: Bearer <CRON_SECRET>`. Vercel sends this header automatically on cron calls, but only if `CRON_SECRET` is set in the Vercel project's environment variables. Without it, every call returns `401` and the database will still pause.

## Project structure

```
src/
  app/
    layout.tsx          Root HTML shell and metadata
    page.tsx            Homepage
    globals.css         Global styles and Tailwind entry point
  components/
    layout/
      Navbar.tsx        Top navigation bar
    map/
      ParkingMap.tsx    Mapbox GL JS map (client component)
    capture/            Future: camera and sign photo submission
    parking/            Future: parking spot cards and details
  lib/                  Future: API helpers and utilities
  types/                Future: shared TypeScript types
```

## Available scripts

| Script | What it does |
|---|---|
| `npm run dev` | Start the dev server with Turbopack |
| `npm run build` | Build for production |
| `npm start` | Run the production build |
| `npm run lint` | Run ESLint |

## Current status

Park Off shows parking spots and current restrictions on a live Halifax map. Visitors can submit sign photos or use Can I Park Here to check a sign. Admins review community submissions before they appear on the map.

Community verification and user accounts are planned.

## Contributors

- Gavin Sharma
- Ishant
