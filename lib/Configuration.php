<?php declare(strict_types=1);
/**
 * PrivateBin
 *
 * a zero-knowledge paste bin
 *
 * @link      https://github.com/PrivateBin/PrivateBin
 * @copyright 2012 Sébastien SAUVAGE (sebsauvage.net)
 * @license   https://www.opensource.org/licenses/zlib-license.php The zlib/libpng License
 */

namespace PrivateBin;

use Exception;
use PrivateBin\Exception\TranslatedException;

/**
 * Configuration
 *
 * parses configuration file, ensures default values present
 */
class Configuration
{
    /**
     * parsed configuration
     *
     * @var array
     */
    protected $_configuration;

    /**
     * default configuration
     *
     * @var array
     */
    private static $_defaults = [
        'main' => [
            'name'                     => 'SimpleDataUploadToOffice',
            'basepath'                 => '',
            'discussion'               => true,
            'opendiscussion'           => false,
            'discussiondatedisplay'    => true,
            'password'                 => true,
            'fileupload'               => false,
            'burnafterreadingselected' => false,
            'defaultformatter'         => 'plaintext',
            'syntaxhighlightingtheme'  => '',
            'sizelimit'                => 10485760,
            'templateselection'        => false,
            'template'                 => 'bootstrap5',
            'availabletemplates'       => [
                'bootstrap5',
            ],
            'info'                     => 'More information on the <a href=\'https://privatebin.info/\'>project page</a>.',
            'notice'                   => '',
            'languageselection'        => false,
            'languagedefault'          => '',
            'urlshortener'             => '',
            'shortenbydefault'         => false,
            'qrcode'                   => true,
            'email'                    => true,
            'icon'                     => 'jdenticon',
            'cspheader'                => 'default-src \'none\'; base-uri \'self\'; form-action \'none\'; manifest-src \'self\'; connect-src * blob:; script-src \'self\' \'wasm-unsafe-eval\'; style-src \'self\'; font-src \'self\'; frame-ancestors \'none\'; frame-src blob:; img-src \'self\' data: blob:; media-src blob:; object-src blob:; sandbox allow-same-origin allow-scripts allow-forms allow-modals allow-downloads',
            'httpwarning'              => true,
            'compression'              => 'zlib',
        ],
        'expire' => [
            'default' => '1week',
        ],
        'expire_options' => [
            '5min'   => 300,
            '10min'  => 600,
            '1hour'  => 3600,
            '1day'   => 86400,
            '1week'  => 604800,
            '1month' => 2592000,
            '1year'  => 31536000,
            'never'  => 0,
        ],
        'formatter_options' => [
            'plaintext'          => 'Plain Text',
            'syntaxhighlighting' => 'Source Code',
            'markdown'           => 'Markdown',
        ],
        'traffic' => [
            'limit'     => 10,
            'header'    => '',
            'exempted'  => '',
            'creators'  => '',
        ],
        'purge' => [
            'limit'     => 300,
            'batchsize' => 10,
        ],
        'model' => [
            'class' => 'Filesystem',
        ],
        'model_options' => [
            'dir' => 'data',
        ],
        'transfer' => [
            // base64 encoded raw P-256 public key of the owner client
            'owner_public_key' => '',
            // sha256 hex digest of the owner access token
            'owner_token_hash' => '',
            // allow uploaders to create download links instead of sending to the owner
            'public_links'     => true,
            // maximum total size of all files in a single transfer, in bytes
            'maxsize'          => 2147483648,
            // maximum number of files per transfer
            'maxfiles'         => 100,
            // plaintext bytes per encrypted upload request, webserver body limits must allow this + 16 bytes
            'chunksize'        => 4194304,
            // key of [expire_options] used for transfers to the owner
            'inbox_expire'     => '1month',
            // seconds after which unfinished uploads are discarded
            'pending_timeout'  => 86400,
            // name and e-mail of the sender on uploads to the owner: required, optional or off
            'sender'           => 'required',
            // comma separated file type categories detected by content, empty allows everything:
            // image, pdf, docx, xlsx, pptx, doc (legacy Office), eml
            'allowed_types'    => '',
            // directory for the encrypted file contents
            'dir'              => 'data' . DIRECTORY_SEPARATOR . 'blobs',
        ],
        'notify' => [
            // e-mail address that is notified about new uploads, empty to disable
            'to'          => '',
            'from'        => '',
            'subject'     => 'Neue Dateien empfangen',
            // SMTP server, PHP mail() is used if empty
            'smtp_host'   => '',
            'smtp_port'   => 587,
            // tls (STARTTLS), ssl (implicit TLS) or none
            'smtp_secure' => 'tls',
            'smtp_user'   => '',
            'smtp_pass'   => '',
        ],
        'yourls' => [
            'signature' => '',
            'apiurl'    => '',
        ],
        'shlink' => [
            'apikey'    => '',
            'apiurl'    => '',
        ],
        'chhoto' => [
            'apikey'    => '',
            'apiurl'    => '',
        ],
        // update this array when adding/changing/removing js files
        'sri' => [
            'js/base-x-5.0.1.js'     => 'sha512-lQWkkR3RoR+UnEUmpGDW1oU42cNFC3DqTTlzyavWPsEnRUC3AsgeDIULVZS/sgYtGcGYf9hkdfmFZxoQTlADqg==',
            'js/bootstrap-5.3.8.js'  => 'sha512-HJ7pgzIh9FY4uOYOVIOX+gOSIgFihDYqvn+xne/jItg/x1uRvyFK6YZEh8/8n7gJ98IIMDMmbh45Jfh3PPG+tw==',
            'js/dark-mode-switch.js' => 'sha512-wY9LVJ7/8cJJ552QY+v+nyyKy422/rSHoalQfUcGvexiLjeKh0T0ts5+3QPpHzbneiY/yG+tRAyltvlxuoZaKQ==',
            'js/kjua-0.10.0.js'      => 'sha512-4OWnknAe/sab+CPPsPSy1ZSSF8hpsao/pw9rdSjM1K4n4Pi1YxtbKjmgX3blp463n4L1i0DnUGqqAwQQn+BA1g==',
            'js/legacy.js'           => 'sha512-9NMBmS2+EEDrUMewsUoHes5PcJF2BLiuN1Rl3mFY8Ybb+kEmPkwEBIfbuza1WkaD5KeN/5XIwfLEIagsrlKuOA==',
            'js/prettify.js'         => 'sha512-8Yo8AyWGdIAIogswah43R44ykWSTkNhgYaR4fsn49WSIsZ6GQF8HgO5ZbomYG7N459Rd2Ycl+JZTmJWovIy5TA==',
            'js/privatebin.js'       => 'sha512-pPx+J4CSxfwF4KnshCztdQGBvlw8D4pI1PyLJ6oFy5px5jeIfK09XPvh+OZ74zd57TncHApEpYQ1EYQvtsyU3Q==',
            'js/purify-3.4.17.js'    => 'sha512-+/Kb/Pr2rOsdWzfpwLsIejHIpPF6FGniIkEzxn3U0UmxXsGPY82J3k32owduDx25LIFaH17zpd2jrvceeBTgxQ==',
            'js/showdown-2.1.0.js'   => 'sha512-dvEawkkakwSF0zTRvnCwdJ9zBS3FmVSUwdFxtW7bVf7nHxT9RIO/rdJgqj5KJyTk5mBwbakCq7zkQS74H70b7Q==',
            'js/transfer-core.js'    => 'sha512-poyOQNbhLqDHTCp+Znl9upZ8YAygrwYt0hgLZ7Yw0/9cvHHYxAYva4C6hD024ysisSL816GoedA/59EJ6KBBDw==',
            'js/transfer-zip.js'     => 'sha512-R60M9z4oMYIINTsaync1NdB0G7OIJh1DfSyIHAMqP1+Oz3GEUXs0SdDK5qDfxYqAZZm16nCiW+rJS0uilkLYpw==',
            'js/transfer.js'         => 'sha512-6059NC+tL0NEr+P9oIAtKfa78JZDFbZK4GwBrfVcpU0jA10yXFFImP9szryibzk+yDmjuVrdKvBy9OdJtjNxHw==',
            'js/zlib-1.3.2.js'       => 'sha512-9dsyP6TlnywTwu8MHkX8hrv80BkWtwGn2qd/sXxqkWoUv0KQ6dQBBZm7Uhebldl2xJ/5QlzlYjhee9OFgURlLA==',
            'js/zlib.js'             => 'sha512-+cYOciay49Fj3r0Pvy1OhWzEZyjdWMm0RSq5Xz6ZB2bDxnF+l/KpC6gDhzuenFjPZrAEZ91KofnOICYGppTy1w==',
        ],
    ];

    /**
     * parse configuration file and ensure default configuration values are present
     *
     * @throws TranslatedException
     */
    public function __construct()
    {
        $basePaths = [];
        $config = [];
        $configPath = getenv('CONFIG_PATH');
        if ($configPath !== false && !empty($configPath)) {
            $basePaths[] = $configPath;
        }
        $basePaths[] = PATH . 'cfg';
        foreach ($basePaths as $basePath) {
            $configFile = $basePath . DIRECTORY_SEPARATOR . 'conf.php';
            if (is_readable($configFile)) {
                $config = parse_ini_file($configFile, true);
                foreach (['main', 'model', 'model_options'] as $section) {
                    if (!array_key_exists($section, $config)) {
                        $name = $config['main']['name'] ?? self::getDefaults()['main']['name'];
                        throw new TranslatedException(['%s requires configuration section [%s] to be present in configuration file.', I18n::_($name), $section], 2);
                    }
                }
                break;
            }
        }

        $opts = '_options';
        foreach (self::getDefaults() as $section => $values) {
            // fill missing sections with default values
            if (!array_key_exists($section, $config) || count($config[$section]) === 0) {
                $this->_configuration[$section] = $values;
                if (array_key_exists('dir', $this->_configuration[$section])) {
                    $this->_configuration[$section]['dir'] = PATH . $this->_configuration[$section]['dir'];
                }
                continue;
            }
            // provide different defaults for database model
            elseif (
                $section === 'model_options' &&
                $this->_configuration['model']['class'] === 'Database'
            ) {
                $values = [
                    'dsn' => 'sqlite:' . PATH . 'data' . DIRECTORY_SEPARATOR . 'db.sq3',
                    'tbl' => null,
                    'usr' => null,
                    'pwd' => null,
                    'opt' => [],
                ];
            } elseif (
                $section === 'model_options' &&
                $this->_configuration['model']['class'] === 'GoogleCloudStorage'
            ) {
                $values = [
                    'bucket'     => getenv('PRIVATEBIN_GCS_BUCKET') ? getenv('PRIVATEBIN_GCS_BUCKET') : null,
                    'prefix'     => 'pastes',
                    'uniformacl' => false,
                ];
            } elseif (
                $section === 'model_options' &&
                $this->_configuration['model']['class'] === 'S3Storage'
            ) {
                $values = [
                    'region'                  => null,
                    'version'                 => null,
                    'endpoint'                => null,
                    'accesskey'               => null,
                    'secretkey'               => null,
                    'use_path_style_endpoint' => null,
                    'bucket'                  => null,
                    'prefix'                  => '',
                ];
            }

            // "*_options" sections don't require all defaults to be set
            if (
                $section !== 'model_options' &&
                ($from = strlen($section) - strlen($opts)) >= 0 &&
                strpos($section, $opts, $from) !== false
            ) {
                if (is_int(current($values))) {
                    $config[$section] = array_map('intval', $config[$section]);
                }
                $this->_configuration[$section] = $config[$section];
            }
            // check for missing keys and set defaults if necessary
            else {
                // preserve configured SRI hashes
                if ($section === 'sri' && array_key_exists($section, $config)) {
                    $this->_configuration[$section] = $config[$section];
                }
                foreach ($values as $key => $val) {
                    if ($key === 'dir') {
                        $val = PATH . $val;
                    }
                    $result = $val;
                    if (array_key_exists($key, $config[$section])) {
                        if ($val === null) {
                            $result = $config[$section][$key];
                        } elseif (is_bool($val)) {
                            $val = strtolower($config[$section][$key]);
                            if (in_array($val, ['true', 'yes', 'on'])) {
                                $result = true;
                            } elseif (in_array($val, ['false', 'no', 'off'])) {
                                $result = false;
                            } else {
                                $result = (bool) $config[$section][$key];
                            }
                        } elseif (is_int($val)) {
                            $result = (int) $config[$section][$key];
                        } elseif (is_string($val) && !empty($config[$section][$key])) {
                            $result = (string) $config[$section][$key];
                        } elseif (is_array($val) && is_array($config[$section][$key])) {
                            $result = $config[$section][$key];
                        }
                    }
                    $this->_configuration[$section][$key] = $result;
                }
            }
        }

        // ensure a valid expire default key is set
        if (!array_key_exists($this->_configuration['expire']['default'], $this->_configuration['expire_options'])) {
            $this->_configuration['expire']['default'] = key($this->_configuration['expire_options']);
        }

        // ensure the basepath ends in a slash, if one is set
        if (
            !empty($this->_configuration['main']['basepath']) &&
            substr_compare($this->_configuration['main']['basepath'], '/', -1) !== 0
        ) {
            $this->_configuration['main']['basepath'] .= '/';
        }
    }

    /**
     * get configuration as array
     *
     * @return array
     */
    public function get()
    {
        return $this->_configuration;
    }

    /**
     * get default configuration as array
     *
     * @return array
     */
    public static function getDefaults()
    {
        return self::$_defaults;
    }

    /**
     * get a key from the configuration, typically the main section or all keys
     *
     * @param string $key
     * @param string $section defaults to main
     * @throws Exception
     * @return mixed
     */
    public function getKey($key, $section = 'main')
    {
        $options = $this->getSection($section);
        if (!array_key_exists($key, $options)) {
            throw new Exception(I18n::_('Invalid data.') . " $section / $key", 4);
        }
        return $this->_configuration[$section][$key];
    }

    /**
     * get a section from the configuration, must exist
     *
     * @param string $section
     * @throws TranslatedException
     * @return mixed
     */
    public function getSection($section)
    {
        if (!array_key_exists($section, $this->_configuration)) {
            throw new TranslatedException(['%s requires configuration section [%s] to be present in configuration file.', I18n::_($this->getKey('name')), $section], 3);
        }
        return $this->_configuration[$section];
    }
}
