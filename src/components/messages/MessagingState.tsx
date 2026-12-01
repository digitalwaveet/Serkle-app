import { MessageCircle } from "lucide-react";
import { SerkleLoader } from "@/components/ui/SerkleLoader";
import noMessagesIllustration from "@/assets/empty-states/no-messages.svg";
export function MessagingLoading({
  label = "Loading messages",
}: {
  label?: string;
}) {
  return (
    <div className="msg-state">
      <SerkleLoader label={label} showText />
    </div>
  );
}
export function MessagingState({
  title,
  description,
  onRetry,
  illustrated = false,
  retrying = false,
}: {
  title: string;
  description: string;
  onRetry?: () => void;
  illustrated?: boolean;
  retrying?: boolean;
}) {
  return (
    <div className="msg-state">
      {illustrated ? (
        <img src={noMessagesIllustration} alt="" className="h-36 w-auto max-w-full object-contain sm:h-44" />
      ) : (
        <MessageCircle aria-hidden="true" />
      )}
      <h2>{title}</h2>
      <p>{description}</p>
      {onRetry && (
        <button type="button" className="msg-button secondary" disabled={retrying} onClick={onRetry}>
          {retrying ? "Retrying…" : "Try again"}
        </button>
      )}
    </div>
  );
}
