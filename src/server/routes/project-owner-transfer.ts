import type { NextFunction, Request, Response } from "express";
import { z, ZodError } from "zod";
import { actingAccount } from "../../account-context.js";
import { ClusterV2HttpError } from "../../cluster-v2-errors.js";
import { actorOwns } from "../../ownership.js";
import { OwnerTransferError } from "../../project-owner-transfer.js";
import { canonicalProjectId, getProject } from "../../store.js";
import { sendError } from "../http-auth.js";
import { receiveOwnerTransfer, ownerTransferTargets, transferProjectOwner } from "../project-owner-transfer.js";
import { app } from "../state.js";

const uuid = z.string().uuid().regex(/^[0-9a-f-]+$/);
const transferSchema = z.object({ toNodeId: uuid, transferId: uuid }).strict();

function handle(action: (request: Request, response: Response) => Promise<void>) {
  return (request: Request, response: Response, next: NextFunction): void => {
    void action(request, response).catch((error: unknown) => {
      if (error instanceof ZodError) { sendError(response, 400, error.issues[0].message); return; }
      if (error instanceof OwnerTransferError || error instanceof ClusterV2HttpError) { sendError(response, error.statusCode, error.message); return; }
      next(error);
    });
  };
}

/** The project as the person here may hand it over: their own, on this node. */
async function ownedProject(request: Request, response: Response): Promise<string> {
  if (!response.locals.authSession) throw new ClusterV2HttpError(401, "Unauthorized");
  const account = actingAccount();
  if (account?.isRemoteLogin) throw new ClusterV2HttpError(404, "Not found");
  const id = await canonicalProjectId(request.params.projectId);
  if (!id || !await getProject(id)) throw new ClusterV2HttpError(404, "Project not found");
  if (account && !actorOwns("project", id, account)) throw new ClusterV2HttpError(403, "Only the project's owner can hand it over");
  return id;
}

app.get("/api/projects/:projectId/owner-transfer/targets", handle(async (request, response) => {
  response.json({ targets: await ownerTransferTargets(await ownedProject(request, response)) });
}));

app.post("/api/projects/:projectId/owner-transfer", handle(async (request, response) => {
  const payload = transferSchema.parse(request.body);
  const id = await ownedProject(request, response);
  response.json(await transferProjectOwner(id, payload.toNodeId, payload.transferId));
}));

app.post("/api/cluster/v2/project-owner-transfer", handle(async (request, response) => {
  if (response.locals.machineProtocol !== 2 || typeof response.locals.machineNodeId !== "string") throw new ClusterV2HttpError(401, "Unauthorized");
  await receiveOwnerTransfer(response.locals.machineNodeId, request.body);
  response.json({ ok: true });
}));
