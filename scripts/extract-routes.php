<?php
// Extracts Jura's route table (method, uri, name, controller action, middleware) from routes/web.php and routes/auth.php.
// Usage: php scripts/extract-routes.php /path/to/jura > src/server/http/routeManifest.json
$jura = $argv[1];
$routes = [];
foreach (['web.php', 'auth.php'] as $file) {
    $source = file_get_contents("$jura/routes/$file");
    $uses = [];
    preg_match_all('/^use ([\\\\\w]+);/m', $source, $m);
    foreach ($m[1] as $fqcn) { $uses[substr(strrchr('\\'.$fqcn, '\\'), 1)] = $fqcn; }
    // Track middleware groups by brace depth.
    $stack = [];
    $lines = preg_split('/\n/', $source);
    $buffer = '';
    foreach ($lines as $line) {
        if (preg_match("/Route::middleware\(([^)]*)\)->group/", $line, $g)) {
            preg_match_all("/'([\w:,]+)'/", $g[1], $mw);
            $stack[] = $mw[1];
            continue;
        }
        if (preg_match('/^\}\);/', trim($line)) && $stack) { array_pop($stack); continue; }
        $buffer .= ' '.trim($line);
        if (!str_contains($line, ';')) continue;
        $statement = $buffer; $buffer = '';
        if (!preg_match("/Route::(get|post|patch|put|delete|redirect)\('([^']*)',\s*(.+)/", $statement, $r)) continue;
        [$all, $method, $uri, $rest] = $r;
        $name = preg_match("/->name\('([^']+)'\)/", $rest, $n) ? $n[1] : null;
        $action = null;
        if (preg_match("/\[(\w+)::class,\s*'(\w+)'\]/", $rest, $a)) $action = str_replace('\\', '/', $uses[$a[1]]).'@'.$a[2];
        elseif (preg_match("/^(\w+)::class/", trim($rest), $a)) $action = str_replace('\\', '/', $uses[$a[1]]).'@__invoke';
        elseif ($method === 'redirect') { preg_match("/'([^']+)'\)/", $rest, $t); $action = 'redirect:'.$t[1]; }
        else $action = 'closure';
        $defaults = preg_match("/->defaults\('(\w+)',\s*'(\w+)'\)/", $rest, $d) ? [$d[1] => $d[2]] : null;
        $middleware = array_merge(...array_values($stack ?: [[]]));
        if (preg_match("/->middleware\(\[([^\]]*)\]\)/", $rest, $mw2) || preg_match("/->middleware\(('[^)]*')\)/", $rest, $mw2)) {
            preg_match_all("/'([\w:,]+)'/", $mw2[1], $more); $middleware = array_merge($middleware, $more[1]);
        }
        $routes[] = array_filter(['method' => $method === 'redirect' ? 'get' : $method, 'uri' => '/'.ltrim($uri, '/'), 'name' => $name, 'action' => $action, 'defaults' => $defaults, 'middleware' => array_values(array_unique($middleware))], fn ($v) => $v !== null);
    }
}
echo json_encode($routes, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES), "\n";
