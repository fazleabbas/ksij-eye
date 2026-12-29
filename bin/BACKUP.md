# Backups on the hospital server

Every night the system makes one encrypted file (`ksi-backup-….ksib`) with the whole database and the
keys that open patient data, and copies uploaded patient files beside it. Copies can also go to a second
drive (USB disk) and to the clinic's Google Drive. The last 30 days are kept, then one a month for a year.

A backup opens only with the **recovery password**. It is shown once, at setup, and stored nowhere.
Keep it on paper in two safe places, away from the server and away from Google Drive. Without it, no
backup can ever be opened.

Use Command Prompt **as Administrator**. Paths below are the hospital server's.

## Set up

    cd /d D:\xampp8\htdocs\ksij_eye
    D:\xampp8\php\php.exe bin\backup.php setup D:\ksi-backups
    D:\xampp8\php\php.exe bin\backup.php run
    D:\xampp8\php\php.exe bin\backup.php test
    D:\xampp8\php\php.exe bin\backup.php schedule 21:00

`test` asks for the recovery password, restores the newest backup into a temporary database, checks it and
deletes it again. The live database is only read. If the database root account has a password, first run
`set KSI_DB_ROOT_PASSWORD=…` in the same window.

## Second drive

    D:\xampp8\php\php.exe bin\backup.php place second E:\ksi-backups
    D:\xampp8\php\php.exe bin\backup.php run
    D:\xampp8\php\php.exe bin\backup.php test second

If the drive is unplugged the backup is still made, and administrators see a warning.

## Google Drive

rclone's shared Google access is being retired during 2026, so the clinic makes its own (free, once).
Details: https://rclone.org/drive/#making-your-own-client-id

1. Sign in to https://console.developers.google.com with the clinic's Google account and create a project.
2. Enable APIs and services: find **Google Drive API** and enable it.
3. Credentials → Configure consent screen → Get started. Name: `KSI Backups`. Audience: **External**.
4. Data access → add the scope `https://www.googleapis.com/auth/drive.file` and save.
5. Overview → Create OAuth client → **Desktop app**. Copy the client ID and the client secret. Keep them private.
6. Audience → **Publish app**. Don't skip this: left in "Testing", the connection stops after a week.
   If the button is grey, Google first wants a home page and a privacy page address under Branding.
7. Download rclone for Windows from https://rclone.org/downloads/ and put `rclone.exe` in
   `D:\xampp8\ksij_eye_private`.
8. Connect it (one line). A browser opens: sign in with the clinic's account. Google warns that the app is
   not verified; it is the clinic's own, so continue. rclone sees only the files it puts there itself.

       D:\xampp8\ksij_eye_private\rclone.exe --config D:\xampp8\ksij_eye_private\rclone.conf config create gdrive drive scope=drive.file client_id=PUT_ID_HERE client_secret=PUT_SECRET_HERE

9. Use it, and check it:

       D:\xampp8\php\php.exe bin\backup.php place cloud gdrive:KSI-Backups
       D:\xampp8\php\php.exe bin\backup.php run
       D:\xampp8\php\php.exe bin\backup.php test cloud

Look at Settings → Backups again after two weeks, to be sure the cloud copy still arrives.

## Watching it

Administrators see every run under Settings → Backups, and a warning on the Dashboard when a backup is
late, failed or missed a copy. On the server: `php bin\backup.php status`.
Run `test` once a month, and after replacing a drive.

## Restoring on a new server

1. Install XAMPP and the application code (the same version or newer).
2. Copy the newest `.ksib` file and the `files` folder beside it to the new server, then open the backup:

       php bin\backup.php decrypt ksi-backup-….ksib D:\restore

3. Put `D:\restore\config.php` in the private folder (`ksij_eye_private`). Correct the folders at the end of
   it (`paths`) if they differ, and create them.
4. `php bin\install.php create-db`, then load the data into that empty database:

       D:\xampp8\mysql\bin\mysql.exe -uroot ksi_eye -e "source D:/restore/database.sql"

5. Copy the `files` folder to `storage\files` in the private folder.
6. `php bin\install.php migrate`, then `grant`, then `crypto-selftest`.
7. Delete `D:\restore`: it holds patient data in the clear. Set backups up again on the new server.
