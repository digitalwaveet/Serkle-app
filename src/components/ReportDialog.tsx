import React, { useState, useEffect, useId, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Flag } from 'lucide-react';
import { toast } from 'sonner';
import { useUser } from '@/contexts/UserContext';
import { supabase } from '@/integrations/supabase/client';
import { myContentReportsKey, postReportReasons } from '@/lib/contentReports';

interface ReportDialogProps {
  isOpen: boolean;
  onClose: () => void;
  postId: string | number;
}

export const ReportDialog: React.FC<ReportDialogProps> = ({
  isOpen,
  onClose,
  postId,
}) => {
  const { user } = useUser();
  const id = useId();
  const queryClient = useQueryClient();
  const submissionId = useRef<string | null>(null);
  const [reason, setReason] = useState('');
  const [details, setDetails] = useState('');
  const report = useMutation({
    networkMode: 'always',
    mutationFn: async ({ reportId, userId, reason, description }: { reportId: string; userId: string; reason: string; description: string }) => {
      const { error } = await supabase.from('content_reports').upsert({
        id: reportId,
        reporter_id: userId,
        content_type: 'post',
        content_id: String(postId),
        reason,
        description: description || null,
      }, { onConflict: 'id', ignoreDuplicates: true });
      if (error) throw error;
    },
    onSuccess: (_, { userId }) => {
      void queryClient.invalidateQueries({ queryKey: myContentReportsKey(userId) });
      toast.success('Post reported', { description: 'You can track it in Settings → Reports.' });
      onClose();
    },
  });
  const resetReport = report.reset;

  // Reset state when opened
  useEffect(() => {
    if (isOpen) {
      setReason('');
      setDetails('');
      submissionId.current = null;
      resetReport();
    }
  }, [isOpen, postId, resetReport]);

  const handleSubmit = () => {
    if (!user || !reason || report.isPending || (reason === 'other' && !details.trim())) return;
    submissionId.current ??= crypto.randomUUID();
    report.mutate({ reportId: submissionId.current, userId: user.id, reason, description: details.trim() });
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && !report.isPending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-destructive">
            <Flag className="w-5 h-5" />
            Report post
          </DialogTitle>
          <DialogDescription>
            Tell us why you’re reporting this post. Serkle moderators review reports privately.
          </DialogDescription>
        </DialogHeader>

        <div className="py-4 space-y-6">
          <RadioGroup value={reason} onValueChange={setReason} disabled={report.isPending} className="flex flex-col gap-3">
            {postReportReasons.map(({ value, label }, index) => (
              <div key={value} className="flex items-center space-x-2">
                <RadioGroupItem value={value} id={`${id}-reason-${index}`} />
                <Label htmlFor={`${id}-reason-${index}`} className="text-sm font-medium cursor-pointer">
                  {label}
                </Label>
              </div>
            ))}
          </RadioGroup>

          {reason === 'other' && (
            <div className="space-y-2 animate-in fade-in slide-in-from-top-2 duration-200">
              <Label htmlFor={`${id}-details`}>Additional details</Label>
              <Textarea
                id={`${id}-details`}
                placeholder="Please provide more information..."
                value={details}
                onChange={(e) => setDetails(e.target.value)}
                disabled={report.isPending}
                className="resize-none h-24"
              />
            </div>
          )}
          {report.isError && <p role="alert" className="text-sm text-destructive">Your report couldn’t be submitted. Please try again.</p>}
        </div>

        <DialogFooter className="sm:justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={report.isPending}>
            Cancel
          </Button>
          <Button 
            variant="destructive" 
            onClick={handleSubmit}
            disabled={!user || !reason || report.isPending || (reason === 'other' && !details.trim())}
          >
            {report.isPending ? 'Submitting…' : 'Submit report'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
