import Link from "next/link";

export default function NotFound() {
  return (
    <main className="container solo">
      <h1 className="page-title">찾을 수 없습니다</h1>
      <p><Link href="/">처음으로</Link></p>
    </main>
  );
}
