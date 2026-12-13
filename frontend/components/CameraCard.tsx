import { VideoOff } from "lucide-react";
import FeedCard, { FeedMessage } from "./console/FeedCard";

export interface CameraInfo {
  id: string;
  name?: string;
}

interface CameraCardProps {
  camera: CameraInfo;
  code: string;
}

/**
 * Placeholder tile. The backend has no camera or heartbeat endpoint yet, so the dashboard
 * cannot know whether a camera is online. Never show "active" or "live" here until it can.
 */
export default function CameraCard({ camera, code }: CameraCardProps) {
  return (
    <FeedCard code={code} name={camera.name ?? camera.id} badge={{ text: "Sample", tone: "warn" }} aside="Status unknown" meta="Placeholder, not a real camera" dataState="sample">
      <FeedMessage
        icon={<VideoOff size={30} strokeWidth={1.4} />}
        title="No camera connected"
        body="Needs a camera status endpoint in the API"
      />
    </FeedCard>
  );
}
