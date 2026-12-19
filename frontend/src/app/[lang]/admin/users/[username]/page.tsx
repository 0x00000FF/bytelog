import { PasswordPromptProvider } from "@/components/PasswordPrompt";
import { getAuthState } from "@/lib/session";
import { UserOverview } from "./UserOverview";
import { UserPage, userMetadata } from "./UserPage";

export function generateMetadata({ params }: PageProps<"/[lang]/admin/users/[username]">) {
  return userMetadata(params);
}

/** Inside the page's Suspense: who is signed in is read per request, after the shell. */
async function Overview() {
  const { user } = await getAuthState();
  return (
    <PasswordPromptProvider account={{ username: user?.username ?? "", name: user?.name, avatarUrl: user?.avatarUrl }}>
      <UserOverview />
    </PasswordPromptProvider>
  );
}

export default function Page({ params }: PageProps<"/[lang]/admin/users/[username]">) {
  return (
    <UserPage params={params} active="overview">
      <Overview />
    </UserPage>
  );
}
