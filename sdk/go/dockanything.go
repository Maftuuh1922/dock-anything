// Package dockanything provides a zero-dependency, container-free Go SDK
// for the DockAnything OOXML Document API.
//
// Default mode spawns `dock rpc` over stdin/stdout (no server, no container).
// Use NewHTTPClient(url, apiKey) to talk to a remote DockAnything HTTP server.
package dockanything

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
)

type Client struct {
	baseURL string
	apiKey  string
	cmd     *exec.Cmd
	stdin   io.WriteCloser
	stdout  *bufio.Reader
	mu      sync.Mutex
	reqID   atomic.Int64
	http    *http.Client
}

type rpcRequest struct {
	JSONRPC string         `json:"jsonrpc"`
	ID      int64          `json:"id"`
	Method  string         `json:"method"`
	Params  map[string]any `json:"params"`
}

type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      int64           `json:"id"`
	Result  json.RawMessage `json:"result"`
	Error   *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
		Data    struct {
			Code string `json:"code"`
		} `json:"data"`
	} `json:"error"`
}

// NewStdioClient spawns `dock rpc` directly with zero containers and zero ports.
func NewStdioClient(cmdArgs ...string) (*Client, error) {
	if len(cmdArgs) == 0 {
		if envBin := os.Getenv("DOCK_BIN"); envBin != "" {
			cmdArgs = []string{envBin}
		} else {
			name := "dock-rpc"
			if runtime.GOOS == "windows" {
				name = "dock-rpc.exe"
			}
			seaPath := filepath.Join("dist", name)
			if info, err := os.Stat(seaPath); err == nil && !info.IsDir() {
				cmdArgs = []string{seaPath}
			} else {
				cmdArgs = []string{"dock", "rpc"}
			}
		}
	}
	cmd := exec.Command(cmdArgs[0], cmdArgs[1:]...)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdoutPipe, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	return &Client{
		cmd:    cmd,
		stdin:  stdin,
		stdout: bufio.NewReader(stdoutPipe),
	}, nil
}

// NewHTTPClient connects to a running DockAnything server's /api/v1/doc-api endpoint.
func NewHTTPClient(baseURL, apiKey string) *Client {
	return &Client{
		baseURL: strings.TrimRight(baseURL, "/"),
		apiKey:  apiKey,
		http:    &http.Client{},
	}
}

func (c *Client) Call(method string, params map[string]any) (map[string]any, error) {
	if params == nil {
		params = map[string]any{}
	}
	reqBody, err := json.Marshal(rpcRequest{
		JSONRPC: "2.0",
		ID:      c.reqID.Add(1),
		Method:  method,
		Params:  params,
	})
	if err != nil {
		return nil, err
	}

	var raw []byte
	if c.baseURL != "" {
		req, err := http.NewRequest(http.MethodPost, c.baseURL+"/api/v1/doc-api", bytes.NewReader(reqBody))
		if err != nil {
			return nil, err
		}
		req.Header.Set("Content-Type", "application/json")
		if c.apiKey != "" {
			req.Header.Set("Authorization", "Bearer "+c.apiKey)
		}
		resp, err := c.http.Do(req)
		if err != nil {
			return nil, err
		}
		defer resp.Body.Close()
		raw, err = io.ReadAll(resp.Body)
		if err != nil {
			return nil, err
		}
	} else {
		c.mu.Lock()
		defer c.mu.Unlock()
		if _, err := c.stdin.Write(append(reqBody, '\n')); err != nil {
			return nil, err
		}
		line, err := c.stdout.ReadBytes('\n')
		if err != nil {
			return nil, err
		}
		raw = line
	}

	var parsed rpcResponse
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return nil, err
	}
	if parsed.Error != nil {
		return nil, fmt.Errorf("dock-anything [%s]: %s", parsed.Error.Data.Code, parsed.Error.Message)
	}
	out := map[string]any{}
	if len(parsed.Result) > 0 {
		if err := json.Unmarshal(parsed.Result, &out); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func (c *Client) Close() error {
	if c.cmd == nil {
		return nil
	}
	_ = c.stdin.Close()
	if err := c.cmd.Wait(); err != nil && !errors.Is(err, io.EOF) {
		return err
	}
	return nil
}
