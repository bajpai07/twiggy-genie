// Fallback secret scanner for staged files (used only when gitleaks is unavailable).
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";

const patterns = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /AKIA[0-9A-Z]{16}/,
  /sk-ant-[A-Za-z0-9_-]{20,}/,
  /sk-[A-Za-z0-9]{32,}/,
  /gh[pousr]_[A-Za-z0-9]{36,}/,
  /postgres(ql)?:\/\/[^:\s]+:[^@\s]+@[^\s]+/,
];

const files = execSync("git diff --cached --name-only --diff-filter=ACM", { encoding: "utf8" })
  .split("\n").filter((f) => f && !f.startsWith("data/") && f !== ".env.example");

let bad = false;
for (const f of files) {
  let text;
  try { text = readFileSync(f, "utf8"); } catch { continue; }
  for (const p of patterns) {
    if (p.test(text)) { console.error(`Possible secret in ${f} (${p})`); bad = true; }
  }
}
process.exit(bad ? 1 : 0);
