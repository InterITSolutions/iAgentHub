import fs from 'node:fs';
import path from 'node:path';
import type { SecretFinding } from '../shared/types';

const SECRET_NAMES: [RegExp, string][] = [
  [/(^|\/)\.env(\.|$)/i, 'Environment file, usually holds passwords and keys'],
  [/\.(pem|key|p12|pfx|keystore|jks)$/i, 'Key or certificate file'],
  [/(^|\/)id_(rsa|ed25519|ecdsa|dsa)$/i, 'SSH private key'],
  [/(^|\/)(credentials|secrets?|service-account)[^/]*\.json$/i, 'Credentials file'],
  [/\.(sqlite3?|db|mdb|accdb|bak|dump)$/i, 'Database or backup file, may hold real data'],
];

const SECRET_TEXT: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'Contains a private key'],
  [/AKIA[0-9A-Z]{16}/, 'Contains an AWS access key'],
  [/\bsk-(ant-|proj-|live_)?[A-Za-z0-9_-]{20,}/, 'Contains an API key (sk-…)'],
  [/\b(ghp|gho|github_pat)_[A-Za-z0-9_]{30,}/, 'Contains a GitHub token'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, 'Contains a Slack token'],
  [/(postgres|mysql|mongodb(\+srv)?):\/\/[^:\s'"]+:[^@\s'"]+@/i, 'Contains a database address with a password'],
  [/\b(password|passwd|secret|api[_-]?key|access[_-]?token)\b\s*[:=]\s*['"][^'"\s]{6,}['"]/i, 'Looks like a password or key written in the code'],
];

/** Which of these files look like they hold secrets or private data. */
export function secretsIn(cwd: string, files: string[]): SecretFinding[] {
  const found: SecretFinding[] = [];
  for (const f of files.slice(0, 5000)) {
    const byName = SECRET_NAMES.find(([re]) => re.test(f));
    if (byName && !/\.(example|sample|template)$/i.test(f)) {
      found.push({ file: f, reason: byName[1] });
      continue;
    }
    try {
      const full = path.join(cwd, f);
      const st = fs.statSync(full);
      if (!st.isFile() || st.size > 1024 * 1024) continue;
      const text = fs.readFileSync(full, 'utf8');
      if (text.includes('\0')) continue;
      const hit = SECRET_TEXT.find(([re]) => re.test(text));
      if (hit) found.push({ file: f, reason: hit[1] });
    } catch {
      /* unreadable file */
    }
    if (found.length >= 50) break;
  }
  return found;
}
