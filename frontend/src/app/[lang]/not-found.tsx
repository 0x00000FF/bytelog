import Link from "next/link";
import { getI18n } from "@/i18n/server";

export default async function NotFound() {
  const { m } = await getI18n();
  return (
    <main className="container solo">
      <h1 className="page-title">{m.pages.notFound.title}</h1>
      <p><Link href="/">{m.pages.notFound.home}</Link></p>
    </main>
  );
}
