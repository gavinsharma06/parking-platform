-- Sign submissions are now created only by server routes (/api/submit-sign and
-- /api/can-i-park) with the service role, which bypasses row level security.
-- Remove the policies that let the public key insert rows and upload photos,
-- so a browser can no longer attach its own extracted_data to a submission.
--
-- Deploy the application code that uses /api/submit-sign before running this.
-- Older builds insert from the browser and stop working once it is applied.

DROP POLICY IF EXISTS "anyone can submit a sign" ON public.sign_submissions;

DROP POLICY IF EXISTS "anyone can upload parking signs" ON storage.objects;
