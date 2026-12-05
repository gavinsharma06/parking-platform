-- Approved sign extractions used as examples in the Gemini prompt.
-- Some projects already have this table. Preserve their rows and constraints.

CREATE TABLE IF NOT EXISTS public.training_examples (
  id                      UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id           UUID        REFERENCES public.sign_submissions (id) ON DELETE SET NULL,
  image_path              TEXT        NOT NULL,
  raw_text                TEXT,
  approved_extracted_data JSONB,
  approved_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- The prompt builder reads the newest examples first.
CREATE INDEX IF NOT EXISTS training_examples_approved_at_idx
  ON public.training_examples (approved_at DESC);

ALTER TABLE public.training_examples ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.training_examples FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.training_examples TO service_role;
