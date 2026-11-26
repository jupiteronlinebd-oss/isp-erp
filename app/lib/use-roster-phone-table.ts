import { useSyncExternalStore } from "react";

const viewport = "(max-width: 1200px)";
const getPhone = () => window.matchMedia(viewport).matches;
const getServer = () => false;
function subscribe(change: () => void) {
  const query = window.matchMedia(viewport);
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
}

// One mounted table. Never render a second set of active row controls.
export function useRosterPhoneTable() {
  return useSyncExternalStore(subscribe, getPhone, getServer);
}
