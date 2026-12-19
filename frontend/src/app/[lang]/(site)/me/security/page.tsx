import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Loading } from "@/components/Loading";
import { PasswordPromptProvider } from "@/components/PasswordPrompt";
import { getI18n } from "@/i18n/server";
import { apiGet } from "@/lib/api-server";
import { getAuthState } from "@/lib/session";
import { AccountHead } from "../_account/AccountTabs";
import { EmailSettings } from "../_account/EmailSettings";
import { LinkedAccounts } from "../_account/LinkedAccounts";
import { Passkeys } from "../_account/Passkeys";
import { PasswordForm } from "../_account/PasswordForm";
import { TwoFactor } from "../_account/TwoFactor";
import type { ProviderOption } from "@/lib/types";
import type { EmailState, Identity, Passkey, Security } from "../_account/types";

export async function generateMetadata() {
  const { m } = await getI18n();
  return { title: m.account.title, robots: { index: false } };
}

/** Email, password and two-step verification (password accounts only), passkeys. */
async function Sections() {
  const { user } = await getAuthState();
  if (!user) redirect("/login?next=/me/security");
  const [security, email, passkeys, identities, signIn, { m }] = await Promise.all([
    apiGet<Security>("/api/me/security"),
    apiGet<EmailState>("/api/me/email"),
    apiGet<Passkey[]>("/api/me/passkeys"),
    apiGet<Identity[]>("/api/me/identities"),
    apiGet<ProviderOption[]>("/api/auth/sign-in-options"),
    getI18n(),
  ]);
  if (!security) return null;
  const t = m.account;
  return (
    <PasswordPromptProvider account={{ username: user.username, name: user.name, avatarUrl: user.avatarUrl }}>
      <section className="email-section">
        <h2>{t.email.title}</h2>
        {email && <EmailSettings initial={email} canChange={security.hasPassword} mustVerify={!!user.mustVerifyEmail} />}
      </section>
      {security.hasPassword ? (
        <>
          <section>
            <h2>{t.password.title}</h2>
            <PasswordForm />
          </section>
          <section>
            <h2>{t.twoFactor.title}</h2>
            <TwoFactor initial={security.twoFactor} />
          </section>
        </>
      ) : (
        <p className="muted">{m.errors["account.no_password"]}</p>
      )}
      <section className="passkey-section">
        <h2>{t.passkeys.title}</h2>
        <Passkeys initial={passkeys ?? []} hasPassword={security.hasPassword} />
      </section>
      {((identities?.length ?? 0) > 0 || (signIn?.length ?? 0) > 0) && (
        <section className="identity-section">
          <h2>{t.identities.title}</h2>
          <LinkedAccounts initial={identities ?? []} providers={signIn ?? []} hasPassword={security.hasPassword} />
        </section>
      )}
    </PasswordPromptProvider>
  );
}

export default async function Page() {
  const { m } = await getI18n();
  const t = m.account;
  return (
    <>
      <AccountHead active="security" />
      <div className="security-page">
        <Suspense fallback={
          <>
            <section><h2>{t.email.title}</h2><Loading /></section>
            <section><h2>{t.password.title}</h2><Loading /></section>
            <section><h2>{t.twoFactor.title}</h2><Loading /></section>
            <section><h2>{t.passkeys.title}</h2><Loading /></section>
          </>
        }>
          <Sections />
        </Suspense>
      </div>
    </>
  );
}
