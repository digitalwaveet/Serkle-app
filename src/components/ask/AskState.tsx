import React from "react";
import { MessageCircle, RefreshCw } from "lucide-react";
import { SerkleLoader } from "@/components/ui/SerkleLoader";
import noQuestionsIllustration from "@/assets/empty-states/no-questions.svg";
export function AskLoading({
  label = "Loading questions",
}: {
  label?: string;
}) {
  return (
    <div className="ask-state">
      <SerkleLoader size="sm" label={label} showText />
    </div>
  );
}
export function AskState({
  title,
  description,
  onRetry,
  retryLabel = "Try again",
  illustrated = false,
  retrying = false,
}: {
  title: string;
  description: string;
  onRetry?: () => void;
  retryLabel?: string;
  illustrated?: boolean;
  retrying?: boolean;
}) {
  return (
    <div className="ask-state">
      {illustrated ? (
        <img src={noQuestionsIllustration} alt="" className="h-40 w-auto max-w-full object-contain sm:h-48" />
      ) : (
        <span className="ask-state-icon">
          <MessageCircle aria-hidden="true" />
        </span>
      )}
      <h3>{title}</h3>
      <p>{description}</p>
      {onRetry && (
        <button type="button" className="ask-button ask-button--secondary" onClick={onRetry} disabled={retrying}>
          <RefreshCw aria-hidden="true" />
          {retrying ? "Retrying…" : retryLabel}
        </button>
      )}
    </div>
  );
}
