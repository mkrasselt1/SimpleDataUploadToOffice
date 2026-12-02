<?php declare(strict_types=1);
use PrivateBin\I18n;
?><!DOCTYPE html>
<html lang="<?php echo I18n::getLanguage(); ?>">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex" />
<meta name="referrer" content="no-referrer" />
<meta name="color-scheme" content="light dark" />
<title><?php echo htmlspecialchars($NAME, ENT_QUOTES | ENT_HTML5, 'UTF-8'); ?></title>
<link rel="icon" type="image/png" href="img/favicon-32x32.png?<?php echo rawurlencode($VERSION); ?>" sizes="32x32" />
<link rel="apple-touch-icon" href="img/apple-touch-icon.png?<?php echo rawurlencode($VERSION); ?>" />
<link rel="stylesheet" href="css/transfer.css?<?php echo rawurlencode($VERSION); ?>" />
<script type="application/json" id="config"><?php echo str_replace('</', '<\/', $CONFIG); ?></script>
<script type="module" src="js/transfer.js?<?php echo rawurlencode($VERSION); ?>"></script>
</head>
<body data-page="<?php echo htmlspecialchars($PAGE, ENT_QUOTES | ENT_HTML5, 'UTF-8'); ?>">
<main id="app">
<h1><?php echo htmlspecialchars($NAME, ENT_QUOTES | ENT_HTML5, 'UTF-8'); ?></h1>
<noscript><p class="error">Bitte JavaScript aktivieren. / Please enable JavaScript.</p></noscript>
</main>
<?php if (!empty($NOTICE)) : ?>
<footer><?php echo htmlspecialchars($NOTICE, ENT_QUOTES | ENT_HTML5, 'UTF-8'); ?></footer>
<?php endif; ?>
</body>
</html>
