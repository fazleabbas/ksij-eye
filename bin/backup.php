<?php
/**
 * KSI Eye Centre HMS — automatic backups (see app/Services/BackupService.php).
 *
 *   php bin/backup.php setup FOLDER [SECOND_FOLDER|-] [RCLONE_REMOTE]
 *                                    Choose where backups go and get the recovery password (shown once).
 *                                    e.g. setup D:/ksi-backups E:/ksi-backups gdrive:KSI-Backups
 *   php bin/backup.php run           Make a backup now; this is what the nightly task runs.
 *   php bin/backup.php decrypt FILE FOLDER
 *                                    Open a backup with the recovery password: writes config.php and
 *                                    database.sql into an empty FOLDER.
 *
 * To restore on a new server:
 *   1. Install the application code, decrypt the newest backup, and put its config.php in the private folder.
 *   2. php bin/install.php create-db, then import database.sql into that empty database.
 *   3. Copy the "files" folder kept beside the backups to <private>/storage/files.
 *   4. php bin/install.php migrate, grant, crypto-selftest.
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
            if ($remote !== null) {
                say('');
                say('Connect the cloud drive (once): rclone --config "' . BackupService::rcloneConfig() . '" config');
            }
            if (PHP_OS_FAMILY === 'Windows') {
                $php = str_replace('/', '\\', PHP_BINARY);
                $script = str_replace('/', '\\', __FILE__);
                say('');
                say('Run it every night at 21:00 (PowerShell, as Administrator; if the server is off then, it runs when it is next on):');
                say("  Register-ScheduledTask -TaskName 'KSI Eye Backup' -User SYSTEM -RunLevel Highest "
                    . "-Action (New-ScheduledTaskAction -Execute '$php' -Argument '\"$script\" run') "
                    . "-Trigger (New-ScheduledTaskTrigger -Daily -At 21:00) -Settings (New-ScheduledTaskSettingsSet -StartWhenAvailable)");
            }
            break;

        case 'run':
            Config::load();
            ini_set('error_log', Config::path('logs') . '/php-error.log');
            $db = Config::get('db');
            Database::use(Database::connect($db['migrate_user'], $db['migrate_password']));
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

        case 'decrypt':
            if (!isset($argv[2], $argv[3])) {
                throw new RuntimeException('Usage: php bin/backup.php decrypt FILE FOLDER');
            }
            $password = getenv('KSI_BACKUP_PASSWORD') ?: '';
            if ($password === '') {
                fwrite(STDOUT, 'Recovery password: ');
                $password = (string) fgets(STDIN);
            }
            BackupService::decrypt($argv[2], $password, rtrim($argv[3], '/\\'));
            say("Opened into {$argv[3]}: config.php and database.sql. They hold patient data and keys in the clear — delete them when done.");
            break;

        default:
            throw new RuntimeException('Usage: php bin/backup.php setup|run|decrypt');
    }
} catch (Throwable $e) {
    // The nightly task has no screen, so the reason is also kept in the log.
    error_log('[backup] ' . $e->getMessage());
    fwrite(STDERR, 'ERROR: ' . $e->getMessage() . PHP_EOL);
    exit(1);
}
