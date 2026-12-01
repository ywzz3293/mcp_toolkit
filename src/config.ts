import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

export interface Config {
  githubToken?: string;
}

export function loadConfig(envPath = fileURLToPath(new URL("../.env", import.meta.url))): Config {
  const githubToken = process.env.GITHUB_TOKEN ||
    (existsSync(envPath) ? parseEnv(readFileSync(envPath, "utf8")).GITHUB_TOKEN : undefined);
  return { githubToken };
}
