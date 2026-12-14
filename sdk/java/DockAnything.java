import java.io.*;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * DockAnything Java SDK — Zero Dependencies, Zero Containers (Java 11+).
 *
 * Drop this single file into any Java / Kotlin / Spring / Quarkus project.
 * Default mode spawns `dock rpc` over stdin/stdout (no server, no container).
 * Pass a base URL to talk to a remote DockAnything HTTP server.
 */
public class DockAnything implements AutoCloseable {
    private final String baseUrl;
    private final List<String> command;
    private Process process;
    private BufferedWriter stdin;
    private BufferedReader stdout;
    private final HttpClient http;
    private final AtomicInteger reqId = new AtomicInteger(0);

    public DockAnything() {
        this(null, defaultCommand());
    }

    public DockAnything(String baseUrl) {
        this(baseUrl, defaultCommand());
    }

    public DockAnything(String baseUrl, List<String> command) {
        this.baseUrl = baseUrl == null ? null : baseUrl.replaceAll("/+$", "");
        this.command = command;
        this.http = baseUrl == null ? null : HttpClient.newHttpClient();
    }

    private static List<String> defaultCommand() {
        String dockBin = System.getenv("DOCK_BIN");
        if (dockBin != null && !dockBin.isBlank() && Files.exists(Path.of(dockBin))) {
            return List.of(dockBin.trim());
        }
        String env = System.getenv("DOCK_RPC_CMD");
        if (env != null && !env.isBlank()) return Arrays.asList(env.trim().split("\\s+"));
        boolean isWin = System.getProperty("os.name", "").toLowerCase().contains("win");
        Path seaBin = Path.of("dist", isWin ? "dock-rpc.exe" : "dock-rpc");
        if (Files.exists(seaBin) && Files.isExecutable(seaBin)) {
            return List.of(seaBin.toAbsolutePath().toString());
        }
        Path localBin = Path.of("bin", "dock.js");
        if (Files.exists(localBin)) return List.of("node", localBin.toAbsolutePath().toString(), "rpc");
        return List.of("dock", "rpc");
    }

    private synchronized void ensureProcess() throws IOException {
        if (process != null && process.isAlive()) return;
        ProcessBuilder pb = new ProcessBuilder(command);
        pb.redirectError(ProcessBuilder.Redirect.INHERIT);
        process = pb.start();
        stdin = new BufferedWriter(new OutputStreamWriter(process.getOutputStream(), StandardCharsets.UTF_8));
        stdout = new BufferedReader(new InputStreamReader(process.getInputStream(), StandardCharsets.UTF_8));
    }

    /** Send any JSON-RPC 2.0 method with a raw JSON object string for params. */
    public synchronized String callRaw(String method, String paramsJson) throws IOException, InterruptedException {
        int id = reqId.incrementAndGet();
        String params = (paramsJson == null || paramsJson.isBlank()) ? "{}" : paramsJson;
        String payload = "{\"jsonrpc\":\"2.0\",\"id\":" + id + ",\"method\":" + quote(method) + ",\"params\":" + params + "}";
        String response;
        if (baseUrl != null) {
            HttpRequest req = HttpRequest.newBuilder()
                .uri(URI.create(baseUrl + "/api/v1/doc-api"))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(payload, StandardCharsets.UTF_8))
                .build();
            response = http.send(req, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8)).body();
        } else {
            ensureProcess();
            stdin.write(payload);
            stdin.newLine();
            stdin.flush();
            response = stdout.readLine();
            if (response == null) throw new IOException("dock rpc process terminated unexpectedly");
        }
        if (response.contains("\"error\":{")) {
            throw new IOException("DockAnything RPC error: " + response);
        }
        return response;
    }

    public static String quote(String s) {
        if (s == null) return "null";
        StringBuilder sb = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"': sb.append("\\\""); break;
                case '\\': sb.append("\\\\"); break;
                case '\n': sb.append("\\n"); break;
                case '\r': sb.append("\\r"); break;
                case '\t': sb.append("\\t"); break;
                default: sb.append(c);
            }
        }
        sb.append('"');
        return sb.toString();
    }

    public static String extractJsonString(String json, String key) {
        String needle = "\"" + key + "\":\"";
        int idx = json.indexOf(needle);
        if (idx < 0) return null;
        int start = idx + needle.length();
        StringBuilder sb = new StringBuilder();
        boolean esc = false;
        for (int i = start; i < json.length(); i++) {
            char c = json.charAt(i);
            if (esc) { sb.append(c == 'n' ? '\n' : c); esc = false; continue; }
            if (c == '\\') { esc = true; continue; }
            if (c == '"') break;
            sb.append(c);
        }
        return sb.toString();
    }

    @Override
    public void close() throws IOException {
        if (stdin != null) try { stdin.close(); } catch (IOException ignored) {}
        if (stdout != null) try { stdout.close(); } catch (IOException ignored) {}
        if (process != null) process.destroy();
    }
}
