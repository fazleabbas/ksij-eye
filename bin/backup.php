<?php
/**
 * KSI Eye Centre HMS — automatic backups (see app/Services/BackupService.php).
 *
 * Step by step, for the server: bin/BACKUP.md
 *
 *   php bin/backup.php setup FOLDER [SECOND_FOLDER|-] [RCLONE_REMOTE]
 *                                    Choose where backups go and get the recovery password (shown once).
 *   php bin/backup.php run           Make a backup now; this is what the nightly task runs.
 *   php bin/backup.php test [main|second|cloud|FILE]
 *                                    Restore the newest backup into a temporary database and check it. Asks
 *                                    for the recovery password. The live database is only read.
 *   php bin/backup.php schedule [21:00]
 *                                    Run it every night (Windows, as Administrator).
 *   php bin/backup.php place second FOLDER | cloud REMOTE | second - | cloud -
 *                                    Add, change or remove another place copies go to.
 *   php bin/backup.php status        What is set up, and how the last backup went.
 *   php bin/backup.php decrypt FILE FOLDER
 *                                    Open a backup with the recovery password: writes config.php and
 *                                    database.sql into an empty FOLDER.
 */
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

define('KSI_SKIP_CONFIG', true);
require dirname(__DIR__) . '/app/bootstrap.php';

use App\Core\Config;
use App\Core\Database;
use App\Services\BackupService;

set_time_limit(0);

function say(string $message): void
{
    fwrite(STDOUT, $message . PHP_EOL);
}

function connect(): void
{
    Config::load();
    ini_set('error_log', Config::path('logs') . '/php-error.log');
    $db = Config::get('db');
    Database::use(Database::connect($db['migrate_user'], $db['migrate_password']));
}

function askPassword(): string
{
    $password = getenv('KSI_BACKUP_PASSWORD') ?: '';
    if ($password === '') {
        fwrite(STDOUT, 'Recovery password: ');
        $password = (string) fgets(STDIN);
    }
    return $password;
}

try {
    switch ($argv[1] ?? '') {
        case 'setup':
            $folder = $argv[2] ?? throw new RuntimeException('Give the folder backups are kept in, e.g. D:/ksi-backups');
            $second = ($argv[3] ?? '-') === '-' ? null : $argv[3];
            $remote = $argv[4] ?? null;
            $password = BackupService::setup($folder, $second, $remote);
            say('Backups are set up: ' . BackupService::settingsFile());
            say('');
            say("  RECOVERY PASSWORD:  $password");
            say('');
            say('Write it down NOW and keep it away from this server and the cloud drive. It is not stored');
            say('anywhere: without it no backup can ever be opened.');
            say('');
            say('Next: php bin/backup.php run, then test, then schedule (see bin/BACKUP.md).');
            break;

        case 'run':
            connect();
            $result = BackupService::run();
            foreach ($result['copies'] as $copy) {
                say(($copy['ok'] ? '  OK      ' : '  MISSED  ') . $copy['place'] . ($copy['ok'] ? '' : " — {$copy['error']}"));
            }
            if ($result['status'] === 'failed') {
                throw new RuntimeException((string) $result['message']);
            }
            say(sprintf('Backup %s: %s (%.1f MB), %d patient files.', $result['status'] === 'ok' ? 'complete' : 'made, but a copy is missing',
                $result['file_name'], $result['size_bytes'] / 1048576, $result['patient_files']));
            exit($result['status'] === 'ok' ? 0 : 2);

        case 'test':
            connect();
            say('Restoring into a temporary database. The clinic can keep working.');
            $t = BackupService::test($argv[2] ?? 'main', askPassword(), getenv('KSI_DB_ROOT_USER') ?: 'root', getenv('KSI_DB_ROOT_PASSWORD') ?: '');
            say("  Backup:          {$t['file']}");
            say("  Tables restored: {$t['tables']}");
            foreach ($t['counts'] as $table => [$then, $now]) {
                say(sprintf('  %-16s %d in the backup, %d now', ucfirst($table) . ':', $then, $now));
            }
            say("  Names readable:  {$t['patients_read']} patients tried with the keys in the backup");
            say("  Patient files:   {$t['files']} found beside the backup");
            foreach ($t['notes'] as $note) {
                say("  Note:            $note");
            }
            foreach ($t['problems'] as $problem) {
                say("  PROBLEM:         $problem");
            }
            if ($t['problems']) {
                throw new RuntimeException('The restore test found problems.');
            }
            say('RESTORE TEST PASSED. The temporary copy has been deleted.');
            break;

        case 'schedule':
            Config::load();
            $time = $argv[2] ?? '21:00';
            try {
                BackupService::schedule($time, PHP_BINARY, __FILE__);
            } catch (RuntimeException $e) {
                throw new RuntimeException($e->getMessage() . (str_contains($e->getMessage(), 'powershell') ? ' (Open Command Prompt as Administrator?)' : ''));
            }
            say("A backup now runs every night at $time. If the server is off then, it runs when it is next on.");
            break;

        case 'place':
            if (!isset($argv[2], $argv[3])) {
                throw new RuntimeException('Usage: php bin/backup.php place second FOLDER | cloud REMOTE (or - to remove)');
            }
            Config::load();
            BackupService::setPlace($argv[2], $argv[3] === '-' ? null : $argv[3]);
            say($argv[3] === '-' ? 'Removed. Copies already there are left as they are.' : "Backups will also be copied to {$argv[3]}. Make one now: php bin/backup.php run");
            break;

        case 'status':
            connect();
            $settings = BackupService::settings();
            say('  This server:   ' . $settings['folder']);
            say('  Second drive:  ' . ($settings['second_folder'] ?: 'not set up'));
            say('  Cloud drive:   ' . ($settings['remote'] ?: 'not set up'));
            if (PHP_OS_FAMILY === 'Windows') {
                $task = BackupService::task();
                say('  Every night:   ' . ($task === null ? 'not scheduled (or this window is not run as Administrator)' : "next at {$task['next']}"));
            }
            $status = BackupService::status();
            say('  Last good one: ' . ($status['last_good']['file_name'] ?? 'none yet'));
            say('  ' . ($status['problem'] ?? $status['note'] ?? 'All is well.'));
            break;

        case 'decrypt':
            if (!isset($argv[2], $argv[3])) {
                throw new RuntimeException('Usage: php bin/backup.php decrypt FILE FOLDER');
            }
            BackupService::decrypt($argv[2], askPassword(), rtrim($argv[3], '/\\'));
            say("Opened into {$argv[3]}: config.php and database.sql. They hold patient data and keys in the clear — delete them when done.");
            break;

        default:
            throw new RuntimeException('Usage: php bin/backup.php setup|run|test|schedule|place|status|decrypt');
    }
} catch (Throwable $e) {
    // The nightly task has no screen, so the reason is also kept in the log.
    error_log('[backup] ' . $e->getMessage());
    fwrite(STDERR, 'ERROR: ' . $e->getMessage() . PHP_EOL);
    exit(1);
}
