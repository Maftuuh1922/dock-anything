<?php
// Minimal DockAnything client (PHP 7+ — file_get_contents only, no ext-curl).
// Usage: php render.php [base-url] [output.docx]
//   DOCK_API_KEY=dk_... php render.php   (against a server with tenant keys)
$base = rtrim($argv[1] ?? getenv('DOCK_API_URL') ?: 'http://127.0.0.1:8000', '/');
$out = $argv[2] ?? 'output.docx';

$spec = [
    'title' => 'Kontrak Contoh',
    'blocks' => [
        ['type' => 'heading', 'level' => 1, 'text' => 'Kontrak Contoh'],
        ['type' => 'paragraph', 'text' => 'Dokumen ini dibuat lewat DockAnything REST API.'],
    ],
];

$headers = ["Content-Type: application/json"];
if (getenv('DOCK_API_KEY')) {
    $headers[] = 'Authorization: Bearer ' . getenv('DOCK_API_KEY');
}
$ctx = stream_context_create([
    'http' => [
        'method' => 'POST',
        'header' => implode("\r\n", $headers),
        'content' => json_encode($spec),
        'ignore_errors' => true,
    ],
]);
$data = file_get_contents($base . '/api/v1/render', false, $ctx);
$status = 0;
if (isset($http_response_header[0])) {
    preg_match('/\s(\d{3})\s/', $http_response_header[0], $m);
    $status = (int) ($m[1] ?? 0);
}
if ($data === false || $status !== 200) {
    fwrite(STDERR, "render failed: $status " . ($data ?: '') . "\n");
    exit(1);
}
file_put_contents($out, $data);
echo "wrote $out (" . strlen($data) . " bytes)\n";
