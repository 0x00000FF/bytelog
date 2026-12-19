import { UserOverview } from "./UserOverview";
import { UserPage, userMetadata } from "./UserPage";

export function generateMetadata({ params }: PageProps<"/[lang]/admin/users/[username]">) {
  return userMetadata(params);
}

export default function Page({ params }: PageProps<"/[lang]/admin/users/[username]">) {
  return (
    <UserPage params={params} active="overview">
      <UserOverview />
    </UserPage>
  );
}
