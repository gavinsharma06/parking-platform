"use client";

import dynamic from "next/dynamic";

// Mapbox GL is the largest script in the app and needs a browser to run. This
// loads it after the page shell, so the navigation and the links below the map
// are usable while it downloads.
const ParkingMap = dynamic(() => import("./ParkingMap"), {
  ssr: false,
  loading: () => (
    <div role="status" className="flex h-full w-full items-center justify-center bg-gray-100 text-sm text-gray-500">
      Loading map…
    </div>
  ),
});

export default function ParkingMapLoader() {
  return <ParkingMap />;
}
