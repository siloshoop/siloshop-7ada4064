ALTER TABLE public.notifications ADD COLUMN IF NOT EXISTS broadcast_id uuid;
CREATE INDEX IF NOT EXISTS idx_notifications_broadcast ON public.notifications (broadcast_id) WHERE broadcast_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.admin_send_notification(_user_ids uuid[], _title text, _message text, _type text, _related_id uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE _bid uuid := gen_random_uuid();
BEGIN
  IF NOT (public.has_role(auth.uid(),'super_admin') OR public.has_role(auth.uid(),'admin')) THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED';
  END IF;
  IF _type NOT IN ('admin','promotion','order') THEN RAISE EXCEPTION 'INVALID_TYPE'; END IF;
  IF coalesce(btrim(_title),'') = '' OR coalesce(btrim(_message),'') = '' OR length(_title) > 120 OR length(_message) > 500 THEN
    RAISE EXCEPTION 'INVALID_CONTENT';
  END IF;
  IF _user_ids IS NULL OR cardinality(_user_ids) = 0 OR cardinality(_user_ids) > 10000 THEN RAISE EXCEPTION 'NO_RECIPIENTS'; END IF;
  IF _type = 'order' THEN
    IF cardinality(_user_ids) <> 1 OR NOT EXISTS (
      SELECT 1 FROM public.orders o WHERE o.id = _related_id AND o.parent_order_id IS NULL AND o.customer_id = _user_ids[1]
    ) THEN RAISE EXCEPTION 'ORDER_NOT_FOR_CUSTOMER'; END IF;
  END IF;
  INSERT INTO public.notifications (user_id, title, message, type, related_id, broadcast_id)
  SELECT DISTINCT u, btrim(_title), btrim(_message), _type, _related_id, _bid
    FROM unnest(_user_ids) u JOIN auth.users au ON au.id = u;
  RETURN _bid;
END $$;
REVOKE EXECUTE ON FUNCTION public.admin_send_notification(uuid[],text,text,text,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_send_notification(uuid[],text,text,text,uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_notification_receipts(_limit int DEFAULT 20)
RETURNS TABLE(broadcast_id uuid, title text, message text, type text, created_at timestamptz, recipients bigint, pushed bigint, opened bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NOT (public.has_role(auth.uid(),'super_admin') OR public.has_role(auth.uid(),'admin')) THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED';
  END IF;
  RETURN QUERY
  SELECT n.broadcast_id, min(n.title), min(n.message), min(n.type), min(n.created_at),
         count(*), count(n.push_sent_at), count(*) FILTER (WHERE n.is_read)
    FROM public.notifications n
   WHERE n.broadcast_id IS NOT NULL
   GROUP BY n.broadcast_id
   ORDER BY min(n.created_at) DESC
   LIMIT LEAST(GREATEST(_limit,1),100);
END $$;
REVOKE EXECUTE ON FUNCTION public.admin_notification_receipts(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_notification_receipts(int) TO authenticated;