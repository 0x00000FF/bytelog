import { CommentSettingsForm } from "./CommentSettingsForm";

export const metadata = { title: "댓글 설정" };

export default function Page() {
  return (
    <>
      <h1 className="admin-title">댓글 설정</h1>
      <CommentSettingsForm />
    </>
  );
}
