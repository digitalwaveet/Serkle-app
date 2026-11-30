import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { supabase } from '@/integrations/supabase/client';
import { transactionTypeLabels, walletDate } from '@/lib/walletHistory';

const PAGE_SIZE = 20;

type Movement = {
  sequence: string;
  created_at: string;
  amount: number;
  type: string;
  description: string;
  balance_after: number;
  payment_ref: string | null;
  sender_name: string | null;
  sender_username: string | null;
};

type WalletActivity = {
  user_id: string;
  balance: number;
  total_earned: number;
  total_spent: number;
  integrity: { status: 'balanced' | 'needs_review'; expectedBalance: number };
  baseline: { balance: number; captured_at: string } | null;
  items: Movement[];
};

export default function AdminCoinHolderDialog({ holder, adminId, onClose, restoreFocus }: {
  holder: { user_id: string; name: string | null; username: string | null };
  adminId: string;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors[cursors.length - 1];
  const activity = useQuery({
    queryKey: ['admin', 'coin-holder-activity', adminId, holder.user_id, cursor],
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const { data, error } = await supabase.rpc('get_admin_coin_holder_activity', {
        _user_id: holder.user_id,
        _before_sequence: cursor,
        _limit: PAGE_SIZE,
      }).abortSignal(signal);
      if (error) throw error;
      const result = data as unknown as WalletActivity;
      if (result?.user_id !== holder.user_id || !result.integrity || !Array.isArray(result.items)) {
        throw new Error('Invalid wallet activity response');
      }
      return result;
    },
  });
  const data = activity.data;
  const items = data?.items.slice(0, PAGE_SIZE) ?? [];
  const next = data && data.items.length > PAGE_SIZE ? items[items.length - 1]?.sequence : undefined;
  const name = holder.name?.trim() || (holder.username ? `@${holder.username}` : 'Wallet holder');

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90dvh] w-[calc(100%-2rem)] overflow-y-auto rounded-lg sm:max-w-2xl"
        onCloseAutoFocus={event => { event.preventDefault(); restoreFocus(); }}>
        <DialogHeader className="min-w-0 pr-6">
          <DialogTitle>Wallet activity</DialogTitle>
          <DialogDescription className="break-words">
            {name}{holder.name?.trim() && holder.username ? ` · @${holder.username}` : ''}
          </DialogDescription>
        </DialogHeader>
        {activity.isPending && <p role="status" className="text-sm text-muted-foreground">Loading wallet activity…</p>}
        {activity.isError && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          <span>Could not load wallet activity.</span>
          <Button variant="outline" size="sm" onClick={() => void activity.refetch()}>Retry</Button>
        </div>}
        {data && !activity.isError && <>
          <dl className="grid grid-cols-3 gap-2 rounded-lg border bg-muted/35 p-3 text-sm">
            {[
              ['Balance', data.balance], ['Total received', data.total_earned], ['Total spent', data.total_spent],
            ].map(([label, amount]) => <div key={label} className="min-w-0">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="break-words font-semibold tabular-nums">{amount.toLocaleString()} coins</dd>
            </div>)}
          </dl>
          <div className="space-y-1 text-sm">
            {data.integrity.status === 'balanced' ? <p>Wallet and ledger balance agree.</p> :
              <p className="text-destructive">Balance needs review. Expected {data.integrity.expectedBalance.toLocaleString()} coins from the ledger.</p>}
            {data.baseline && <p className="text-xs text-muted-foreground">
              Preserved opening balance of {data.baseline.balance.toLocaleString()} coins recorded {walletDate(data.baseline.captured_at)}.
            </p>}
          </div>
          {items.length ? <ol className="min-w-0 divide-y rounded-lg border px-3" aria-label="Coin movements">
            {items.map(movement => <li key={movement.sequence} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 py-3 text-sm">
              <div className="min-w-0">
                <p className="font-medium">{transactionTypeLabels[movement.type] ?? movement.type.replaceAll('_', ' ')}</p>
                <p className="break-words">{movement.description}</p>
                {(movement.sender_name || movement.sender_username) && <p className="break-words text-xs text-muted-foreground">
                  From {movement.sender_name || `@${movement.sender_username}`}
                  {movement.sender_name && movement.sender_username ? ` (@${movement.sender_username})` : ''}
                </p>}
                {movement.payment_ref && <p className="break-all text-xs text-muted-foreground">Chapa reference {movement.payment_ref}</p>}
                <time className="block text-xs text-muted-foreground" dateTime={movement.created_at}>{walletDate(movement.created_at)}</time>
              </div>
              <div className="text-right tabular-nums">
                <p className="font-semibold">{movement.amount > 0 ? '+' : ''}{movement.amount.toLocaleString()} coins</p>
                <p className="text-xs text-muted-foreground">Balance {movement.balance_after.toLocaleString()}</p>
              </div>
            </li>)}
          </ol> : <p className="text-sm text-muted-foreground">No coin movements recorded.</p>}
        </>}
        {(next || cursors.length > 0) && <nav aria-label="Coin movement pages" className="flex items-center justify-between gap-2">
          <Button variant="outline" size="sm" disabled={!cursors.length || activity.isFetching}
            onClick={() => setCursors(current => current.slice(0, -1))}>Newer</Button>
          <span className="text-xs text-muted-foreground">Page {cursors.length + 1}</span>
          <Button variant="outline" size="sm" disabled={!next || activity.isFetching}
            onClick={() => { if (next) setCursors(current => [...current, next]); }}>Older</Button>
        </nav>}
      </DialogContent>
    </Dialog>
  );
}
