import { EntryAdmin } from "../EntryAdmin";

export const metadata = { title: "글" };

export default function Page() {
  return (
    <>
      <h1 className="admin-title">글</h1>
      <EntryAdmin kind="posts" />
    </>
  );
}
