-- Suspended or banned accounts count as no one's chat member, so every chat rule built on
-- this check (read receipts, pins, forwarding, last seen, attachments) stops at once.
CREATE OR REPLACE FUNCTION public.is_conversation_member(_conversation_id uuid, _user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.conversations c
     WHERE c.id = _conversation_id
       AND (c.customer_id = _user_id OR c.vendor_id = _user_id
            OR (c.admin_id = _user_id AND public.has_any_admin_role(_user_id)))
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = _user_id
       AND (COALESCE(p.is_banned, false) OR COALESCE(p.account_status, 'active') IN ('suspended','banned'))
  );
$function$;

-- Chat functions that do not go through the membership check.
CREATE OR REPLACE FUNCTION public.chat_unread_total()
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(SUM(unread_count), 0)::int FROM public.conversation_participants
   WHERE user_id = auth.uid() AND is_archived = false AND NOT public.current_account_restricted();
$function$;

CREATE OR REPLACE FUNCTION public.chat_conversation_labels(_conversation_id uuid)
 RETURNS TABLE(peer_id uuid, peer_name text, peer_avatar text, peer_last_seen timestamp with time zone, order_number text, return_number text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT peer.id, peer.full_name, peer.avatar_url, peer_cp.last_seen_at, o.order_number, r.return_number
    FROM public.conversations c
    JOIN public.conversation_participants me
      ON me.conversation_id = c.id AND me.user_id = auth.uid()
    LEFT JOIN public.profiles peer
      ON peer.id = CASE WHEN c.customer_id = auth.uid() THEN c.vendor_id ELSE c.customer_id END
    LEFT JOIN public.conversation_participants peer_cp
      ON peer_cp.conversation_id = c.id AND peer_cp.user_id = peer.id
    LEFT JOIN public.orders o ON o.id = c.order_id
    LEFT JOIN public.returns r ON r.id = c.return_id
   WHERE c.id = _conversation_id
     AND auth.uid() IS NOT NULL
     AND NOT public.current_account_restricted()
$function$;

CREATE OR REPLACE FUNCTION public.search_chat_messages(p_query text, p_conversation_id uuid DEFAULT NULL::uuid, p_from timestamp with time zone DEFAULT NULL::timestamp with time zone, p_to timestamp with time zone DEFAULT NULL::timestamp with time zone, p_limit integer DEFAULT 40)
 RETURNS TABLE(message_id uuid, conversation_id uuid, sender_id uuid, sender_name text, content text, message_type text, created_at timestamp with time zone, order_number text, return_number text, peer_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH me AS (SELECT auth.uid() AS uid)
  SELECT m.id, m.conversation_id, m.sender_id, sp.full_name,
         m.content, m.message_type, m.created_at,
         o.order_number, r.return_number,
         peer.full_name
    FROM public.messages m
    JOIN me ON true
    JOIN public.conversations c ON c.id = m.conversation_id
    LEFT JOIN public.orders o ON o.id = c.order_id
    LEFT JOIN public.returns r ON r.id = c.return_id
    LEFT JOIN public.profiles sp ON sp.id = m.sender_id
    LEFT JOIN public.profiles peer ON peer.id = CASE WHEN c.customer_id = me.uid THEN c.vendor_id ELSE c.customer_id END
   WHERE (c.customer_id = me.uid OR c.vendor_id = me.uid OR c.admin_id = me.uid OR public.has_any_admin_role(me.uid))
     AND NOT (SELECT public.current_account_restricted())
     AND m.is_deleted = false AND m.deleted_by_sender = false
     AND (p_conversation_id IS NULL OR m.conversation_id = p_conversation_id)
     AND (p_from IS NULL OR m.created_at >= p_from)
     AND (p_to IS NULL OR m.created_at <= p_to)
     AND (
       p_query IS NULL OR length(trim(p_query)) = 0
       OR m.content ILIKE '%'||p_query||'%'
       OR o.order_number ILIKE '%'||p_query||'%'
       OR r.return_number ILIKE '%'||p_query||'%'
       OR peer.full_name ILIKE '%'||p_query||'%'
     )
   ORDER BY m.created_at DESC
   LIMIT GREATEST(1, LEAST(COALESCE(p_limit,40), 100));
$function$;

CREATE OR REPLACE FUNCTION public.delete_own_chat_message(p_message_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_user uuid := auth.uid(); v_m record;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'not_authenticated' USING ERRCODE='28000'; END IF;
  IF public.current_account_restricted() THEN RAISE EXCEPTION 'account_restricted' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_m FROM public.messages WHERE id = p_message_id;
  IF v_m.id IS NULL THEN RAISE EXCEPTION 'message_not_found' USING ERRCODE='P0002'; END IF;
  IF v_m.sender_id <> v_user THEN RAISE EXCEPTION 'not_authorized' USING ERRCODE='42501'; END IF;

  UPDATE public.messages
     SET deleted_by_sender = true, deleted_at = now(), deleted_by = v_user,
         content = '[تم حذف الرسالة]', file_url = NULL, is_pinned = false
   WHERE id = p_message_id;

  INSERT INTO public.chat_audit_log (conversation_id, message_id, actor_id, action)
  VALUES (v_m.conversation_id, p_message_id, v_user, 'message_deleted');
END; $function$;

CREATE OR REPLACE FUNCTION public.set_conversation_archived(p_conversation_id uuid, p_archived boolean DEFAULT true)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_user uuid := auth.uid();
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'not_authenticated' USING ERRCODE='28000'; END IF;
  IF public.current_account_restricted() THEN RAISE EXCEPTION 'account_restricted' USING ERRCODE='42501'; END IF;
  UPDATE public.conversation_participants SET is_archived = p_archived
   WHERE conversation_id = p_conversation_id AND user_id = v_user;
END; $function$;

CREATE OR REPLACE FUNCTION public.touch_conversation_presence(p_conversation_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_user uuid := auth.uid();
BEGIN
  IF v_user IS NULL OR public.current_account_restricted() THEN RETURN; END IF;
  UPDATE public.conversation_participants SET last_seen_at = now()
   WHERE conversation_id = p_conversation_id AND user_id = v_user;
END; $function$;

-- Direct table writes follow the same rule.
ALTER POLICY "Recipients can mark messages as read" ON public.messages
  USING ((NOT (SELECT public.current_account_restricted())) AND sender_id <> auth.uid() AND EXISTS (
    SELECT 1 FROM public.conversations c
     WHERE c.id = messages.conversation_id AND (c.customer_id = auth.uid() OR c.vendor_id = auth.uid())))
  WITH CHECK ((NOT (SELECT public.current_account_restricted())) AND sender_id <> auth.uid() AND EXISTS (
    SELECT 1 FROM public.conversations c
     WHERE c.id = messages.conversation_id AND (c.customer_id = auth.uid() OR c.vendor_id = auth.uid())));

ALTER POLICY "Users update own participant row" ON public.conversation_participants
  USING (user_id = auth.uid() AND NOT (SELECT public.current_account_restricted()))
  WITH CHECK (user_id = auth.uid() AND NOT (SELECT public.current_account_restricted()));
