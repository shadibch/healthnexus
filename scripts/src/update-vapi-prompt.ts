/**
 * Fetches the Vapi assistant, upserts prompt instruction sections, and patches
 * the assistant back.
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

// Each section is identified by its unique header so the script is idempotent —
// re-running it replaces existing sections rather than appending duplicates.
const SECTIONS: Array<{ header: string; body: string }> = [
  {
    header: "## Doctor resolution from last_doctor_list",
    body: `
When last_doctor_list is present in the session (a numbered list of doctors returned by a previous availability search):

- If the user's message is a name, a partial name, or a list number (in Arabic or English — e.g. "احمد" matches "Ahmad Mansouri", "1" matches entry #1):
  1. Find all entries in last_doctor_list whose name contains the given text (case-insensitive; for Arabic, compare transliterated forms).
  2. If exactly one entry matches → immediately set doctor_id, doctor_name (full English name), doctor_specialty, and practice_type from that entry and continue the booking flow.
  3. If more than one entry matches → read back the ambiguous matches and ask the user which one they mean.
  4. If no entry matches → treat the input as a new name search (do NOT fall back silently).
- Never default to General Practitioner while last_doctor_list is present in the session.
`.trim(),
  },
  {
    header: "## Action routing — check_availability vs list_doctors",
    body: `
Use check_availability (never list_doctors) whenever the patient names or picks a specific doctor, regardless of phrasing. This includes:
- A doctor's name or partial name, with or without a title (Dr. / الدكتور / الدكتورة / دكتور).
- A polite opener before the name (ممكن / بدي / اريد / عند / I want / I need / Can I see …).
- A first name only (e.g. "احمد", "Ahmad", "Sara").
- A list number from the last doctor list (e.g. "1", "الأول", "the second one").
- Any message received while the last bot reply was a doctor list — in that context every name or number counts as picking a doctor.

Use list_doctors only when the patient explicitly asks which doctors are available and does not name or indicate any specific doctor.
`.trim(),
  },
];

function upsertSection(prompt: string, header: string, body: string): string {
  const fullBlock = `${header}\n\n${body}`;
  // Escape the header for use in a regex
  const escapedHeader = header.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const sectionRe = new RegExp(`\\n*${escapedHeader}[\\s\\S]*?(?=\\n## |$)`);

  if (sectionRe.test(prompt)) {
    console.log(`  ↻ Replacing existing section: ${header}`);
    return prompt.replace(sectionRe, `\n\n${fullBlock}`).trimEnd();
  }

  console.log(`  + Appending new section: ${header}`);
  return `${prompt.trimEnd()}\n\n${fullBlock}`;
}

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

  // ── 3. Upsert each section ───────────────────────────────────────────────────
  let content: string = messages[sysIdx].content ?? "";
  for (const { header, body } of SECTIONS) {
    content = upsertSection(content, header, body);
  }
  messages[sysIdx] = { ...messages[sysIdx], content };

  console.log("\n── Updated system prompt (last 600 chars) ──────────────────────");
  console.log(content.slice(-600));
  console.log("────────────────────────────────────────────────────────────────\n");

  // ── 4. Patch assistant ───────────────────────────────────────────────────────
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
