<?php
// The smallest software with OS-EDOCSIGN in it. It has no login, so it is for your own computer only.
require_once __DIR__ . '/OsEdocsign.php';
use OsEdocsign\Signing;

// guide: signing
$signing = new Signing(getenv('SIGNING_URL') ?: 'http://localhost:3000', getenv('SIGNING_API_KEY') ?: '');
// In your software these two come from your own login, never from the browser.
$person = ['id' => 'user-1', 'name' => 'Ann Example'];
$customer = ['id' => 'customer-1', 'name' => 'Example Ltd'];
// guide: end

// guide: work
/** Asks for what is signed, and saves each signed PDF beside this program. */
function signed(Signing $signing, array $customer): array
{
    $requests = $signing->call('GET', '/v1/signature-requests?status=completed', $customer)['data'];
    foreach ($requests as ['id' => $id]) {
        file_put_contents(__DIR__ . "/$id.pdf", $signing->files($id, $customer)['sealed']);
    }
    return array_map(fn (array $request) => "{$request['title']}: {$request['id']}.pdf", $requests);
}

$work = ['/signing-link' => fn () => $signing->link($person, $customer), '/signed' => fn () => signed($signing, $customer)];
// guide: end
$files = ['/' => ['page.html', 'text/html'], '/osedocsign-frame.js' => ['osedocsign-frame.js', 'text/javascript']];
$path = $_SERVER['REQUEST_URI'];
header('Cache-Control: no-store');
// Another website can give its own name the address of your computer, and then ask for a link here. In a real program your login stops that.
if (!in_array($_SERVER['HTTP_HOST'] ?? '', ['localhost:5050', '127.0.0.1:5050'], true)) {
    http_response_code(403);
} elseif ($_SERVER['REQUEST_METHOD'] === 'POST' && isset($work[$path])) {
    try {
        $answer = json_encode($work[$path]());
        header('Content-Type: application/json');
        echo $answer;
    } catch (Throwable $error) {
        error_log($error->getMessage());
        http_response_code(500);
    }
} elseif (isset($files[$path])) {
    header('Content-Type: ' . $files[$path][1]);
    readfile(__DIR__ . '/' . $files[$path][0]);
} else {
    http_response_code(404);
}
