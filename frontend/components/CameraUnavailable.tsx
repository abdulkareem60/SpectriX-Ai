import { VideoOff } from "lucide-react";
import { FeedMessage } from "./console/FeedCard";

/** The design's offline tile. Says "reconnecting" only when that is what happens. */
export default function CameraUnavailable({ onRetry }: { onRetry?: () => void }) {
  return (
    <FeedMessage
      icon={<VideoOff size={32} strokeWidth={1.2} />}
      title="Camera unavailable"
      body={onRetry ? undefined : "Reconnecting automatically…"}
      action={
        onRetry && (
          <button type="button" onClick={onRetry} className="relative z-10 h-9 max-sm:h-11 rounded-md bg-ui-control px-4 text-xs font-medium text-ui-text hover:bg-ui-control-hover">
            Try again
          </button>
        )
      }
    />
  );
}
