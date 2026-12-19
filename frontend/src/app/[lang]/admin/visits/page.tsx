import { VisitLog } from "./VisitLog";

export const metadata = { title: "접속 기록" };

export default function Page() {
  return (
    <>
      <h1 className="admin-title">접속 기록</h1>
      <VisitLog />
    </>
  );
}
