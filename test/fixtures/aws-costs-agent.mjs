// Stands in for the AI of the AWS costs: it gets the same instructions and numbers and answers in the forms they ask for.
// Words with "please fail" in them make it fail, the way a model that is not available does; "take your time" makes it slow.
const usd = (value) => `$${value.toFixed(2)}`;

function analysis({ month, anomalies, suspicions, now_usd_per_hour: live, dismissedFindings: dismissed }, instructions) {
  const { idle = [], services = [], total = 0 } = live ?? {}, spare = idle.reduce((sum, item) => sum + (item.monthly ?? 0), 0);
  const questions = JSON.parse(/Questions: (\[.*\])$/m.exec(instructions)?.[1] ?? "[]");
  return {
    headline: `The month is heading for ${usd(month.total)}. The GPU machine started today is the largest change.`,
    summary: `The account costs ${usd(total)} an hour now, ${services[0] ? `most of it for ${services[0].service}` : "with nothing running"}. A Glue job ran away for one day last week and was back to normal the day after. The sandbox account has been using a region that nobody used before.${dismissed.map(({ title }) => ` Not again: ${title}.`).join("")}`,
    findings: [
      ...(suspicions.length ? [{ title: "Somebody seems to use Noam's session", detail: "From an unknown address they read five secrets, made a user and opened SSH to the internet.", severity: "critical", at: "2026-01-02", action: "End Noam's sessions and change the five secrets." }] : []),
      { title: "training-gpu runs since this morning", detail: "A g5.2xlarge in eu-central-1, started by engineer / dana. It is not on the bill yet; at its public price it costs $1.52 an hour.", severity: "serious", service: services[0]?.service ?? null, monthlyUsd: 1106.68, action: "Ask Dana whether the training is finished, and stop the machine when it is." },
      { title: `${idle.length} things look unused`, detail: idle.slice(0, 3).map((item) => `${item.name}: ${item.idle}`).join(". "), severity: "warning", monthlyUsd: spare, action: "Take a snapshot of migration-2025 and delete the volume." },
      { title: "Bedrock grows about 9% a month", detail: "It follows the weekdays, so it is use by people and not a job that runs away.", severity: "info", monthlyUsd: null, action: null },
      { title: "The database is the right size", detail: "Its cost has not moved in the last 30 days.", severity: "good" },
    ],
    anomalies: anomalies.map(({ id, service, region }) => ({ id, explanation: `${service || region}: explained by the stand-in.` })),
    suspicions: suspicions.map(({ id, kind }) => ({ id, explanation: `${kind}: explained by the stand-in.` })),
    rules: questions.map(({ id }) => ({ id, met: true, reason: "The stand-in always says yes." })),
  };
}

/** The alert in the instructions, changed by words such as "not for the ci-runner", "from 5 dollars" and "switch it off". */
function changed(instructions, words) {
  const rule = JSON.parse(/The alert as it is now: (.*)$/m.exec(instructions)[1]), out = /not for (?:the )?([\w-]+)/i.exec(words)?.[1], least = Number(/from (\d+) dollars/i.exec(words)?.[1]), amount = { spike: "usdPerHour", anomaly: "minUsd", resource: "minUsdPerHour", spend: "usd" }[rule.condition.kind];
  return { ...rule, enabled: rule.enabled && !/switch it off/i.test(words), condition: { ...rule.condition, ...(out ? { except: [...rule.condition.except ?? [], out] } : {}), ...(least && amount ? { [amount]: least } : {}) } };
}

export default async function agent({ instructions, material }) {
  if (`${instructions}${material.words ?? ""}`.includes("please fail")) throw new Error("The model is not available");
  if (instructions.includes("take your time")) await new Promise((resolve) => setTimeout(resolve, 700));
  if (instructions.includes("exact form of a schedule")) return `Sure:\n\`\`\`json\n${JSON.stringify({ schedule: { frequency: "minutely", intervalMinutes: 10, hour: 0, minute: 0, weekday: 0, timezone: "Asia/Jerusalem", days: [0, 1, 2, 3, 4], quietStart: "22:00", quietEnd: "07:00" } })}\n\`\`\``;
  if (instructions.startsWith("Change a cost alert")) return JSON.stringify(changed(instructions, material.words));
  if (instructions.includes("exact form of a cost alert")) return JSON.stringify({ name: "EC2 over $50 a day", condition: { kind: "spend", period: "day", usd: 50, service: "Elastic Compute Cloud" }, repeatHours: null });
  if (instructions.startsWith("Answer a question")) return `The month is heading for ${usd(material.month.total)}.\n\nMost of what runs now is ${material.now_usd_per_hour?.services[0]?.service ?? "nothing"}.`;
  return JSON.stringify(analysis(material, instructions));
}
