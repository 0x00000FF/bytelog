import { AdminNav } from "./AdminNav";

export const metadata = { title: { default: "관리", template: "%s · 관리 · bytelog" }, robots: { index: false } };

export default function AdminLayout({ children }: LayoutProps<"/admin">) {
  return (
    <div className="admin">
      <AdminNav />
      {children}
    </div>
  );
}
