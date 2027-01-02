<?php
// A very small piece of software with OS-EDOCSIGN in its sidebar. It needs PHP 8.3 with curl and no packages.
//
//   SIGNING_URL=http://localhost:3000 SIGNING_API_KEY=esk_... php examples/connect/server.php
//
// The key needs the scopes accounts:manage,sessions:create,documents:write,templates:write, and for webhooks requests:read,webhooks:manage.
// Then open the address that it prints. The signing service must list this address in OFFICE_FRAME_ORIGINS.
// Webhooks only reach a public https address. If this program has one, set it as PUBLIC_URL.
declare(strict_types=1);

// THIS STANDS IN FOR YOUR OWN SIGN-IN, and everybody who has it is "Example User". Replace it with the login that your software has.
// Without it, whoever finds PUBLIC_URL could open the signing screens. Only the webhook works without signing in, because it checks the signature.
if (PHP_SAPI === 'cli') {
    $startKey = bin2hex(random_bytes(24));
    putenv('START_KEY=' . $startKey);
    echo "Open http://localhost:4000/?key=$startKey\n";
    passthru(escapeshellarg(PHP_BINARY) . ' -S localhost:4000 ' . escapeshellarg(__FILE__));
    exit;
}

require_once __DIR__ . '/../../connect/php/OsEdocsign.php'; // yours lies next to your own files

use OsEdocsign\{Signing, SigningError};

$signingUrl = getenv('SIGNING_URL') ?: 'http://localhost:3000';
$publicUrl = getenv('PUBLIC_URL');

/** Stands for your own database: one small file for each name. */
function stored(string $name, mixed $value = null): mixed
{
    $file = sys_get_temp_dir() . '/osedocsign-example-' . hash('sha256', $name);
    if ($value !== null) {
        touch($file);
        chmod($file, 0600);
        file_put_contents($file, json_encode($value), LOCK_EX);
    }
    return is_file($file) ? json_decode(file_get_contents($file), true) : null;
}

// guide: signing
$webhook = $publicUrl ? [
    'url' => $publicUrl . '/signing-webhook/{customer}',
    'secrets' => fn (string $customerId) => stored("secrets of $customerId") ?? [],
    'save' => fn (string $customerId, string $secret) => stored("secrets of $customerId", [...stored("secrets of $customerId") ?? [], $secret]),
] : null;
$signing = new Signing($signingUrl, (string) getenv('SIGNING_API_KEY'), $webhook);
// guide: end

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
    $documentId = stored("report of {$flat['id']}");
    if (!$documentId) {
        $pdf = simple_pdf(['Handover report', '', $flat['address'], '', 'The flat was handed over with two keys.']);
        $documentId = stored("report of {$flat['id']}", $signing->uploadDocument($pdf, $customer, 'handover-report.pdf')['id']);
    }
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

/** Stands for your own work with a signed document. The same event can come twice, and then this writes the same file again. */
function keep_signed(string $record, string $requestId, string $pdf): void
{
    $file = (getenv('SIGNED_FOLDER') ?: sys_get_temp_dir()) . "/$requestId.pdf";
    if (file_put_contents($file, $pdf) === false) {
        throw new RuntimeException("Cannot write $file"); // PHP itself only warns
    }
    error_log("Signed: $record, " . strlen($pdf) . " bytes, $file");
}

/** Answer within a few seconds. After an error the service sends the event again later. */
function hear_webhook(Signing $signing, string $customerId): void
{
    // guide: webhook
    http_response_code(500); // First of all: PHP can answer 200 after an error, and then the service thinks that you have the document.
    $event = Signing::readWebhook(getallheaders(), file_get_contents('php://input'), stored("secrets of $customerId") ?? []);
    if ($event['type'] === 'request.completed') {
        $sealed = $signing->files($event['data']['requestId'], ['id' => $customerId])['sealed'];
        keep_signed($event['data']['metadata']['record'] ?? '', $event['data']['requestId'], $sealed); // your own work
    }
    http_response_code(204); // Only now.
    // guide: end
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
        hear_webhook($signing, rawurldecode(substr($path, strlen('/signing-webhook/'))));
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
