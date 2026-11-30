import { z } from "zod";
import { getClusterNode } from "./cluster.js";
import { listSharingMemberships } from "./cluster-sharing-policy.js";
import { clusterV2Database } from "./cluster-v2-store.js";
import { learningRoutingView } from "./learning-routing.js";
import { listProjects } from "./store.js";
import { addGeneralLesson, changeGeneralLesson, generalLessons, learningContributes, lessonInput, lessonText, setLearningContribution } from "./learning.js";

const usage = "joint-bob learning <status|enable|disable|list|add|edit|remove|routing> [cluster-id]\nList without a cluster shows all general lessons. Add, edit and remove read JSON on stdin; omit cluster-id for local-only changes.";

async function input(): Promise<unknown> {
  if (process.stdin.isTTY) throw new Error("Pass lesson JSON on stdin");
  let body = "";
  for await (const chunk of process.stdin) {
    body += chunk;
    if (body.length > 8_192) throw new Error("Lesson JSON is too large");
  }
  return JSON.parse(body);
}

/** Runs as the OS account that can already administer the installed node's data directory. */
export async function runLearningCli([command, rawCluster, ...rest]: string[]): Promise<unknown> {
  if (!command || ["--help", "-h"].includes(command)) return usage;
  if (rest.length) throw new Error(usage);
  if (["enable", "disable", "status"].includes(command)) {
    if (rawCluster) throw new Error(usage);
    await clusterV2Database();
    if (command !== "status") setLearningContribution(command === "enable");
    return { contributes: learningContributes() };
  }
  if (!["list", "add", "edit", "remove", "routing"].includes(command)) throw new Error(usage);
  const clusterId = rawCluster ? z.string().uuid().parse(rawCluster) : null;
  const db = await clusterV2Database();
  const node = await getClusterNode();
  const clusters = listSharingMemberships(db, node.id).map(({ clusterId }) => clusterId);
  if (clusterId && !clusters.includes(clusterId)) throw new Error("This node does not belong to that cluster");
  if (command === "routing") return learningRoutingView((await listProjects()).filter((project) => !clusterId || project.clusterIds?.includes(clusterId)).map(({ id }) => id));
  if (command === "list") return generalLessons(clusterId ? [clusterId] : [null, ...clusters]).filter(({ deleted }) => !deleted);
  const body = await input();
  if (command === "add") return addGeneralLesson(node.id, clusterId, lessonInput.parse(body));
  const key = z.object({ id: z.string().uuid(), updatedAt: z.string().datetime() }).strict();
  const target = (command === "edit" ? key.extend({ text: lessonText }) : key).parse(body);
  return changeGeneralLesson(node.id, clusterId, target.id, target.updatedAt, "text" in target ? target.text as string : null);
}
