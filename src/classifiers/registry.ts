import type { DifficultyClassifier } from "./contract.js";
import { layaClassifier } from "./laya.js";
import { openaiDecisionsClassifier } from "./openai-decisions.js";
import { typesafeClassifier } from "./typesafe.js";

const classifiers: DifficultyClassifier[] = [typesafeClassifier, layaClassifier, openaiDecisionsClassifier];

export function listDifficultyClassifiers(): DifficultyClassifier[] {
  return [...classifiers];
}

export function getDifficultyClassifier(id: string): DifficultyClassifier | undefined {
  return classifiers.find((classifier) => classifier.id === id);
}
