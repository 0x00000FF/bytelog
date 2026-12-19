import { EntryAdmin } from "../EntryAdmin";

export const metadata = { title: "댓글" };

export default function Page() {
  return (
    <>
      <h1 className="admin-title">댓글</h1>
      <EntryAdmin kind="comments" />
    </>
  );
}
