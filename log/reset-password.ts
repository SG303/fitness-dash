/**
 * Server-side password reset CLI:
 *   docker compose exec log node log/reset-password.ts [--username <name>]
 *
 * Updates the password hash with scrypt and revokes all active sessions for
 * that user in a single BEGIN IMMEDIATE transaction. Never logs the password.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stdin, stdout } from 'node:process';
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, hashPassword } from './auth.ts';
import { openAuthDb } from './db.ts';

function parseArgs(argv: string[]): { username: string | null } {
  let username: string | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--username' && argv[i + 1]) {
      username = argv[i + 1].trim();
      i += 1;
    }
  }
  return { username };
}

function readHidden(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    stdout.write(prompt);
    if (!stdin.isTTY) {
      reject(new Error('stdin is not a TTY; pass password via stdin or NEW_PASSWORD'));
      return;
    }
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    let value = '';
    const onData = (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      for (const ch of text) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(Boolean(wasRaw));
          stdin.pause();
          stdin.off('data', onData);
          stdout.write('\n');
          resolve(value);
          return;
        }
        if (ch === '\u0003') {
          stdin.setRawMode(Boolean(wasRaw));
          stdin.pause();
          stdin.off('data', onData);
          stdout.write('\n');
          reject(new Error('cancelled'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          value = value.slice(0, -1);
        } else {
          value += ch;
        }
      }
    };
    stdin.on('data', onData);
  });
}

async function readPassword(): Promise<string> {
  const fromEnv = process.env.NEW_PASSWORD;
  if (typeof fromEnv === 'string' && fromEnv.length > 0) return fromEnv;
  if (!stdin.isTTY) {
    return readFileSync(0, 'utf8').replace(/\r?\n$/, '');
  }
  const first = await readHidden('New password: ');
  const second = await readHidden('Repeat new password: ');
  if (first !== second) throw new Error('Passwords do not match.');
  return first;
}

export async function runResetPassword(options: {
  dataDir: string;
  backupDir: string;
  username: string | null;
  newPassword: string;
}): Promise<{ username: string; revokedSessions: number }> {
  if (options.newPassword.length < MIN_PASSWORD_LENGTH || options.newPassword.length > MAX_PASSWORD_LENGTH) {
    throw new Error(`Password must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters.`);
  }
  const dbPath = join(options.dataDir, 'auth.db');
  const authDb = openAuthDb(dbPath, { backupDir: options.backupDir });
  try {
    const users = authDb.listUsers();
    if (users.length === 0) throw new Error('No user account exists yet. Use the initial setup first.');
    const target = options.username
      ? authDb.findUserByUsername(options.username)
      : users.length === 1
        ? authDb.findUserById(users[0].id)
        : null;
    if (!target) {
      throw new Error(
        options.username
          ? `User "${options.username}" not found.`
          : 'Multiple accounts exist; pass --username <name>.',
      );
    }
    const hash = await hashPassword(options.newPassword);
    const revokedSessions = authDb.resetPasswordAndRevokeAll(target.id, hash);
    return { username: target.username, revokedSessions };
  } finally {
    authDb.close();
  }
}

const isEntry = import.meta.url === `file://${process.argv[1]}`;
if (isEntry) {
  const dataDir = process.env.DATA_DIR ?? '/data';
  const backupDir = process.env.BACKUP_DIR?.trim() || join(dataDir, 'backups');
  const { username } = parseArgs(process.argv.slice(2));
  try {
    const newPassword = await readPassword();
    const res = await runResetPassword({ dataDir, backupDir, username, newPassword });
    console.log(`Password updated for "${res.username}". Revoked ${res.revokedSessions} active session(s).`);
  } catch (e) {
    console.error(`Error: ${(e as Error).message}`);
    process.exit(1);
  }
}
