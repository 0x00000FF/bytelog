import { TagAdmin } from "./TagAdmin";

export const metadata = { title: "태그" };

export default function Page() {
  return (
    <>
      <h1 className="admin-title">태그</h1>
      <TagAdmin />
    </>
  );
}
