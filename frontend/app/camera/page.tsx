import type { Metadata } from "next";
import CameraScreen from "@/components/live/CameraScreen";

export const metadata: Metadata = { title: "SpectriX Ai – Camera" };

/** A phone used as a camera for the dashboard's private monitoring (see components/live/CameraScreen.tsx). */
export default function CameraPage() {
  return <CameraScreen />;
}
