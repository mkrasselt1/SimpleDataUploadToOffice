<?php declare(strict_types=1);
/**
 * SimpleDataUploadToOffice (fork of PrivateBin)
 *
 * @link      https://github.com/PrivateBin/PrivateBin
 * @license   https://www.opensource.org/licenses/zlib-license.php The zlib/libpng License
 */

namespace PrivateBin\Data;

use DirectoryIterator;
use GlobIterator;

/**
 * BlobStore
 *
 * Stores the encrypted file contents of transfers on the filesystem. The
 * transfer records themselves (encrypted manifest, sizes, expiry) live in the
 * regular PrivateBin data store. Every transfer gets a directory containing one
 * append-only file per transferred file. While an upload is in progress, a
 * "pending" marker holds the time the upload was started.
 */
class BlobStore
{
    /**
     * glob() pattern of a transfer directory below the base path
     *
     * @const string
     */
    const DIR_PATTERN = DIRECTORY_SEPARATOR . '[a-f0-9][a-f0-9]' . DIRECTORY_SEPARATOR .
        Filesystem::ID_PATTERN;

    /**
     * base path
     *
     * @access private
     * @var    string
     */
    private $_path;

    /**
     * @access public
     * @param  string $path
     */
    public function __construct(string $path)
    {
        $this->_path = rtrim($path, '/\\');
        if (!is_dir($this->_path)) {
            mkdir($this->_path, 0700, true);
        }
        $htaccess = $this->_path . DIRECTORY_SEPARATOR . '.htaccess';
        if (!is_file($htaccess)) {
            file_put_contents($htaccess, Filesystem::HTACCESS_LINE . PHP_EOL, LOCK_EX);
        }
    }

    /**
     * prepare an empty transfer directory
     *
     * @access public
     * @param  string $id
     * @param  int    $files
     * @return bool
     */
    public function init(string $id, int $files): bool
    {
        $dir = $this->_dir($id);
        if (is_dir($dir) || !mkdir($dir, 0700, true)) {
            return false;
        }
        for ($i = 0; $i < $files; ++$i) {
            touch($this->_file($id, $i));
        }
        return file_put_contents($dir . 'pending', (string) time(), LOCK_EX) !== false;
    }

    /**
     * @access public
     * @param  string $id
     * @return bool
     */
    public function exists(string $id): bool
    {
        return is_dir($this->_dir($id));
    }

    /**
     * @access public
     * @param  string $id
     * @return bool
     */
    public function isPending(string $id): bool
    {
        return is_file($this->_dir($id) . 'pending');
    }

    /**
     * number of files of the transfer
     *
     * @access public
     * @param  string $id
     * @return int
     */
    public function count(string $id): int
    {
        return count(glob($this->_dir($id) . '*.bin') ?: []);
    }

    /**
     * stored size of the given file, -1 if it doesn't exist
     *
     * @access public
     * @param  string $id
     * @param  int    $file
     * @return int
     */
    public function size(string $id, int $file): int
    {
        $path = $this->_file($id, $file);
        clearstatcache(true, $path);
        return is_file($path) ? filesize($path) : -1;
    }

    /**
     * total stored size of the transfer
     *
     * @access public
     * @param  string $id
     * @return int
     */
    public function totalSize(string $id): int
    {
        $total = 0;
        foreach (glob($this->_dir($id) . '*.bin') ?: [] as $file) {
            $total += filesize($file);
        }
        return $total;
    }

    /**
     * append a chunk at the given offset
     *
     * Returns true if the chunk was written or had already been written before
     * (retries of the same chunk are harmless), false otherwise.
     *
     * @access public
     * @param  string $id
     * @param  int    $file
     * @param  int    $offset
     * @param  string $data
     * @return bool
     */
    public function append(string $id, int $file, int $offset, string $data): bool
    {
        $path = $this->_file($id, $file);
        if (!is_file($path)) {
            return false;
        }
        $handle = fopen($path, 'r+b');
        if ($handle === false) {
            return false;
        }
        $result = false;
        if (flock($handle, LOCK_EX)) {
            $size = fstat($handle)['size'];
            if ($size === $offset) {
                fseek($handle, 0, SEEK_END);
                $result = fwrite($handle, $data) === strlen($data);
                fflush($handle);
                if (!$result) {
                    ftruncate($handle, $offset);
                }
            } elseif ($size === $offset + strlen($data)) {
                $result = true;
            }
            flock($handle, LOCK_UN);
        }
        fclose($handle);
        return $result;
    }

    /**
     * output a byte range of a stored file
     *
     * @access public
     * @param  string $id
     * @param  int    $file
     * @param  int    $offset
     * @param  int    $length
     * @return bool
     */
    public function output(string $id, int $file, int $offset, int $length): bool
    {
        $handle = fopen($this->_file($id, $file), 'rb');
        if ($handle === false || fseek($handle, $offset) !== 0) {
            return false;
        }
        while ($length > 0 && !feof($handle)) {
            $buffer = fread($handle, min($length, 1048576));
            if ($buffer === false) {
                break;
            }
            echo $buffer;
            $length -= strlen($buffer);
        }
        fclose($handle);
        return true;
    }

    /**
     * mark upload as complete
     *
     * @access public
     * @param  string $id
     */
    public function finalize(string $id)
    {
        $marker = $this->_dir($id) . 'pending';
        if (is_file($marker)) {
            unlink($marker);
        }
    }

    /**
     * delete all data of a transfer
     *
     * @access public
     * @param  string $id
     */
    public function delete(string $id)
    {
        $dir = $this->_dir($id);
        if (!is_dir($dir)) {
            return;
        }
        foreach (new DirectoryIterator($dir) as $file) {
            if ($file->isFile()) {
                unlink($file->getPathname());
            }
        }
        rmdir($dir);
    }

    /**
     * delete orphaned transfers and abandoned uploads
     *
     * The PrivateBin purge removes expired records, this removes their file
     * contents. Runs at most every 5 minutes.
     *
     * @access public
     * @param  callable $recordExists
     * @param  int      $pendingTimeout
     */
    public function gc(callable $recordExists, int $pendingTimeout)
    {
        $marker = $this->_path . DIRECTORY_SEPARATOR . 'gc';
        if (is_file($marker) && filemtime($marker) > time() - 300) {
            return;
        }
        touch($marker);
        foreach (new GlobIterator($this->_path . self::DIR_PATTERN) as $dir) {
            if (!$dir->isDir()) {
                continue;
            }
            $id = $dir->getBasename();
            $pending = $dir->getPathname() . DIRECTORY_SEPARATOR . 'pending';
            if (is_file($pending)) {
                if ((int) file_get_contents($pending) < time() - $pendingTimeout) {
                    $this->delete($id);
                }
            } elseif (!$recordExists($id)) {
                $this->delete($id);
            }
        }
    }

    /**
     * @access private
     * @param  string $id
     * @return string
     */
    private function _dir(string $id): string
    {
        return $this->_path . DIRECTORY_SEPARATOR . substr($id, 0, 2) .
            DIRECTORY_SEPARATOR . $id . DIRECTORY_SEPARATOR;
    }

    /**
     * @access private
     * @param  string $id
     * @param  int    $file
     * @return string
     */
    private function _file(string $id, int $file): string
    {
        return $this->_dir($id) . $file . '.bin';
    }
}
