// Our signing keys can sign more than one kind of JWT (an OpenID Connect ID
// token, for example). requireMcpAuth checks the signature, issuer, audience
// and expiry, but not which kind of token it is. RFC 9068 says a resource
// server must also check that the token's header says "at+jwt" (an access
// token), so a different kind of token signed by the same keys can never be
// used as one. The signature has already been checked when this runs, so
// reading the header is safe.
export function isAccessTokenType(token: string): boolean {
  try {
    const header = JSON.parse(atob(token.split(".")[0].replaceAll("-", "+").replaceAll("_", "/"))) as { typ?: unknown };
    const typ = typeof header.typ === "string" ? header.typ.toLowerCase() : "";
    return typ === "at+jwt" || typ === "application/at+jwt";
  } catch {
    return false;
  }
}
