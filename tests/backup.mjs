// Automatic backups (bin/backup.php): encrypted file + patient files, copied to each place,
// opened again only with the recovery password, and really restorable into an empty database.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, openSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signIn, get, check, equal, report, sql } from './lib/api.mjs';

const PHP = 'C:/xampp82/php/php.exe';
const MYSQL = 'C:/xampp82/mysql/bin/mysql.exe';
const ROOT = 'C:/xampp82/htdocs/ksij_eye';
const work = mkdtempSync(join(tmpdir(), 'ksi-backup-')).replaceAll('\\', '/');
const priv = `${work}/private`;
// A private folder of its own, so the developer's real backup settings are never touched.
mkdirSync(priv);
copyFileSync('C:/xampp82/ksij_eye_private/config.php', `${priv}/config.php`);
writeFileSync(`${priv}/rclone.conf`, '[cloud]\ntype = local\n');
const backup = (args, env = {}) => spawnSync(PHP, [`${ROOT}/bin/backup.php`, ...args], { encoding: 'utf8', env: { ...process.env, KSI_PRIVATE_DIR: priv, ...env } });
const archives = dir => readdirSync(dir).filter(n => n.endsWith('.ksib'));

try {
  check('not set up: refused', backup(['run']).status === 1);
  check('never inside the web folder', backup(['setup', 'C:/xampp82/htdocs/backups']).status === 1);
  mkdirSync(`${work}/second`);
  const setup = backup(['setup', `${work}/main`, `${work}/second`, `cloud:${work}/cloud`]);
  const password = /RECOVERY PASSWORD:\s+(\S+)/.exec(setup.stdout)?.[1] || '';
  equal('setup shows a recovery password', password.length, 41);
  const settings = readFileSync(`${priv}/backup.php`, 'utf8');
  check('which is not stored on the server', !settings.includes(password) && !settings.includes(password.replaceAll('-', '')));
  check('setting up twice is refused', backup(['setup', `${work}/main`]).status === 1);

  const run = backup(['run']);
  equal('a run succeeds', run.status, 0);
  for (const place of ['main', 'second', 'cloud']) equal(`one backup in ${place}`, archives(`${work}/${place}`).length, 1);
  check('the temporary database password file is gone', !readdirSync(priv).some(n => n.endsWith('.cnf')));
  const file = `${work}/main/${archives(`${work}/main`)[0]}`;
  const raw = readFileSync(file);
  check('nothing readable in the file', !raw.includes('CREATE TABLE') && !raw.includes('crypto'));

  // ── Opening it ──
  const wrong = backup(['decrypt', file, `${work}/wrong`], { KSI_BACKUP_PASSWORD: 'AAAAA-BBBBB' });
  check('a wrong password is refused', wrong.status === 1 && /Wrong recovery password/.test(wrong.stderr), wrong.stderr);
  const damaged = Buffer.from(raw); damaged[damaged.length - 40] ^= 1;
  writeFileSync(`${work}/damaged.ksib`, damaged);
  check('a damaged file is refused, leaving nothing behind',
    backup(['decrypt', `${work}/damaged.ksib`, `${work}/d1`], { KSI_BACKUP_PASSWORD: password }).status === 1 && !existsSync(`${work}/d1/database.sql`));
  writeFileSync(`${work}/cut.ksib`, raw.subarray(0, raw.length - 200));
  check('so is one cut short', backup(['decrypt', `${work}/cut.ksib`, `${work}/d2`], { KSI_BACKUP_PASSWORD: password }).status === 1);

  const opened = backup(['decrypt', file, `${work}/open`], { KSI_BACKUP_PASSWORD: password });
  equal('the recovery password opens it', opened.status, 0);
  check('with the private config in it', readFileSync(`${work}/open/config.php`).equals(readFileSync(`${priv}/config.php`)));
  sql('DROP DATABASE IF EXISTS ksi_eye_restore_test'); sql('CREATE DATABASE ksi_eye_restore_test');
  execFileSync(MYSQL, ['-uroot', 'ksi_eye_restore_test'], { stdio: [openSync(`${work}/open/database.sql`, 'r'), 'pipe', 'pipe'] });
  // Contents, not CHECKSUM TABLE, which also depends on how a table was altered over the years.
  const contents = db => execFileSync('C:/xampp82/mysql/bin/mysqldump.exe', ['-uroot', '--hex-blob', '--skip-comments', '--order-by-primary', '--skip-extended-insert',
    ...['backup_runs', 'user_sessions'].map(t => `--ignore-table=${db}.${t}`), db], { encoding: 'utf8', maxBuffer: 1 << 29 });
  const [before, after] = ['ksi_eye', 'ksi_eye_restore_test'].map(contents);
  check('every table and row restores exactly', before.length > 100000 && before === after, `${before.length} / ${after.length}`);

  // ── Patient files, retention, and a drive that is not there ──
  mkdirSync(`${work}/storage/files/ab/cd`, { recursive: true });
  writeFileSync(`${work}/storage/files/ab/cd/one.bin`, 'sealed');
  writeFileSync(`${priv}/config.php`, readFileSync(`${priv}/config.php`, 'utf8').replace(/('storage' => )'[^']*'/, `$1'${work}/storage'`));
  for (const name of ['ksi-backup-20240101-210000.ksib', 'holiday-photos.zip']) writeFileSync(`${work}/cloud/${name}`, 'x');
  rmSync(`${work}/second`, { recursive: true });
  const missing = backup(['run']);
  equal('a missing drive makes it a warning', missing.status, 2);
  check('and is named', /MISSED\s+Second drive/.test(missing.stdout), missing.stdout);
  check('the folder is not recreated behind it', !existsSync(`${work}/second`));
  check('patient files are copied', existsSync(`${work}/main/files/ab/cd/one.bin`) && existsSync(`${work}/cloud/files/ab/cd/one.bin`));
  check('an expired backup is removed', !existsSync(`${work}/cloud/ksi-backup-20240101-210000.ksib`));
  check('anything else on the drive is left alone', existsSync(`${work}/cloud/holiday-photos.zip`));

  await signIn();
  const status = await get('settings/backups');
  equal('administrators see the warning', status.runs[0].status, 'warning');
  check('and what is wrong', /did not reach every place/.test(status.problem), status.problem);
  check('also on the dashboard', JSON.stringify(await get('dashboard')).includes('did not reach every place'));

  writeFileSync(`${priv}/backup.php`, readFileSync(`${priv}/backup.php`, 'utf8').replace(/mysqldump\.exe/g, 'nothing.exe'));
  equal('a failed dump fails the run', backup(['run']).status, 1);
  equal('and is recorded', (await get('settings/backups')).runs[0].status, 'failed');
  check('with no half-written file left', !readdirSync(`${work}/main`).some(n => n.endsWith('.part')));

  const expired = execFileSync(PHP, ['-r', `require '${ROOT}/app/Core/Format.php'; require '${ROOT}/app/Services/BackupService.php';
    $n = []; for ($d = new DateTime('2025-01-01'); $d <= new DateTime('2026-12-15'); $d->modify('+1 day')) $n[] = 'ksi-backup-' . $d->format('Ymd') . '-210000.ksib';
    echo implode(',', array_map(fn ($x) => substr($x, 11, 8), array_diff($n, App\\Services\\BackupService::expired($n, '2026-12-15'))));`], { encoding: 'utf8' }).split(',');
  equal('a year on: 31 daily backups and 12 monthly', [expired.length, expired[0], expired[11], expired[12]], [42, '20251201', '20261101', '20261115'].map((v, i) => i ? v : expired.length));
  check('the monthly ones are the first of each month', expired.filter(d => d < '20261115').every(d => d.endsWith('01')), expired.join(','));
} finally {
  sql('DROP DATABASE IF EXISTS ksi_eye_restore_test');
  sql('DELETE FROM backup_runs');
  rmSync(work, { recursive: true, force: true });
}
report();
