"use client";

import FeedCard, { type FeedViewProps } from "./console/FeedCard";
import RecordedVideo from "./RecordedVideo";

/** A view that plays prerecorded footage. It says so, and is never live, never monitored and never alerts. */
export default function RecordedTile({ showPeople = true, ...view }: Omit<FeedViewProps, "onState"> & { showPeople?: boolean }) {
  const { camera, expanded } = view;
  return (
    <FeedCard
      {...view}
      badge={{ text: "Recorded", tone: "muted" }}
      meta={expanded ? <span>Not monitored</span> : "Saved footage · not monitored"}
      aside={expanded && <span className={showPeople ? "text-ui-accent" : ""}>Detection overlays {showPeople ? "on" : "off"}</span>}
      testId="recorded-tile"
      dataState="recorded"
    >
      <RecordedVideo
        clip={camera.id}
        label={`${camera.name} footage`}
        overlay={!showPeople ? "none" : expanded ? "expanded" : "tile"}
        controlClassName={expanded ? "bottom-4 right-4" : "right-[52px] top-2.5"}
      />
    </FeedCard>
  );
}
