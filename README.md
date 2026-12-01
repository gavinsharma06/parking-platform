# Park Off

Photograph a Halifax parking sign and Park Off reads the rules, then shows on a live map where you can park right now.

**Live:** [parking-platform-alpha.vercel.app](https://parking-platform-alpha.vercel.app)

![The Park Off map of downtown Halifax, with parking spots coloured by their current status](docs/media/map.jpg)

## What it does today

- **A live map of Halifax parking.** Each spot is coloured by what applies right now: free, paid, permit only, accessible, or no parking. The status comes from the spot's rules and the current Halifax time, and refreshes every five minutes.
- **Submit a sign.** Photograph a parking sign and Gemini reads it into structured rules: type, days, hours, time limit, cost and arrow direction. Poles with several panels are read as several rules.
- **Can I Park Here.** Photograph a sign and get a plain yes or no for this moment, with the reason and when it changes.
- **Admin review.** Nothing a visitor submits reaches the map until an admin has compared the rules with the photo and approved it.
- **Open data.** Accessible spots and pay stations are imported from Halifax open data.

## Roadmap

What is not there yet, plainly:

- **No user accounts.** Anyone can submit. There is no way to follow your own submissions or build a reputation.
- **No custom sign model.** Signs are read by a general Gemini vision model guided by examples from approved submissions, not by a classifier trained on Halifax signs.
- **Coverage is a few zones.** Community data is limited to the areas the team has walked. Most of the city shows only the imported open data.
- **No community verification.** Only admins can confirm or correct a spot. Reporting a problem from the map is not built.
- **Holidays are not modelled.** Rules are evaluated by weekday and time only.

## Architecture

```mermaid
flowchart TD
    phone["Phone camera<br/>Submit a sign, Can I Park Here"]
    api["Next.js API routes"]
    limiter["Rate limiter<br/>Upstash Redis"]
    gemini["Gemini Vision<br/>reads the sign into rules"]
    db[("Supabase<br/>Postgres and Storage")]
    review["Admin review"]
    map["Map<br/>Mapbox GL JS, GeoJSON layers"]
    status["Status of each spot<br/>computed in the browser every 5 min"]

    phone --> api
    api --> limiter
    limiter --> gemini
    gemini --> db
    db --> review
    review -->|approved spots| db
    db --> map
    map --> status
```

A photo goes from the phone to a Next.js route, which checks the rate limit and the image size before Gemini is called. The photo and the extracted rules wait in Supabase until an admin approves them. The map reads approved spots straight from Supabase and works out each spot's status in the browser.

## Engineering notes

- **Time-aware rule engine.** Signs are stored as data, not as a status: each rule has a type, days, a time window and a direction. `src/lib/parking-rules.ts` evaluates them for any instant, in Halifax time whatever timezone the server or the visitor is in, and resolves conflicts by priority, so a tow-away rule beats a paid one. The same module drives the map colours and the Can I Park Here answer.
- **Merging on approve.** Two photos of the same pole should not make two spots. Approval runs in one Postgres function, `review_sign_submission`, which finds a spot within 15 m with PostGIS, merges the rules without duplicating ones that differ only in wording, and takes a lock so two reviewers cannot approve the same submission twice.
- **Example-based prompting.** Every approved submission is saved as a training example. The newest five are added to the Gemini prompt as worked examples, so the reader improves as admins review, without training a model.
- **Signed admin sessions.** Admin sessions are HMAC-SHA256 signed tokens made with the Web Crypto API, with no session store. They are verified in the proxy and again in every admin route.
- **Cost controls.** The routes that call Gemini are rate limited per IP with a separate allowance for admins, cap the request and image size before any AI call, and fail closed in production when the limiter is unreachable.
- **Tested.** Around 180 Vitest tests cover the rule engine, timezone handling, the review route, the AI guards and the Gemini response parser. GitHub Actions runs lint, tests, the type check and a production build on every pull request.

## Tech stack

| Layer | Choice |
|---|---|
| Framework | Next.js 16 (App Router) |
| UI | React 19.2, Tailwind CSS v4 |
| Language | TypeScript |
| Map | Mapbox GL JS v3 |
| Database | Supabase |
| OCR | Gemini Vision |

## Run locally

### Prerequisites

- Node.js 20.9 or higher ([download](https://nodejs.org/))
- npm (comes with Node.js)
- A free Mapbox account for the map token ([sign up](https://account.mapbox.com/auth/signup/))
- A Supabase project for live data ([sign up](https://supabase.com/)). Optional if you only want to see the map with demo spots
- A Gemini API key for reading sign photos ([Google AI Studio](https://aistudio.google.com/)). Optional if you do not need Submit or Can I Park Here

### Setup

#### 1. Clone the repo

```bash
git clone https://github.com/gavinsharma06/parking-platform.git
cd parking-platform
```

#### 2. Install dependencies

```bash
npm install
```

This installs everything from `package.json`. The `node_modules` folder is gitignored so it is not in the repo.

#### 3. Set up environment variables

```bash
cp .env.example .env
```

Open `.env` and fill in the values. Three are needed for the map page to load:

```
NEXT_PUBLIC_MAPBOX_TOKEN=pk.your_actual_token_here
NEXT_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=your_publishable_key
```

Get a Mapbox token from [account.mapbox.com/access-tokens](https://account.mapbox.com/access-tokens/). Public tokens start with `pk.`. The Supabase URL and publishable key are under Project Settings, API in the Supabase dashboard.

No Supabase project yet? Use `http://127.0.0.1:54321` as the URL and any text as the key. The map then shows clearly labelled demo spots.

The other values turn on the rest of the app. The table under [Environment variables](#environment-variables) lists all of them:

| To use | You also need |
|---|---|
| Submit a sign, Can I Park Here | `GEMINI_API_KEY`, `SUPABASE_SECRET_KEY` |
| Admin dashboard at `/admin` | `SUPABASE_SECRET_KEY`, `ADMIN_GAVIN_PASSWORD` or `ADMIN_ISHANT_PASSWORD`, `ADMIN_SESSION_SECRET` |
| Rate limiting, as in production | One Upstash pair. Without it, local requests are not limited |

The `.env` file is gitignored so you will never accidentally commit a real key.

#### 4. Set up the database

Skip this if you are using the demo spots. Otherwise apply the SQL files in `supabase/migrations/` to your Supabase project in filename order, either with `supabase db push` from the [Supabase CLI](https://supabase.com/docs/guides/cli) or by pasting each file into the SQL editor. See [Database](#database).

#### 5. Start the dev server

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Run the tests with `npm test`.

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
| `NEXT_PUBLIC_SUPABASE_URL` | Yes | Supabase project URL. Used in the browser and on the server |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Yes | Supabase publishable key. The browser uses it to read active parking spots |
| `SUPABASE_SECRET_KEY` | For submissions and admin | Supabase secret key. Server only: it bypasses row level security, so never give it a `NEXT_PUBLIC_` name |
| `ADMIN_GAVIN_PASSWORD`, `ADMIN_ISHANT_PASSWORD` | For admin | Password for each admin account. An account with no password set cannot sign in |
| `ADMIN_SESSION_SECRET` | Production | Random string of 32+ characters used to sign admin sessions |
| `ALLOWED_DEV_ORIGINS` | No | Development only. Comma separated hosts allowed to load the dev server, such as your computer's LAN address when testing on a phone |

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

Sign-in attempts are rate limited through Upstash, so the Upstash credentials described under AI endpoint limits are also required for admin sign-in in production. Changing `ADMIN_SESSION_SECRET` signs every admin out. Changing one admin's password signs that admin out everywhere, because each session is signed with the secret and that admin's password together.

### AI endpoint limits

`/api/submit-sign` and `/api/can-i-park` are the only public routes that call the AI model or store photos. Each request passes these gates in order and stops at the first one it fails:

1. **Rate limit** per IP, or per admin, through Upstash. Public requests that pass also count against one site-wide daily budget, so many addresses cannot each use their full share
2. **Size**: caps on the request body and the decoded image, and the image must be a JPEG
3. **Location**: coordinates must be inside the Halifax Regional Municipality. `/api/submit-sign` requires them. `/api/can-i-park` accepts a request without them, but refuses one from outside the area
4. The AI call, then storage

The admin re-analysis route, `/api/admin/submissions/[id]/reanalyse`, uses the same limiter at the admin limits. The app uses the Vercel pair when both values are set. If either value is missing, it checks for the complete `UPSTASH_REDIS_REST_*` pair. Use a token with write access because rate limiting updates Redis counters. The app ignores `KV_REST_API_READ_ONLY_TOKEN`.

In production, missing or invalid credentials and Redis connection failures return `503`. Local development and Vercel previews allow requests and log the configuration or connection problem when the limiter is unavailable.

Every limit has a default and can be overridden per environment:

| Variable | Default | Description |
|---|---|---|
| `AI_RATE_LIMIT_PER_MINUTE` | `10` | Requests per minute per IP, per route |
| `AI_RATE_LIMIT_PER_DAY` | `50` | Requests per day per IP, per route |
| `AI_ADMIN_RATE_LIMIT_PER_MINUTE` | `60` | Requests per minute for a logged-in admin |
| `AI_ADMIN_RATE_LIMIT_PER_DAY` | `500` | Requests per day for a logged-in admin |
| `AI_GLOBAL_RATE_LIMIT_PER_DAY` | `1000` | Public requests per day across every IP and both routes together. Admins are not counted |
| `AI_MAX_BODY_BYTES` | `4194304` | Largest request body accepted (4 MB) |
| `AI_MAX_IMAGE_BYTES` | `3145728` | Largest decoded image accepted (3 MB) |

When you add a new variable: add a placeholder line to `.env.example` and update this table. That way the next person to clone the repo knows exactly what they need.

## Sign submissions

The browser never writes to `sign_submissions` or the `parking-signs` bucket. `/submit` sends the photo and coordinates to `/api/submit-sign`. That route applies the rate limit, validates the JPEG, checks that the location is in Halifax, reads the sign with Gemini, then stores the photo and the pending submission with the Supabase service role. The stored rules always come from the server's own reading of the photo, and any `extracted_data` in the request is ignored. If the sign cannot be read, the photo is still saved for review without rules. `/api/can-i-park` saves its checks through the same code.

`SUPABASE_SECRET_KEY` must be set on the server for submissions to be saved. The migration `20261201130000_server_only_sign_submissions.sql` removes the policies that let the public key insert submissions and upload photos. Apply it after the code that uses `/api/submit-sign` is deployed.

### Cost and abuse checklist

These are set in each provider's dashboard, not in code. Confirm them before sharing the app publicly:

- [ ] Vercel production has a complete Upstash pair (`KV_REST_API_URL` and `KV_REST_API_TOKEN`, or the `UPSTASH_REDIS_REST_*` pair) pointing at a live database
- [ ] Google AI Studio or Google Cloud: a budget alert on the project that owns `GEMINI_API_KEY`
- [ ] Supabase: spend cap on, and usage alerts for database size and storage
- [ ] Vercel: a spend management limit and usage notifications
- [ ] Upstash: a daily request budget on the rate limit database
- [ ] Mapbox: a usage alert, and the public token restricted to the production URL
- [ ] Migration `20261201130000_server_only_sign_submissions.sql` applied to the production database, after this version of the app is deployed

## Keep alive

Supabase pauses free projects after about a week with no activity. A Vercel Cron job (see `vercel.json`) calls `/api/health` once a day at 09:00 UTC, which runs one small read against the database so the project stays active.

The endpoint only answers requests that send `Authorization: Bearer <CRON_SECRET>`. Vercel sends this header automatically on cron calls, but only if `CRON_SECRET` is set in the Vercel project's environment variables. Without it, every call returns `401` and the database will still pause.

## Database

The schema lives in `supabase/migrations/` and is applied in filename order.

| Table | Holds |
|---|---|
| `parking_spots` | Spots shown on the map, with their rules in `schedule`. Public read |
| `parking_spot_history` | Audit trail of changes to spots, written by a trigger. Kept after a spot is deleted |
| `sign_submissions` | Sign photos waiting for, or finished with, admin review |
| `training_examples` | The approved extraction for each approved submission. The newest few are sent to Gemini as worked examples |
| `reports` | Problem reports about a spot. The table exists but the app does not write to it yet, and the public key cannot insert into it |

Order matters for three of the migrations when the database already has data:

| Migration | Apply |
|---|---|
| `20261201130000_server_only_sign_submissions.sql` | After the code that uses `/api/submit-sign` is deployed. Older builds stop being able to submit once it runs |
| `20261201150000_spot_delete_and_closed_policies.sql` | Before the code that calls `delete_parking_spot` is deployed. Until it runs, deleting a spot in the admin returns an error |
| `20261201150100_keep_reviewer_notes_private.sql` | Any time |

Sign photos are stored in the private `parking-signs` storage bucket. Approving a submission runs the `review_sign_submission` database function, which creates the spot or merges the rules into a spot within 15 m, in one transaction.

## How a sign gets onto the map

1. **Capture.** On `/submit`, a visitor photographs a sign. The app records the location and checks it is inside the Halifax Regional Municipality.
2. **Read.** Gemini reads the photo into structured rules: type, days, hours, time limit, cost and arrow direction.
3. **Review.** The photo and rules wait as a pending submission. An admin opens `/admin`, compares the rules with the photo, and approves or rejects.
4. **Publish.** An approved submission becomes a spot on the map, or its rules are merged into a spot within 15 m. Its extraction is saved as a training example for later readings.
5. **Show.** The map loads active spots and works out the current status of each from its rules, in Halifax time, every five minutes.

Can I Park Here on `/can-i-park` runs the same reading and answers yes or no for the current time. When the phone shares a Halifax location, the photo is also queued for review.

Spots can also be imported from Halifax open data, and admins can edit or delete spots in the Live Spots tab. Deleting a spot runs the `delete_parking_spot` database function, which puts the submissions behind it back in the review queue in the same transaction.

## Project structure

```
src/
  app/
    page.tsx                  Map homepage
    submit/                   Sign photo submission
    can-i-park/               Photograph a sign, get a yes or no for right now
    admin/                    Review dashboard and sign-in page
    api/
      submit-sign/            Reads a sign photo with Gemini and stores the pending submission
      can-i-park/             Reads a sign photo and answers for the current time
      admin/                  Sign-in, submissions review, spot editing
      health/                 Daily keep alive check, called by Vercel Cron
  components/
    map/ParkingMap.tsx        Mapbox GL JS map and spot details
    map/ParkingMapLoader.tsx  Loads the map after the page shell
    capture/SignCapture.tsx   Camera, location and submit flow
    parking-check/            Can I Park Here screen
    layout/Navbar.tsx         Top navigation bar
  lib/
    parking-rules.ts          Rule types and the time-aware status engine
    parking-answer.ts         Plain language answer for Can I Park Here
    gemini.ts                 Gemini client, model settings and response parsing
    training-examples.ts      Prompt and worked examples from approved submissions
    ai-guard.ts, ai-limits.ts Rate limit and image size checks for the AI routes
    admin-auth.ts             Signed admin sessions
    __tests__/                Vitest tests
  proxy.ts                    Blocks signed-out access to /admin and /api/admin
supabase/migrations/          Database schema
scripts/                      One-off scripts, see below
docs/                         Launch smoke test and planning notes
```

## Available scripts

| Script | What it does |
|---|---|
| `npm run dev` | Start the dev server with Turbopack |
| `npm run build` | Build for production |
| `npm start` | Run the production build |
| `npm run lint` | Run ESLint |
| `npm run typecheck` | Check TypeScript without building |
| `npm test` | Run the Vitest tests once |
| `npm run test:watch` | Run the tests in watch mode |

One standalone script lives in `scripts/`:

| Script | What it does |
|---|---|
| `node --env-file=.env scripts/importParkingData.js` | Imports accessible parking spots and pay stations from Halifax open data into `parking_spots`. Needs `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SECRET_KEY` |

## Credits

Built by:

- Gavin Sharma
- Ishant Jethi
- Arpita Arora

Map data and tiles are from Mapbox and OpenStreetMap contributors. Accessible parking and pay station locations are from Halifax open data.
