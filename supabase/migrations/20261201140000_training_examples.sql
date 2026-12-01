-- training_examples holds the approved extraction for each approved sign
-- submission. The most recent rows are sent to Gemini as worked examples.
--
-- The table was first created by hand in the live project, so the repository
-- had no definition for it. This file lets a fresh database match what the
-- code expects. IF NOT EXISTS makes it a no-op for the table where it already
-- exists, so compare the live columns with this definition before relying on it.

CREATE TABLE IF NOT EXISTS public.training_examples (
  id                      UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id           UUID        NOT NULL UNIQUE
                                      REFERENCES public.sign_submissions (id) ON DELETE CASCADE,
  image_path              TEXT        NOT NULL,
  raw_text                TEXT        NOT NULL,
  approved_extracted_data JSONB       NOT NULL,
  approved_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- The prompt builder reads the newest examples first.
CREATE INDEX IF NOT EXISTS training_examples_approved_at_idx
  ON public.training_examples (approved_at DESC);

-- Server only. With row level security on and no policies, the public key can
-- neither read these rows nor add its own, which matters because they are
-- copied into the prompt. The service role bypasses row level security.
ALTER TABLE public.training_examples ENABLE ROW LEVEL SECURITY;
