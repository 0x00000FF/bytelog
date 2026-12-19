import { UserPage, userMetadata } from "../UserPage";
import { UserLogins } from "./UserLogins";

export function generateMetadata({ params }: PageProps<"/[lang]/admin/users/[username]/logins">) {
  return userMetadata(params, "logins");
}

export default function Page({ params }: PageProps<"/[lang]/admin/users/[username]/logins">) {
  return (
    <UserPage params={params} active="logins">
      <UserLogins />
    </UserPage>
  );
}
