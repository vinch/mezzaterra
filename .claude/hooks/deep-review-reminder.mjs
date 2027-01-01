#!/usr/bin/env node
// Reminder when a session starts: once enough PRs have landed since the last
// deep review (.claude/skills/deep-review), it says it is time to run one.
// Local git only, no network, never blocks a session: on an error, it says
// nothing.
//
//   node .claude/hooks/deep-review-reminder.mjs            hook mode: once a day, JSON for Claude Code
//   node .claude/hooks/deep-review-reminder.mjs --status   one line, even below the thresholds
//   node .claude/hooks/deep-review-reminder.mjs --due      one line, exit code 0 if it is due, 1 otherwise, 2 on an error
//
// The last review is the most recent `deep-review/<YYYY-MM-DD>` tag, set by
// the skill on the `origin/main` commit where the reviewed range ended. Before
// the first one: the first commit of the repository, so that the first review
// reads everything. The model is in the repo `vinch/toolbox`: keep them alike.

import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const PR_THRESHOLD = 50;
export const DAY_THRESHOLD = 14;
// The 14 days alone are not enough: a quiet fortnight has nothing new to review.
export const DAY_MIN_PRS = 5;
/** A PR merged as one commit (squash): `Title (#737)`. */
const SQUASH = /\(#(\d+)\)$/;
/** A PR merged with a merge commit. */
const MERGE = /^Merge pull request #(\d+) from /;

const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

/** The `main` line since `from`: one commit per merged PR. */
export const prLogArgs = (from) => ["log", `${from}..origin/main`, "--first-parent", "--format=%s"];

/** The number of PRs merged into `main`, from its commit subjects, each counted once. */
export function mergedPrs(subjects) {
  const prs = new Set();
  for (const raw of subjects) {
    const line = raw.trim();
    const pr = MERGE.exec(line)?.[1] ?? SQUASH.exec(line)?.[1];
    if (pr) prs.add(pr);
  }
  return prs.size;
}

/** Past 50 PRs, or 14 days with at least 5 PRs, since the last review. */
export function isDue({ prs, days }) {
  return prs >= PR_THRESHOLD || (days >= DAY_THRESHOLD && prs >= DAY_MIN_PRS);
}

/** The reminder line, or null below both thresholds (unless `force`). */
export function reminderLine({ prs, days }, force = false) {
  const due = isDue({ prs, days });
  if (!due && !force) return null;
  const count = `${prs} PR fusionnée${prs > 1 ? "s" : ""} dans main en ${days} jour${days > 1 ? "s" : ""}`;
  return due
    ? `Doucement, cow-boy : ${count} depuis la dernière deep review. Beaucoup de code que personne n'a relu deux fois. C'est l'heure de /deep-review.`
    : `Deep review : ${count} depuis la dernière. Pas encore l'heure.`;
}

function measure() {
  const tags = git("tag", "-l", "deep-review/*", "--sort=-creatordate").split("\n").filter(Boolean);
  const from = tags[0] ?? git("rev-list", "--max-parents=0", "origin/main").split("\n")[0];
  const subjects = git(...prLogArgs(from)).split("\n");
  const fromTime = Number(git("log", "-1", "--format=%ct", from)) * 1000;
  return { prs: mergedPrs(subjects), days: Math.floor((Date.now() - fromTime) / 86_400_000) };
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes("--due")) {
    const measured = measure();
    console.log(reminderLine(measured, true));
    process.exitCode = isDue(measured) ? 0 : 1;
    return;
  }
  if (args.includes("--status")) return console.log(reminderLine(measure(), true));
  if (process.env.CI) return;

  const line = reminderLine(measure());
  if (!line) return;

  // Once a day, for all the repo's workspaces.
  const stamp = join(git("rev-parse", "--path-format=absolute", "--git-common-dir"), "deep-review-reminder");
  const today = new Date().toISOString().slice(0, 10);
  try {
    if (readFileSync(stamp, "utf8").trim() === today) return;
  } catch {}
  writeFileSync(stamp, today);

  console.log(
    JSON.stringify({
      systemMessage: line,
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext: `${line} Dis-le en une ligne à la fin de ta première réponse, puis ne le répète plus.`,
      },
    }),
  );
}

// The path as it was typed may go through a link, or hold a space.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    main();
  } catch (error) {
    // A reminder never breaks a session; but --due must not read an error as "not due".
    if (process.argv.includes("--due")) {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 2;
    }
  }
}
