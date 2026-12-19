import "server-only";
import { headers } from "next/headers";
import { embedPolicy, type EmbedPolicy } from "./embeds";

/** The embeds this request's CSP allows (the proxy puts the policy on the request too). */
export async function requestEmbedPolicy(): Promise<EmbedPolicy> {
  const h = await headers();
  return embedPolicy(h.get("content-security-policy") ?? h.get("content-security-policy-report-only"));
}
