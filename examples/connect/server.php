<?php
// A very small piece of software with OS-EDOCSIGN in its sidebar. It needs PHP 8.3 with curl and no packages.
//
//   SIGNING_URL=http://localhost:3000 SIGNING_API_KEY=esk_... php examples/connect/server.php
//
// The key needs the scopes accounts:manage,sessions:create,documents:write,templates:write, and for webhooks requests:read,webhooks:manage.
// Then open the address that it prints. PORT is 4000 when you leave it out. The signing service must list this address in OFFICE_FRAME_ORIGINS.
// Webhooks only reach a public https address. If this program has one, set it as PUBLIC_URL. Signed PDFs then go into the folder SIGNED_FOLDER,
// which only this program should be able to use. Without it, that is .osedocsign-example in your home folder.
declare(strict_types=1);

ini_set('display_errors', '0'); // errors belong in the log, not in an answer
umask(0077); // nobody else can read the files of this program
require_once __DIR__ . '/../../connect/php/OsEdocsign.php'; // yours lies next to your own files

use OsEdocsign\{Signing, SigningError};

$signingUrl = getenv('SIGNING_URL') ?: 'http://localhost:3000';
$publicUrl = getenv('PUBLIC_URL');

/** A folder that only you can use. In the folder for temporary files, other users of this computer could read the PDFs or add events. */
function private_folder(): string
{
    $home = getenv('HOME') ?: getenv('USERPROFILE');
    $folder = $home . '/.osedocsign-example';
    $wrong = null;
    if (!$home || !is_dir($home)) {
        $wrong = 'This program finds no home folder. Name one in HOME.';
    } elseif (!file_exists($folder) && !mkdir($folder, 0700) || !is_dir($folder)) {
        $wrong = "$folder is not a folder, or cannot be made. Remove it, or name another home folder in HOME.";
    } elseif (PHP_OS_FAMILY !== 'Windows' && (fileowner($folder) !== fstat(tmpfile())['uid'] || fileperms($folder) & 0022)) {
        // On Windows the home folder is private already. A new file shows who runs this program.
        $wrong = "Other users of this computer can change the folder $folder. Remove it, or name another home folder in HOME.";
    }
    if ($wrong) {
        error_log($wrong);
        http_response_code(500);
        exit(1);
    }
    return $folder;
}

/** Stands for your own database: one small file for each name. While $change works on a value, everybody else waits. */
function stored(string $name, #[SensitiveParameter] ?callable $change = null): mixed
{
    $path = private_folder() . '/' . hash('sha256', $name);
    if (!$change && !is_file($path)) {
        return null; // strangers can ask for any name, so that leaves nothing behind
    }
    $file = fopen($path, 'c+') ?: throw new RuntimeException('Cannot open a file for ' . $name);
    flock($file, LOCK_EX);
    $value = json_decode(stream_get_contents($file), true);
    if ($change) {
        $value = $change($value);
        ftruncate($file, 0);
        rewind($file);
        fwrite($file, json_encode($value));
    }
    fclose($file);
    return $value;
}

// guide: signing
$webhook = $publicUrl ? [
    'url' => $publicUrl . '/signing-webhook/{customer}',
    'secrets' => fn (string $customerId) => stored("secrets of $customerId") ?? [],
    'save' => fn (string $customerId, #[SensitiveParameter] string $secret) => stored("secrets of $customerId", fn ($earlier) => [...$earlier ?? [], $secret]),
] : null;
$signing = new Signing($signingUrl, (string) getenv('SIGNING_API_KEY'), $webhook);
// guide: end
$signedFolder = getenv('SIGNED_FOLDER') ?: private_folder();

// THIS STANDS IN FOR YOUR OWN SIGN-IN, and everybody who has it is "Example User". Replace it with the login that your software has.
// Without it, whoever finds PUBLIC_URL could open the signing screens. Only the webhook works without signing in, because it checks the signature.
if (PHP_SAPI === 'cli') {
    $startKey = bin2hex(random_bytes(24));
    putenv('START_KEY=' . $startKey);
    $port = (int) (getenv('PORT') ?: 4000);
    echo "Open http://localhost:$port/?key=$startKey\n";
    $server = proc_open([PHP_BINARY, '-S', "localhost:$port", __FILE__], [STDIN, STDOUT, STDERR], $pipes);
    // PHP does nothing between two pages. In your software a small script does this, which cron starts every minute.
    while (proc_get_status($server)['running']) {
        if ($publicUrl) {
            fetch_signed($signing, $signedFolder);
        }
        sleep(5);
    }
    exit;
}

/** Stands for a record in your database. */
$flat = ['id' => 'flat-4', 'address' => '4 Main Street, Example Town', 'first_day' => '2027-02-01', 'rent' => '950.00',
    'tenant' => ['name' => 'Terry Tenant', 'email' => 'terry@example.com']];

/** The person who uses your software, their company and their role there, or null. */
function signed_in_user(): ?array
{
    $startKey = getenv('START_KEY');
    if (!$startKey || ($_COOKIE['example_key'] ?? null) !== $startKey) {
        return null;
    }
    return [['id' => 'user-1', 'name' => 'Example User', 'email' => 'user@example.com'], ['id' => 'customer-1', 'name' => 'Example Ltd'], 'sender'];
}

/** With confirmEveryMinutes, the screens end by themselves unless keep_open is called within that time. */
function screens_link(Signing $signing, array $person, array $customer, string $role): array
{
    return $signing->link($person, $customer, ['role' => $role, 'confirmEveryMinutes' => 15]);
}

/** Says that this person may still use the screens, in the role they have now. */
function keep_open(Signing $signing, array $person, array $customer, string $role): array
{
    // guide: open
    return $signing->call('POST', '/v1/office-sessions/confirm', $customer, ['personId' => $person['id'], 'role' => $role]);
    // guide: end
}

/** "Send for signing" on a record, with a template that is filled in from the record. */
function lease_link(Signing $signing, array $person, array $customer, string $role, array $flat): array
{
    $link = fn () => $signing->link($person, $customer, ['role' => $role, 'confirmEveryMinutes' => 15, 'metadata' => ['record' => $flat['id'], 'document' => 'lease'], 'start' => [
        'template' => ['reference' => 'lease'],
        'people' => [['role' => 'tenant', ...$flat['tenant']]],
        'values' => ['address' => $flat['address'], 'first_day' => $flat['first_day'], 'rent' => $flat['rent']],
    ]]);
    try {
        return $link();
    } catch (SigningError $error) {
        if ($error->errorCode !== 'not_found') {
            throw $error;
        }
    }
    // This customer has no such template yet. Managers can also make or change it in the screens.
    $pdf = simple_pdf(['Lease agreement', '', 'Address', '', 'First day', '', 'Rent each month']);
    $document = $signing->uploadDocument($pdf, $customer, 'lease.pdf');
    $blank = fn (string $key, string $label, string $kind, int $y, array $more = []) =>
        ['key' => $key, 'label' => $label, 'kind' => $kind, 'boxes' => [['page' => 1, 'x' => 200, 'y' => $y, 'width' => 300, 'height' => 20]], ...$more];
    try {
        $signing->call('POST', '/v1/templates', $customer, idempotencyKey: bin2hex(random_bytes(16)), body: [
            'reference' => 'lease', 'name' => 'Lease', 'documentId' => $document['id'], 'title' => 'Lease agreement', 'message' => 'Please read and sign your lease.',
            'roles' => [['key' => 'tenant', 'label' => 'Tenant', 'order' => 1]], 'placement' => signature_of('tenant'),
            'blanks' => [$blank('address', 'Address', 'text', 106), $blank('first_day', 'First day', 'date', 154), $blank('rent', 'Rent each month', 'money', 202, ['symbol' => '£'])]]);
    } catch (SigningError $error) {
        if ($error->errorCode !== 'template_reference_used') { // somebody else was faster
            throw $error;
        }
    }
    return $link();
}

/** "Send for signing" on a record, with a PDF that your software makes itself. */
function report_link(Signing $signing, array $person, array $customer, string $role, array $flat): array
{
    // Keep the id with your record. A PDF that is made again is another document, and pressing the button again would then make a second draft.
    $documentId = stored("report of {$flat['id']}", fn ($id) => $id ?? $signing->uploadDocument(
        simple_pdf(['Handover report', '', $flat['address'], '', 'The flat was handed over with two keys.']), $customer, 'handover-report.pdf')['id']);
    return $signing->link($person, $customer, ['role' => $role, 'confirmEveryMinutes' => 15, 'metadata' => ['record' => $flat['id'], 'document' => 'report'], 'start' => [
        'documentId' => $documentId, 'title' => 'Handover report',
        // Without a complete name and address, leave these two out: the screen asks for the people.
        'signers' => [['key' => 'tenant', ...$flat['tenant'], 'order' => 1]], 'placement' => signature_of('tenant'),
    ]]);
}

function signature_of(string $signer): array
{
    return ['mode' => 'fields', 'fields' => [['signer' => $signer, 'type' => 'signature', 'page' => 1, 'x' => 60, 'y' => 600, 'width' => 220, 'height' => 50]]];
}

/** Stands for a table in your database: one small file for each event, with the id of the event as its name. */
function save_event(array $event, string $customerId, string $folder): void
{
    $name = "$folder/{$event['id']}";
    if (is_file("$name.json") || is_file("$name.done") || is_file("$name.failed")) {
        return; // the same event can come twice
    }
    write_whole("$name.json", ['customerId' => $customerId, 'requestId' => $event['data']['requestId'], 'record' => $event['data']['metadata']['record'] ?? '',
        'savedAt' => time(), 'tries' => 0, 'nextTry' => 0]);
}

/** So that nobody reads half a file. */
function write_whole(string $path, array $value): void
{
    $half = $path . '.' . bin2hex(random_bytes(8)) . '.new';
    if (file_put_contents($half, json_encode($value)) === false || !rename($half, $path)) {
        throw new RuntimeException("Cannot write $path"); // PHP itself only warns
    }
}

function hear_webhook(string $customerId, string $signedFolder): void
{
    // guide: webhook
    http_response_code(500); // First of all: PHP can answer 200 after an error, and then the service thinks that you have the event.
    $body = file_get_contents('php://input', length: 1_000_001);
    if (strlen($body) > 1_000_000) { // strangers can call this address too
        http_response_code(413);
        return;
    }
    $event = Signing::readWebhook(getallheaders(), $body, stored("secrets of $customerId") ?? []);
    if ($event['type'] === 'request.completed') {
        save_event($event, $customerId, $signedFolder); // in your database, by $event['id']
    }
    http_response_code(204); // Only now.
    // guide: end
}

/** Your own work, for every event that is saved and not done. After each failure it waits twice as long, and after three days it gives up. */
function fetch_signed(Signing $signing, string $folder): void
{
    foreach (glob("$folder/evt_*.json") as $file) {
        try {
            $event = json_decode(file_get_contents($file), true, flags: JSON_THROW_ON_ERROR);
            ['customerId' => $customerId, 'requestId' => $requestId, 'record' => $record] = $event;
            $wait = min(10 * 2 ** $event['tries'], 3600);
            if (time() < $event['nextTry'] && $event['nextTry'] <= time() + 3600) {
                continue; // further away only when the clock of this computer was wrong
            }
            write_whole($file, [...$event, 'tries' => $event['tries'] + 1, 'nextTry' => time() + $wait]);
            try {
                // guide: fetch
                $sealed = $signing->files($requestId, ['id' => $customerId])['sealed'];
                // guide: end
                if (file_put_contents("$folder/$requestId.pdf", $sealed) === false) {
                    throw new RuntimeException("Cannot write $requestId.pdf");
                }
                rename($file, str_replace('.json', '.done', $file));
                echo "Signed: $record, " . strlen($sealed) . " bytes, $requestId.pdf in $folder\n";
            } catch (Throwable $error) {
                // Only after a try: this program may have been off for days.
                if (time() - $event['savedAt'] > 3 * 24 * 3600) {
                    $failed = str_replace('.json', '.failed', $file);
                    rename($file, $failed);
                    error_log("GIVEN UP after three days: $requestId of $customerId. Look at $failed: " . $error->getMessage());
                } else {
                    error_log("$requestId is tried again in $wait seconds: " . $error->getMessage());
                }
            }
        } catch (Throwable $error) {
            error_log(basename($file) . ': ' . $error->getMessage());
        }
    }
}

/** One page with a few lines of plain text. Your software has its own way to make PDFs. */
function simple_pdf(array $lines): string
{
    $text = implode(' ', array_map(fn (string $line) => '(' . addcslashes(preg_replace('/[^ -~]/', '?', $line), '\\()') . ') Tj T*', $lines));
    $drawing = "BT /F1 12 Tf 24 TL 60 772 Td $text ET";
    $objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
        '<< /Length ' . strlen($drawing) . " >>\nstream\n$drawing\nendstream", '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
    $count = count($objects) + 1;
    $file = "%PDF-1.7\n";
    $table = "xref\n0 $count\n0000000000 65535 f \n";
    foreach ($objects as $index => $object) {
        $table .= sprintf("%010d 00000 n \n", strlen($file));
        $file .= ($index + 1) . " 0 obj\n$object\nendobj\n";
    }
    return $file . $table . "trailer\n<< /Size $count /Root 1 0 R >>\nstartxref\n" . strlen($file) . "\n%%EOF\n";
}

// --- what the browser and the signing service ask for ---
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
// Your page must allow the frame, and should not let others frame it.
// Without blob: Firefox and Safari silently refuse to save files from the frame.
header("Content-Security-Policy: default-src 'self'; img-src 'self' data:; frame-src $signingUrl blob:; frame-ancestors 'none'");
$path = $_SERVER['REQUEST_URI'];
$files = ['/' => ['index.html', 'text/html'], '/page.css' => ['page.css', 'text/css'], '/page.js' => ['page.js', 'text/javascript'],
    '/osedocsign-frame.js' => ['osedocsign-frame.js', 'text/javascript']];
$links = ['/signing-link' => fn (...$user) => screens_link($signing, ...$user),
    '/signing-open' => fn (...$user) => keep_open($signing, ...$user),
    '/records/flat-4/lease' => fn (...$user) => lease_link($signing, ...$user, flat: $flat),
    '/records/flat-4/report' => fn (...$user) => report_link($signing, ...$user, flat: $flat)];
try {
    if (getenv('START_KEY') && $path === '/?key=' . getenv('START_KEY')) {
        header('Set-Cookie: example_key=' . getenv('START_KEY') . '; HttpOnly; SameSite=Strict');
        header('Location: /', true, 303);
    } elseif ($path === '/' && !signed_in_user()) {
        http_response_code(401);
        header('Content-Type: text/plain');
        echo 'Open the address that this program printed in the terminal.';
    } elseif ($_SERVER['REQUEST_METHOD'] === 'GET' && isset($files[$path])) {
        header('Content-Type: ' . $files[$path][1] . '; charset=utf-8');
        readfile(__DIR__ . '/' . $files[$path][0]);
    } elseif ($_SERVER['REQUEST_METHOD'] === 'POST' && str_starts_with($path, '/signing-webhook/')) {
        hear_webhook(rawurldecode(substr($path, strlen('/signing-webhook/'))), $signedFolder);
    } elseif ($_SERVER['REQUEST_METHOD'] !== 'POST' || !isset($links[$path])) {
        http_response_code(404);
    } elseif (($_SERVER['HTTP_SEC_FETCH_SITE'] ?? 'same-origin') !== 'same-origin') {
        // Another website must not be able to make your user's browser ask for links.
        http_response_code(403);
    } elseif (!($user = signed_in_user())) { // always from your own login, never from what the browser sends
        // The open page asks for /signing-open every few minutes. Somebody who lost access gets this, and the screens end.
        http_response_code(401);
    } else {
        // Your software also checks here that this person may use this record.
        header('Content-Type: application/json');
        echo json_encode($links[$path](...$user));
    }
} catch (SigningError $error) {
    error_log($error->getMessage());
    http_response_code(str_starts_with($error->errorCode, 'webhook_') ? 400 : 502);
} catch (Throwable $error) {
    error_log((string) $error);
    http_response_code(500);
}
