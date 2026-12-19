import "@/styles/auth.css";

/** Sign-in, sign-up and email confirmation: one centred card, no sidebar. */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="auth-shell">
      <div className="auth-card">{children}</div>
    </main>
  );
}
