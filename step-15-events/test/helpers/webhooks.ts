// A webhook secret for tests: "whsec_" + base64 of 32 random bytes, made fresh
// on every run. Tests that only need *a* valid secret use this, so no string
// shaped like a live key is ever written in the code: secret scanners
// (GitHub's included) flag any literal "whsec_..." as a possible real key.
export function testWebhookSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `whsec_${btoa(String.fromCharCode(...bytes))}`;
}
