import type { Metadata } from "next";
import { getI18n } from "@/i18n/server";
import { UserPage } from "../../UserPage";
import { UserLoginDetail } from "./UserLoginDetail";

type Props = PageProps<"/[lang]/admin/users/[username]/logins/[id]">;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const [{ username }, { m }] = await Promise.all([params, getI18n()]);
  return { title: `${decodeURIComponent(username)} · ${m.logins.title}`, robots: { index: false } };
}

async function Detail({ params }: { params: Props["params"] }) {
  const { username, id } = await params;
  return <UserLoginDetail username={decodeURIComponent(username)} id={id} />;
}

export default function Page({ params }: Props) {
  return (
    <UserPage params={params} active="logins">
      <Detail params={params} />
    </UserPage>
  );
}
