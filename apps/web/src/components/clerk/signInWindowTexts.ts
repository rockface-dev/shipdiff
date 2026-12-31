import type { ClerkProviderProps } from "@clerk/react";

/** In place of "Welcome back!". The window has no other language than English, whatever the app's is. */
export const signInWindowTexts = {
  signIn: {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- Clerk's window, English around it
    start: { subtitle: "Please sign in to continue. Accounts are by invitation for now." },
  },
} satisfies NonNullable<ClerkProviderProps["localization"]>;
