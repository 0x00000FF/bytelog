import Link from "next/link";

export default function NotFound() {
  return (
    <>
      <h1 className="page-title">찾을 수 없습니다</h1>
      <p className="muted">없는 엔트리이거나 볼 수 있는 권한이 없습니다. <Link href="/">처음으로</Link></p>
    </>
  );
}
