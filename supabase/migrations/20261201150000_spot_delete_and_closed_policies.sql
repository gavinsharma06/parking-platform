-- Safe to apply before the application code that uses it is deployed: every
-- statement here either adds something or removes something the app never used.

-- ─── 1. Let a parking spot be deleted ─────────────────────────────────────────
-- The audit trigger writes a history row when a spot is deleted, but
-- parking_spot_history.spot_id referenced parking_spots, so that row pointed at
-- a spot that no longer existed and every delete failed with a foreign key
-- error. An audit log has to outlive the row it describes, so the reference
-- goes. History for a deleted spot is now kept, including the delete itself.

ALTER TABLE public.parking_spot_history
  DROP CONSTRAINT IF EXISTS parking_spot_history_spot_id_fkey;

-- ─── 2. Delete a spot and reset its submissions in one transaction ────────────
-- The admin route used to reset the submissions and then delete the spot as two
-- separate requests, so a failed delete left approved submissions marked as
-- pending. Returns true when a spot was deleted, false when there was none.

CREATE FUNCTION public.delete_parking_spot(p_spot_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, extensions, public
AS $$
DECLARE
  deleted_count integer;
BEGIN
  PERFORM 1 FROM public.parking_spots WHERE id = p_spot_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- The spot these readings produced is being removed, so stop teaching the
  -- model with them. Approving a submission again adds its example back.
  DELETE FROM public.training_examples
    WHERE submission_id IN (
      SELECT id FROM public.sign_submissions WHERE parking_spot_id = p_spot_id
    );

  UPDATE public.sign_submissions
    SET status = 'pending_review',
        parking_spot_id = NULL,
        reviewer_notes = 'Spot was deleted by an admin. Back in the queue for review.'
    WHERE parking_spot_id = p_spot_id;

  DELETE FROM public.parking_spots WHERE id = p_spot_id;
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count > 0;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.delete_parking_spot(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_parking_spot(uuid) TO service_role;

-- ─── 3. Close the public insert path on reports ───────────────────────────────
-- No page or route writes to reports yet, but the public key could insert rows
-- with no rate limit. When reporting is built it should go through a server
-- route, the same way sign submissions do.

DROP POLICY IF EXISTS "anyone can file a report" ON public.reports;

-- ─── 4. Drop an index that duplicates the primary key ─────────────────────────

DROP INDEX IF EXISTS public.parking_spots_active_partial;
