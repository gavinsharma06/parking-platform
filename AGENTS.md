# Park Off

Park Off is a community-powered parking map for Halifax, Nova Scotia. Gavin Sharma and Ishant Jethi maintain the project.

## Before editing

- This project uses Next.js 16 and the App Router. Read the relevant guide in `node_modules/next/dist/docs/` before writing code.
- Use the current source and migrations as the reference for application behavior and database constraints.
- Keep commit messages concise and omit AI attribution trailers. Avoid em dashes in project text.

## Application flow

- `/submit` captures a sign photo and coordinates and posts them to `/api/submit-sign`. The route checks that the coordinates are in Halifax, reads the sign with Gemini, uploads the photo and inserts the `sign_submissions` row with the service role.
- The server is the only writer of `sign_submissions` and its `extracted_data`. Never accept extracted rules from a request body, and do not add browser inserts or uploads: the public key has no insert policy on the table or the bucket. Use `saveSignSubmission` in `src/lib/sign-submissions.ts`.
- `/api/submit-sign` and `/api/can-i-park` apply Upstash rate limits and validate image payloads before Gemini. Keep `GEMINI_API_KEY` server-side and avoid logging extracted sign text in production.
- `src/lib/parking-rules.ts` defines parking rules and evaluates them in Halifax time by default. Import parking types from this module.
- Supabase stores sign photos in the private `parking-signs` bucket. Generate signed URLs on the server and use the service role only in server-side code.
- Approving and deleting go through the `review_sign_submission` and `delete_parking_spot` database functions so each is one transaction. Reviewer notes stay on the submission: `parking_spots.notes` is public.
- Error responses to the browser stay generic. Log the database error code or the provider's message on the server instead of returning it.
- The admin dashboard reviews submissions before publishing spots. `/admin` and its protected API routes require a valid admin session.
- The Mapbox map uses a GeoJSON source and reevaluates current parking restrictions every five minutes. Demo spots are labeled when the live dataset is empty or unavailable.
