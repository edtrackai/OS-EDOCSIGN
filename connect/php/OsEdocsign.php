<?php
/**
 * Connects your software to OS-EDOCSIGN. Copy this file. It needs PHP 8.3 or newer with the curl extension, and no packages.
 * Use it on your server only: the key must never reach a browser.
 *
 *   require_once 'OsEdocsign.php';
 *   $signing = new OsEdocsign\Signing('https://signing.example.com', getenv('SIGNING_API_KEY'));
 *   $url = $signing->link(['id' => 'user-42', 'name' => 'Ann Example'], ['id' => 'customer-7', 'name' => 'Customer Ltd'])['url'];
 *
 * $customer is the company that the person works in: your own permanent id for it, and its name. Leave it out (null) when your
 * key belongs to one single account. Every call that goes wrong throws an OsEdocsign\SigningError.
 * All texts must be UTF-8. Leave out what is empty: PHP sends an empty array as a list, which the service refuses for `metadata`.
 */
declare(strict_types=1);

namespace OsEdocsign;

/** $status is 0 when no usable answer came. $issues can hold names of people, so they are not in the message. */
class SigningError extends \RuntimeException
{
    public function __construct(
        string $message,
        public readonly string $errorCode,
        public readonly int $status = 0,
        public readonly array $issues = [],
        public readonly ?string $requestId = null,
        public readonly ?int $retryAfter = null,
    ) {
        parent::__construct($message);
    }
}

class Signing
{
    /** The ends of a request. With a webhook address set, your server hears about these. */
    private const ENDS = ['request.completed', 'request.declined', 'request.voided', 'request.expired', 'request.completion_failed'];
    /** A longer `Retry-After` is not waited for. The error tells you, and you try again later. */
    private const LONGEST_WAIT = 10;

    private string $url;
    /** A \SensitiveParameterValue: PHP shows what is in it in no print and no log. */
    private object $key;

    /**
     * $webhook is optional. Every customer then gets a webhook at the address $webhook['url'], in which {customer} stands for
     * the customer's id, with a secret of its own. The service shows a secret only once, so your software keeps them:
     *   ['url' => 'https://app.example.com/signing-webhook/{customer}',
     *    'secrets' => fn (string $customerId) => [...],                // all that you saved for this customer, or an empty list
     *    'save' => function (string $customerId, #[\SensitiveParameter] string $secret) {}]   // add it to that list, and keep the earlier ones
     * When your key belongs to one single account and you leave out the customer, leave {customer} out of the address too. The customer's id is then an empty text.
     * When a webhook cannot be registered, the link fails with that error, on purpose: otherwise nobody would notice that no
     * webhook ever comes. The error 403 `insufficient_scope` then means that the key has no `webhooks:manage`.
     * Two processes that make a customer at the same moment can register two webhooks. Every event then comes twice, with the same id.
     * Write #[\SensitiveParameter] before $secret, so that no list of calls in a log shows it.
     *
     * $timeout is the longest time for one call, in seconds. Normally 10, and 60 for an upload and for each finished file.
     */
    public function __construct(string $url, #[\SensitiveParameter] string $key, private ?array $webhook = null, private ?int $timeout = null)
    {
        // The key travels with every call, so nothing but https is good enough, except on your own computer.
        if (!self::fits($url, '(https://[^\s/@?#\\\\]+|http://(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?)/?')) {
            throw self::wrongInput('The address of the signing service must be like https://signing.example.com');
        }
        // With a line break in it, a part of the key would be sent as another header.
        if (!self::fits($key, '[\x21-\x7e]+')) {
            throw self::wrongInput('The API key is missing, or has a space or a line break in it');
        }
        $this->url = rtrim($url, '/');
        $this->key = new \SensitiveParameterValue($key);
    }

    /**
     * A link that opens the signing screens for this person, once and within a minute: ['url', 'expiresAt'].
     * $more can have 'role', 'metadata', 'start' and 'confirmEveryMinutes', as the guide explains.
     */
    public function link(array $person, ?array $customer = null, array $more = []): array
    {
        $link = $this->withAccount($customer, fn () => $this->call('POST', '/v1/office-sessions', $customer, [...$more, 'person' => $person]));
        return isset($link['url']) ? $link : throw self::unexpected();
    }

    /** Stores a PDF that your software made, as a string. Keep the 'id' of the answer. The same PDF with the same name is stored once.
     * It can take 60 seconds, or your $timeout. */
    public function uploadDocument(string $pdf, ?array $customer = null, string $filename = 'document.pdf'): array
    {
        $key = hash('sha256', $filename . "\0" . $pdf);
        return $this->withAccount($customer, fn () => $this->call('POST', '/v1/documents?filename=' . rawurlencode($filename), $customer, $pdf, $key));
    }

    /**
     * Sends a document without the screens. $document has 'documentId' or 'template', 'title', 'senderName' and 'senderConfirmation',
     * and $signers are the people: ['key', 'name', 'email', 'order'], or ['role', 'name', 'email'] for a template.
     * With the same $idempotencyKey, for example the id of your record, a request is made once, also when you try again.
     * This works for 30 days. To send again on purpose, also after you cancelled it, give a new key.
     */
    public function createAndSend(array $document, array $signers, ?array $customer, string $idempotencyKey): array
    {
        if ($idempotencyKey === '') {
            throw self::wrongInput('createAndSend needs an idempotency key');
        }
        [$path, $people] = isset($document['template']) ? ['/v1/signature-requests/from-template', 'people'] : ['/v1/signature-requests', 'signers'];
        return $this->withAccount($customer, fn () => $this->call('POST', $path, $customer, [...$document, $people => $signers], $idempotencyKey));
    }

    /** Where a request stands: 'status', 'signers', your 'metadata' and more. */
    public function request(string $id, ?array $customer = null): array
    {
        return $this->call('GET', self::requestPath($id), $customer) ?? throw self::unexpected();
    }

    /** The finished files as strings: ['sealed', 'certificate', 'proof']. 'sealed' is the signed PDF. Error `not_ready` before everybody signed.
     * Each of them can take 60 seconds, or your $timeout. */
    public function files(string $id, ?array $customer = null): array
    {
        $files = [];
        foreach (['sealed', 'certificate', 'proof'] as $name) {
            $files[$name] = $this->send('GET', self::requestPath($id) . '/files/' . $name, $customer);
        }
        $hashes = $this->request($id, $customer)['hashes'] ?? [];
        foreach ($files as $name => $file) {
            if (hash('sha256', $file) !== ($hashes[$name] ?? null)) {
                throw new SigningError('A file arrived damaged: ' . $name, 'file_damaged');
            }
        }
        return $files;
    }

    /** Cancels a request that is not finished. The people who were invited get the reason by email. */
    public function void(string $id, string $reason, ?array $customer = null): array
    {
        return $this->call('POST', self::requestPath($id) . '/void', $customer, ['reason' => $reason]) ?? throw self::unexpected();
    }

    /**
     * Makes the customer's account, or changes its name, and registers the webhook when it is missing.
     * The first link, uploadDocument or createAndSend for a customer does this by itself.
     */
    public function addCustomer(array $customer): void
    {
        if (!is_string($customer['name'] ?? null) || $customer['name'] === '') {
            throw self::wrongInput("The name of the customer is needed to make its account: ['id' => ..., 'name' => ...]");
        }
        $this->call('PUT', '/v1/accounts/' . rawurlencode(self::customerId($customer)), null, ['name' => $customer['name']]);
        if ($this->webhook) {
            $this->registerWebhook($customer);
        }
    }

    private function registerWebhook(?array $customer): void
    {
        $id = $this->webhookId($customer);
        $url = str_replace('{customer}', rawurlencode($id), $this->webhook['url']);
        $old = array_filter($this->call('GET', '/v1/webhook-endpoints', $customer), fn (array $endpoint) => $endpoint['url'] === $url);
        if ($old && ($this->webhook['secrets'])($id)) {
            return;
        }
        // Registered before, but its secret was never saved, so nobody can check what it sends. With a new secret it still sends what is waiting.
        foreach ($old as $endpoint) {
            $made = $this->call('POST', "/v1/webhook-endpoints/{$endpoint['id']}/rotate-secret", $customer, ['revokePrevious' => true]);
            ($this->webhook['save'])($id, $made['secret']);
        }
        if (!$old) {
            $made = $this->call('POST', '/v1/webhook-endpoints', $customer, ['url' => $url, 'events' => self::ENDS]);
            ($this->webhook['save'])($id, $made['secret']);
        }
    }

    /** What 'secrets' and 'save' get. An address that fits no customer, or the same one for all, would fail without anybody noticing. */
    private function webhookId(?array $customer): string
    {
        if (str_contains($this->webhook['url'], '{customer}') !== ($customer !== null)) {
            throw self::wrongInput('The address of the webhook needs {customer} in it when you name a customer, and must not have it when you name none');
        }
        return $customer === null ? '' : self::customerId($customer);
    }

    /** Any other call of the HTTP API. $body is sent as JSON when it is an array, and as it is when it is a string: a PDF, or a PNG for a logo. */
    public function call(string $method, string $path, ?array $customer = null, array|string|null $body = null, ?string $idempotencyKey = null): ?array
    {
        $answer = $this->send($method, $path, $customer, $body, $idempotencyKey);
        $read = json_decode($answer, true);
        if ($answer !== '' && !is_array($read)) {
            throw self::unexpected();
        }
        return $read;
    }

    private function withAccount(?array $customer, \Closure $ask): array
    {
        // No secret yet: a new customer, or the webhook could not be registered the last time.
        if ($this->webhook && !($this->webhook['secrets'])($this->webhookId($customer))) {
            if ($customer === null) {
                $this->registerWebhook(null);
            } else {
                $this->addCustomer($customer);
            }
        }
        try {
            return $ask() ?? throw self::unexpected();
        } catch (SigningError $error) {
            if ($customer === null || $error->errorCode !== 'account_unknown') {
                throw $error;
            }
        }
        $this->addCustomer($customer);
        return $ask() ?? throw self::unexpected();
    }

    private function send(string $method, string $path, ?array $customer = null, array|string|null $body = null, ?string $idempotencyKey = null): string
    {
        if (!self::fits($method, '[A-Z]{1,10}') || !self::fits($path, '/v1/[\x21-\x7e]*')) {
            throw self::wrongInput('The method must be like GET, and the path must start with /v1/ and have no spaces');
        }
        $file = is_string($body);
        $timeout = $this->timeout ?? ($file || str_contains($path, '/files/') ? 60 : 10);
        $headers = ['Authorization: Bearer ' . $this->key->getValue()];
        if ($body !== null) {
            $headers[] = 'Content-Type: ' . (!$file ? 'application/json' : (str_starts_with($body, "\x89") ? 'image/png' : 'application/pdf'));
        }
        if (is_array($body)) {
            $body = json_encode($body) ?: throw self::wrongInput('This cannot be sent as JSON: ' . json_last_error_msg());
        }
        if ($customer !== null) {
            $headers[] = 'X-Signing-Account: ' . self::customerId($customer);
        }
        if ($idempotencyKey !== null) {
            if (!self::fits($idempotencyKey, '[\x21-\x7e]{1,200}')) {
                throw self::wrongInput('An idempotency key has 1 to 200 plain letters, numbers and signs, without spaces');
            }
            $headers[] = 'Idempotency-Key: ' . $idempotencyKey;
        }
        // Only these can safely happen twice. A cancelled request or a second link cannot be taken back.
        $safe = $method === 'GET' || $method === 'PUT' || $idempotencyKey !== null;
        for ($tries = 1; ; $tries++) {
            [$status, $answer, $content] = $this->ask($method, $path, $headers, $body, $timeout);
            if ($status === 204 || ($status >= 200 && $status < 300 && $content !== '')) {
                return $content;
            }
            if ($status >= 300 && $status < 400) {
                throw new SigningError('The signing service sent a redirect, which is not followed, because the key would travel along. Check the address.',
                    'redirect_refused', $status);
            }
            // Without an `error` of the service, it is for example a page of a proxy in front of it.
            $error = json_decode($content, true)['error'] ?? [];
            $code = is_string($error['code'] ?? null) ? $error['code'] : 'unexpected_answer';
            $issues = is_array($error['issues'] ?? null) ? $error['issues'] : [];
            $given = $answer['retry-after'] ?? null;
            $retryAfter = self::fits($given, '[0-9]{1,9}') ? (int) $given : null;
            $wait = $given === null ? 1 : $retryAfter ?? PHP_INT_MAX;
            // A busy service is asked once more. When somebody pressed a button twice, the second call waits for the answer of the first.
            $most = $code === 'idempotency_in_progress' ? 10 : (in_array($status, [429, 502, 503, 504], true) ? 2 : 1);
            if (!$safe || $tries >= $most || $wait > self::LONGEST_WAIT) {
                $requestId = $answer['x-request-id'] ?? null;
                // The service has one fixed sentence for each code, with no names in it. Something in between could repeat what it was sent.
                $said = is_string($error['code'] ?? null) && is_string($error['message'] ?? null) && !str_contains($error['message'], $this->key->getValue()) ? $error['message'] : '';
                $said = $said === '' ? '' : ': ' . preg_replace('~^(.{300}).*~su', '$1', $said);
                $words = ['The signing service answered', $status, $code, ...array_filter(array_column($issues, 'path'), 'is_string')];
                throw new SigningError(self::oneLine(implode(' ', $words) . ($requestId ? " (request id $requestId)" : '') . $said), $code, $status, $issues, $requestId, $retryAfter);
            }
            sleep($wait);
        }
    }

    /** The status, the headers with small letters, and the content. */
    private function ask(string $method, string $path, #[\SensitiveParameter] array $headers, ?string $body, int $timeout): array
    {
        $answer = [];
        $curl = curl_init($this->url . $path);
        curl_setopt_array($curl, [
            CURLOPT_CUSTOMREQUEST => $method,
            CURLOPT_HTTPHEADER => $headers,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => $timeout,
            CURLOPT_HEADERFUNCTION => function ($_curl, string $line) use (&$answer): int {
                [$name, $value] = explode(':', $line, 2) + [1 => ''];
                $answer[strtolower($name)] = trim($value);
                return strlen($line);
            },
        ]);
        if (str_starts_with($this->url, 'http:')) {
            curl_setopt($curl, CURLOPT_PROXY, ''); // A proxy of your network is used, but never for the service on your own computer.
        }
        if ($body !== null) {
            curl_setopt($curl, CURLOPT_POSTFIELDS, $body);
        }
        $content = curl_exec($curl);
        // It may have arrived all the same. Asking again is safe with the same idempotency key.
        if ($content === false || curl_errno($curl) !== 0) {
            throw new SigningError('No complete answer from the signing service (' . curl_strerror(curl_errno($curl)) . ')', 'no_answer');
        }
        return [curl_getinfo($curl, CURLINFO_RESPONSE_CODE), $answer, $content];
    }

    private static function fits(mixed $value, string $pattern): bool
    {
        return (is_string($value) || is_int($value)) && preg_match('~\A(?:' . $pattern . ')\z~', (string) $value) === 1;
    }

    private static function unexpected(): SigningError
    {
        return new SigningError('The answer is not from a signing service. Check the address.', 'unexpected_answer');
    }

    /** Without line breaks and control signs, so that nobody can write lines of their own into your log. */
    private static function oneLine(string $text): string
    {
        return preg_replace('~[\s\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+~u', ' ', $text) ?? preg_replace('~[^\x21-\x7e]+~', ' ', $text);
    }

    private static function wrongInput(string $message): SigningError
    {
        return new SigningError($message, 'wrong_input');
    }

    private static function customerId(array $customer): string
    {
        if (!self::fits($customer['id'] ?? null, '[A-Za-z0-9_][A-Za-z0-9._:-]{0,127}')) {
            throw self::wrongInput('A customer id has 1 to 128 letters, numbers and . _ : -');
        }
        return (string) $customer['id']; // the same text everywhere, also for a number
    }

    private static function requestPath(string $id): string
    {
        if (!self::fits($id, 'req_[a-z0-9]+')) {
            throw self::wrongInput('This is not the id of a request');
        }
        return '/v1/signature-requests/' . $id;
    }

    /**
     * Checks that a webhook comes from your signing service and is not older than five minutes, and returns the event:
     * ['id', 'type', 'occurredAt', 'data' => ['requestId', 'status', 'signerId', 'metadata']]. Otherwise it throws: answer 400 then.
     *
     *   $event = OsEdocsign\Signing::readWebhook(getallheaders(), file_get_contents('php://input'), $secrets);
     *
     * Where your server has no getallheaders(), give it $_SERVER instead. $rawBody is the body exactly as it arrived, before anything
     * reads it as JSON ($request->getContent() in Laravel and Symfony, with $request->headers->all()).
     * $secrets are all secrets that you saved for this customer. The same event can arrive twice, so remember 'id'.
     */
    public static function readWebhook(array $headers, string $rawBody, #[\SensitiveParameter] array $secrets, ?int $now = null): array
    {
        $header = [];
        foreach ($headers as $name => $value) {
            $name = preg_replace('~^http-~', '', strtr(strtolower((string) $name), '_', '-'));
            $header[$name] = is_array($value) ? ($value[0] ?? '') : $value;
        }
        $id = $header['webhook-id'] ?? '';
        $time = $header['webhook-timestamp'] ?? '';
        if ($id === '' || !self::fits($time, '[0-9]{1,12}')) {
            throw new SigningError('This is not a webhook of the signing service', 'webhook_unsigned');
        }
        if (abs(($now ?? time()) - (int) $time) > 300) {
            throw new SigningError('The webhook is too old, or the clock of this computer is wrong', 'webhook_old');
        }
        $given = explode(' ', $header['webhook-signature'] ?? '');
        foreach ($secrets as $secret) {
            // Without this, a setting that is empty by mistake would be a secret that everybody knows.
            if (!self::fits($secret, 'whsec_[A-Za-z0-9+/]{43}=')) {
                throw self::wrongInput('A webhook secret is missing or damaged');
            }
            $key = base64_decode(substr($secret, 6));
            $right = 'v1,' . base64_encode(hash_hmac('sha256', "$id.$time.$rawBody", $key, true));
            foreach ($given as $signature) {
                if (hash_equals($right, $signature)) {
                    return json_decode($rawBody, true, flags: JSON_THROW_ON_ERROR);
                }
            }
        }
        throw new SigningError('The signature of the webhook does not match', 'webhook_signature');
    }
}
