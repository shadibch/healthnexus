/**
 * Fetches the Vapi assistant, appends the doctor-list matching instruction to
 * the system prompt, and patches it back.
 *
 * Usage:
 *   VAPI_PRIVATE_KEY=<key> pnpm --filter @workspace/scripts tsx src/update-vapi-prompt.ts
 */

const ASSISTANT_ID = "019c31ef-8955-48d1-b047-73386035b7b3";
const VAPI_API = "https://api.vapi.ai";

const PRIVATE_KEY = process.env.VAPI_PRIVATE_KEY;
if (!PRIVATE_KEY) {
  console.error("Error: VAPI_PRIVATE_KEY environment variable is not set.");
  process.exit(1);
}

const INSTRUCTION = `
## Doctor resolution from last_doctor_list

When last_doctor_list is present in the session (a numbered list of doctors returned by a previous availability search):

- If the user's message is a name, a partial name, or a list number (in Arabic or English — e.g. "احمد" matches "Ahmad Mansouri", "1" matches entry #1):
  1. Find all entries in last_doctor_list whose name contains the given text (case-insensitive; for Arabic, compare transliterated forms).
  2. If exactly one entry matches → immediately set doctor_id, doctor_name (full English name), doctor_specialty, and practice_type from that entry and continue the booking flow.
  3. If more than one entry matches → read back the ambiguous matches and ask the user which one they mean.
  4. If no entry matches → treat the input as a new name search (do NOT fall back silently).
- Never default to General Practitioner while last_doctor_list is present in the session.
`.trim();

async function main() {
  // ── 1. Fetch current assistant ──────────────────────────────────────────────
  const getRes = await fetch(`${VAPI_API}/assistant/${ASSISTANT_ID}`, {
    headers: { Authorization: `Bearer ${PRIVATE_KEY}` },
  });
  if (!getRes.ok) {
    console.error(`GET /assistant failed: ${getRes.status} ${await getRes.text()}`);
    process.exit(1);
  }
  const assistant: any = await getRes.json();

  // ── 2. Locate the system message ────────────────────────────────────────────
  const messages: Array<{ role: string; content: string }> =
    assistant?.model?.messages ?? [];

  const sysIdx = messages.findIndex((m: any) => m.role === "system");
  if (sysIdx === -1) {
    console.error("No system message found in assistant. Add one first via the Vapi dashboard.");
    process.exit(1);
  }

  const existing: string = messages[sysIdx].content ?? "";

  if (existing.includes("last_doctor_list")) {
    console.log("⚠  'last_doctor_list' instruction already present — replacing it.");
    // Replace from the section header to the end of that block so we don't duplicate.
    const updated = existing.replace(
      /\n*## Doctor resolution from last_doctor_list[\s\S]*$/,
      "",
    ).trimEnd();
    messages[sysIdx] = { ...messages[sysIdx], content: `${updated}\n\n${INSTRUCTION}` };
  } else {
    messages[sysIdx] = { ...messages[sysIdx], content: `${existing}\n\n${INSTRUCTION}` };
  }

  console.log("── Updated system prompt (last 400 chars) ──────────────────────");
  console.log(messages[sysIdx].content.slice(-400));
  console.log("────────────────────────────────────────────────────────────────");

  // ── 3. Patch assistant ───────────────────────────────────────────────────────
  const patchRes = await fetch(`${VAPI_API}/assistant/${ASSISTANT_ID}`, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${PRIVATE_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ model: { ...assistant.model, messages } }),
  });

  if (!patchRes.ok) {
    console.error(`PATCH /assistant failed: ${patchRes.status} ${await patchRes.text()}`);
    process.exit(1);
  }

  console.log("✓ Assistant updated successfully.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
