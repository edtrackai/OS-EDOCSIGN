<?php
// Makes the calls that run.mjs asks for, one line of JSON for each, and says what came back.
// As on a computer where programs are written: everything is shown, also what was given to each function.
ini_set('display_errors', 'stderr');
ini_set('memory_limit', '1G'); // the large files come as JSON
ini_set('zend.exception_ignore_args', '0');
error_reporting(E_ALL);
set_error_handler(function (int $level, string $message): never { throw new ErrorException($message); });
require getenv('CONNECT_FILE');

use OsEdocsign\{Signing, SigningError};

$saved = [];
$signing = null;
$kept = [null, null];
$fromJson = fn ($value) => is_array($value) && isset($value['$bytes']) ? base64_decode($value['$bytes']) : $value;

// $wanted has the key in it, and is not a part of what is tested.
function answer(#[SensitiveParameter] array $wanted): mixed
{
    global $saved, $signing, $fromJson, $kept;
    $call = $wanted['call'];
    if ($call === 'forget') {
        $saved = [];
        $kept = [null, null];
        return null;
    }
    if ($call === 'readWebhook') {
        $secrets = array_merge(...array_map(fn ($name) => $name === 'saved' ? $saved[$wanted['customer']] : [$name], $wanted['secrets']));
        $body = $fromJson($wanted['body']);
        return Signing::readWebhook($wanted['headers'], $wanted['parsed'] ? json_decode($body, true) : $body, $secrets);
    }
    $settings = $wanted['settings'];
    $webhook = isset($settings['webhook']) ? [
        'url' => $settings['webhook'],
        'secrets' => function (string $customer) use (&$saved): array { return $saved[$customer] ?? []; },
        'save' => function (string $customer, string $secret) use (&$saved): void { $saved[$customer][] = $secret; },
    ] : null;
    // One object for the same settings, as within one page of a program.
    $signing = $kept[0] === $settings ? $kept[1] : new Signing($settings['url'], $settings['key'], $webhook, $settings['timeout'] ?? null);
    $kept = [$settings, $signing];
    $give = array_map($fromJson, $wanted['give']);
    if ($call === 'call' && count($give) > 2) {
        $give = [...$give, ...array_map($fromJson, array_pop($give))]; // named arguments
        unset($give[2]);
    }
    return $signing->$call(...$give);
}

while (($line = fgets(STDIN)) !== false) {
    $signing = null;
    try {
        $result = answer(json_decode($line, true));
        if ($result !== null && in_array(json_decode($line)->call, ['files'])) {
            $result = array_map(fn ($file) => ['$bytes' => base64_encode($file)], $result);
        }
        $result = ['result' => $result];
    } catch (Throwable $error) {
        // What a careless program would print or log. None of it may show the key.
        fwrite(STDERR, $error . print_r($error, true) . var_export($error->getTraceAsString(), true) . print_r($signing, true) . print_r((array) $signing, true));
        foreach (['serialize', fn ($object) => var_export($object, true)] as $show) {
            try { fwrite(STDERR, $show($signing)); } catch (Throwable) { /* PHP refuses, which is right too */ }
        }
        $result = ['error' => ['own' => $error instanceof SigningError, 'message' => $error->getMessage(), 'code' => $error->errorCode ?? null, 'status' => $error->status ?? null,
            'issues' => $error->issues ?? null, 'requestId' => $error->requestId ?? null, 'retryAfter' => $error->retryAfter ?? null]];
    }
    echo json_encode([...$result, 'saved' => (object) $saved]), "\n";
}
