import { CategoryManager } from "./CategoryManager";

export const metadata = { title: "카테고리" };

export default function Page() {
  return (
    <>
      <h1 className="admin-title">카테고리</h1>
      <CategoryManager />
    </>
  );
}
