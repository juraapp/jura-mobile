<?php
// Dumps Jura's lang/{locale}/*.php (and ui/*.php) to one JSON file per locale.
// Usage: php scripts/dump-lang.php /path/to/jura src/lang
[$self, $jura, $out] = $argv;
function __() { return ''; } // lang files are plain arrays; guard against helper calls
foreach (['en', 'es'] as $locale) {
    $messages = ['ui' => []];
    foreach (glob("$jura/lang/$locale/*.php") as $file) {
        $messages[basename($file, '.php')] = require $file;
    }
    foreach (glob("$jura/lang/$locale/ui/*.php") as $file) {
        $messages['ui'][basename($file, '.php')] = require $file;
    }
    file_put_contents("$out/$locale.json", json_encode($messages, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES)."\n");
    echo "$locale: ".count($messages)." groups\n";
}
