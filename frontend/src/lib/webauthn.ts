"use client";

/**
 * Passkey ceremonies with the JSON options the API sends. Uses the browser's own JSON helpers
 * (PublicKeyCredential.parse…OptionsFromJSON, credential.toJSON()) and falls back to converting the
 * base64url fields by hand on browsers without them.
 */

type Json = Record<string, unknown>;

interface PublicKeyCredentialStatic {
  parseCreationOptionsFromJSON?: (options: Json) => PublicKeyCredentialCreationOptions;
  parseRequestOptionsFromJSON?: (options: Json) => PublicKeyCredentialRequestOptions;
  isConditionalMediationAvailable?: () => Promise<boolean>;
}

const staticApi = () =>
  (typeof window !== "undefined" ? (window.PublicKeyCredential as unknown as PublicKeyCredentialStatic | undefined) : undefined);

/** Whether this browser can use passkeys at all. */
export const passkeysSupported = () => typeof window !== "undefined" && typeof window.PublicKeyCredential === "function";

/** Whether the browser can offer passkeys in the username field's autofill. */
export async function conditionalMediationAvailable(): Promise<boolean> {
  try {
    return (await staticApi()?.isConditionalMediationAvailable?.()) ?? false;
  } catch {
    return false;
  }
}

/** The person closed or declined the browser's dialog, or the request was aborted: not an error to show. */
export function isCeremonyCancelled(err: unknown): boolean {
  return err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "AbortError");
}

// ---- base64url -----------------------------------------------------------------------------------

function fromBase64Url(s: string): ArrayBuffer {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=");
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

function toBase64Url(buf: ArrayBuffer | ArrayBufferView | null | undefined): string | undefined {
  if (!buf) return undefined;
  const bytes = buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const descriptors = (list: unknown) =>
  Array.isArray(list) ? list.map((d: Json) => ({ ...d, id: fromBase64Url(String(d.id)) })) as PublicKeyCredentialDescriptor[] : undefined;

function parseCreation(o: Json): PublicKeyCredentialCreationOptions {
  const native = staticApi()?.parseCreationOptionsFromJSON;
  if (native) return native(o);
  const user = o.user as Json;
  return {
    ...(o as unknown as PublicKeyCredentialCreationOptions),
    challenge: fromBase64Url(String(o.challenge)),
    user: { ...(user as unknown as PublicKeyCredentialUserEntity), id: fromBase64Url(String(user.id)) },
    excludeCredentials: descriptors(o.excludeCredentials),
  };
}

function parseRequest(o: Json): PublicKeyCredentialRequestOptions {
  const native = staticApi()?.parseRequestOptionsFromJSON;
  if (native) return native(o);
  return {
    ...(o as unknown as PublicKeyCredentialRequestOptions),
    challenge: fromBase64Url(String(o.challenge)),
    allowCredentials: descriptors(o.allowCredentials),
  };
}

function credentialJson(c: PublicKeyCredential): Json {
  const native = (c as PublicKeyCredential & { toJSON?: () => Json }).toJSON;
  if (typeof native === "function") return native.call(c);
  const r = c.response as AuthenticatorResponse & Partial<AuthenticatorAttestationResponse & AuthenticatorAssertionResponse>;
  const response: Json = { clientDataJSON: toBase64Url(r.clientDataJSON) };
  if (r.attestationObject) {
    response.attestationObject = toBase64Url(r.attestationObject);
    response.transports = r.getTransports?.() ?? [];
    const authData = r.getAuthenticatorData?.();
    if (authData) response.authenticatorData = toBase64Url(authData);
    const key = r.getPublicKey?.();
    if (key) response.publicKey = toBase64Url(key);
    const alg = r.getPublicKeyAlgorithm?.();
    if (alg !== undefined) response.publicKeyAlgorithm = alg;
  } else {
    response.authenticatorData = toBase64Url(r.authenticatorData);
    response.signature = toBase64Url(r.signature);
    response.userHandle = toBase64Url(r.userHandle);
  }
  return {
    id: c.id,
    rawId: toBase64Url(c.rawId),
    type: c.type,
    response,
    authenticatorAttachment: c.authenticatorAttachment ?? undefined,
    clientExtensionResults: c.getClientExtensionResults(),
  };
}

// ---- ceremonies ----------------------------------------------------------------------------------

/** Creates a passkey from the API's creation options; returns the credential as JSON for the API. */
export async function createPasskey(options: Json): Promise<Json> {
  const credential = await navigator.credentials.create({ publicKey: parseCreation(options) });
  if (!credential) throw new DOMException("No credential", "NotAllowedError");
  return credentialJson(credential as PublicKeyCredential);
}

/**
 * Signs in with a passkey from the API's request options; returns the assertion as JSON for the API.
 * `conditional` offers the passkeys in the autofill of an `autocomplete="username webauthn"` field.
 */
export async function getPasskey(options: Json, { signal, conditional = false }: { signal?: AbortSignal; conditional?: boolean } = {}): Promise<Json> {
  const credential = await navigator.credentials.get({
    publicKey: parseRequest(options),
    signal,
    ...(conditional ? { mediation: "conditional" as CredentialMediationRequirement } : {}),
  });
  if (!credential) throw new DOMException("No credential", "NotAllowedError");
  return credentialJson(credential as PublicKeyCredential);
}

/** What the API's options endpoints answer. */
export interface PasskeyFlow {
  flowId: string;
  options: Json;
}
