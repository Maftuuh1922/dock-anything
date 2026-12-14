<?php
declare(strict_types=1);

/**
 * DockAnything PHP SDK — Zero Dependencies, Zero Containers (PHP 8.0+).
 *
 * Works in Laravel, Symfony, WordPress, or plain PHP with zero Composer packages:
 *   - Stdio mode (default, no daemon / no container): spawns `dock rpc` via proc_open.
 *   - HTTP mode (remote server): pass `url: 'http://127.0.0.1:8000'`.
 */

namespace DockAnything;

class DockException extends \RuntimeException
{
    public string $errorCode;

    public function __construct(string $message, string $errorCode = 'ERROR')
    {
        parent::__construct($message);
        $this->errorCode = $errorCode;
    }
}

class DockDocument
{
    public string $docId;
    public int $revision;
    public string $mode;
    private DockClient $client;

    public function __construct(DockClient $client, string $docId, array $meta)
    {
        $this->client = $client;
        $this->docId = $docId;
        $this->revision = (int)($meta['revision'] ?? 1);
        $this->mode = (string)($meta['mode'] ?? 'editing');
    }

    public function call(string $method, array $params = []): array
    {
        $params['docId'] = $this->docId;
        $res = $this->client->call($method, $params);
        if (isset($res['revision'])) $this->revision = (int)$res['revision'];
        if ($method === 'doc.setMode' && isset($res['mode'])) $this->mode = (string)$res['mode'];
        return $res;
    }

    public function stats(): array { return $this->call('doc.stats'); }
    public function setMode(string $mode): array { return $this->call('doc.setMode', ['mode' => $mode]); }
    public function queryMatch(array $select, string $require = 'all'): array { return $this->call('doc.query.match', ['select' => $select, 'require' => $require]); }
    public function replace(array $target, string $text, ?string $changeMode = null): array
    {
        $p = ['target' => $target, 'text' => $text];
        if ($changeMode !== null) $p['changeMode'] = $changeMode;
        return $this->call('doc.replace', $p);
    }
    public function insert(array $opts): array { return $this->call('doc.insert', $opts); }
    public function listTrackedChanges(): array { return $this->call('doc.trackChanges.list')['items']; }
    public function decideTrackedChange(string $id, string $decision): array { return $this->call('doc.trackChanges.decide', ['id' => $id, 'decision' => $decision]); }
    public function addComment(string $text, ?string $blockId = null): array { return $this->call('doc.comments.add', array_filter(['text' => $text, 'blockId' => $blockId], fn($v) => $v !== null)); }
    public function setField(string $tag, string $value, ?string $changeMode = null): array { return $this->call('doc.fields.set', array_filter(['tag' => $tag, 'value' => $value, 'changeMode' => $changeMode], fn($v) => $v !== null)); }
    public function setWatermark(string $text): array { return $this->call('doc.watermark.set', ['text' => $text]); }
    public function exportText(): string { return (string)$this->call('doc.export', ['format' => 'text'])['content']; }
    public function exportMarkdown(): string { return (string)$this->call('doc.export', ['format' => 'markdown'])['content']; }
    public function renderTemplate(array $data, bool $keepUnresolved = false): array { return $this->call('doc.renderTemplate', ['data' => $data, 'keepUnresolved' => $keepUnresolved]); }
    public function sealSign(?string $signer = null, ?string $note = null): array { return $this->call('doc.seal.sign', array_filter(['signer' => $signer, 'note' => $note], fn($v) => $v !== null)); }
    public function sealVerify(?string $publicKeyPem = null): array { return $this->call('doc.seal.verify', array_filter(['publicKeyPem' => $publicKeyPem], fn($v) => $v !== null)); }
    public function exportPdf(): string { return base64_decode((string)$this->call('doc.export', ['format' => 'pdf'])['bytesBase64'], true) ?: ''; }
    public function exportDocx(): string { return base64_decode((string)$this->call('doc.export', ['format' => 'docx'])['bytesBase64'], true) ?: ''; }
    public function save(string $out): array { return $this->call('doc.save', ['out' => $out]); }
    public function close(): array { return $this->call('doc.close'); }
}

class DockClient
{
    private ?string $url;
    private ?string $apiKey;
    private string $author;
    /** @var string[] */
    private array $command;
    /** @var resource|null */
    private $proc = null;
    /** @var array<int, resource> */
    private array $pipes = [];
    private int $reqId = 0;

    /** @param string[]|null $command */
    public function __construct(?string $url = null, ?string $apiKey = null, ?array $command = null, string $author = 'DockAnything PHP')
    {
        $this->url = $url ? rtrim($url, '/') : null;
        $this->apiKey = $apiKey;
        $this->author = $author;
        $this->command = $command ?? self::defaultCommand();
    }

    /** @return string[] */
    private static function defaultCommand(): array
    {
        $envBin = getenv('DOCK_BIN');
        if ($envBin && is_file($envBin)) return [$envBin];
        $seaName = PHP_OS_FAMILY === 'Windows' ? 'dock-rpc.exe' : 'dock-rpc';
        $seaBin = dirname(__DIR__, 2) . '/dist/' . $seaName;
        if (is_file($seaBin) && is_executable($seaBin)) return [$seaBin];
        $repoBin = dirname(__DIR__, 2) . '/bin/dock.js';
        if (is_file($repoBin)) return ['node', $repoBin, 'rpc'];
        return ['dock', 'rpc'];
    }

    private function ensureProc(): void
    {
        if (is_resource($this->proc)) return;
        $desc = [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']];
        $proc = proc_open($this->command, $desc, $pipes);
        if (!is_resource($proc)) throw new DockException('Failed to spawn dock rpc process');
        $this->proc = $proc;
        $this->pipes = $pipes;
    }

    public function call(string $method, array $params = []): array
    {
        $this->reqId++;
        $payload = json_encode([
            'jsonrpc' => '2.0',
            'id' => $this->reqId,
            'method' => $method,
            'params' => (object)$params,
        ], JSON_THROW_ON_ERROR);

        if ($this->url !== null) {
            $headers = "Content-Type: application/json\r\n";
            if ($this->apiKey) $headers .= "Authorization: Bearer {$this->apiKey}\r\n";
            $ctx = stream_context_create([
                'http' => ['method' => 'POST', 'header' => $headers, 'content' => $payload, 'ignore_errors' => true],
            ]);
            $raw = file_get_contents($this->url . '/api/v1/doc-api', false, $ctx);
            if ($raw === false) throw new DockException('HTTP request to DockAnything failed');
        } else {
            $this->ensureProc();
            fwrite($this->pipes[0], $payload . "\n");
            fflush($this->pipes[0]);
            $raw = fgets($this->pipes[1]);
            if ($raw === false) throw new DockException('dock rpc exited unexpectedly');
        }

        $body = json_decode($raw, true, 512, JSON_THROW_ON_ERROR);
        if (isset($body['error'])) {
            throw new DockException(
                (string)($body['error']['message'] ?? 'RPC error'),
                (string)($body['error']['data']['code'] ?? 'RPC_ERROR')
            );
        }
        return (array)($body['result'] ?? []);
    }

    public function ping(): array { return $this->call('system.ping'); }
    public function capabilities(): array { return $this->call('system.capabilities'); }

    public function create(array $opts = []): DockDocument
    {
        $opts['author'] = $opts['author'] ?? $this->author;
        $res = $this->call('doc.create', $opts);
        return new DockDocument($this, (string)$res['docId'], $res);
    }

    public function open(string $file, string $mode = 'editing'): DockDocument
    {
        $res = $this->call('doc.open', ['file' => $file, 'documentMode' => $mode, 'author' => $this->author]);
        return new DockDocument($this, (string)$res['docId'], $res);
    }

    public function close(): void
    {
        if (is_resource($this->proc)) {
            foreach ($this->pipes as $p) {
                if (is_resource($p)) fclose($p);
            }
            proc_close($this->proc);
            $this->proc = null;
            $this->pipes = [];
        }
    }

    public function __destruct()
    {
        $this->close();
    }
}
