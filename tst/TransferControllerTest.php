<?php declare(strict_types=1);

use PHPUnit\Framework\TestCase;
use PrivateBin\Data\Filesystem;
use PrivateBin\Persistence\ServerSalt;
use PrivateBin\Persistence\TrafficLimiter;
use PrivateBin\TransferController;

/**
 * API and page tests of the file transfer. The encryption itself happens in
 * the browser, the end-to-end flow is tested in js/test-transfer/.
 */
class TransferControllerTest extends TestCase
{
    const OWNER_TOKEN = 'owner-token-for-tests';

    protected $_data;

    protected $_path;

    protected $_ownerKey;

    public function setUp(): void
    {
        /* Setup Routine */
        $this->_path = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'privatebin_transfer';
        $this->_data = new Filesystem(['dir' => $this->_path]);
        ServerSalt::setStore($this->_data);
        TrafficLimiter::setStore($this->_data);
        $this->_ownerKey = base64_encode("\x04" . random_bytes(64));
        $this->configure();
    }

    public function tearDown(): void
    {
        /* Tear Down Routine */
        @unlink(CONF);
        Helper::confRestore();
        Helper::rmDir($this->_path);
    }

    /**
     * write the configuration, with changes to the [transfer] section
     */
    public function configure(array $transfer = [], array $main = [])
    {
        Helper::confBackup();
        $options = parse_ini_file(CONF_SAMPLE, true);
        $options['model_options']['dir'] = $this->_path;
        $options['traffic']['limit'] = 0;
        $options['main'] = $main + ($options['main'] ?? []);
        $options['transfer'] = $transfer + [
            'owner_public_key' => $this->_ownerKey,
            'owner_token_hash' => hash('sha256', self::OWNER_TOKEN),
            'dir'              => $this->_path . DIRECTORY_SEPARATOR . 'blobs',
            'chunksize'        => 65536,
        ] + ($options['transfer'] ?? []);
        Helper::createIniFile(CONF, $options);
    }

    /**
     * run one request, returns the status code and the decoded response
     */
    public function request(array $get, array $server = [], ?string $body = null): array
    {
        $_GET = $get;
        $_POST = [];
        $_SERVER = $server + ['REQUEST_METHOD' => $body === null ? 'GET' : 'POST', 'REMOTE_ADDR' => '::1'];
        $file = Helper::createTempFile();
        file_put_contents($file, (string) $body);
        TransferController::setInputStream($file);
        http_response_code(200);
        ob_start();
        new TransferController;
        $content = ob_get_clean();
        unlink($file);
        $json = json_decode($content, true);
        return [http_response_code(), $json === null ? $content : $json];
    }

    public function owner(array $server = []): array
    {
        return $server + ['HTTP_X_OWNER_TOKEN' => self::OWNER_TOKEN];
    }

    public static function cipher(int $length = 32): array
    {
        return ['iv' => base64_encode(random_bytes(12)), 'ct' => base64_encode(random_bytes($length))];
    }

    /**
     * upload one file with the given chunks, returns the finish response
     */
    public function upload(string $mode, array $chunks, array $extra = [], array $server = []): array
    {
        list($code, $init) = $this->request(['api' => 'init'], $server, json_encode([
            'mode' => $mode, 'files' => 1, 'total' => 100,
        ]));
        $this->assertSame(200, $code, 'init succeeds: ' . json_encode($init));
        $auth = ['HTTP_X_UPLOAD_TOKEN' => $init['token']];
        foreach ($chunks as $index => $chunk) {
            list($code) = $this->request(['api' => 'chunk', 'id' => $init['id'], 'f' => '0', 'c' => (string) $index], $auth, $chunk);
            $this->assertSame(200, $code, 'chunk ' . $index . ' accepted');
        }
        $finish = $extra + [
            'mode'     => $mode,
            'manifest' => self::cipher(),
            'sizes'    => [array_sum(array_map('strlen', $chunks))],
        ];
        if ($mode === 'inbox') {
            $finish += ['epk' => base64_encode("\x04" . random_bytes(64)), 'kid' => $this->keyId()];
        }
        list($code, $response) = $this->request(['api' => 'finish', 'id' => $init['id']], $auth, json_encode($finish));
        return [$code, $response + ['id' => $init['id']]];
    }

    public function keyId(): string
    {
        return substr(hash('sha256', base64_decode($this->_ownerKey)), 0, 16);
    }

    public function pageConfig(string $html): array
    {
        $this->assertMatchesRegularExpression('#<script type="application/json" id="config">(.*?)</script>#s', $html);
        preg_match('#<script type="application/json" id="config">(.*?)</script>#s', $html, $matches);
        return json_decode($matches[1], true);
    }

    /**
     * @runInSeparateProcess
     */
    public function testPages()
    {
        $this->configure([], ['name' => 'Test Office']);
        list($code, $html) = $this->request([]);
        $this->assertSame(200, $code);
        $this->assertStringContainsString('<title>Test Office</title>', $html, 'outputs title');
        $config = $this->pageConfig($html);
        $this->assertSame('upload', $config['page'], 'upload page by default');
        $this->assertSame($this->_ownerKey, $config['ownerKey'], 'outputs owner key');
        $this->assertSame($this->keyId(), $config['keyId'], 'outputs key id');

        list(, $html) = $this->request(['owner' => '']);
        $this->assertSame('owner', $this->pageConfig($html)['page'], 'owner page');
        list(, $html) = $this->request(['0123456789abcdef' => '']);
        $this->assertSame('download', $this->pageConfig($html)['page'], 'download page');
        list(, $html) = $this->request(['nothex' => '']);
        $this->assertSame('upload', $this->pageConfig($html)['page'], 'invalid id shows upload page');
    }

    /**
     * @runInSeparateProcess
     */
    public function testTemplateEscapesConfig()
    {
        $name = '<!--<script></script><script>alert(1)</script>';
        $this->configure([], ['name' => $name]);
        list(, $html) = $this->request([]);
        $this->assertStringNotContainsString('<script>alert(1)', $html, 'name is escaped everywhere');
        $this->assertStringNotContainsString('<!--', $html, 'no comment opener in the config script');
        $this->assertSame($name, $this->pageConfig($html)['name'], 'config survives escaping');
    }

    /**
     * @runInSeparateProcess
     */
    public function testInfo()
    {
        $this->configure(['allowed_types' => 'PDF, image, exe', 'sender' => 'bogus']);
        list($code, $info) = $this->request(['api' => 'info']);
        $this->assertSame(200, $code);
        $this->assertSame($this->_ownerKey, $info['ownerKey']);
        $this->assertSame(['pdf', 'image'], $info['allowedTypes'], 'unknown types are dropped');
        $this->assertSame('required', $info['sender'], 'invalid sender mode falls back to required');
        $this->assertSame(65536, $info['chunksize']);
    }

    /**
     * @runInSeparateProcess
     */
    public function testInitValidation()
    {
        $post = function (array $body, array $server = []) {
            return $this->request(['api' => 'init'], $server, json_encode($body))[0];
        };
        $this->assertSame(400, $post(['mode' => 'other', 'files' => 1, 'total' => 1]), 'unknown mode');
        $this->assertSame(413, $post(['mode' => 'inbox', 'files' => 0, 'total' => 1]), 'no files');
        $this->assertSame(413, $post(['mode' => 'inbox', 'files' => 101, 'total' => 1]), 'too many files');
        $this->assertSame(413, $post(['mode' => 'inbox', 'files' => 1, 'total' => 3 * 1024 ** 3]), 'too large');
        $this->assertSame(400, $this->request(['api' => 'init'], [], 'not json')[0], 'invalid json');
        $this->assertSame(405, $this->request(['api' => 'init'])[0], 'GET not allowed');
        $this->assertSame(400, $this->request(['api' => 'nope'])[0], 'unknown api');

        $this->configure(['owner_public_key' => '']);
        $this->assertSame(503, $post(['mode' => 'inbox', 'files' => 1, 'total' => 1]), 'inbox needs an owner key');

        $this->configure(['public_links' => false]);
        $this->assertSame(403, $post(['mode' => 'link', 'files' => 1, 'total' => 1]), 'links disabled for visitors');
        $this->assertSame(200, $post(['mode' => 'link', 'files' => 1, 'total' => 1], $this->owner()), 'owner can still create links');
    }

    /**
     * @runInSeparateProcess
     */
    public function testInboxUpload()
    {
        $chunk1 = random_bytes(65536 + 16);
        $chunk2 = random_bytes(100);
        list($code, $response) = $this->upload('inbox', [$chunk1, $chunk2]);
        $this->assertSame(200, $code, 'finish succeeds');
        $id = $response['id'];
        $this->assertTrue($this->_data->exists($id), 'record stored');

        list($code) = $this->request(['api' => 'get', 'id' => $id]);
        $this->assertSame(404, $code, 'visitors cannot read uploads to the owner');
        list($code) = $this->request(['api' => 'get', 'id' => $id], ['HTTP_X_OWNER_TOKEN' => 'wrong']);
        $this->assertSame(404, $code, 'wrong owner token');

        list($code, $record) = $this->request(['api' => 'get', 'id' => $id], $this->owner());
        $this->assertSame(200, $code);
        $this->assertSame('inbox', $record['mode']);
        $this->assertSame([65536 + 16 + 100], $record['sizes']);
        $this->assertArrayNotHasKey('salt', $record['meta'], 'salt is not handed out');
        $this->assertGreaterThan(time(), $record['meta']['expire_date'], 'inbox uploads expire');

        list($code, $blob) = $this->request(['api' => 'blob', 'id' => $id, 'f' => '0', 'c' => '1'], $this->owner());
        $this->assertSame(200, $code);
        $this->assertSame($chunk2, $blob, 'returns the second chunk byte-identical');
        list($code) = $this->request(['api' => 'blob', 'id' => $id, 'f' => '0', 'c' => '2'], $this->owner());
        $this->assertSame(400, $code, 'chunk beyond the end');

        list($code, $list) = $this->request(['api' => 'list'], $this->owner());
        $this->assertSame(200, $code);
        $this->assertSame([$id], array_column($list['transfers'], 'id'), 'owner lists uploads');
        $this->assertSame(403, $this->request(['api' => 'list'])[0], 'visitors cannot list');
    }

    /**
     * @runInSeparateProcess
     */
    public function testLinkUploadAndDelete()
    {
        list($code, $response) = $this->upload('link', [random_bytes(40)], ['expire' => '1day']);
        $this->assertSame(200, $code);
        $id = $response['id'];

        list($code, $record) = $this->request(['api' => 'get', 'id' => $id]);
        $this->assertSame(200, $code, 'anyone can read a link');
        $this->assertSame('link', $record['mode']);

        $delete = ['api' => 'delete', 'id' => $id];
        $this->assertSame(403, $this->request($delete, ['HTTP_X_DELETE_TOKEN' => 'wrong'], '')[0], 'wrong delete token');
        $this->assertSame(200, $this->request($delete, ['HTTP_X_DELETE_TOKEN' => $response['deletetoken']], '')[0], 'delete with token');
        $this->assertFalse($this->_data->exists($id), 'record deleted');
        $this->assertSame(404, $this->request(['api' => 'get', 'id' => $id])[0], 'gone after deletion');
        $this->assertSame(404, $this->request($delete, $this->owner(), '')[0], 'deleting twice');
    }

    /**
     * @runInSeparateProcess
     */
    public function testUploadValidation()
    {
        list(, $init) = $this->request(['api' => 'init'], [], json_encode(['mode' => 'link', 'files' => 1, 'total' => 10]));
        $chunk = ['api' => 'chunk', 'id' => $init['id'], 'f' => '0', 'c' => '0'];
        $auth = ['HTTP_X_UPLOAD_TOKEN' => $init['token']];

        $this->assertSame(403, $this->request($chunk, ['HTTP_X_UPLOAD_TOKEN' => 'wrong'], random_bytes(20))[0], 'wrong upload token');
        $this->assertSame(400, $this->request($chunk, $auth, random_bytes(10))[0], 'chunk shorter than the tag');
        $this->assertSame(400, $this->request($chunk, $auth, random_bytes(65536 + 17))[0], 'chunk too large');
        $this->assertSame(400, $this->request(['f' => '1'] + $chunk, $auth, random_bytes(20))[0], 'file index out of range');
        $this->assertSame(400, $this->request(['c' => '-1'] + $chunk, $auth, random_bytes(20))[0], 'negative chunk index');
        $this->assertSame(409, $this->request(['c' => '1'] + $chunk, $auth, random_bytes(20))[0], 'chunk out of order');
        $this->assertSame(200, $this->request($chunk, $auth, random_bytes(20))[0], 'valid chunk');

        $finish = function (array $body) use ($init, $auth) {
            return $this->request(['api' => 'finish', 'id' => $init['id']], $auth, json_encode($body + [
                'mode' => 'link', 'manifest' => self::cipher(), 'sizes' => [20], 'expire' => '1day',
            ]))[0];
        };
        $this->assertSame(409, $finish(['sizes' => [21]]), 'size mismatch');
        $this->assertSame(409, $finish(['sizes' => [20, 20]]), 'file count mismatch');
        $this->assertSame(400, $finish(['manifest' => ['iv' => 'x', 'ct' => 'y']]), 'invalid manifest');
        $this->assertSame(400, $finish(['expire' => 'forever']), 'unknown expiry');
        $this->assertSame(400, $finish(['owner' => ['epk' => base64_encode('short'), 'key' => self::cipher()]]), 'invalid owner key');
        $this->assertSame(200, $finish([]), 'valid finish');
        $this->assertSame(403, $finish([]), 'finishing twice');
    }

    /**
     * @runInSeparateProcess
     */
    public function testKeyChangeIsDetected()
    {
        list($code, $response) = $this->upload('inbox', [random_bytes(20)], ['kid' => '0000000000000000']);
        $this->assertSame(409, $code, 'upload for an old key is rejected');
        $this->assertStringContainsString('key has changed', $response['message']);
    }

    /**
     * @runInSeparateProcess
     */
    public function testExpiredTransfersAreRemoved()
    {
        list(, $response) = $this->upload('link', [random_bytes(20)], ['expire' => '5min']);
        $id = $response['id'];
        $record = $this->_data->read($id);
        $record['meta']['expire_date'] = time() - 1;
        $this->_data->delete($id);
        $this->_data->create($id, $record);
        $this->assertSame(404, $this->request(['api' => 'get', 'id' => $id])[0], 'expired transfer not found');
        $this->assertFalse($this->_data->exists($id), 'expired transfer deleted on access');
    }
}
