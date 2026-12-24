-- A hidden review's photo leaves public storage: the reviews trigger asks the
-- review-photo-visibility function to move the file to a private store, and to
-- move it back when the review is shown again.
INSERT INTO public.internal_service_tokens (name, token)
VALUES ('review_photo_visibility', replace(gen_random_uuid()::text || gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
ON CONFLICT (name) DO NOTHING;

CREATE OR REPLACE FUNCTION public.queue_review_photo_visibility()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
  BEGIN
    PERFORM net.http_post(
      url := 'https://cflrdbkvpzzilazdufmh.supabase.co/functions/v1/review-photo-visibility',
      body := jsonb_build_object('review_id', NEW.id),
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'apikey', 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImNmbHJkYmt2cHp6aWxhemR1Zm1oIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjM3NzI4NDIsImV4cCI6MjA3OTM0ODg0Mn0.ZotegN0wKuu39LZ32T-wVusfbIp5i4Mui3lPoC53gCY',
        'x-review-photo-token', (SELECT token FROM public.internal_service_tokens WHERE name = 'review_photo_visibility')
      ),
      timeout_milliseconds := 10000
    );
  EXCEPTION WHEN others THEN
    -- Never block hiding a review because the file move could not be queued.
    RAISE WARNING 'queue_review_photo_visibility failed: %', SQLERRM;
  END;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.queue_review_photo_visibility() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_review_photo_visibility ON public.reviews;
CREATE TRIGGER trg_review_photo_visibility
  AFTER UPDATE ON public.reviews
  FOR EACH ROW
  WHEN (
    NEW.image_url IS NOT NULL
    AND (
      OLD.is_hidden IS DISTINCT FROM NEW.is_hidden
      OR (NEW.is_hidden AND OLD.image_url IS DISTINCT FROM NEW.image_url)
    )
  )
  EXECUTE FUNCTION public.queue_review_photo_visibility();
