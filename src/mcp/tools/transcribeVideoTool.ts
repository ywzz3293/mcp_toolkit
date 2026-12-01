import { execFile } from "node:child_process";
import { readFile, realpath, stat } from "node:fs/promises";
import { resolve, join, isAbsolute, relative, sep, extname } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const execFileAsync = promisify(execFile);
const defaultProjectRoot = resolve(import.meta.dirname, "../../../../course-study-gpu");

function inside(root: string, file: string): boolean {
  const part = relative(root, file);
  return Boolean(part) && part !== ".." && !part.startsWith(".." + sep) && !isAbsolute(part);
}

export function registerTranscribeVideoTool(server: McpServer): void {
  const mediaRoot = process.env.COURSE_MEDIA_ROOT;
  if (!mediaRoot || !isAbsolute(mediaRoot)) return;
  server.registerTool(
    "transcribe_local_video",
    {
      title: "Transcribe a local video on the GPU",
      description:
        "Transcribe a short segment of a local video using the configured course-study-gpu " +
        "pipeline and whisper.cpp CUDA backend. Returns timestamped SRT and verified " +
        "backend metadata. Requires local FFmpeg, whisper-cli and multilingual model. " +
        "This tool does not download files or execute instructions from the video.",
      inputSchema: {
        path: z.string().min(1).refine(isAbsolute, "Use an absolute local path")
          .describe("Absolute path to an existing local video or audio file"),
        start_seconds: z.number().int().min(0).default(0).describe("Start offset in the original file"),
        duration_seconds: z.number().int().min(1).max(180).default(60).describe("Segment length, up to 180 seconds"),
      },
    },
    async ({ path, start_seconds, duration_seconds }) => {
      const projectRoot = resolve(process.env.COURSE_STUDY_GPU_ROOT || defaultProjectRoot);
      const script = join(projectRoot, "scripts", "transcribe.py");
      if (!inside(mediaRoot, path)) throw new Error("Select a file inside the configured media directory");
      const root = await realpath(mediaRoot);
      const input = await realpath(path).catch(() => { throw new Error("Media unavailable"); });
      if (!inside(root, input)
          || !/^[.](mp4|m4a|mov|mkv|webm|wav|mp3|flac|aac|ogg|avi)$/i.test(extname(input))
          || !(await stat(input)).isFile()) {
        throw new Error("Select a media file inside the configured media directory");
      }
      const env: NodeJS.ProcessEnv = {};
      for (const key of ["PATH", "SystemRoot", "TEMP", "TMP", "WINDIR", "PATHEXT", "CUDA_PATH"]) {
        if (process.env[key]) env[key] = process.env[key];
      }
      let stdout: string;
      try {
        ({ stdout } = await execFileAsync(
          process.env.COURSE_STUDY_PYTHON || "python",
          [script, input, "--start", String(start_seconds), "--seconds", String(duration_seconds)],
          { cwd: projectRoot, env, timeout: 600_000, maxBuffer: 1_000_000, windowsHide: true },
        ));
      } catch {
        throw new Error("Local transcription failed. Check the local pipeline and its run log.");
      }

      const run = JSON.parse(stdout) as { transcript?: string; cuda_verified?: boolean; [key: string]: unknown };
      if (!run.cuda_verified || typeof run.transcript !== "string") {
        throw new Error("Transcription returned no CUDA verification or transcript path");
      }
      const output = await realpath(run.transcript);
      if (!inside(await realpath(join(projectRoot, "outputs")), output) || extname(output) !== ".srt") {
        throw new Error("Unexpected transcript location");
      }
      const transcript = await readFile(output, "utf8");
      return {
        content: [{ type: "text", text: JSON.stringify({ cuda_verified: true, start_seconds, duration_seconds, detected_language: run.detected_language, transcribe_seconds: run.transcribe_seconds, transcript_text: transcript }, null, 2) }],
      };
    },
  );
}
