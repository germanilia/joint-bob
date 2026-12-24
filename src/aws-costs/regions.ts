// A usage type on the bill starts with a code for its region ("EUC1-BoxUsage:t3.micro"). us-east-1 often has none.
// https://docs.aws.amazon.com/global-infrastructure/latest/regions/aws-region-billing-codes.html
import { z } from "zod";

export const regionSchema = z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d$/, "Use a region name such as eu-central-1");

const REGION_OF_CODE: Record<string, string> = {
  USE1: "us-east-1", USE2: "us-east-2", USW1: "us-west-1", USW2: "us-west-2", CAN1: "ca-central-1", CAN2: "ca-west-1", MXC1: "mx-central-1", SAE1: "sa-east-1",
  EU: "eu-west-1", EUW1: "eu-west-1", EUW2: "eu-west-2", EUW3: "eu-west-3", EUC1: "eu-central-1", EUC2: "eu-central-2", EUN1: "eu-north-1", EUS1: "eu-south-1", EUS2: "eu-south-2",
  AFS1: "af-south-1", ILC1: "il-central-1", MEC1: "me-central-1", MES1: "me-south-1",
  APE1: "ap-east-1", APE2: "ap-east-2", APN1: "ap-northeast-1", APN2: "ap-northeast-2", APN3: "ap-northeast-3", APS1: "ap-southeast-1", APS2: "ap-southeast-2", APS3: "ap-south-1",
  APS4: "ap-southeast-3", APS5: "ap-south-2", APS6: "ap-southeast-4", APS7: "ap-southeast-5", APS8: "ap-southeast-6", APS9: "ap-southeast-7",
};

/** The region and the plain usage type of a usage type on the bill. */
export function splitUsageType(billed: string): { region: string; usage: string } {
  const [, code, usage] = /^([A-Z]{2,3}\d?)-(.+)$/.exec(billed) ?? [];
  return code && REGION_OF_CODE[code] ? { region: REGION_OF_CODE[code], usage } : { region: "us-east-1", usage: billed };
}

/** How the bill may write a usage type of a region: the other way round. */
export function billedUsageTypes(region: string, usage: string): string[] {
  const codes = Object.keys(REGION_OF_CODE).filter((code) => REGION_OF_CODE[code] === region);
  return [...(region === "us-east-1" ? [usage] : []), ...codes.map((code) => `${code}-${usage}`)];
}
