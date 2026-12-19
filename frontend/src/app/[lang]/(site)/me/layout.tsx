import { Suspense } from "react";
import { SignedIn } from "@/lib/guards";

/** The account pages render nothing (not even their tabs) until the visitor is known to be signed in. */
export default function MeLayout({ children }: LayoutProps<"/[lang]/me">) {
  return (
    <Suspense fallback={null}>
      <SignedIn next="/me">{children}</SignedIn>
    </Suspense>
  );
}
