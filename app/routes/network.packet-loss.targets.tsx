import { redirect } from "react-router";

export function loader() {
  // Custom target CRUD and agent synchronization live on the packet-loss history page.
  // Redirect the old draft-only path there so no entered target appears to be saved locally.
  return redirect("/network/packet-loss");
}

export default function PacketLossTargetManagementRedirect() {
  return null;
}
