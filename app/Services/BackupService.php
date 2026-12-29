<?php
declare(strict_types=1);

namespace App\Services;

use App\Core\Config;
use App\Core\Crypto;
use App\Core\Database;
use App\Core\Format;

/**
 * Automatic backups, run by bin/backup.php from the server's task scheduler.
 *
 * Two things are kept, because they behave differently:
 *  - each run writes one encrypted file (.ksib) holding the whole database and the private
 *    config (with the keys that open patient data), so one file plus the recovery password is
 *    enough to bring the system back;
 *  - uploaded patient files are already encrypted and never change, so each is copied once to
 *    "files/" beside the backups and never copied again or deleted.
 *
 * Every run is copied to each place set up in <private>/backup.php: a folder on the server, a
 * second folder (another disk or a USB drive) and a cloud drive through rclone. One place being
 * unreachable does not stop the others; it is reported.
 *
 * The .ksib file is AES-256-GCM in chunks, each bound to the file's header, its position and
 * whether it is the last, so a cut-off or altered backup is refused rather than half restored.
 * Its key comes from the recovery password. The server keeps only the derived key, not the
 * password, which management must store somewhere else.
 */
final class BackupService
{
    private const MAGIC = "KSIBK1\r\n";
    private const CIPHER = 'aes-256-gcm';
    private const CHUNK = 1048576;
    private const ITERATIONS = 600000;
    private const NAME = '/^ksi-backup-(\d{8})-\d{6}\.ksib$/';

    private const KEEP_DAYS = 30;
    private const KEEP_MONTHS = 12;

    /** A nightly backup older than this is late. */
    private const LATE_HOURS = 26;

    public const TASK = 'KSI Eye Backup';

    // ─── What administrators see ─────────────────────────────────────────

    /** Recent runs, and what is wrong in one sentence (null when all is well). */
    public static function status(int $limit = 30): array
    {
        $rows = Database::all('SELECT * FROM backup_runs ORDER BY id DESC LIMIT ' . max(1, $limit));
        $present = static fn (array $r) => [
            'started_at' => Format::utc($r['started_at']),
            'finished_at' => Format::utc($r['finished_at']),
            'status' => $r['status'],
            'file_name' => $r['file_name'],
            'size_bytes' => $r['size_bytes'] === null ? null : (int) $r['size_bytes'],
            'patient_files' => $r['patient_files'] === null ? null : (int) $r['patient_files'],
            'copies' => json_decode((string) $r['copies'], true) ?: [],
            'message' => $r['message'],
        ];
        // 'warning' still made a good backup; only one of its copies is missing.
        $good = Database::one("SELECT * FROM backup_runs WHERE status IN ('ok', 'warning') ORDER BY id DESC LIMIT 1");
        $late = $good === null || strtotime($good['started_at'] . ' UTC') < time() - self::LATE_HOURS * 3600;
        $problem = match (true) {
            $rows === [] => 'Automatic backups are not set up on this server.',
            $late => 'No good backup has been made in the last ' . self::LATE_HOURS . ' hours.',
            $rows[0]['status'] === 'failed' => 'The last backup failed.',
            $rows[0]['status'] === 'warning' => 'The last backup did not reach every place it is copied to.',
            default => null,
        };
        // Not a fault of the run, but one stolen or burnt server would take every backup with it.
        $note = $problem === null && count(json_decode((string) $good['copies'], true) ?: []) < 2
            ? 'Backups are kept only on this server. Add a second drive or the cloud drive, so they survive if this server is lost.' : null;
        return ['problem' => $problem, 'note' => $note, 'last_good' => $good === null ? null : $present($good), 'runs' => array_map($present, $rows)];
    }

    // ─── Setting up ──────────────────────────────────────────────────────

    public static function settingsFile(): string
    {
        return Config::privateDir() . '/backup.php';
    }

    /** @return array{key:string,salt:string,folder:string,second_folder:?string,remote:?string,rclone:string,mysqldump:string} */
    public static function settings(): array
    {
        if (!is_file(self::settingsFile())) {
            throw new \RuntimeException('Backups are not set up — run: php bin/backup.php setup');
        }
        $s = require self::settingsFile();
        $s['key'] = (string) base64_decode((string) ($s['key'] ?? ''), true);
        $s['salt'] = (string) base64_decode((string) ($s['salt'] ?? ''), true);
        if (strlen($s['key']) !== 32 || strlen($s['salt']) !== 16) {
            throw new \RuntimeException('The backup key in ' . self::settingsFile() . ' is damaged.');
        }
        $s += ['second_folder' => null, 'remote' => null, 'rclone' => 'rclone', 'mysqldump' => self::defaultMysqldump()];
        // The nightly task runs as the system, which does not know programs installed for one user.
        $beside = Config::privateDir() . '/rclone.exe';
        return $s['rclone'] === 'rclone' && is_file($beside) ? ['rclone' => $beside] + $s : $s;
    }

    /** Writes the settings and returns the recovery password, which is not stored anywhere. */
    public static function setup(string $folder, ?string $secondFolder, ?string $remote): string
    {
        if (is_file(self::settingsFile())) {
            throw new \RuntimeException('Backups are already set up: ' . self::settingsFile() . '. Change the folders in that file; '
                . 'a new password would leave older backups needing the old one.');
        }
        // A drive that is not there is found out now, not on the first night.
        foreach (array_filter([$folder, $secondFolder]) as $dir) {
            self::folder($dir);
        }
        // 160 random bits, in groups that can be read off paper: no 0/O or 1/I/L.
        $alphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
        $password = '';
        for ($i = 0; $i < 35; $i++) {
            $password .= ($i > 0 && $i % 5 === 0 ? '-' : '') . $alphabet[random_int(0, strlen($alphabet) - 1)];
        }
        $salt = random_bytes(16);
        $settings = [
            'key' => base64_encode(self::deriveKey($password, $salt, self::ITERATIONS)),
            'salt' => base64_encode($salt),
            'folder' => $folder,
            'second_folder' => $secondFolder,
            'remote' => $remote,
            'rclone' => 'rclone',
            'mysqldump' => self::defaultMysqldump(),
        ];
        self::writeSettings($settings);
        return $password;
    }

    /** Adds, changes or (null) removes the second drive or the cloud drive; the password stays the same. */
    public static function setPlace(string $place, ?string $target): void
    {
        $settings = self::settings();
        $key = ['second' => 'second_folder', 'cloud' => 'remote'][$place] ?? throw new \RuntimeException('The place is "second" or "cloud".');
        if ($target !== null && $place === 'second') {
            if (rtrim(str_replace('\\', '/', strtolower($target)), '/') === rtrim(str_replace('\\', '/', strtolower($settings['folder'])), '/')) {
                throw new \RuntimeException('The second folder must be a different one, on another drive.');
            }
            self::folder($target);
        } elseif ($target !== null) {
            if (!preg_match('/^[\w-]{2,}:/', $target)) {
                throw new \RuntimeException('Give the cloud drive as NAME:FOLDER, e.g. gdrive:KSI-Backups');
            }
            self::rclone($settings, ['mkdir', $target]);
        }
        $settings[$key] = $target;
        $settings['key'] = base64_encode($settings['key']);
        $settings['salt'] = base64_encode($settings['salt']);
        self::writeSettings($settings);
    }

    private static function writeSettings(array $settings): void
    {
        $php = "<?php\n// KSI Eye HMS backup settings — contains the backup key; keep it out of the web root.\n"
            . "// 'folder' and 'second_folder' are folders on this server; 'remote' is an rclone place such as 'gdrive:KSI-Backups'\n"
            . "// (set up with: rclone --config " . self::rcloneConfig() . " config). Give full paths for 'rclone' and 'mysqldump'.\n"
            . 'return ' . var_export($settings, true) . ";\n";
        // Written aside first: these settings hold the only copy of the key on this server.
        $new = self::settingsFile() . '.new';
        if (file_put_contents($new, $php) !== strlen($php) || !rename($new, self::settingsFile())) {
            throw new \RuntimeException('Cannot write ' . self::settingsFile());
        }
    }

    public static function rcloneConfig(): string
    {
        return Config::privateDir() . '/rclone.conf';
    }

    private static function defaultMysqldump(): string
    {
        $xampp = dirname(__DIR__, 4) . '/mysql/bin/mysqldump.exe';
        return PHP_OS_FAMILY === 'Windows' && is_file($xampp) ? str_replace('\\', '/', $xampp) : 'mysqldump';
    }

    private static function assertOutsideWeb(string $dir): void
    {
        $web = strtolower(str_replace('\\', '/', dirname(__DIR__, 3))) . '/';
        if (str_starts_with(strtolower(str_replace('\\', '/', $dir)) . '/', $web)) {
            throw new \RuntimeException("Backups must not be kept inside the web folder: $dir");
        }
    }

    // ─── Running ─────────────────────────────────────────────────────────

    /** One full run. Uses the maintenance DB account, which the caller connects. */
    public static function run(): array
    {
        $settings = self::settings();
        $lock = fopen(Config::privateDir() . '/backup.lock', 'c');
        if ($lock === false || !flock($lock, LOCK_EX | LOCK_NB)) {
            throw new \RuntimeException('Another backup is running.');
        }
        // A run the server was switched off in the middle of.
        Database::execute("UPDATE backup_runs SET status = 'failed', finished_at = UTC_TIMESTAMP(3), message = 'Interrupted before it finished' WHERE status = 'running'");
        $id = Database::insert("INSERT INTO backup_runs (started_at, status) VALUES (UTC_TIMESTAMP(3), 'running')");
        $partial = null;
        try {
            $folder = self::folder($settings['folder']);
            $now = new \DateTimeImmutable('now', new \DateTimeZone(Format::LOCAL_TZ));
            $name = 'ksi-backup-' . $now->format('Ymd-His') . '.ksib';
            $partial = "$folder/$name.part";
            self::writeArchive($partial, $settings);
            // Read back in full before it counts as a backup.
            self::readArchive($partial, static fn (string $salt, int $iterations) => $settings['key'], static fn (string $data) => null);
            if (!rename($partial, "$folder/$name")) {
                throw new \RuntimeException("Cannot finish $name.");
            }
            $partial = null;
            $size = (int) filesize("$folder/$name");

            // The database was read first, so every file it mentions is already on disk by now.
            $copies = [self::attempt('This server', static function () use ($folder): void {
                self::mirrorFiles("$folder/files");
                self::prune($folder);
            })];
            if (!empty($settings['second_folder'])) {
                $copies[] = self::attempt('Second drive', static function () use ($settings, $folder, $name): void {
                    $second = self::folder($settings['second_folder'], false);
                    self::copyFile("$folder/$name", "$second/$name");
                    self::mirrorFiles("$second/files");
                    self::prune($second);
                });
            }
            if (!empty($settings['remote'])) {
                $copies[] = self::attempt('Cloud drive', static fn () => self::upload($settings, "$folder/$name"));
            }
            $missed = array_filter($copies, static fn (array $c) => !$c['ok']);
            $result = [
                'status' => $missed ? 'warning' : 'ok', 'file_name' => $name, 'size_bytes' => $size,
                'patient_files' => count(self::patientFiles()), 'copies' => $copies,
                'message' => $missed ? 'Not copied to: ' . implode(', ', array_column($missed, 'place')) : null,
            ];
        } catch (\Throwable $e) {
            if ($partial !== null) {
                @unlink($partial);
            }
            $result = ['status' => 'failed', 'file_name' => null, 'size_bytes' => null, 'patient_files' => null, 'copies' => [], 'message' => $e->getMessage()];
        }
        Database::execute(
            'UPDATE backup_runs SET finished_at = UTC_TIMESTAMP(3), status = :s, file_name = :f, size_bytes = :b, patient_files = :n, copies = :c, message = :m WHERE id = :id',
            [
                's' => $result['status'], 'f' => $result['file_name'], 'b' => $result['size_bytes'], 'n' => $result['patient_files'],
                'c' => json_encode($result['copies'], JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE),
                'm' => $result['message'] === null ? null : mb_substr(mb_scrub($result['message']), 0, 500), 'id' => $id,
            ]
        );
        flock($lock, LOCK_UN);
        return $result;
    }

    private static function attempt(string $place, callable $work): array
    {
        try {
            $work();
            return ['place' => $place, 'ok' => true, 'error' => null];
        } catch (\Throwable $e) {
            return ['place' => $place, 'ok' => false, 'error' => mb_substr(mb_scrub($e->getMessage()), 0, 300)];
        }
    }

    private static function folder(string $dir, bool $create = true): string
    {
        $dir = rtrim(str_replace('\\', '/', $dir), '/');
        self::assertOutsideWeb($dir);
        // A second drive that is unplugged must be reported, not quietly recreated elsewhere.
        if (!is_dir($dir) && !($create && mkdir($dir, 0700, true))) {
            throw new \RuntimeException("The folder $dir is not there.");
        }
        return $dir;
    }

    // ─── Patient files ───────────────────────────────────────────────────

    /** @return array<string, string> path under the store => full path */
    private static function patientFiles(): array
    {
        $root = Config::path('storage') . '/files';
        $files = [];
        if (is_dir($root)) {
            foreach (new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($root, \FilesystemIterator::SKIP_DOTS)) as $file) {
                if ($file->isFile() && $file->getExtension() === 'bin') {
                    $path = str_replace('\\', '/', $file->getPathname());
                    $files[substr($path, strlen($root) + 1)] = $path;
                }
            }
        }
        return $files;
    }

    private static function mirrorFiles(string $target): void
    {
        foreach (self::patientFiles() as $relative => $path) {
            $copy = "$target/$relative";
            if (!is_file($copy) || filesize($copy) !== filesize($path)) {
                if (!is_dir(dirname($copy)) && !mkdir(dirname($copy), 0700, true)) {
                    throw new \RuntimeException('Cannot create ' . dirname($copy));
                }
                self::copyFile($path, $copy);
            }
        }
    }

    private static function copyFile(string $from, string $to): void
    {
        if (!@copy($from, "$to.part") || filesize("$to.part") !== filesize($from) || !rename("$to.part", $to)) {
            @unlink("$to.part");
            throw new \RuntimeException("Cannot copy to $to (is the drive full?)");
        }
    }

    // ─── Cloud drive ─────────────────────────────────────────────────────

    private static function upload(array $settings, string $file): void
    {
        $remote = rtrim((string) $settings['remote'], '/');
        $rclone = static fn (array $args): string => self::rclone($settings, $args);
        $rclone(['copyto', $file, "$remote/" . basename($file)]);
        if (self::patientFiles() !== []) {
            // --immutable: a patient file already there is never overwritten.
            $rclone(['copy', '--immutable', '--include', '*.bin', Config::path('storage') . '/files', "$remote/files"]);
        }
        $names = preg_split('/\R/', trim($rclone(['lsf', '--files-only', $remote]))) ?: [];
        if (!in_array(basename($file), $names, true)) {
            throw new \RuntimeException('The backup is not on the cloud drive after uploading it.');
        }
        foreach (self::expired($names) as $old) {
            $rclone(['deletefile', "$remote/$old"]);
        }
    }

    private static function rclone(array $settings, array $args): string
    {
        return self::command([$settings['rclone'], '--config', self::rcloneConfig(), '--retries', '3', ...$args]);
    }

    // ─── How long backups are kept ───────────────────────────────────────

    private static function prune(string $folder): void
    {
        foreach (self::expired(array_map('basename', glob("$folder/ksi-backup-*.ksib") ?: [])) as $old) {
            unlink("$folder/$old");
        }
    }

    /**
     * Backups no longer kept: everything from the last 30 days stays, then the first of each month
     * for a year. Only files named as ours are ever offered for deletion.
     */
    public static function expired(array $names, ?string $today = null): array
    {
        $today = new \DateTimeImmutable($today ?? Format::localToday());
        $daily = $today->modify('-' . self::KEEP_DAYS . ' days')->format('Ymd');
        $monthly = $today->modify('first day of this month')->modify('-' . self::KEEP_MONTHS . ' months')->format('Ymd');
        $names = array_values(array_filter($names, static fn (string $n) => preg_match(self::NAME, $n) === 1));
        sort($names);
        $months = $expired = [];
        foreach ($names as $name) {
            $day = substr($name, 11, 8);
            $firstOfMonth = !isset($months[substr($day, 0, 6)]);
            $months[substr($day, 0, 6)] = true;
            if ($day < $daily && !($firstOfMonth && $day >= $monthly)) {
                $expired[] = $name;
            }
        }
        return $expired;
    }

    // ─── The encrypted file ──────────────────────────────────────────────

    /** Header, then chunks of: gzip( length + config, then the database dump ). */
    private static function writeArchive(string $path, array $settings): void
    {
        $out = fopen($path, 'xb') ?: throw new \RuntimeException("Cannot write $path");
        $header = self::MAGIC . $settings['salt'] . pack('N', self::ITERATIONS) . random_bytes(16);
        self::put($out, $header);
        $gzip = deflate_init(ZLIB_ENCODING_GZIP, ['level' => 6]);
        $buffer = '';
        $index = 0;
        $write = static function (string $data, bool $last = false) use (&$buffer, &$index, $gzip, $out, $header, $settings): void {
            $buffer .= deflate_add($gzip, $data, $last ? ZLIB_FINISH : ZLIB_NO_FLUSH);
            while (strlen($buffer) > self::CHUNK || $last) {
                $chunk = substr($buffer, 0, self::CHUNK);
                $buffer = substr($buffer, self::CHUNK);
                $end = $last && $buffer === '';
                $nonce = random_bytes(12);
                $tag = '';
                $sealed = openssl_encrypt($chunk, self::CIPHER, $settings['key'], OPENSSL_RAW_DATA, $nonce, $tag, $header . pack('NC', $index++, $end ? 1 : 0), 16);
                if ($sealed === false) {
                    throw new \RuntimeException('Encryption failed.');
                }
                self::put($out, pack('NC', strlen($sealed), $end ? 1 : 0) . $nonce . $tag . $sealed);
                if ($end) {
                    break;
                }
            }
        };
        $config = (string) file_get_contents(Config::privateDir() . '/config.php');
        $write(pack('N', strlen($config)) . $config);
        self::dump($settings['mysqldump'], static fn (string $sql) => $write($sql));
        $write('', true);
        if (!fflush($out) || !fclose($out)) {
            throw new \RuntimeException("Cannot finish writing $path (is the disk full?)");
        }
    }

    /**
     * Reads a backup through, handing over the plain data in pieces: the config first (as the
     * first call), then the dump. Throws when the password is wrong or the file is damaged.
     */
    private static function readArchive(string $path, callable $key, callable $sink): void
    {
        $in = @fopen($path, 'rb') ?: throw new \RuntimeException("Cannot open $path");
        $header = (string) fread($in, strlen(self::MAGIC) + 36);
        if (!str_starts_with($header, self::MAGIC) || strlen($header) !== strlen(self::MAGIC) + 36) {
            throw new \RuntimeException('This is not a KSI backup file.');
        }
        $aesKey = $key(substr($header, strlen(self::MAGIC), 16), unpack('N', $header, strlen(self::MAGIC) + 16)[1]);
        $gzip = inflate_init(ZLIB_ENCODING_GZIP);
        $index = 0;
        $head = '';
        $configDone = false;
        $tail = '';
        do {
            $frame = self::take($in, 33);
            ['n' => $length, 'e' => $end] = unpack('Nn/Ce', $frame);
            if ($length > self::CHUNK) {
                throw new \RuntimeException('The backup file is damaged.');
            }
            $plain = openssl_decrypt(self::take($in, $length), self::CIPHER, $aesKey, OPENSSL_RAW_DATA, substr($frame, 5, 12), substr($frame, 17, 16),
                $header . pack('NC', $index, $end));
            if ($plain === false) {
                throw new \RuntimeException($index === 0 ? 'Wrong recovery password, or the backup file is damaged.' : 'The backup file is damaged.');
            }
            $index++;
            $data = inflate_add($gzip, $plain);
            if ($data === false) {
                throw new \RuntimeException('The backup file is damaged.');
            }
            if (!$configDone) {
                $head .= $data;
                $data = '';
                if (strlen($head) >= 4 && strlen($head) >= 4 + ($size = unpack('N', $head)[1])) {
                    $sink(substr($head, 4, $size));
                    $data = substr($head, 4 + $size);
                    $configDone = true;
                }
            }
            if ($data !== '') {
                $sink($data);
                $tail = substr($tail . $data, -300);
            }
        } while (!$end);
        if (fread($in, 1) !== '' || inflate_get_status($gzip) !== ZLIB_STREAM_END || !str_contains($tail, '-- Dump completed')) {
            throw new \RuntimeException('The backup file is not complete.');
        }
        fclose($in);
    }

    /** Opens a backup with the recovery password into $outDir: config.php and database.sql. */
    public static function decrypt(string $path, string $password, string $outDir): void
    {
        self::assertOutsideWeb(str_replace('\\', '/', realpath($outDir) ?: $outDir));
        if (!is_dir($outDir) && !mkdir($outDir, 0700, true)) {
            throw new \RuntimeException("Cannot create $outDir");
        }
        foreach (['config.php', 'database.sql'] as $name) {
            if (file_exists("$outDir/$name")) {
                throw new \RuntimeException("$outDir already has a $name; choose an empty folder.");
            }
        }
        $password = strtoupper(trim($password));
        $sql = null;
        try {
            self::readArchive($path, static fn (string $salt, int $iterations) => self::deriveKey($password, $salt, $iterations),
                static function (string $data) use (&$sql, $outDir): void {
                    if ($sql === null) {
                        file_put_contents("$outDir/config.php", $data);
                        $sql = fopen("$outDir/database.sql", 'xb');
                        return;
                    }
                    self::put($sql, $data);
                });
        } catch (\Throwable $e) {
            // Never leave half a database behind to be restored by mistake.
            if (is_resource($sql)) {
                fclose($sql);
                @unlink("$outDir/database.sql");
                @unlink("$outDir/config.php");
            }
            throw $e;
        }
        fclose($sql);
    }

    // ─── Proving a backup can be restored ────────────────────────────────

    /**
     * Restores a backup into a separate, temporary database and checks what came back. The live
     * database is only read. $source is 'main', 'second', 'cloud' or a .ksib file.
     *
     * @return array{file:string, tables:int, counts:array<string, array{int, int}>, patients_read:int, files:int, problems:list<string>, notes:list<string>}
     */
    public static function test(string $source, string $password, string $rootUser, string $rootPassword): array
    {
        $settings = self::settings();
        $live = (string) Config::get('db.name');
        $copy = "{$live}_restore_test";
        $work = Config::privateDir() . '/restore-test-' . bin2hex(random_bytes(4));
        $root = Database::connect($rootUser, $rootPassword, false);
        $options = null;
        mkdir($work, 0700);
        try {
            [$file, $stored] = self::fetch($source, $settings, $work);
            self::decrypt($file, $password, "$work/open");
            $root->exec("DROP DATABASE IF EXISTS `$copy`");
            $root->exec("CREATE DATABASE `$copy` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
            $options = self::optionsFile($rootUser, $rootPassword);
            self::command([(string) preg_replace('/mysqldump(?=(\.exe)?$)/', 'mysql', $settings['mysqldump']), "--defaults-extra-file=$options",
                '--default-character-set=utf8mb4', $copy, '-e', "source $work/open/database.sql"]);

            $problems = $notes = $counts = [];
            $tables = static fn (string $db): array => $root->query("SELECT table_name FROM information_schema.tables WHERE table_type = 'BASE TABLE' AND table_schema = " . $root->quote($db))
                ->fetchAll(\PDO::FETCH_COLUMN);
            $count = static fn (string $db, string $table): int => (int) $root->query("SELECT COUNT(*) FROM `$db`.`$table`")->fetchColumn();
            $restored = $tables($copy);
            if ($missing = array_diff($tables($live), $restored)) {
                $problems[] = 'Tables not in the backup (made before the last update?): ' . implode(', ', $missing);
            }
            foreach (['patients', 'visits', 'bills', 'payments'] as $table) {
                $counts[$table] = in_array($table, $restored, true) ? [$count($copy, $table), $count($live, $table)] : [0, $count($live, $table)];
                if ($counts[$table][0] === 0 && $counts[$table][1] > 0) {
                    $problems[] = "The backup holds no $table.";
                }
            }

            // The keys are what make patient data readable again on a new server.
            $config = require "$work/open/config.php";
            $read = 0;
            if (($config['crypto'] ?? null) !== Config::get('crypto')) {
                $problems[] = 'The encryption keys in the backup are not the ones this server uses now.';
            } elseif (in_array('patients', $restored, true)) {
                foreach ($root->query("SELECT first_name_enc FROM `$copy`.patients ORDER BY RAND() LIMIT 200")->fetchAll(\PDO::FETCH_COLUMN) as $name) {
                    $read += (string) Crypto::decrypt($name, 'patients.first_name') !== '' ? 1 : 0;
                }
            }

            $files = in_array('stored_files', $restored, true) ? $root->query("SELECT storage_key FROM `$copy`.stored_files")->fetchAll(\PDO::FETCH_COLUMN) : [];
            $absent = array_diff($files, $stored);
            $here = array_map(static fn (string $path) => basename($path, '.bin'), array_keys(self::patientFiles()));
            if ($lost = count(array_intersect($absent, $here))) {
                $problems[] = "$lost patient files are on this server but not beside the backup.";
            }
            if ($gone = count($absent) - $lost) {
                $notes[] = "$gone patient files are named in the database but are not on this server either.";
            }
            return ['file' => basename($file), 'tables' => count($restored), 'counts' => $counts, 'patients_read' => $read,
                'files' => count($files) - count($absent), 'problems' => $problems, 'notes' => $notes];
        } finally {
            // The opened copy holds patient data in the clear.
            $root->exec("DROP DATABASE IF EXISTS `$copy`");
            if ($options !== null) {
                @unlink($options);
            }
            foreach ([...(glob("$work/open/*") ?: []), ...(glob("$work/*.ksib") ?: [])] as $path) {
                unlink($path);
            }
            @rmdir("$work/open");
            @rmdir($work);
        }
    }

    /** @return array{string, list<string>} the backup file to test, and the patient files kept beside it */
    private static function fetch(string $source, array $settings, string $work): array
    {
        $keys = static fn (array $paths): array => array_map(static fn (string $p) => basename($p, '.bin'), $paths);
        if ($source === 'cloud') {
            $remote = rtrim((string) ($settings['remote'] ?? ''), '/') ?: throw new \RuntimeException('No cloud drive is set up.');
            $lines = static fn (array $args): array => array_filter(preg_split('/\R/', trim(self::rclone($settings, $args))) ?: []);
            $names = array_filter($lines(['lsf', '--files-only', $remote]), static fn (string $n) => preg_match(self::NAME, $n) === 1);
            $name = $names === [] ? throw new \RuntimeException('There is no backup on the cloud drive yet.') : max($names);
            self::rclone($settings, ['copyto', "$remote/$name", "$work/$name"]);
            $folders = $lines(['lsf', '--dirs-only', $remote]);
            return ["$work/$name", in_array('files/', $folders, true) ? $keys($lines(['lsf', '-R', '--files-only', "$remote/files"])) : []];
        }
        $file = $source;
        if (in_array($source, ['main', 'second'], true)) {
            $folder = $settings[$source === 'main' ? 'folder' : 'second_folder'] ?: throw new \RuntimeException('No second drive is set up.');
            $names = array_filter(array_map('basename', glob(self::folder($folder, false) . '/ksi-backup-*.ksib') ?: []), static fn (string $n) => preg_match(self::NAME, $n) === 1);
            $file = $names === [] ? throw new \RuntimeException("There is no backup in $folder yet.") : "$folder/" . max($names);
        }
        $beside = dirname($file) . '/files';
        $stored = [];
        if (is_dir($beside)) {
            foreach (new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($beside, \FilesystemIterator::SKIP_DOTS)) as $item) {
                $stored[] = $item->getPathname();
            }
        }
        return [$file, $keys($stored)];
    }

    // ─── Every night ─────────────────────────────────────────────────────

    /** PowerShell that sets the nightly task; a server that was off at that time runs it when it is next on. */
    public static function scheduleScript(string $time, string $php, string $script): string
    {
        if (!preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $time)) {
            throw new \RuntimeException('Give the time as HH:MM, e.g. 21:00');
        }
        $quote = static fn (string $v): string => "'" . str_replace("'", "''", str_replace('/', '\\', $v)) . "'";
        return "\$ErrorActionPreference = 'Stop'; Register-ScheduledTask -Force -TaskName '" . self::TASK . "' -User SYSTEM -RunLevel Highest"
            . " -Action (New-ScheduledTaskAction -Execute {$quote($php)} -Argument {$quote("\"$script\" run")})"
            . " -Trigger (New-ScheduledTaskTrigger -Daily -At $time)"
            . ' -Settings (New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries) | Out-Null';
    }

    public static function schedule(string $time, string $php, string $script): void
    {
        $code = self::scheduleScript($time, $php, $script);
        self::settings();
        self::powershell($code);
    }

    /** Encoded, so quotes in a path cannot be read differently on the way. */
    private static function powershell(string $code): string
    {
        return self::command(['powershell.exe', '-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand',
            base64_encode(mb_convert_encoding('$ProgressPreference = \'SilentlyContinue\'; ' . $code, 'UTF-16LE', 'UTF-8'))]);
    }

    /** When the nightly task runs next and how it last ended; null when there is none. */
    public static function task(): ?array
    {
        try {
            $json = self::powershell(
                "\$ErrorActionPreference = 'Stop'; \$i = Get-ScheduledTaskInfo -TaskName '" . self::TASK . "';"
                . " @{ next = [string]\$i.NextRunTime; last = [string]\$i.LastRunTime; result = \$i.LastTaskResult } | ConvertTo-Json -Compress");
            return json_decode($json, true) ?: null;
        } catch (\RuntimeException) {
            return null;
        }
    }

    private static function deriveKey(string $password, string $salt, int $iterations): string
    {
        return hash_pbkdf2('sha256', $password, $salt, $iterations, 32, true);
    }

    private static function put($stream, string $data): void
    {
        if (fwrite($stream, $data) !== strlen($data)) {
            throw new \RuntimeException('Cannot write the backup (is the disk full?)');
        }
    }

    private static function take($stream, int $length): string
    {
        $data = (string) stream_get_contents($stream, $length);
        if (strlen($data) !== $length) {
            throw new \RuntimeException('The backup file is not complete.');
        }
        return $data;
    }

    // ─── Commands ────────────────────────────────────────────────────────

    /** The whole database in one consistent snapshot, while the clinic keeps working. */
    private static function dump(string $mysqldump, callable $sink): void
    {
        $db = Config::get('db');
        $options = self::optionsFile($db['migrate_user'], $db['migrate_password']);
        try {
            $tail = '';
            self::command([$mysqldump, "--defaults-extra-file=$options", '--single-transaction', '--quick', '--routines', '--triggers',
                '--hex-blob', '--default-character-set=utf8mb4', (string) $db['name']],
                static function (string $data) use ($sink, &$tail): void {
                    $tail = substr($tail . $data, -300);
                    $sink($data);
                });
            if (!str_contains($tail, '-- Dump completed')) {
                throw new \RuntimeException('The database dump stopped before it finished.');
            }
        } finally {
            @unlink($options);
        }
    }

    /** The database login in a private file, not on the command line other users can list. The caller deletes it. */
    private static function optionsFile(string $user, string $password): string
    {
        $db = Config::get('db');
        $options = Config::privateDir() . '/backup-' . bin2hex(random_bytes(6)) . '.cnf';
        $quote = static fn (string $v): string => '"' . addcslashes($v, '"\\') . '"';
        file_put_contents($options, "[client]\nhost={$quote((string) $db['host'])}\nport=" . (int) ($db['port'] ?? 3306)
            . "\nuser={$quote($user)}\npassword={$quote($password)}\n");
        @chmod($options, 0600);
        return $options;
    }

    /** Runs a program without a shell; returns its output, or hands it to $sink as it comes. */
    private static function command(array $command, ?callable $sink = null): string
    {
        $errors = tmpfile();
        $process = @proc_open($command, [0 => ['file', PHP_OS_FAMILY === 'Windows' ? 'NUL' : '/dev/null', 'r'], 1 => ['pipe', 'w'], 2 => $errors], $pipes);
        if (!is_resource($process)) {
            throw new \RuntimeException('Cannot start ' . basename($command[0]) . '. Check its path in ' . self::settingsFile());
        }
        $output = '';
        while (!feof($pipes[1])) {
            $data = (string) fread($pipes[1], 262144);
            if ($data === '') {
                continue;
            }
            $sink === null ? $output .= $data : $sink($data);
        }
        fclose($pipes[1]);
        $code = proc_close($process);
        if ($code !== 0) {
            rewind($errors);
            $lines = array_filter(preg_split('/\R/', trim((string) stream_get_contents($errors))) ?: []);
            throw new \RuntimeException(basename($command[0]) . ' failed: ' . (end($lines) ?: "exit code $code"));
        }
        return $output;
    }
}
