CREATE FUNCTION public.get_admin_coin_holder_activity(
  _user_id uuid,
  _before_sequence bigint DEFAULT NULL,
  _limit integer DEFAULT 20
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  wallet public.coin_wallets%ROWTYPE;
BEGIN
  IF NOT COALESCE(public.has_role(auth.uid(), 'super_admin'), false) THEN
    RAISE EXCEPTION 'Super admin access required' USING ERRCODE = '42501';
  END IF;
  IF _user_id IS NULL OR _before_sequence <= 0 OR _limit IS NULL OR _limit NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'Invalid wallet activity page' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO wallet FROM public.coin_wallets WHERE user_id = _user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Wallet not found' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object(
    'user_id', wallet.user_id,
    'balance', wallet.balance,
    'total_earned', wallet.total_earned,
    'total_spent', wallet.total_spent,
    'integrity', public.wallet_integrity(_user_id),
    'baseline', (SELECT jsonb_build_object('balance', b.balance, 'captured_at', b.captured_at)
      FROM public.wallet_accounting_baselines b WHERE b.user_id = _user_id),
    'items', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'sequence', t.journal_sequence::text,
        'created_at', t.created_at,
        'amount', t.amount,
        'type', t.type,
        'description', t.description,
        'balance_after', t.balance_after,
        'payment_ref', payment.tx_ref,
        'sender_name', sender.name,
        'sender_username', sender.username
      ) ORDER BY t.journal_sequence DESC), '[]'::jsonb)
      FROM (
        SELECT journal_sequence, created_at, amount, type, description, balance_after, reference_id, operation_id
        FROM public.coin_transactions
        WHERE user_id = _user_id AND (_before_sequence IS NULL OR journal_sequence < _before_sequence)
        ORDER BY journal_sequence DESC
        LIMIT _limit + 1
      ) t
      LEFT JOIN public.chapa_payment_intents payment ON payment.id = t.reference_id AND payment.user_id = _user_id
        AND t.type::text IN ('topup', 'withdrawal', 'refund')
      LEFT JOIN public.wallet_tip_requests tip ON tip.id = t.operation_id AND tip.status = 'completed' AND t.type::text = 'tip_received'
      LEFT JOIN public.profiles sender ON sender.id = tip.user_id
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_admin_coin_holder_activity(uuid, bigint, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_admin_coin_holder_activity(uuid, bigint, integer) TO authenticated;
NOTIFY pgrst, 'reload schema';
