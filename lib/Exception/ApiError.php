<?php declare(strict_types=1);
/**
 * SimpleDataUploadToOffice (fork of PrivateBin)
 *
 * @link      https://github.com/PrivateBin/PrivateBin
 * @license   https://www.opensource.org/licenses/zlib-license.php The zlib/libpng License
 */

namespace PrivateBin\Exception;

use Exception;

/**
 * ApiError
 *
 * error of the transfer API, the code is used as HTTP status and the message
 * is translated on output
 */
class ApiError extends Exception
{
}
