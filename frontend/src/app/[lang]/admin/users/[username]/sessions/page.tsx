import { UserPage, userMetadata } from "../UserPage";
import { UserSessions } from "./UserSessions";

export function generateMetadata({ params }: PageProps<"/[lang]/admin/users/[username]/sessions">) {
  return userMetadata(params, "sessions");
}

export default function Page({ params }: PageProps<"/[lang]/admin/users/[username]/sessions">) {
  return (
    <UserPage params={params} active="sessions">
      <UserSessions />
    </UserPage>
  );
}
