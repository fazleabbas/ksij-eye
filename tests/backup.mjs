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

  // ── The restore test the hospital runs on its own server ──
  const test = (source, pw = password, env = {}) => backup(['test', source], { KSI_BACKUP_PASSWORD: pw, ...env });
  const restores = () => sql("SHOW DATABASES LIKE '%restore_test'");
  sql('DROP DATABASE ksi_eye_restore_test');
  const places = await Promise.resolve(['main', 'second', 'cloud'].map(p => [p, test(p)]));
  for (const [place, t] of places) check(`the restore test passes from ${place}`, t.status === 0 && /RESTORE TEST PASSED/.test(t.stdout), t.stdout + t.stderr);
  const patients = Number(sql('SELECT COUNT(*) FROM patients'));
  check('it counts what came back', places[0][1].stdout.includes(`${patients} in the backup, ${patients} now`), places[0][1].stdout);
  check('and reads patients with the keys', new RegExp(`Names readable:\\s+${Math.min(200, patients)} `).test(places[0][1].stdout));
  check('a wrong password fails it', test('main', 'AAAAA-BBBBB').status === 1);
  check('nothing readable is left behind', restores() === '' && !readdirSync(priv).some(n => n.startsWith('restore-test') || n.endsWith('.cnf')), readdirSync(priv).join());

  // ── Changing the places later, with the same password ──
  check('the second drive can be removed', backup(['place', 'second', '-']).status === 0);
  check('and one added that is there', backup(['place', 'second', `${work}/second`]).status === 0);
  check('not one that is not', backup(['place', 'second', 'Q:/ksi-backups']).status === 1);
  check('nor the first folder again', backup(['place', 'second', `${work}/main`]).status === 1);
  check('nor a cloud drive that is not connected', backup(['place', 'cloud', 'nothere:KSI']).status === 1);
  check('the password still opens the newest backup', test('main').status === 0);
  const shownStatus = backup(['status']);
  check('status names the places', shownStatus.status === 0 && shownStatus.stdout.includes(`${work}/second`) && shownStatus.stdout.includes('cloud:'), shownStatus.stdout + shownStatus.stderr);

  // ── The nightly task: what would be registered, without registering it ──
  const script = execFileSync(PHP, ['-r', `require '${ROOT}/app/Core/Format.php'; require '${ROOT}/app/Services/BackupService.php';
    echo App\\Services\\BackupService::scheduleScript('21:00', "D:/xam pp/php's/php.exe", 'D:/web/bin/backup.php');`], { encoding: 'utf8' });
  // The registering command itself is cut out of the text: only the task's description is built, nothing is registered.
  const described = script.replace(/Register-ScheduledTask .*? -Action /, '$t = New-ScheduledTask -Action ').replace(' | Out-Null', '');
  if (/Register-/.test(described)) throw new Error('The test would register a real task.');
  const task = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(`$ProgressPreference = 'SilentlyContinue'; ${described};
    @{ run = $t.Actions[0].Execute; args = $t.Actions[0].Arguments; at = ([datetime]$t.Triggers[0].StartBoundary).ToString('HH:mm'); days = $t.Triggers[0].DaysInterval; late = $t.Settings.StartWhenAvailable } | ConvertTo-Json -Compress`, 'utf16le').toString('base64')], { encoding: 'utf8' }).trim());
  check('the task is named and runs as the system', script.includes("-TaskName 'KSI Eye Backup' -User SYSTEM"));
  equal('every night at 21:00, or when next on', task, { ...task, run: "D:\\xam pp\\php's\\php.exe", args: '"D:\\web\\bin\\backup.php" run', at: '21:00', days: 1, late: true });
  check('a wrong time is refused', backup(['schedule', '25:00']).status === 1);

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

  // A patient file the backup should have, but does not.
  sql(`INSERT INTO stored_files (storage_key, original_name_enc, mime_type, size_bytes, sha256, uploaded_at, uploaded_by) SELECT '${'e'.repeat(64)}', 'x', 'x', 1, REPEAT('x', 32), UTC_TIMESTAMP(3), MIN(id) FROM users`);
  backup(['run']);
  mkdirSync(`${work}/storage/files/ee/ee`, { recursive: true });
  writeFileSync(`${work}/storage/files/ee/ee/${'e'.repeat(64)}.bin`, 'sealed');
  const lost = test('main');
  check('the restore test notices a patient file missing from the backup', lost.status === 1 && /PROBLEM:\s+1 patient files/.test(lost.stdout), lost.stdout + lost.stderr);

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
  sql(`DELETE FROM stored_files WHERE storage_key = '${'e'.repeat(64)}'`);
  sql('DELETE FROM backup_runs');
  rmSync(work, { recursive: true, force: true });
}
report();
