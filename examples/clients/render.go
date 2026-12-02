// Minimal DockAnything client (Go — standard library only).
// Usage: go run render.go [base-url] [output.docx]
//   DOCK_API_KEY=dk_... go run render.go   (against a server with tenant keys)
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
)

func main() {
	base := strings.TrimRight(firstArg(1, os.Getenv("DOCK_API_URL"), "http://127.0.0.1:8000"), "/")
	out := firstArg(2, "", "output.docx")

	spec := map[string]any{
		"title": "Kontrak Contoh",
		"blocks": []any{
			map[string]any{"type": "heading", "level": 1, "text": "Kontrak Contoh"},
			map[string]any{"type": "paragraph", "text": "Dokumen ini dibuat lewat DockAnything REST API."},
		},
	}
	body, err := json.Marshal(spec)
	if err != nil {
		fatal(err)
	}
	req, err := http.NewRequest("POST", base+"/api/v1/render", bytes.NewReader(body))
	if err != nil {
		fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	if key := os.Getenv("DOCK_API_KEY"); key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		fatal(err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(res.Body)
	if err != nil {
		fatal(err)
	}
	if res.StatusCode != 200 {
		fatal(fmt.Errorf("render failed: %d %s", res.StatusCode, string(data)))
	}
	if err := os.WriteFile(out, data, 0o644); err != nil {
		fatal(err)
	}
	fmt.Printf("wrote %s (%d bytes)\n", out, len(data))
}

func firstArg(i int, env, def string) string {
	if len(os.Args) > i && os.Args[i] != "" {
		return os.Args[i]
	}
	if env != "" {
		return env
	}
	return def
}

func fatal(err error) {
	fmt.Fprintln(os.Stderr, err)
	os.Exit(1)
}
