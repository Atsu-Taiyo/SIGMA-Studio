import { useContext, useLayoutEffect, useMemo, useRef } from "react";
import { codeOf } from "../shared/material";
import { callNative, type AccountState } from "../shared/native";
import { AiAccount } from "./AiSettings";

/** Who is signed in to ask SIGMA AI. After a sign-in from here it is known before the page around has heard of it. */
export function useSigmaAccount() {
  const account = useContext(AiAccount), known = useRef(account);
  useLayoutEffect(() => { known.current = account; }, [account]);
  return useMemo(() => ({
    actorId: () => known.current.user?.actorId,
    /** Has them sign in. Gives back what came in the way of it. */
    async signIn(): Promise<"cancelled" | "failed" | undefined> {
      try { known.current = await callNative<AccountState>("signIn"); }
      catch (error) { return codeOf(error) === "AUTH_CANCELLED" ? "cancelled" : "failed"; }
    },
  }), []);
}
