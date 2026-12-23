// Step 16, instruction 4 (SECURITY.md R2 and R7): destructive tools wait for
// the person's typed confirmation, sealed in a requestState (or a token, for
// clients without forms) that is bound to the company, user, tool, arguments
// and a 5-minute expiry, and works once.
//
// remove_member is the subject of most tests: it is irreversible, its result
// is easy to check (the removed member's next call gets 403), and it needs
// only D1. The sweep at the end checks the other tools ask too.

import { afterEach, describe, expect, it, vi } from "vitest";
import { argumentsDigest, CONFIRM_FORM } from "../src/security/confirm";
import { type Connection, connectMemberOf, connectNewUser } from "./helpers/oauth";
import { confirmationToken, rpcConfirmWithForm } from "./helpers/confirm";
import { type Rpc, rpc } from "./helpers/tasks";

afterEach(() => {
  vi.useRealTimers();
});

type Text = { content?: { text?: string }[]; isError?: boolean };
const textOf = (answer: Rpc) => ((answer.result as Text | undefined)?.content ?? []).map((c) => c.text ?? "").join(" ");

// A company with an admin and a member the admin may remove.
async function companyWithMember(): Promise<{ admin: Connection; member: Connection; memberEmail: string }> {
  // A new user is the admin of their own company; the member joins it.
  const admin = await connectNewUser();
  const member = await connectMemberOf(admin.orgId);
  return { admin, member, memberEmail: await emailOf(member) };
}

async function emailOf(connection: Connection): Promise<string> {
  const me = await rpc(connection.accessToken, "tools/call", { name: "whoami", arguments: {} }, { tasks: false });
  return String((me.result?.structuredContent as { email: string }).email);
}

// Whether `connection` can still use the server: a removed member gets 403.
async function stillMember(connection: Connection): Promise<boolean> {
  const answer = await rpc(connection.accessToken, "tools/call", { name: "whoami", arguments: {} }, { tasks: false });
  return answer.status === 200;
}

const form = { tasks: false, elicitation: true } as const;
const removeCall = (email: string, extra: Record<string, unknown> = {}) => ({ name: "remove_member", arguments: { email }, ...extra });

// The first, asking call: returns the sealed state.
async function ask(admin: Connection, email: string): Promise<string> {
  const first = await rpc(admin.accessToken, "tools/call", removeCall(email), form);
  expect(first.result?.resultType, JSON.stringify(first)).toBe("input_required");
  return String(first.result?.requestState);
}

const accepted = (typed: string) => ({ confirm: { action: "accept", content: { typed } } });

describe("confirming with a form (elicitation)", () => {
  it("asks first: input_required with a form-mode elicitation that says what will happen, and changes nothing", async () => {
    const { admin, member, memberEmail } = await companyWithMember();
    const first = await rpc(admin.accessToken, "tools/call", removeCall(memberEmail), form);

    expect(first.status).toBe(200);
    expect(first.result?.resultType).toBe("input_required");
    const request = (first.result?.inputRequests as Record<string, { method: string; params: Record<string, unknown> }>).confirm;
    expect(request.method).toBe("elicitation/create");
    expect(request.params.mode ?? "form").toBe("form");
    expect(String(request.params.message)).toContain(`Remove ${memberEmail}`);
    expect(String(request.params.message)).toContain(`type ${memberEmail}`);
    expect(typeof first.result?.requestState).toBe("string");
    expect(await stillMember(member)).toBe(true);
  });

  it("acts when the person types the value back, with the sealed state", async () => {
    const { admin, member, memberEmail } = await companyWithMember();
    const done = await rpcConfirmWithForm(admin.accessToken, "remove_member", { email: memberEmail }, memberEmail.toUpperCase());
    expect(done.result?.isError).toBeFalsy();
    expect(textOf(done)).toContain(`Removed ${memberEmail}`);
    expect(await stillMember(member)).toBe(false);
  });

  it("changes nothing when the person declines, records it as refused, and logs the answer", async () => {
    const { admin, member, memberEmail } = await companyWithMember();
    const requestState = await ask(admin, memberEmail);
    const logged = vi.spyOn(console, "log");
    const answer = await rpc(admin.accessToken, "tools/call", removeCall(memberEmail, { inputResponses: { confirm: { action: "decline" } }, requestState }), form);
    expect(textOf(answer)).toContain("declined");
    expect((answer.result?._meta as Record<string, unknown> | undefined)?.["com.stockroom/outcome"]).toBe("refused");
    expect(logged).toHaveBeenCalledWith({ event: "confirm.answered", tool: "remove_member", answer: "decline" });
    logged.mockRestore();
    expect(await stillMember(member)).toBe(true);
  });

  // Step 16: what Claude's form did once when it closed on its own.
  it("treats a form closed with cancel the same way: nothing changes, refused, logged as cancel", async () => {
    const { admin, member, memberEmail } = await companyWithMember();
    const requestState = await ask(admin, memberEmail);
    const logged = vi.spyOn(console, "log");
    const answer = await rpc(admin.accessToken, "tools/call", removeCall(memberEmail, { inputResponses: { confirm: { action: "cancel" } }, requestState }), form);
    expect(textOf(answer)).toContain("cancelled");
    expect((answer.result?._meta as Record<string, unknown> | undefined)?.["com.stockroom/outcome"]).toBe("refused");
    expect(logged).toHaveBeenCalledWith({ event: "confirm.answered", tool: "remove_member", answer: "cancel" });
    logged.mockRestore();
    expect(await stillMember(member)).toBe(true);
  });

  it("asks again, changing nothing, when the typed value doesn't match", async () => {
    const { admin, member, memberEmail } = await companyWithMember();
    const requestState = await ask(admin, memberEmail);
    const answer = await rpc(admin.accessToken, "tools/call", removeCall(memberEmail, { inputResponses: accepted("yes"), requestState }), form);
    expect(answer.result?.resultType).toBe("input_required");
    expect(await stillMember(member)).toBe(true);
  });
});

describe("refusing a retry whose state is missing, changed, expired or not this request's", () => {
  it("refuses answers that come back without a requestState", async () => {
    const { admin, member, memberEmail } = await companyWithMember();
    await ask(admin, memberEmail);
    const answer = await rpc(admin.accessToken, "tools/call", removeCall(memberEmail, { inputResponses: accepted(memberEmail) }), form);
    expect(answer.result?.isError).toBe(true);
    expect(textOf(answer)).toContain("without its requestState");
    expect(await stillMember(member)).toBe(true);
  });

  it("refuses a requestState that was changed", async () => {
    const { admin, member, memberEmail } = await companyWithMember();
    const requestState = await ask(admin, memberEmail);
    // Change one character of the signed body.
    const [version, body, mac] = requestState.split(".");
    const flipped = body.slice(0, -2) + (body.at(-2) === "A" ? "B" : "A") + body.at(-1);
    const answer = await rpc(admin.accessToken, "tools/call", removeCall(memberEmail, { inputResponses: accepted(memberEmail), requestState: `${version}.${flipped}.${mac}` }), form);
    expect(answer.result?.isError).toBe(true);
    expect(textOf(answer)).toMatch(/changed after it was issued|isn't one this server issued/);
    expect(await stillMember(member)).toBe(true);
  });

  it("refuses a requestState after 5 minutes", async () => {
    const { admin, member, memberEmail } = await companyWithMember();
    const requestState = await ask(admin, memberEmail);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 6 * 60 * 1000);
    const answer = await rpc(admin.accessToken, "tools/call", removeCall(memberEmail, { inputResponses: accepted(memberEmail), requestState }), form);
    vi.useRealTimers();
    expect(textOf(answer)).toContain("expired");
    expect(await stillMember(member)).toBe(true);
  });

  it("refuses a requestState issued for other arguments (removing someone else)", async () => {
    const { admin, member, memberEmail } = await companyWithMember();
    const other = await connectMemberOf(admin.orgId);
    const otherEmail = await emailOf(other);
    const requestState = await ask(admin, otherEmail);
    const answer = await rpc(admin.accessToken, "tools/call", removeCall(memberEmail, { inputResponses: accepted(memberEmail), requestState }), form);
    expect(textOf(answer)).toContain("issued for a different request");
    expect(await stillMember(member)).toBe(true);
    expect(await stillMember(other)).toBe(true);
  });

  it("refuses a requestState replayed by another admin of the same company", async () => {
    const { admin, member, memberEmail } = await companyWithMember();
    const secondAdmin = await connectMemberOf(admin.orgId, undefined, "admin");
    const requestState = await ask(admin, memberEmail);
    const answer = await rpc(secondAdmin.accessToken, "tools/call", removeCall(memberEmail, { inputResponses: accepted(memberEmail), requestState }), form);
    expect(textOf(answer)).toContain("issued for a different request");
    expect(await stillMember(member)).toBe(true);
  });

  it("refuses a requestState replayed by an admin of another company", async () => {
    const { admin, member, memberEmail } = await companyWithMember();
    const outsider = await connectNewUser(); // admin of their own company
    const requestState = await ask(admin, memberEmail);
    const answer = await rpc(outsider.accessToken, "tools/call", removeCall(memberEmail, { inputResponses: accepted(memberEmail), requestState }), form);
    expect(answer.result?.isError).toBe(true);
    expect(textOf(answer)).toContain("issued for a different request");
    expect(await stillMember(member)).toBe(true);
  });

  it("refuses a requestState from one tool on another tool", async () => {
    const { admin, memberEmail } = await companyWithMember();
    const requestState = await ask(admin, memberEmail);
    const answer = await rpc(admin.accessToken, "tools/call", { name: "clear_draft", arguments: {}, inputResponses: accepted("CLEAR"), requestState }, form);
    expect(textOf(answer)).toContain("issued for a different request");
  });

  it("works once: the same confirmed retry sent again is refused", async () => {
    const { admin, memberEmail } = await companyWithMember();
    const requestState = await ask(admin, memberEmail);
    const retry = removeCall(memberEmail, { inputResponses: accepted(memberEmail), requestState });
    expect(textOf(await rpc(admin.accessToken, "tools/call", retry, form))).toContain("Removed");
    const again = await rpc(admin.accessToken, "tools/call", retry, form);
    expect(again.result?.isError).toBe(true);
    expect(textOf(again)).toContain("already been used");
  });
});

describe("the two-call fallback, for clients without forms", () => {
  const noForms = { tasks: false } as const;

  it("first answers 'Confirmation needed' with a token and changes nothing; the token then confirms", async () => {
    const { admin, member, memberEmail } = await companyWithMember();
    const first = await rpc(admin.accessToken, "tools/call", removeCall(memberEmail), noForms);
    expect(first.result?.isError).toBe(true);
    expect(textOf(first)).toContain("Confirmation needed, nothing has changed yet");
    const token = confirmationToken(first.result as Text);
    expect(token).toBeDefined();
    expect(await stillMember(member)).toBe(true);

    const second = await rpc(admin.accessToken, "tools/call", { name: "remove_member", arguments: { email: memberEmail, confirmation: token } }, noForms);
    expect(textOf(second)).toContain(`Removed ${memberEmail}`);
    expect(await stillMember(member)).toBe(false);
  });

  it("refuses the token from an admin of another company, for other arguments, or a second time", async () => {
    const { admin, member, memberEmail } = await companyWithMember();
    const outsider = await connectNewUser();
    const token = confirmationToken((await rpc(admin.accessToken, "tools/call", removeCall(memberEmail), noForms)).result as Text);

    const fromOutsider = await rpc(outsider.accessToken, "tools/call", { name: "remove_member", arguments: { email: memberEmail, confirmation: token } }, noForms);
    expect(textOf(fromOutsider)).toContain("issued for a different request");
    const otherArgs = await rpc(admin.accessToken, "tools/call", { name: "remove_member", arguments: { email: "someone-else@example.com", confirmation: token } }, noForms);
    expect(textOf(otherArgs)).toContain("issued for a different request");
    expect(await stillMember(member)).toBe(true);

    const used = { name: "remove_member", arguments: { email: memberEmail, confirmation: token } };
    expect(textOf(await rpc(admin.accessToken, "tools/call", used, noForms))).toContain("Removed");
    expect(textOf(await rpc(admin.accessToken, "tools/call", used, noForms))).toContain("already been used");
  });

  it("refuses a token from a client that can show forms, and keeps the two kinds apart", async () => {
    const { admin, member, memberEmail } = await companyWithMember();
    const token = confirmationToken((await rpc(admin.accessToken, "tools/call", removeCall(memberEmail), noForms)).result as Text);
    const withForms = await rpc(admin.accessToken, "tools/call", { name: "remove_member", arguments: { email: memberEmail, confirmation: token } }, form);
    expect(textOf(withForms)).toContain("can show forms");

    // A form's requestState can't be used as a fallback token.
    const requestState = await ask(admin, memberEmail);
    const stateAsToken = await rpc(admin.accessToken, "tools/call", { name: "remove_member", arguments: { email: memberEmail, confirmation: requestState } }, noForms);
    expect(textOf(stateAsToken)).toContain("isn't one this server issued");
    expect(await stillMember(member)).toBe(true);
  });
});

describe("what the form asks, and what is bound", () => {
  it("asks for one plain text field only: never a password, token or payment detail", () => {
    expect(Object.keys(CONFIRM_FORM.shape)).toEqual(["typed"]);
    expect(CONFIRM_FORM.shape.typed.def.type).toBe("string");
  });

  it("binds the arguments by a digest that ignores key order and changes with any value", async () => {
    expect(await argumentsDigest({ a: 1, b: { c: "x", d: [1, 2] } })).toBe(await argumentsDigest({ b: { d: [1, 2], c: "x" }, a: 1 }));
    expect(await argumentsDigest({ email: "a@example.com" })).not.toBe(await argumentsDigest({ email: "b@example.com" }));
  });
});

describe("which tools ask", () => {
  const asks = async (token: string, name: string, args: Record<string, unknown>) =>
    (await rpc(token, "tools/call", { name, arguments: args }, form)).result?.resultType === "input_required";

  it("asks before clearing a draft, changing settings or the playbook, importing, or inviting an admin", async () => {
    const { accessToken } = await connectNewUser();
    expect(await asks(accessToken, "clear_draft", {})).toBe(true);
    expect(await asks(accessToken, "update_company_settings", { sales_threshold: 5000 })).toBe(true);
    expect(await asks(accessToken, "update_company_playbook", { monthly_target: 1000, product_terms: "", signoff_steps: [] })).toBe(true);
    expect(await asks(accessToken, "bulk_import_orders", { csv: "order_ref,order_date,customer,product,quantity\nA-1,2026-01-05,someone@example.com,Widget,2\n" })).toBe(true);
    expect(await asks(accessToken, "invite_member", { email: `new-${crypto.randomUUID()}@example.com`, role: "admin" })).toBe(true);
  });

  it("doesn't ask for things that replace nothing: inviting a member", async () => {
    const { accessToken } = await connectNewUser();
    expect(await asks(accessToken, "invite_member", { email: `new-${crypto.randomUUID()}@example.com`, role: "member" })).toBe(false);
  });
});
