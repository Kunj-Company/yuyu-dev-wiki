// Stands in for Yuyu's lib/signOut.client.ts, which clears the offline
// check-in rosters saved in the browser before signing out through next-auth.
// The gallery has neither, so sign-out does nothing here.
import { signOut } from "next-auth/react";

export async function signOutAndClearDevice(options?: { callbackUrl?: string; redirect?: boolean }) {
  void options;
  await signOut();
}
