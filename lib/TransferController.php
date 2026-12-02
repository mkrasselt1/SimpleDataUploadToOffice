<?php declare(strict_types=1);
/**
 * SimpleDataUploadToOffice (fork of PrivateBin)
 *
 * @link      https://github.com/PrivateBin/PrivateBin
 * @license   https://www.opensource.org/licenses/zlib-license.php The zlib/libpng License
 */

namespace PrivateBin;

use Exception;
use JsonException;
use PrivateBin\Data\AbstractData;
use PrivateBin\Data\BlobStore;
use PrivateBin\Exception\ApiError;
use PrivateBin\Exception\TranslatedException;
use PrivateBin\Persistence\ServerSalt;
use PrivateBin\Persistence\TrafficLimiter;

/**
 * TransferController
 *
 * Zero knowledge file transfer. Files are encrypted in the browser, either
 * for the owner (ECDH P-256 + HKDF + AES-GCM, the uploader never learns a key
 * that would allow decrypting the upload later) or with a random key that is
 * only part of the URL fragment of a download link.
 *
 * Routes:
 *   GET  /                      upload page
 *   GET  /?owner                owner client
 *   GET  /?<id>                 download page of a link
 *   POST /?api=init             start an upload
 *   POST /?api=chunk&id&f&c     append an encrypted chunk
 *   POST /?api=finish&id        store the transfer record
 *   GET  /?api=get&id           transfer record
 *   GET  /?api=blob&id&f&c      encrypted chunk
 *   GET  /?api=info             public settings (owner key, limits) for scripts
 *   GET  /?api=list             all transfers (owner only)
 *   POST /?api=delete&id        delete (owner or delete token)
 */
class TransferController
{
    /**
     * version of the record format
     *
     * @const int
     */
    const FORMAT_VERSION = 3;

    /**
     * bytes of the AES-GCM authentication tag appended to every chunk
     *
     * @const int
     */
    const TAG_LENGTH = 16;

    /**
     * generic error, so existence of transfers isn't revealed
     *
     * @const string
     */
    const NOT_FOUND = 'Document does not exist, has expired or has been deleted.';

    /**
     * input stream to use for request bodies
     *
     * @access private
     * @static
     * @var    string
     */
    private static $_inputStream = 'php://input';

    /**
     * @access private
     * @var    Configuration
     */
    private $_conf;

    /**
     * @access private
     * @var    AbstractData
     */
    private $_store;

    /**
     * @access private
     * @var    BlobStore
     */
    private $_blobs;

    /**
     * @access private
     * @var    Model
     */
    private $_model;

    /**
     * constructor, handles the request
     *
     * @access public
     * @param  ?Configuration $config
     */
    public function __construct(?Configuration $config = null)
    {
        try {
            $this->_conf = $config ?? new Configuration();
            $this->_model = new Model($this->_conf);
            $this->_store = $this->_model->getStore();
            $this->_blobs = new BlobStore($this->_conf->getKey('dir', 'transfer'));
            ServerSalt::setStore($this->_store);
            I18n::setLanguageFallback($this->_conf->getKey('languagedefault'));
        } catch (Exception $e) {
            error_log($e->getMessage());
            http_response_code(500);
            echo 'Configuration error.';
            return;
        }

        $this->_noCache();
        $api = $_GET['api'] ?? null;
        if ($api === null) {
            $this->_view();
            return;
        }
        try {
            switch ($api) {
                case 'init':
                    $this->_requireMethod('POST');
                    $this->_init();
                    break;
                case 'chunk':
                    $this->_requireMethod('POST');
                    $this->_chunk();
                    break;
                case 'finish':
                    $this->_requireMethod('POST');
                    $this->_finish();
                    break;
                case 'get':
                    $this->_get();
                    break;
                case 'blob':
                    $this->_blob();
                    break;
                case 'info':
                    $this->_info();
                    break;
                case 'list':
                    $this->_list();
                    break;
                case 'delete':
                    $this->_requireMethod('POST');
                    $this->_delete();
                    break;
                default:
                    throw new ApiError('Invalid data.', 400);
            }
        } catch (ApiError $e) {
            $this->_json(['status' => 1, 'message' => I18n::_($e->getMessage())], $e->getCode());
        } catch (TranslatedException $e) {
            $this->_json(['status' => 1, 'message' => $e->getMessage()], 429);
        } catch (Exception $e) {
            error_log('transfer: ' . $e->getMessage());
            $this->_json(['status' => 1, 'message' => I18n::_('Error saving document. Sorry.')], 500);
        }
    }

    /**
     * override the request body stream, used in unit tests
     *
     * @access public
     * @static
     * @param  string $input
     */
    public static function setInputStream(string $input)
    {
        self::$_inputStream = $input;
    }

    /**
     * start an upload
     *
     * @access private
     * @throws Exception
     */
    private function _init()
    {
        $body = $this->_jsonBody();
        $mode = $body['mode'] ?? '';
        $files = $body['files'] ?? 0;
        $total = $body['total'] ?? -1;
        $isOwner = $this->_isOwner();

        if ($mode === 'inbox') {
            if ($this->_ownerKey() === '') {
                throw new ApiError('No recipient configured.', 503);
            }
        } elseif ($mode === 'link') {
            if (!$isOwner && !$this->_conf->getKey('public_links', 'transfer')) {
                throw new ApiError('Creating links is disabled.', 403);
            }
        } else {
            throw new ApiError('Invalid data.', 400);
        }
        if (!is_int($files) || $files < 1 || $files > $this->_conf->getKey('maxfiles', 'transfer')) {
            throw new ApiError('Too many files.', 413);
        }
        if (!is_int($total) || $total < 0 || $total > $this->_conf->getKey('maxsize', 'transfer')) {
            throw new ApiError('Files are too large.', 413);
        }

        if (!$isOwner) {
            TrafficLimiter::setConfiguration($this->_conf);
            TrafficLimiter::setStore($this->_store);
            TrafficLimiter::canPass();
        }

        // housekeeping: expired records and their contents, abandoned uploads
        $this->_model->purge();
        $this->_blobs->gc(function ($id) {
            return $this->_store->exists($id);
        }, $this->_conf->getKey('pending_timeout', 'transfer'));

        do {
            $id = bin2hex(random_bytes(8));
        } while ($this->_store->exists($id) || $this->_blobs->exists($id));
        if (!$this->_blobs->init($id, $files)) {
            throw new Exception('could not create blob directory');
        }
        $this->_json([
            'status'    => 0,
            'id'        => $id,
            'token'     => $this->_token('upload', $id),
            'chunksize' => $this->_chunkSize(),
        ]);
    }

    /**
     * append an encrypted chunk
     *
     * @access private
     */
    private function _chunk()
    {
        $id = $this->_pendingId();
        $file = $this->_intParam('f');
        $chunk = $this->_intParam('c');
        if ($file >= $this->_blobs->count($id)) {
            throw new ApiError('Invalid data.', 400);
        }
        $max = $this->_chunkSize() + self::TAG_LENGTH;
        $data = file_get_contents(self::$_inputStream, false, null, 0, $max + 1);
        $length = strlen((string) $data);
        if ($length < self::TAG_LENGTH || $length > $max) {
            throw new ApiError('Invalid data.', 400);
        }
        $offset = $chunk * $max;
        // plaintext limit plus the authentication tag of every chunk
        $maxsize = $this->_conf->getKey('maxsize', 'transfer');
        $limit = $maxsize + self::TAG_LENGTH * (intdiv($maxsize, $this->_chunkSize()) + 1 + $this->_blobs->count($id));
        if ($this->_blobs->totalSize($id) - $this->_blobs->size($id, $file) + $offset + $length > $limit) {
            throw new ApiError('Files are too large.', 413);
        }
        if (!$this->_blobs->append($id, $file, $offset, $data)) {
            throw new ApiError('Upload out of order, please retry.', 409);
        }
        $this->_json(['status' => 0]);
    }

    /**
     * validate and store the transfer record
     *
     * @access private
     * @throws Exception
     */
    private function _finish()
    {
        $id = $this->_pendingId();
        $body = $this->_jsonBody();
        $mode = $body['mode'] ?? '';
        $record = [
            'v'        => self::FORMAT_VERSION,
            'mode'     => $mode,
            'cs'       => $this->_chunkSize(),
            'manifest' => $this->_cipher($body['manifest'] ?? null, 262144),
            'sizes'    => [],
            'meta'     => ['created' => time()],
        ];

        if ($mode === 'inbox') {
            $record['epk'] = $this->_publicKey($body['epk'] ?? null);
            $record['kid'] = $this->_keyId();
            if (($body['kid'] ?? '') !== $record['kid']) {
                throw new ApiError('The recipient key has changed, please reload the page.', 409);
            }
            $expire = $this->_conf->getKey('inbox_expire', 'transfer');
        } elseif ($mode === 'link') {
            if (isset($body['owner'])) {
                $record['owner'] = [
                    'epk' => $this->_publicKey($body['owner']['epk'] ?? null),
                    'key' => $this->_cipher($body['owner']['key'] ?? null, 128),
                ];
            }
            $expire = $body['expire'] ?? $this->_conf->getKey('default', 'expire');
        } else {
            throw new ApiError('Invalid data.', 400);
        }

        $expireOptions = $this->_conf->getSection('expire_options');
        if (!is_string($expire) || !array_key_exists($expire, $expireOptions)) {
            throw new ApiError('Invalid data.', 400);
        }
        if ($expireOptions[$expire] > 0) {
            $record['meta']['expire_date'] = time() + $expireOptions[$expire];
        }

        // the client states the sizes it uploaded, they have to match what arrived
        $sizes = $body['sizes'] ?? null;
        $count = $this->_blobs->count($id);
        if (!is_array($sizes) || count($sizes) !== $count) {
            throw new ApiError('Upload incomplete, please retry.', 409);
        }
        foreach (array_values($sizes) as $i => $size) {
            if (!is_int($size) || $size < self::TAG_LENGTH || $this->_blobs->size($id, $i) !== $size) {
                throw new ApiError('Upload incomplete, please retry.', 409);
            }
            $record['sizes'][] = $size;
        }

        if (!$this->_store->create($id, $record)) {
            throw new Exception('could not store record');
        }
        $this->_blobs->finalize($id);
        $this->_json([
            'status'      => 0,
            'id'          => $id,
            'deletetoken' => $this->_token('delete', $id),
        ]);

        if ($mode === 'inbox') {
            $this->_notify($record);
        }
    }

    /**
     * mail the owner about a new upload, after the response went out
     *
     * @access private
     * @param  array $record
     */
    private function _notify(array $record)
    {
        $notifier = new Notifier($this->_conf->getSection('notify'));
        if (!$notifier->isEnabled()) {
            return;
        }
        if (function_exists('fastcgi_finish_request')) {
            fastcgi_finish_request();
        }
        $count = count($record['sizes']);
        $size = Filter::formatHumanReadableSize(
            max(0, array_sum($record['sizes']) - self::TAG_LENGTH * $count)
        );
        $https = !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off';
        $url = ($https ? 'https://' : 'http://') . (new Request)->getHost() .
            (new Request)->getRequestUri() . '?owner';
        $notifier->send(
            'Hallo,' . "\n\n" .
            'über ' . $this->_conf->getKey('name') . ' wurden ' .
            ($count === 1 ? '1 Datei' : $count . ' Dateien') . ' (ca. ' . $size . ') ' .
            'am ' . date('d.m.Y \u\m H:i') . ' Uhr übertragen.' . "\n\n" .
            'Absender, Nachricht und Dateien sind Ende-zu-Ende-verschlüsselt und lassen ' .
            'sich nur im Empfangsbereich öffnen:' . "\n" . $url . "\n\n" .
            '-- ' . "\n" . 'Automatische Benachrichtigung, bitte nicht antworten.' . "\n"
        );
    }

    /**
     * public settings for scripts uploading to the owner
     *
     * @access private
     */
    private function _info()
    {
        $this->_json([
            'status'      => 0,
            'ownerKey'    => $this->_ownerKey(),
            'keyId'       => $this->_keyId(),
            'chunksize'   => $this->_chunkSize(),
            'maxSize'     => $this->_conf->getKey('maxsize', 'transfer'),
            'maxFiles'    => $this->_conf->getKey('maxfiles', 'transfer'),
            'publicLinks' => $this->_conf->getKey('public_links', 'transfer'),
            'sender'      => $this->_senderMode(),
            'allowedTypes' => $this->_allowedTypes(),
        ]);
    }

    /**
     * allowed file type categories, empty if everything is allowed
     *
     * @access private
     * @return array
     */
    private function _allowedTypes(): array
    {
        $types = array_map('trim', explode(',', strtolower((string) $this->_conf->getKey('allowed_types', 'transfer'))));
        return array_values(array_intersect($types, ['image', 'pdf', 'docx', 'xlsx', 'pptx', 'doc', 'eml']));
    }

    /**
     * @access private
     * @return string
     */
    private function _senderMode(): string
    {
        $mode = $this->_conf->getKey('sender', 'transfer');
        return in_array($mode, ['required', 'optional', 'off'], true) ? $mode : 'required';
    }

    /**
     * return a transfer record
     *
     * @access private
     */
    private function _get()
    {
        $id = $this->_idParam();
        $this->_json(['status' => 0, 'id' => $id] + $this->_readRecord($id));
    }

    /**
     * output an encrypted chunk
     *
     * @access private
     */
    private function _blob()
    {
        $id = $this->_idParam();
        $record = $this->_readRecord($id);
        $file = $this->_intParam('f');
        $chunk = $this->_intParam('c');
        if ($file >= count($record['sizes'])) {
            throw new ApiError('Invalid data.', 400);
        }
        $chunkLength = $record['cs'] + self::TAG_LENGTH;
        $offset = $chunk * $chunkLength;
        $size = $record['sizes'][$file];
        if ($offset >= $size) {
            throw new ApiError('Invalid data.', 400);
        }
        $length = min($chunkLength, $size - $offset);
        header('Content-Type: application/octet-stream');
        header('Content-Length: ' . $length);
        header('X-Content-Type-Options: nosniff');
        header('Cross-Origin-Resource-Policy: same-origin');
        $this->_blobs->output($id, $file, $offset, $length);
    }

    /**
     * list all transfers for the owner
     *
     * @access private
     */
    private function _list()
    {
        if (!$this->_isOwner()) {
            throw new ApiError('Not allowed.', 403);
        }
        $this->_model->purge();
        $transfers = [];
        foreach ($this->_store->getAllPastes() as $id) {
            $record = $this->_store->read($id);
            if (!is_array($record) || ($record['v'] ?? 0) !== self::FORMAT_VERSION) {
                continue;
            }
            if ($this->_isExpired($record)) {
                $this->_remove($id);
                continue;
            }
            $transfers[] = ['id' => $id] + $record;
        }
        usort($transfers, function ($a, $b) {
            return $b['meta']['created'] <=> $a['meta']['created'];
        });
        $this->_json(['status' => 0, 'transfers' => $transfers]);
    }

    /**
     * delete a transfer
     *
     * @access private
     */
    private function _delete()
    {
        $id = $this->_idParam();
        $token = $_SERVER['HTTP_X_DELETE_TOKEN'] ?? '';
        if (!$this->_isOwner() && !hash_equals($this->_token('delete', $id), (string) $token)) {
            throw new ApiError('Wrong deletion token. Document was not deleted.', 403);
        }
        if (!$this->_store->exists($id)) {
            throw new ApiError(self::NOT_FOUND, 404);
        }
        $this->_remove($id);
        $this->_json(['status' => 0, 'id' => $id]);
    }

    /**
     * render one of the pages
     *
     * @access private
     */
    private function _view()
    {
        $page = 'upload';
        if (array_key_exists('owner', $_GET)) {
            $page = 'owner';
        } else {
            foreach ($_GET as $key => $value) {
                if ($value === '' && preg_match('#\A[a-f0-9]{16}\z#', (string) $key)) {
                    $page = 'download';
                }
            }
        }

        $expireOptions = [];
        foreach ($this->_conf->getSection('expire_options') as $key => $seconds) {
            if ($seconds > 0) {
                $expireOptions[$key] = $seconds;
            }
        }
        $config = [
            'page'        => $page,
            'name'        => $this->_conf->getKey('name'),
            'ownerKey'    => $this->_ownerKey(),
            'keyId'       => $this->_keyId(),
            'publicLinks' => $this->_conf->getKey('public_links', 'transfer'),
            'sender'      => $this->_senderMode(),
            'allowedTypes' => $this->_allowedTypes(),
            'maxSize'     => $this->_conf->getKey('maxsize', 'transfer'),
            'maxFiles'    => $this->_conf->getKey('maxfiles', 'transfer'),
            'expire'      => $expireOptions,
            'expireDefault' => $this->_conf->getKey('default', 'expire'),
            'inboxExpire' => $this->_conf->getSection('expire_options')[$this->_conf->getKey('inbox_expire', 'transfer')] ?? 0,
        ];

        header('Content-Security-Policy: ' . $this->_conf->getKey('cspheader'));
        header('Cross-Origin-Resource-Policy: same-origin');
        header('Permissions-Policy: browsing-topics=()');
        header('Referrer-Policy: no-referrer');
        header('X-Content-Type-Options: nosniff');
        header('X-Frame-Options: deny');

        $view = new View;
        $view->assign('NAME', $config['name']);
        $view->assign('PAGE', $page);
        // JSON_HEX_TAG: no < or > can end the script element or open a comment in it
        $view->assign('CONFIG', json_encode($config, JSON_HEX_TAG | JSON_HEX_AMP | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR));
        $view->assign('VERSION', Controller::VERSION . '-t1');
        $view->assign('NOTICE', $this->_conf->getKey('notice'));
        $view->draw('transfer');
    }

    /**
     * read a record that the current client may access
     *
     * @access private
     * @param  string $id
     * @return array
     */
    private function _readRecord(string $id): array
    {
        $record = $this->_store->read($id);
        if (!is_array($record) || ($record['v'] ?? 0) !== self::FORMAT_VERSION) {
            throw new ApiError(self::NOT_FOUND, 404);
        }
        if ($this->_isExpired($record)) {
            $this->_remove($id);
            throw new ApiError(self::NOT_FOUND, 404);
        }
        // uploads to the owner are only handed out to the owner client
        if ($record['mode'] !== 'link' && !$this->_isOwner()) {
            throw new ApiError(self::NOT_FOUND, 404);
        }
        unset($record['meta']['salt']);
        return $record;
    }

    /**
     * @access private
     * @param  array $record
     * @return bool
     */
    private function _isExpired(array $record): bool
    {
        return ($record['meta']['expire_date'] ?? PHP_INT_MAX) < time();
    }

    /**
     * @access private
     * @param  string $id
     */
    private function _remove(string $id)
    {
        $this->_store->delete($id);
        $this->_blobs->delete($id);
    }

    /**
     * id of an upload in progress, authenticated by its upload token
     *
     * @access private
     * @return string
     */
    private function _pendingId(): string
    {
        $id = $this->_idParam();
        $token = (string) ($_SERVER['HTTP_X_UPLOAD_TOKEN'] ?? '');
        if (!hash_equals($this->_token('upload', $id), $token) || !$this->_blobs->isPending($id)) {
            throw new ApiError('Upload expired, please start again.', 403);
        }
        return $id;
    }

    /**
     * @access private
     * @return string
     */
    private function _idParam(): string
    {
        $id = (string) ($_GET['id'] ?? '');
        if (!preg_match('#\A[a-f0-9]{16}\z#', $id)) {
            throw new ApiError('Invalid document ID.', 400);
        }
        return $id;
    }

    /**
     * @access private
     * @param  string $name
     * @return int
     */
    private function _intParam(string $name): int
    {
        $value = (string) ($_GET[$name] ?? '');
        if (!preg_match('#\A(0|[1-9][0-9]{0,8})\z#', $value)) {
            throw new ApiError('Invalid data.', 400);
        }
        return (int) $value;
    }

    /**
     * validate an encrypted blob {iv, ct} given as base64
     *
     * @access private
     * @param  mixed $cipher
     * @param  int   $maxLength
     * @return array
     */
    private function _cipher($cipher, int $maxLength): array
    {
        if (!is_array($cipher) || count($cipher) !== 2 ||
            !is_string($cipher['iv'] ?? null) || !is_string($cipher['ct'] ?? null)
        ) {
            throw new ApiError('Invalid data.', 400);
        }
        $iv = base64_decode($cipher['iv'], true);
        $ct = base64_decode($cipher['ct'], true);
        if ($iv === false || strlen($iv) !== 12 || $ct === false ||
            strlen($ct) < self::TAG_LENGTH || strlen($cipher['ct']) > $maxLength
        ) {
            throw new ApiError('Invalid data.', 400);
        }
        return ['iv' => $cipher['iv'], 'ct' => $cipher['ct']];
    }

    /**
     * validate an uncompressed P-256 public key given as base64
     *
     * @access private
     * @param  mixed $key
     * @return string
     */
    private function _publicKey($key): string
    {
        $raw = is_string($key) ? base64_decode($key, true) : false;
        if ($raw === false || strlen($raw) !== 65 || $raw[0] !== "\x04") {
            throw new ApiError('Invalid data.', 400);
        }
        return $key;
    }

    /**
     * @access private
     * @return string
     */
    private function _ownerKey(): string
    {
        return trim((string) $this->_conf->getKey('owner_public_key', 'transfer'));
    }

    /**
     * fingerprint of the owner key, so clients notice key changes
     *
     * @access private
     * @return string
     */
    private function _keyId(): string
    {
        $key = $this->_ownerKey();
        return $key === '' ? '' : substr(hash('sha256', (string) base64_decode($key)), 0, 16);
    }

    /**
     * @access private
     * @return bool
     */
    private function _isOwner(): bool
    {
        $hash = strtolower(trim((string) $this->_conf->getKey('owner_token_hash', 'transfer')));
        $token = (string) ($_SERVER['HTTP_X_OWNER_TOKEN'] ?? '');
        return strlen($hash) === 64 && $token !== '' && hash_equals($hash, hash('sha256', $token));
    }

    /**
     * @access private
     * @return int
     */
    private function _chunkSize(): int
    {
        return max(65536, (int) $this->_conf->getKey('chunksize', 'transfer'));
    }

    /**
     * @access private
     * @param  string $purpose
     * @param  string $id
     * @return string
     */
    private function _token(string $purpose, string $id): string
    {
        return hash_hmac('sha256', $purpose . $id, ServerSalt::get());
    }

    /**
     * @access private
     * @return array
     */
    private function _jsonBody(): array
    {
        try {
            $input = (string) file_get_contents(self::$_inputStream, false, null, 0, 1048576);
            $body = Json::decode($input);
        } catch (JsonException $e) {
            throw new ApiError('Invalid data.', 400);
        }
        if (!is_array($body)) {
            throw new ApiError('Invalid data.', 400);
        }
        return $body;
    }

    /**
     * @access private
     * @param  string $method
     */
    private function _requireMethod(string $method)
    {
        if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== $method) {
            throw new ApiError('Invalid data.', 405);
        }
    }

    /**
     * @access private
     */
    private function _noCache()
    {
        header('Cache-Control: no-store, no-cache, no-transform, must-revalidate');
        header('Pragma: no-cache');
        header('Expires: ' . gmdate('D, d M Y H:i:s \G\M\T'));
    }

    /**
     * @access private
     * @param  array $data
     * @param  int   $code
     */
    private function _json(array $data, int $code = 200)
    {
        http_response_code($code);
        header('Content-Type: ' . Request::MIME_JSON);
        header('X-Content-Type-Options: nosniff');
        echo Json::encode($data);
    }
}

