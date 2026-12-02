<?php declare(strict_types=1);
/**
 * SimpleDataUploadToOffice (fork of PrivateBin)
 *
 * @link      https://github.com/PrivateBin/PrivateBin
 * @license   https://www.opensource.org/licenses/zlib-license.php The zlib/libpng License
 */

namespace PrivateBin;

use Exception;

/**
 * Notifier
 *
 * Sends a plain text notification e-mail about new uploads, either via a
 * minimal SMTP client (STARTTLS / implicit TLS, AUTH LOGIN) or PHP mail().
 * The server never knows names, sender or contents of a transfer, so the
 * mail only contains counts, size and the link to the owner client.
 */
class Notifier
{
    /**
     * @access private
     * @var    array
     */
    private $_options;

    /**
     * @access private
     * @var    resource|null
     */
    private $_socket = null;

    /**
     * @access public
     * @param  array $options [notify] section of the configuration
     */
    public function __construct(array $options)
    {
        $this->_options = $options;
    }

    /**
     * @access public
     * @return bool
     */
    public function isEnabled(): bool
    {
        return trim((string) $this->_options['to']) !== '';
    }

    /**
     * send a mail, errors are logged and never thrown
     *
     * @access public
     * @param  string $body
     * @return bool
     */
    public function send(string $body): bool
    {
        if (!$this->isEnabled()) {
            return false;
        }
        $to = $this->_clean($this->_options['to']);
        $from = $this->_clean($this->_options['from'] ?: $this->_options['smtp_user'] ?: $to);
        $subject = '=?UTF-8?B?' . base64_encode($this->_clean($this->_options['subject'])) . '?=';
        $headers = [
            'From: ' . $from,
            'MIME-Version: 1.0',
            'Content-Type: text/plain; charset=UTF-8',
            'Content-Transfer-Encoding: 8bit',
            'Auto-Submitted: auto-generated',
        ];
        try {
            if (trim((string) $this->_options['smtp_host']) === '') {
                return mail($to, $subject, $body, implode("\r\n", $headers));
            }
            $this->_smtp($from, $to, array_merge([
                'To: ' . $to,
                'Subject: ' . $subject,
                'Date: ' . date('r'),
                'Message-ID: <' . bin2hex(random_bytes(12)) . '@' . (explode('@', $from)[1] ?? 'localhost') . '>',
            ], $headers), $body);
            return true;
        } catch (Exception $e) {
            error_log('notification mail failed: ' . $e->getMessage());
            return false;
        } finally {
            if ($this->_socket) {
                fclose($this->_socket);
                $this->_socket = null;
            }
        }
    }

    /**
     * @access private
     * @param  string $from
     * @param  string $to
     * @param  array  $headers
     * @param  string $body
     * @throws Exception
     */
    private function _smtp(string $from, string $to, array $headers, string $body)
    {
        $host = trim((string) $this->_options['smtp_host']);
        $secure = strtolower((string) $this->_options['smtp_secure']);
        $context = stream_context_create(['ssl' => ['verify_peer' => true, 'verify_peer_name' => true, 'peer_name' => $host]]);
        $this->_socket = stream_socket_client(
            ($secure === 'ssl' ? 'ssl://' : 'tcp://') . $host . ':' . (int) $this->_options['smtp_port'],
            $errno, $errstr, 15, STREAM_CLIENT_CONNECT, $context
        );
        if (!$this->_socket) {
            throw new Exception("connect to $host failed: $errstr");
        }
        stream_set_timeout($this->_socket, 15);
        $this->_expect(220);
        $helo = gethostname() ?: 'localhost';
        $this->_command('EHLO ' . $helo, 250);
        if ($secure === 'tls') {
            $this->_command('STARTTLS', 220);
            if (!stream_socket_enable_crypto($this->_socket, true, STREAM_CRYPTO_METHOD_TLSv1_2_CLIENT | STREAM_CRYPTO_METHOD_TLSv1_3_CLIENT)) {
                throw new Exception('STARTTLS failed');
            }
            $this->_command('EHLO ' . $helo, 250);
        }
        if ((string) $this->_options['smtp_user'] !== '') {
            $this->_command('AUTH LOGIN', 334);
            $this->_command(base64_encode((string) $this->_options['smtp_user']), 334);
            $this->_command(base64_encode((string) $this->_options['smtp_pass']), 235);
        }
        $this->_command('MAIL FROM:<' . $this->_address($from) . '>', 250);
        $this->_command('RCPT TO:<' . $this->_address($to) . '>', [250, 251]);
        $this->_command('DATA', 354);
        $message = implode("\r\n", $headers) . "\r\n\r\n" .
            preg_replace('/^\./m', '..', str_replace(["\r\n", "\n"], ["\n", "\r\n"], $body));
        $this->_command($message . "\r\n.", 250);
        $this->_command('QUIT', 221);
    }

    /**
     * @access private
     * @param  string    $line
     * @param  int|array $expected
     * @throws Exception
     */
    private function _command(string $line, $expected)
    {
        fwrite($this->_socket, $line . "\r\n");
        $this->_expect($expected);
    }

    /**
     * @access private
     * @param  int|array $expected
     * @throws Exception
     */
    private function _expect($expected)
    {
        $response = '';
        while (($line = fgets($this->_socket, 1024)) !== false) {
            $response .= $line;
            if (strlen($line) < 4 || $line[3] !== '-') {
                break;
            }
        }
        if (!in_array((int) substr($response, 0, 3), (array) $expected, true)) {
            throw new Exception('unexpected SMTP response: ' . trim($response));
        }
    }

    /**
     * plain address out of "Name <address>"
     *
     * @access private
     * @param  string $value
     * @return string
     */
    private function _address(string $value): string
    {
        return preg_match('/<([^>]+)>/', $value, $match) ? $match[1] : $value;
    }

    /**
     * strip line breaks against header injection
     *
     * @access private
     * @param  mixed $value
     * @return string
     */
    private function _clean($value): string
    {
        return trim(str_replace(["\r", "\n"], '', (string) $value));
    }
}
