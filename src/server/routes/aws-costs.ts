// The Control panel of projects (docs/aws-costs.md): one address for every command of the page, the same for another machine,
// and what a browser opens by itself: a report as a page or as a table.
import type { NextFunction, Request, Response } from "express";
import { z } from "zod";
import type { AuthSession } from "../../auth.js";
import { reportCsv, reportHtml } from "../../aws-costs/report-page.js";
import type { Report } from "../../aws-costs/report.js";
import { newResourceOwner } from "../../ownership.js";
import { isNodeAdmin } from "../admin.js";
import { costCommandSchema, type Caller, type CostCommand } from "../aws-cost-commands.js";
import { ALERTS, AwsCostError, COMMANDS, PROJECTS } from "../aws-cost-link.js";
import { costMachines, dispatchCostCommand, followedProjectsEverywhere, followedProjectsFor, receiveCostAlert, receiveCostCommand } from "../aws-cost-peers.js";
import { sendError } from "../http-auth.js";
import { app } from "../state.js";
import { dashboardRoute } from "./dashboards.js";

/** The machine that hosts the costs. */
const host = z.object({ nodeId: z.string().uuid().optional(), via: z.string().uuid().optional() });
const inProject = host.extend({ projectId: z.string().min(1).max(200) });
/** Everyone who can open a project sees its costs and works on them, also people who are at home on another machine. */
function callerOf(session: AuthSession): Caller {
  const admin = isNodeAdmin(session);
  return { accountId: newResourceOwner() ?? null, admin, leads: admin, write: true, nodeId: null };
}

app.post("/api/aws-costs", dashboardRoute(async (request, _response, session) =>
  await dispatchCostCommand(host.parse(request.query), costCommandSchema.parse(request.body), callerOf(session)) ?? null));

const PAGE_READS = new Set<CostCommand["action"]>(["board", "breakdown", "activity", "options"]);
const inQuery = z.string().transform((text, context): unknown => {
  try { return JSON.parse(text); } catch { context.addIssue({ code: "custom", message: "The command is not JSON" }); return z.NEVER; }
}).pipe(costCommandSchema).refine(({ action }) => PAGE_READS.has(action), "This changes something, so it cannot be asked with GET");

/** What the page only reads. As a GET the app asks it again by itself after a lost connection, and takes it for no change of the person's. */
app.get("/api/aws-costs", dashboardRoute(async (request, _response, session) => {
  const { command, ...at } = host.extend({ command: inQuery }).parse(request.query);
  return await dispatchCostCommand(at, command, callerOf(session)) ?? null;
}));

app.get("/api/aws-costs/machines", dashboardRoute(async (request, _response, session) => ({ machines: await costMachines(inProject.parse(request.query).projectId, callerOf(session)) })));

/** The projects whose costs are followed, on this machine or another one. */
app.get("/api/aws-costs/projects", dashboardRoute(async () => followedProjectsEverywhere()));

const fileName = ({ name, from, to }: Report, extension: string): string => `${name.normalize("NFKD").replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "") || "aws-costs"}-${from}-${to}.${extension}`;

/** A report has no scripts and loads nothing, and its page is not allowed to. */
const REPORT_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

app.get("/api/aws-costs/reports/:id", dashboardRoute(async (request, response, session) => {
  const { projectId, format, download, ...at } = inProject.extend({ format: z.enum(["html", "csv"]), download: z.literal("1").optional() }).parse(request.query);
  const report = await dispatchCostCommand(at, costCommandSchema.parse({ action: "report", projectId, id: request.params.id }), callerOf(session)) as Report;
  if (download) response.attachment(fileName(report, format));
  if (format === "html") response.setHeader("Content-Security-Policy", REPORT_POLICY);
  response.type(format).send(format === "html" ? reportHtml(report) : `\uFEFF${reportCsv(report)}`);
}));

/** The machine that signed a request. */
function signer(response: Response): string {
  if (response.locals.machineProtocol !== 2) throw new AwsCostError(403, "Only another machine can use this address");
  return response.locals.machineNodeId as string;
}
app.post(COMMANDS, dashboardRoute(async (request, response) => await receiveCostCommand(signer(response), request.body) ?? null));
app.post(ALERTS, dashboardRoute(async (request, response) => receiveCostAlert(signer(response), request.body)));
/** Up to 2.431 a machine did not ask for `everywhere`, and would take a host it cannot reach for the one that answers. */
app.post(PROJECTS, dashboardRoute(async (request, response) => followedProjectsFor(signer(response), z.object({ everywhere: z.boolean().default(false) }).parse(request.body).everywhere)));

/** The app's own handler keeps the status of a refusal but makes everything from 500 a failure of this machine. Another machine or the AI that did not answer is not one. */
app.use(["/api/aws-costs", COMMANDS], (error: unknown, _request: Request, response: Response, next: NextFunction) => {
  if (error instanceof AwsCostError && error.status >= 500) sendError(response, error.status, error.message);
  else next(error);
});
