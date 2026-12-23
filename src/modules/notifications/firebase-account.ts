import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { dirname, join, resolve } from 'path';

const PROJECT_ID = 'air-rental-7d00c';
const FILE_PATTERN = /firebase-adminsdk.*\.json$/i;

export type FirebaseServiceAccount = {
  type?: string;
  project_id?: string;
  projectId?: string;
  private_key?: string;
  privateKey?: string;
  client_email?: string;
  clientEmail?: string;
};

function readAccount(filePath: string): FirebaseServiceAccount | null {
  try {
    const account = JSON.parse(readFileSync(filePath, 'utf8')) as FirebaseServiceAccount;
    if (account?.type !== 'service_account') return null;
    if (account.project_id && account.project_id !== PROJECT_ID) return null;
    if (!account.privateKey && !account.private_key) return null;
    if (!account.clientEmail && !account.client_email) return null;
    return account;
  } catch {
    return null;
  }
}

function searchDirs(): string[] {
  const dirs = new Set<string>();
  const cwd = process.cwd();
  dirs.add(cwd);
  dirs.add(resolve(cwd, '..'));
  dirs.add(resolve(cwd, 'secrets'));
  dirs.add(resolve(cwd, '..', 'secrets'));

  let current = __dirname;
  for (let i = 0; i < 6; i += 1) {
    dirs.add(current);
    dirs.add(resolve(current, 'secrets'));
    current = dirname(current);
  }
  return [...dirs];
}

export function loadFirebaseServiceAccount(): FirebaseServiceAccount | null {
  const configured = process.env.FIREBASE_SERVICE_ACCOUNT_PATH?.trim();
  if (configured && existsSync(configured)) {
    const account = readAccount(configured);
    if (account) return account;
  }

  for (const dir of searchDirs()) {
    if (!existsSync(dir)) continue;
    try {
      if (!statSync(dir).isDirectory()) continue;
    } catch {
      continue;
    }

    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }

    for (const name of names) {
      if (!FILE_PATTERN.test(name)) continue;
      const account = readAccount(join(dir, name));
      if (account) return account;
    }
  }

  return null;
}
