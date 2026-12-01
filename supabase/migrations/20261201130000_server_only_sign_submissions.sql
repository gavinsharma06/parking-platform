-- Sign submissions are now created only by server routes (/api/submit-sign and
-- /api/can-i-park) with the service role, which bypasses row level security.
-- Remove the policies that let the public key insert rows and upload photos,
-- so a browser can no longer attach its own extracted_data to a submission.
--
-- Deploy the application code that uses /api/submit-sign before running this.
-- Older builds insert from the browser and stop working once it is applied.

DROP POLICY IF EXISTS "anyone can submit a sign" ON public.sign_submissions;

DROP POLICY IF EXISTS "anyone can upload parking signs" ON storage.objects;

-- The app only ever stores JPEGs, so stop accepting PNG and WebP and lower the
-- old 10 MB cap. Keep this at or above AI_MAX_IMAGE_BYTES (default 3 MB).
UPDATE storage.buckets
SET file_size_limit    = 4194304, -- 4 MB per file
    allowed_mime_types = ARRAY['image/jpeg']
WHERE id = 'parking-signs';
